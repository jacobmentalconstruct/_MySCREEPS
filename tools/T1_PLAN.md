# T1 — Foundation: capture script + snapshot format

**Kind:** Implementation
**Lifecycle:** Implemented
**Commissioned:** Approved and shipped -- `tools/screeps_capture.py` and
`tools/capture.bat` exist and run (status corrected after an audit found
this doc still read "pending approval" long after the work landed; S1
re-verified directly: `python tools/screeps_capture.py --help` exits 0).

---

## Current state

The Screeps bot (`_ScreepsBRAIN`) runs on Shard 1, room W23S24. `.mapper` is
installed as a sidecar with DataMapper fully operational — compiler, model,
browser, writer, and all three accepted snapshot formats (`neutral-snapshot-v1`,
`hudu-raw-snapshot-v1`, `rest-snapshotter-t2.4-snapshot`).

DataMapper's existing collector (`collector.py`) is hardcoded to a
`/api/v1/companies` REST shape with approved-route enforcement and paginated
collection. The Screeps REST API has an entirely different shape
(`/api/game/room-terrain`, `/api/game/map-stats`, `/api/user/memory-segment`,
etc.) and uses `X-Token` header auth instead of `x-api-key`.

No Screeps-specific capture tooling exists. No world model snapshot has been
taken. The gap: we need a capture script that speaks the Screeps API and
produces output that DataMapper's existing compile pipeline accepts unchanged.

---

## Expected outcome

A Python script at `tools/screeps_capture.py` connects to the Screeps REST API,
captures a minimal proof-of-life dataset (one room's terrain + map-stats), maps
it to the `neutral-snapshot-v1` format, and writes it as JSON. That JSON loads
through DataMapper's `load_snapshot` and `build_sqlite` pipeline without error.
The compiled SQLite is browsable in DataMapper's existing BrowserWindow.

T1 produces the **skeleton and format contract** — not the full world model.
Full room sweeps, market, and Team Net are T2 and T3. T1 proves the pipeline
end-to-end with one room.

---

## Stop conditions

| # | Condition | Verification |
|---|---|---|
| S1 | `tools/screeps_capture.py` exists and runs with `SCREEPS_TOKEN` env var | `python tools/screeps_capture.py --help` exits 0 |
| S2 | Script hits `room-terrain` and `map-stats` for a single room (W23S24) | Log output shows HTTP 200 for both endpoints |
| S3 | Output JSON is valid `neutral-snapshot-v1` | `datamapper.snapshot.validate_snapshot(path)` returns `{"valid": True}` |
| S4 | Compiled SQLite has 1 company (sector), 1 asset (room), and 5 or more asset_fields | SQLite query counts match |
| S5 | No private player names or keys in snapshot JSON or SQLite | `grep -ri` for known private strings returns nothing |
| S6 | Rate limiter enforces 500ms minimum between requests | Logged timestamps show gap |

---

## Constraints and out-of-scope

**In scope:**
- HTTP client for Screeps API (token auth, rate limiting, retry on 429)
- Entity mapping: sector as Company, room as Asset, properties as fields
- `neutral-snapshot-v1` JSON output
- CLI interface: `--shard`, `--room`, `--output`, `SCREEPS_TOKEN` env var
- Validation through DataMapper's existing load/compile pipeline

**Out of scope (deferred to later tranches):**
- Full room sweep across a radius (T2)
- Market order capture (T3)
- Team Net segment decryption and capture (T3)
- Bot memory capture (T3)
- DataMapper UI modifications
- Automated scheduling or cron
- Historical time-series comparison
- Terrain visualization

---

## Steps

### Step 1 — Screeps HTTP client

Create `tools/screeps_api.py`: a rate-limited HTTP client for the Screeps API.

**Responsibilities:**
- Read token from `SCREEPS_TOKEN` env var (never logged, never written to output)
- Base URL: `https://screeps.com`
- Auth header: `X-Token: <token>`
- Global rate limiter: minimum 500ms between requests (conservative vs 120/min)
- Retry on HTTP 429 with backoff using `Retry-After` or `X-RateLimit-Reset`
- GET and POST support (map-stats requires POST)
- JSON response parsing

**Interface:**
```python
class ScreepsClient:
    def __init__(self, token: str, shard: str = "shard1",
                 min_gap: float = 0.5):
        ...

    def get_room_terrain(self, room: str) -> dict:
        """GET /api/game/room-terrain?room={room}&shard={shard}&encoded=1"""

    def get_map_stats(self, rooms: list[str]) -> dict:
        """POST /api/game/map-stats  body: {rooms, shard, statName: owner0}"""

    def get_memory_segment(self, segment: int, *,
                           user: str | None = None) -> str:
        """GET /api/user/memory-segment?segment={n}&shard={shard}"""
```

**Security constraints (non-negotiable):**
- Token from env var only — never from command-line argument (visible in ps)
- Token never logged, never written to any output file
- No credential caching across runs

**Committable state:** Module exists, imports clean, no external calls yet.

### Step 2 — Entity mapping

Create `tools/screeps_entities.py`: transforms raw Screeps API responses into
`neutral-snapshot-v1` records.

**Mapping rules:**

```
Screeps room "W23S24"
  -> sector company:  id="sector:W2S2", name="Sector W2S2"
                      fields: {shard, sector_x: 2, sector_y: 2}
  -> room asset:      id="room:W23S24", parent="sector:W2S2", type="Room"
                      fields: {owner, rcl, level, terrain_walls, terrain_swamps,
                               terrain_plains, has_mineral, mineral_type, status}
```

**Sector derivation:** Room name `W23S24` has tens-digit coordinates 2 and 2,
yielding sector `W2S2` (the 10x10 grid containing rooms W20-W29, S20-S29).
Sector company is created once per unique sector encountered.

**Terrain analysis:** The encoded terrain string from `room-terrain?encoded=1`
is a 2500-character string (50x50 grid). Each character: `0`=plain, `1`=wall,
`2`=swamp. Count each type as fields: `terrain_walls`, `terrain_swamps`,
`terrain_plains`.

**Map-stats extraction:** Response keyed by room name. Extract `own` (owner
username), `rcl`, `level` (controller level). If owner is an ally (checked
against a provided allies list), store as `"(ally)"` not the actual name.

**Interface:**
```python
def sector_id(room_name: str) -> str:
    """'W23S24' -> 'sector:W2S2'"""

def sector_name(room_name: str) -> str:
    """'W23S24' -> 'Sector W2S2'"""

def room_to_records(
    room_name: str,
    terrain_data: dict,
    stats_data: dict,
    allies: list[str],
) -> list[dict]:
    """Return [company_record, asset_record] for one room."""

def build_snapshot(records: list[dict], shard: str) -> dict:
    """Wrap records in a neutral-snapshot-v1 envelope."""
```

**Privacy rule:** The `allies` list is used for comparison only. If a room's
owner matches an ally, the owner field is stored as `"(ally)"`. The actual
ally username never appears in the snapshot.

**Committable state:** Module exists, pure functions, testable without network.

### Step 3 — CLI entry point

Create `tools/screeps_capture.py`: the CLI that wires client + entities + output.

**Arguments:**
```
usage: screeps_capture.py [-h] [--shard SHARD] [--room ROOM] [--output DIR]
                          [--allies ALLIES]

Capture Screeps world data to neutral-snapshot-v1 JSON.

options:
  --shard SHARD     Shard name (default: shard1)
  --room ROOM       Room to capture (default: W23S24)
  --output DIR      Output directory (default: .mapper/)
  --allies ALLIES   Comma-separated ally list for name scrubbing
```

Token from `SCREEPS_TOKEN` env var (required).

**Flow:**
1. Read token from env, abort if missing
2. Create `ScreepsClient(token, shard)`
3. Call `get_room_terrain(room)` and `get_map_stats([room])`
4. Call `room_to_records(room, terrain, stats, allies)`
5. Call `build_snapshot(records, shard)`
6. Write JSON to `{output}/screeps-{shard}-{timestamp}.json`
7. Write metadata sidecar (same pattern as DataMapper's `writer.py`)
8. Print summary: companies, assets, fields, request count

**Committable state:** Full end-to-end for one room. JSON output ready for
DataMapper.

### Step 4 — Pipeline validation

Verify the output through DataMapper's existing tools — no modifications to
DataMapper code.

**Verification commands:**
```python
from datamapper.snapshot import validate_snapshot, load_snapshot
from datamapper.compiler import build_sqlite

# S3: Format validation
result = validate_snapshot(Path("screeps-shard1-20261205-...json"))
assert result["valid"] is True
assert result["format"] == "neutral-snapshot-v1"

# S4: Compile and count
envelope = load_snapshot(json_path)
summary = build_sqlite(envelope, sqlite_path, overwrite=True)
assert summary["company_count"] >= 1   # at least 1 sector
assert summary["asset_count"] >= 1     # at least 1 room
assert summary["field_count"] >= 5     # terrain + owner + rcl + ...
```

**Verification for S5 (privacy):**
Search all output files for any private team member names. Must return nothing.

**Verification for S6 (rate limiting):**
Review logged timestamps — minimum 500ms gap between requests.

**Committable state:** All stop conditions verified. Ready to park.

---

## Dependencies

- Python 3.10+ (already available in `.mapper/.venv`)
- `httpx` (already installed in `.mapper/.venv` — DataMapper's client uses it)
- No new dependencies required

---

## File inventory (T1 deliverables)

| File | Role |
|---|---|
| `tools/screeps_api.py` | Screeps REST API client (rate-limited, token auth) |
| `tools/screeps_entities.py` | Entity mapping: API responses to neutral-snapshot-v1 records |
| `tools/screeps_capture.py` | CLI entry point: wire client + entities + output |
| `tools/T1_PLAN.md` | This plan document |

---

## What T1 does NOT do

T1 captures **one room** to prove the format pipeline. It does not sweep a
radius, capture market data, decode Team Net segments, or touch DataMapper's
source code. Those capabilities are T2 and T3, commissioned only after T1 is
parked and verified.

The deliberate constraint: if the single-room snapshot loads and compiles
cleanly in DataMapper, the format contract is proven and T2/T3 can scale the
capture without format risk.

---

## Provisional next step (after T1 parks)

T2 — Room topology capture: expand `screeps_capture.py` to accept `--radius N`
and sweep all rooms in a configurable radius around the center room, respecting
per-endpoint rate limits (`room-terrain` at 360/hr, `map-stats` at 60/hr with
batched room names).
