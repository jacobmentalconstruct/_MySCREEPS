# Screeps Strategic World Model — Full Plan

**Kind:** Implementation
**Lifecycle:** Active, pending authorization
**Commissioned:** Pending approval
**Relates to:** `tools/PLAY_MODEL.md` (layer architecture), `tools/AVATAR_AUDIT.md` (audit)

This plan covers the **strategic** model only: a persistent, queryable record of
the world held outside the game. The **tactical** model — what an entity knows
inside a tick — is a thin query layer over live `Game` state and is specified in
`PLAY_MODEL.md`. The two are not the same artifact and must not be merged; see
`AVATAR_AUDIT.md` section 1.1.

---

## Phase 1 — Establish

### Observe

**What exists in the bot:**

- `sys.intel.js` — per-tick snapshot to `Memory.intel`: RCL, energy, creep
  counts by role, hostile usernames, threat flags, ally room creep/spawn/tower
  counts, rolling 50-entry log at 10-tick intervals.
- `sys.teamnet.js` — encrypted ally communication over public memory segment
  91. Publishes a report every 25 ticks; reads partner reports every 5 ticks.
- `sys.hud.js` — RoomVisual overlay reading `Memory.intel` and Team Net data.
- `sys.epoch.js` — epoch progression E1–E4 governing creep ratios and policy.
- `sys.roads.js` — colony-local terrain improvement.
- `config.js` — `Memory.allies` as the single relationship source of truth.

**What exists in tools/:**

- `screeps_api.py` — rate-limited REST client. X-Token from env, 500ms pace,
  retry on 429.
- `screeps_entities.py` — pure mapping functions: room name to sector, terrain
  analysis, ally name scrubbing.
- `screeps_capture.py` — CLI wiring client + entities + output.
- `capture.bat` / `capture_config.bat` — entry point.

**What the T1 output format was:**

`neutral-snapshot-v1` targeting DataMapper (companies → assets → fields),
designed for IT asset management APIs. Sectors as "companies" and rooms as
"assets" is a forced fit. DataMapper is the wrong container for a game world.

**What does not exist:**

- Any purpose-built schema for Screeps world state.
- Any persistent record of the world outside `Memory`, which lives inside the
  game process and is not inspectable externally.
- Any record of static features — source, mineral and controller positions.
- Any room adjacency or travel-cost information.
- Any operator-authored annotation of the map.
- Any model of enemy-held or neutral territory.
- Any tool that can answer "what does the world look like?" from outside.

### Declare current state

The bot runs and survives. It tracks its own room state per tick in Memory and
communicates with allies over encrypted segments. That state is live but
ephemeral — it exists only inside the game process.

There is no external model of the game. An agent, human or otherwise, operating
on this codebase must either read the game console or hold the state in its own
memory across conversations. Neither is reliable.

The T1 tools exist and the REST client is proven. The output format was the
wrong target. The client and mapping logic are salvageable.

---

## Phase 2 — Determine

### Expected outcome

A standalone SQLite database (`screeps_world.db`) populated by running
`tools\capture.bat`, holding a faithful strategic record of the world: the
geography, features and ownership of rooms in a configurable radius; room
adjacency; the market order book; the latest partner reports; and operator
annotations that no capture overwrites.

An agent can open that database and answer questions grounded in evidence:

- Which rooms near my colony have no owner?
- Where are the sources in that room, and how many harvest tiles does each have?
- What rooms connect to this one, and how far is the objective?
- Can a squad reach that room and return inside a creep's lifespan?
- Is any partner currently under attack?
- What is energy selling for on this shard?
- What did I conclude about this room last time I looked?

Prior captures are preserved as history. The DataMapper dependency is removed
from the pipeline. `.mapper` remains installed as a code-context tool and is
untouched.

### Content kinds

Content splits three ways, and the split determines write behaviour. This is the
organizing principle of the schema.

| Kind | Write behaviour | Tables |
|---|---|---|
| **Observed** | Replaced by the next capture | `rooms` (ownership, RCL), `market_orders`, `teamnet` |
| **Structural** | Permanent once learned; never invalidated by a later capture | `room_exits`, `features`, terrain columns |
| **Authored** | Never written by a capture at all | `marks`, `mission_journal` |

Two consequences worth stating plainly:

**Static features belong here; mobile entities do not.** Creep positions
captured over REST are stale before they land, so entities are excluded. But
sources, minerals and controllers never move — they are permanent facts about a
room, and they are exactly the content the mission layer needs for "find nodes,
mark locations."

**A capture must never clobber authored content.** Marks and journal entries are
beliefs and history, not observations. The writer touches neither.

### Stop conditions

| # | Condition | Verification |
|---|---|---|
| S1 | `screeps_world.db` is created by `tools\capture.bat` | File exists, non-zero size |
| S2 | `rooms` holds the center room with correct fields | Query returns row with owner, rcl, terrain counts |
| S3 | `sectors` holds the sector enclosing the center room | Query returns sector record |
| S4 | `captures` records the run with timestamp and request count | Query returns metadata row |
| S5 | `market_orders` holds at least one order | Query returns at least one row |
| S6 | `teamnet` holds at least one partner report | Query returns at least one row (requires live Team Net) |
| S7 | No ally player names appear anywhere in the database | Query across all text columns returns nothing |
| S8 | Re-running appends a capture row; observed data is replaced | Two runs, two capture rows, latest room data current |
| S9 | `screeps_query.py --summary` prints a world summary | Command exits 0 with output |
| S10 | `features` holds every source in the center room with harvest-tile counts | Query returns one row per source, `open_tiles` > 0 |
| S11 | `room_exits` holds adjacency for the center room | Query returns one row per available exit direction |
| S12 | A mark survives a capture unchanged | Insert mark, run capture, mark still present and unmodified |

S6 is conditional on Team Net being active. If no partner report is available the
table stays empty, and that is recorded honestly rather than faked.

S12 is the stop condition that protects authored content. It is the one most
likely to regress silently during later work.

### Schema

```sql
CREATE TABLE captures (
    capture_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    captured_at   TEXT NOT NULL,
    shard         TEXT NOT NULL,
    center_room   TEXT NOT NULL,
    radius        INTEGER NOT NULL DEFAULT 0,
    request_count INTEGER NOT NULL DEFAULT 0,
    game_tick     INTEGER NOT NULL DEFAULT 0,
    notes         TEXT
);

CREATE TABLE sectors (
    sector_id  TEXT PRIMARY KEY,          -- e.g. "W2S2"
    shard      TEXT NOT NULL,
    ew         TEXT NOT NULL,
    ns         TEXT NOT NULL,
    sector_x   INTEGER NOT NULL,
    sector_y   INTEGER NOT NULL,
    capture_id INTEGER REFERENCES captures(capture_id)
);

-- OBSERVED + STRUCTURAL. Terrain columns are structural; ownership is observed.
CREATE TABLE rooms (
    room_name      TEXT PRIMARY KEY,      -- e.g. "W23S24"
    sector_id      TEXT NOT NULL REFERENCES sectors(sector_id),
    shard          TEXT NOT NULL,
    owner          TEXT NOT NULL DEFAULT '',
    rcl            INTEGER NOT NULL DEFAULT 0,
    level          INTEGER NOT NULL DEFAULT 0,
    terrain_walls  INTEGER NOT NULL DEFAULT 0,
    terrain_swamps INTEGER NOT NULL DEFAULT 0,
    terrain_plains INTEGER NOT NULL DEFAULT 0,
    status         TEXT NOT NULL DEFAULT 'normal',
    observed       TEXT NOT NULL DEFAULT 'unknown',  -- live | remembered | unknown
    last_seen_tick INTEGER NOT NULL DEFAULT 0,
    capture_id     INTEGER REFERENCES captures(capture_id),
    captured_at    TEXT NOT NULL
);

-- STRUCTURAL. Positions never change; a later capture refreshes last_seen only.
CREATE TABLE features (
    feature_id   TEXT PRIMARY KEY,        -- Screeps object id, else room:type:x:y
    room_name    TEXT NOT NULL REFERENCES rooms(room_name),
    feature_type TEXT NOT NULL,           -- source | mineral | controller | deposit | power_bank
    x            INTEGER NOT NULL,
    y            INTEGER NOT NULL,
    mineral_type TEXT NOT NULL DEFAULT '',
    open_tiles   INTEGER NOT NULL DEFAULT 0,  -- adjacent non-wall tiles
    first_seen   TEXT NOT NULL,
    last_seen    TEXT NOT NULL
);

-- STRUCTURAL. Room adjacency, for route planning.
CREATE TABLE room_exits (
    room_name     TEXT NOT NULL REFERENCES rooms(room_name),
    direction     INTEGER NOT NULL,       -- FIND_EXIT_TOP 1, RIGHT 3, BOTTOM 5, LEFT 7
    neighbor_room TEXT NOT NULL,
    PRIMARY KEY (room_name, direction)
);

-- OBSERVED.
CREATE TABLE market_orders (
    order_id      TEXT PRIMARY KEY,
    shard         TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    order_type    TEXT NOT NULL,          -- buy | sell
    price         REAL NOT NULL,
    amount        INTEGER NOT NULL,
    remaining     INTEGER NOT NULL,
    room_name     TEXT NOT NULL DEFAULT '',
    created_tick  INTEGER NOT NULL DEFAULT 0,
    capture_id    INTEGER REFERENCES captures(capture_id),
    captured_at   TEXT NOT NULL
);

-- OBSERVED. Partner identified by index only; usernames never stored.
CREATE TABLE teamnet (
    report_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_index INTEGER NOT NULL,
    shard         TEXT NOT NULL,
    rcl           INTEGER NOT NULL DEFAULT 0,
    energy_stored INTEGER NOT NULL DEFAULT 0,
    hostiles      INTEGER NOT NULL DEFAULT 0,
    under_attack  INTEGER NOT NULL DEFAULT 0,
    cpu_avg       REAL NOT NULL DEFAULT 0,
    report_age    INTEGER NOT NULL DEFAULT 0,
    rooms_held    TEXT NOT NULL DEFAULT '',  -- JSON array of room names
    capture_id    INTEGER REFERENCES captures(capture_id),
    captured_at   TEXT NOT NULL
);

-- AUTHORED. A capture never reads, writes or deletes this table.
CREATE TABLE marks (
    mark_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    room_name  TEXT NOT NULL,
    x          INTEGER,                   -- NULL for a room-level mark
    y          INTEGER,
    label      TEXT NOT NULL,             -- e.g. 'expansion-target', 'avoid', 'mined-out'
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    author     TEXT NOT NULL DEFAULT 'operator'
);

-- AUTHORED. Mission history, written by the control surface, not by captures.
CREATE TABLE mission_journal (
    entry_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    mission_id   TEXT NOT NULL,
    mission_type TEXT NOT NULL,
    objective    TEXT NOT NULL,
    state        TEXT NOT NULL,
    tick         INTEGER NOT NULL,
    detail       TEXT NOT NULL DEFAULT '',
    recorded_at  TEXT NOT NULL
);
```

### Write behaviour

- **Observed tables** — `rooms` ownership columns, `market_orders`, `teamnet`:
  upserted on each capture; stale rows for the captured scope are replaced.
- **Structural tables** — `features`, `room_exits`, and the terrain columns of
  `rooms`: inserted once, then only `last_seen` is refreshed. A room that drops
  out of capture scope keeps its structural data and moves to
  `observed = 'remembered'`.
- **Authored tables** — `marks`, `mission_journal`: the capture writer has no
  write path to these at all. Enforced by the writer's table allowlist, not by
  convention.
- **`captures`** grows forever. It is the history ledger.

`open_tiles` for a feature is the count of adjacent non-wall tiles — the room's
real harvest capacity at that source. `sys.epoch.js:119-134` already computes
exactly this for miner quotas; the logic ports directly.

### Constraints and out-of-scope

**In scope:**
- `tools/screeps_db.py` — schema DDL and kind-aware upsert logic
- `screeps_capture.py` repointed from JSON to SQLite
- `screeps_query.py` with the commands listed in T5
- DataMapper import removed from the capture pipeline
- T1 JSON/metadata sidecar output removed

**Out of scope:**
- `.mapper` source or any file beneath it — untouched
- Mobile entity capture (creeps, hostiles) — tactical, not strategic
- Terrain visualization or any map UI
- Historical diffing between captures
- Automated scheduling
- Structure-level inventory beyond features
- Room sign reading (hard rule: never overwrite room signs; reading deferred)

---

## Tranches

Ordering within the wider programme is defined in `PLAY_MODEL.md` section 9.
Tranche A (the task-layer primitive) is recommended ahead of T1-R.

### T1-R — SQLite writer + schema

Create `tools/screeps_db.py` with the full schema and kind-aware upserts.
Repoint `screeps_capture.py`. Remove DataMapper imports. Single-room capture
writes and validates on read. The writer's table allowlist excludes `marks` and
`mission_journal` from the outset.

**Stop conditions:** S1, S2, S3, S4, S12.

### T2 — Topology, features and exits

Add `--radius N`. Sweep rooms in radius around the center. Populate `features`
and `room_exits` from terrain and map-stats data already being fetched. Respect
rate limits: `map-stats` in groups of 20 per POST.

**Stop conditions:** S1–S4 with radius > 0, plus S10, S11. Capture completes
within rate budget.

### T3 — Market capture

`GET /api/game/market/orders-index` to discover active resource types, then
`/orders?resourceType=X` per resource. Upsert `market_orders`.

**Stop conditions:** S1–S5.

### T4 — Team Net capture

Read segment 91 per ally by index. Decrypt via a Python port of the
ChaCha20 + HMAC logic in `sys.teamnet.js`, or a Node subprocess calling the
existing module. Upsert `teamnet` with partner index only.

**Privacy constraint, non-negotiable:** partner index only. Actual usernames
never enter the database.

**Stop conditions:** S1–S7.

### T5 — Query tool + documentation

`tools/screeps_query.py`:
- `--summary` — world at a glance
- `--room ROOM` — full record including features and exits
- `--unowned --near ROOM --radius N` — candidate rooms
- `--route FROM TO` — path over `room_exits` with distance
- `--market RESOURCE` — current spread
- `--allies` — partner report summary
- `--marks` — authored annotations

Archive `tools/T1_PLAN.md`. Write `tools/WORLD_MODEL.md` as the single reference
for the finished model.

**Stop conditions:** S9, with all prior conditions still met.

---

## Authorization gate

Declared, not commissioned. No implementation begins without explicit approval.
