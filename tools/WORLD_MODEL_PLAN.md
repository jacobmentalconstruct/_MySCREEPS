# Screeps Strategic World Model — Full Plan

**Kind:** Implementation
**Lifecycle:** Active, pending authorization
**Relates to:** `tools/PLAY_MODEL.md` (layer architecture, authoritative on
tranche order), `tools/AVATAR_AUDIT.md` (source audit)

This plan covers the **strategic** model only: a persistent, queryable record of
the world held outside the game. The **tactical** model — what an entity knows
inside a tick — is a thin query layer over live `Game` state, specified in
`PLAY_MODEL.md`. The two are never merged; see `AVATAR_AUDIT.md` §1.1.

---

## Phase 1 — Establish

### Observe

**In the bot:** `sys.intel.js` writes a per-tick snapshot to `Memory.intel` with
a rolling 50-entry log. `sys.teamnet.js` exchanges encrypted partner reports over
memory segment 91. `sys.epoch.js` holds progression policy and quotas.
`sys.roads.js` does colony-local terrain improvement. `config.js` is the single
source of truth for ally relationships.

**In `tools/`:** `screeps_api.py` is a rate-limited REST client (X-Token from
env, 500 ms pace, retry on 429). `screeps_entities.py` holds pure mapping
functions. `screeps_capture.py` is the CLI. `capture.bat` is the entry point.

**The former output format:** `neutral-snapshot-v1` targeting DataMapper
(companies → assets → fields), designed for IT asset management APIs. Sectors as
"companies" and rooms as "assets" was a forced fit. DataMapper is the wrong
container for a game world.

**What does not exist:** any purpose-built schema; any persistent record outside
`Memory`; any record of static features; any room adjacency or travel cost; any
operator annotation; any model of neutral or enemy territory; any way to ask
"what does the world look like?" from outside the game.

### Declare current state

The bot runs and survives. Its state is live but ephemeral — it exists only
inside the game process. There is no external model of the game, so an agent
operating on this codebase must either read the game console or hold state in its
own memory across conversations. Neither is reliable.

The REST client is proven. The output format was the wrong target. The client and
the pure mapping helpers are salvageable; the record-building function that
emitted DataMapper shapes is not, and is rewritten in T1-R.

**Status note (added after an audit flagged this doc as misleading):** T1-R
is not implemented — `tools/screeps_db.py` and `screeps_world.db` do not
exist yet. `tools/screeps_capture.py` and `tools/capture.bat`, DataMapper
compile-validation included, are still the operator's actively-used capture
path in the interim, not a dead branch left running by accident. Read this
section as "the target output format, not yet built" rather than "the
current path is already obsolete."

---

## Phase 2 — Determine

### Scope declaration

**Single shard.** Room names are unique within a shard, not across shards, and
this model keys rooms by name alone. Multi-shard support would require
shard-qualified keys throughout. That change is cheap now and expensive later,
but it is deliberately deferred because there is no multi-shard requirement and
no data to migrate. Recorded as a known limitation rather than designed around.

**Current state, not history.** The `captures` table is a run ledger: it records
that a capture happened, when, and how many requests it cost. It does not make
past world states reconstructable — observed rows are replaced, not versioned.
An initial implementation may be honest about this; it may not imply otherwise.

### Expected outcome

A standalone SQLite database (`screeps_world.db`) populated by `tools\capture.bat`
holding: the geography, features and ownership of rooms in a configurable radius;
room adjacency; the market order book; the latest partner reports; and operator
annotations no capture overwrites.

Questions it answers from evidence:

- Which rooms near my colony have no owner?
- Where are the sources in that room, and how many harvest tiles does each have?
- What rooms connect to this one, and how far is the objective?
- Can a squad reach that room and return inside a creep's lifespan?
- Is any partner currently under attack?
- What is energy selling for?
- What did I conclude about this room last time I looked?

The DataMapper dependency is removed. `.mapper` remains installed as a
code-context tool and is untouched.

### Content kinds

Write behaviour follows from the nature of the content, not from which machinery
produced it. The fourth kind, **rules**, lives in source and never reaches this
database — see `PLAY_MODEL.md` §8.

| Kind | Write behaviour | Tables |
|---|---|---|
| **Observed** | Replaced by the next capture | `rooms` ownership columns, `market_orders`, `teamnet` |
| **Structural** | Inserted once; only `last_seen` refreshed | `room_exits`, `features`, `rooms` terrain columns |
| **Authored** | Never written by a capture at all | `marks`, `mission_journal` |

Two consequences:

**Static features belong here; mobile entities do not.** REST-captured creep
positions are stale on arrival. Sources, minerals and controllers never move.

**Deposits and power banks are excluded.** Both decay and disappear, so they
cannot inherit structural permanence — and giving them a transient table would be
machinery for data nothing currently captures.

### Stop conditions

| # | Condition | Verification |
|---|---|---|
| S1 | `screeps_world.db` is created by `tools\capture.bat` | File exists, non-zero size |
| S2 | `rooms` holds the center room with correct fields | Query returns row with owner, rcl, terrain counts |
| S3 | `captures` records the run with timestamp and request count | Query returns metadata row |
| S4 | `market_orders` holds at least one order | Query returns at least one row |
| S5 | `teamnet` holds at least one partner report | Query returns at least one row |
| S6 | No ally player names appear anywhere in the database | Query across all text columns returns nothing |
| S7 | Re-running appends a capture row; observed data is replaced | Two runs, two capture rows, latest room data current |
| S8 | `features` holds every source in the center room with harvest-tile counts | One row per source, `open_tiles` > 0 |
| S9 | `room_exits` holds adjacency for the center room | One row per available exit direction |
| S10 | A mark survives a capture unchanged | Insert mark, run capture, mark present and unmodified |
| S11 | `screeps_query.py --summary` prints a world summary | Command exits 0 with output |

S5 is conditional on Team Net being active. If no partner report is available the
table stays empty, and that is recorded honestly rather than faked.

S10 protects authored content and is the condition most likely to regress
silently during later work.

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

-- OBSERVED (ownership) + STRUCTURAL (terrain). sector_id is derived from
-- room_name arithmetically; stored denormalized so GROUP BY sector works in SQL.
CREATE TABLE rooms (
    room_name      TEXT PRIMARY KEY,      -- e.g. "W23S24"; single-shard scope
    sector_id      TEXT NOT NULL,         -- e.g. "W2S2"
    shard          TEXT NOT NULL,
    owner          TEXT NOT NULL DEFAULT '',
    rcl            INTEGER NOT NULL DEFAULT 0,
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
    feature_type TEXT NOT NULL,           -- source | mineral | controller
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
    direction     INTEGER NOT NULL,       -- TOP 1, RIGHT 3, BOTTOM 5, LEFT 7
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

-- AUTHORED. The capture writer has no write path to this table.
CREATE TABLE marks (
    mark_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    room_name  TEXT NOT NULL,
    x          INTEGER,                   -- NULL for a room-level mark
    y          INTEGER,
    label      TEXT NOT NULL,             -- 'expansion-target', 'avoid', 'mined-out'
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    author     TEXT NOT NULL DEFAULT 'operator'
);

-- AUTHORED. Written by the control surface, not by captures.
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

**No `sectors` table.** A sector id is a pure arithmetic function of a room name,
already implemented in `screeps_entities.py`. Giving derived values their own
table and foreign key was a leftover from the DataMapper shape, where sectors had
to be "companies". The column on `rooms` is kept so `GROUP BY sector_id` works
without a Python-side helper in SQL; the table buys nothing.

**Enforcement:** the writer carries an explicit table allowlist. `marks` and
`mission_journal` are absent from it, so a capture cannot touch authored content
by accident. This is a code property, not a convention.

`open_tiles` is the count of adjacent non-wall tiles — the room's real harvest
capacity at that source. `sys.epoch.js:119-134` already computes exactly this for
miner quotas; the logic ports directly.

### Constraints and out-of-scope

**In scope:** `tools/screeps_db.py` with schema DDL and kind-aware upserts;
`screeps_capture.py` repointed from JSON to SQLite; `screeps_query.py`; the
DataMapper import removed; the JSON/metadata sidecar output removed; the
DataMapper-shaped record builder in `screeps_entities.py` replaced.

**Out of scope:** `.mapper` and anything beneath it; mobile entity capture;
terrain visualization or any map UI; historical diffing; automated scheduling;
structure inventory beyond features; deposits and power banks; multi-shard keys;
room sign reading (hard rule: never overwrite room signs; reading deferred).

---

## Tranches

Ordering within the wider programme is set by `PLAY_MODEL.md` §9, which places
tranche A ahead of T1-R.

**T1-R — SQLite writer + schema.** Create `tools/screeps_db.py` with the full
schema and kind-aware upserts, including the table allowlist. Repoint
`screeps_capture.py`. Replace the DataMapper record builder. Single-room capture
writes and validates on read. *Stop conditions: S1, S2, S3, S10.*

**T2 — Topology, features and exits.** Add `--radius N`. Populate `features` and
`room_exits` from terrain and map-stats data already being fetched. `map-stats`
in groups of 20 per POST. *Stop conditions: S1–S3 with radius > 0, plus S8, S9.*

**T3 — Market capture.** Discover active resource types via the orders index,
then fetch orders per resource. *Stop conditions: S4.*

**T4 — Team Net capture.** Read segment 91 per ally by index. Decrypt via a
Python port of the ChaCha20 + HMAC logic in `sys.teamnet.js`, or a Node
subprocess calling the existing module. **Partner index only; usernames never
enter the database.** *Stop conditions: S5, S6.*

**T5 — Query tool + documentation.** `screeps_query.py` with `--summary`,
`--room`, `--unowned --near R --radius N`, `--route FROM TO`, `--market R`,
`--allies`, `--marks`. Archive `tools/T1_PLAN.md`. Write `tools/WORLD_MODEL.md`
as the reference for the finished model. *Stop conditions: S11, all prior
conditions still met.*

### Parked for later

Verify the acquisition mechanism for exact feature coordinates — `map-stats` may
not supply them, in which case T2 needs a per-room source enumeration path.
Determine behaviour under loss of visibility. Confirm endpoint-specific request
budgets against observed limits rather than documentation.

---

## Authorization gate

Declared, not commissioned. No implementation begins without explicit approval.
