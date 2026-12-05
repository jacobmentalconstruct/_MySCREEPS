# Tranche A — An Observed, Individually Controlled Movement Task

**Kind:** Implementation
**Lifecycle:** Declared, pending authorization
**Relates to:** `tools/PLAY_MODEL.md` §3 (task semantics), `tools/AVATAR_AUDIT.md`
§5 (hazards H1–H3)

One body. One bounded objective. An observable consequence. An honest account of
what happened.

---

## Establish

The colony bot dispatches every creep to a role handler each tick
(`main.js:108-114`), moves via native Screeps pathfinding
(`lib.logistics.js:18-20`), spawns against epoch quotas (`sys.spawner.js`), and
prunes memory for dead creeps at the start of every tick (`sys.memory.js`).

It has no individually controlled task executor, and nothing anywhere
distinguishes "the engine accepted my intent" from "the world changed."

No strategic database is required to establish this primitive.

---

## Determine

### Expected outcome

One independently controlled creep accepts a bounded movement objective, executes
it through native movement, and reports its outcome from observed state —
establishing controller ownership, cross-tick execution, observable progress,
honest completion and failure, cancellation, and continued colony integrity.

### Task vocabulary

Exactly one task:

| Task | Meaning |
|---|---|
| `goto` | Establish presence at a declared position in the current room. |

`stop` is **not a task** — it is an operation that clears the active task. No
mining, building, combat, companionship or inter-room movement.

### Body

`[MOVE]` — 50 energy, 100 hits, 3 ticks to spawn, ~1500 tick lifespan.

A MOVE-only body generates no fatigue weight, so it never returns `ERR_TIRED`.
That makes displacement-stall unambiguous: not moving means obstructed. The
250-energy body from the original plan tests capabilities this tranche does not
need.

Spawned manually from the console. Not added to epoch quotas — a quota entry
would auto-replace the body on death, which presumes the character/body
separation this tranche explicitly defers.

> **Doctrine note.** Because acquisition is manual, honouring doctrine (do not
> spawn during recovery or siege, or when the energy is needed for essential
> spawning) is operator responsibility in this tranche. Automated admission
> arrives with the mission layer.

### State model

Three states and a reason, per `PLAY_MODEL.md` §3.2:

```
active -> complete | failed
```

`failed` reasons: `blocked`, `deadline`, `no-path`, `body-lost`, `capability`,
`cancelled`, `superseded`. A malformed order is rejected at admission and never
becomes a task, so it has no state; the caller gets a message. `superseded`
covers replacing an active task, so the replaced one still produces an outcome.

### Task record

A single object at `Memory.player` — **not** inside `creep.memory`.

`sys.memory.js` deletes `Memory.creeps[name]` for any creep that no longer
exists, and it runs first in the loop (`main.js:96`). A record living in creep
memory would be destroyed before the executor could observe the death, so the
task would vanish instead of failing. `Memory.player` is untouched by the pruner.

```
Memory.player = {
    creep:  <name>,
    task:   { type, x, y, issued, deadline, state, reason,
              posBefore, lastResult, lastMoveTick },
    last:   <terminal copy of the previous task>
}
```

One active task and one retained outcome. No task table, no journal, no
persistence module.

### Capability check

```js
const TASK_REQUIRES = { goto: [MOVE] };
const can = (creep, task) =>
    TASK_REQUIRES[task].every(p => creep.getActiveBodyparts(p) > 0);
```

Two lines now, and the shape the mission layer extends later rather than
retrofits. Rationale in `PLAY_MODEL.md` §3.5.

### Execution semantics

Per tick, in this order. The predicate is checked **before** the stall and
deadline tests so an arrival on the final tick counts as completion.

1. Assigned creep still exists? If not → `failed` / `body-lost`.
2. Observe current position; compare against `posBefore` to establish whether
   displacement occurred, and update `lastMoveTick` if it did.
3. Objective predicate satisfied? → `complete`.
4. Body still capable? If not → `failed` / `capability`.
5. Deadline passed? → `failed` / `deadline`.
6. No displacement since `lastMoveTick` for longer than `patience`? →
   `failed` / `blocked`.
7. Submit the next movement intent; record `posBefore` and the engine return
   code. `ERR_NO_PATH` → `failed` / `no-path`.

Native pathfinding remains responsible for navigation. The executor establishes
and reports task state. It does not retry silently.

`goto` means **exact coordinates** in this tranche, to remove any ambiguity about
what completion asserts. Range-based arrival is a later refinement.

Targets are restricted to the room interior, 1–48 rather than 0–49. The border
ring is exit tiles: standing on one transports the creep to the adjacent room,
after which a room-relative target would follow it there. `sys.epoch.js:126`
already treats the interior the same way. This keeps the tranche single-room by
construction rather than by assumption.

### Patience and deadline

Both are explicit bounded values, and neither is yet known to be right. Start
with a stated value, observe behaviour, refine from evidence. A window too short
calls ordinary traffic terminal; too long conceals a genuine stall.

### Console surface

Three globals, following the `main.js:52-93` idiom:

| Call | Effect |
|---|---|
| `pGoto(x, y)` | Assign a destination. |
| `pStop()` | Clear the active task. |
| `pStatus()` | Current identity, state, reason, progress, and the last outcome. |

No spawn helper — the operator types `spawnCreep` directly once.

### File changes

| File | Change |
|---|---|
| `role.player.js` | New. The bounded movement executor. |
| `main.js` | Explicit `player` dispatch (closes H1); three console globals. |
| `config.js` | `isColonyCreep(creep)` — one definition, two call sites. |
| `sys.epoch.js` | Filter `ctx.creeps` through it (closes H2). |
| `sys.spawner.js` | Filter the recovery count through it (closes H3). |

One new file, four small edits. The original audit's "two small edits" was
understated: H3 reaches `sys.spawner.js`, and the shared predicate needs a home.

### Untouched

Colony role implementations, `lib.logistics.js`, `sys.teamnet.js`,
`sys.tower.js`, `sys.intel.js`, `sys.roads.js`, audio, Python tooling, `.mapper`,
alliance configuration and encryption. Ordinary quota accounting is already
role-filtered and needs no change.

---

## Stop conditions

Ten conditions. Nine are verifiable in the live game with no test harness; the
tenth is verified by calling a pure function from the console.

| # | Condition | Verification |
|---|---|---|
| A1 | One `[MOVE]` creep exists, classified as non-colony | `pStatus()` reports identity and body; `isColonyCreep` returns false |
| A2 | The player executor exclusively drives it | Hauler logic never runs on it; observe dispatch and actual behaviour |
| A3 | A `goto` to a reachable tile displaces the creep and completes on arrival | Position changes across ticks; state becomes `complete` only at the destination |
| A4 | A `goto` naming the creep's current position completes without moving | State `complete`, no displacement — the predicate-not-change rule |
| A5 | An accepted move that produces no displacement never reports completion | See fixture below. After `patience`, state is `failed` / `blocked` |
| A6 | A legitimate detour is not misclassified as blocked | Destination whose path temporarily increases range to target still completes |
| A7 | Cancellation stops execution | `pStop()` mid-task; no further intents; position stable ≥ 3 ticks; task not resumed |
| A8 | Loss of the body produces a terminal failure | On death, state `failed` / `body-lost`; record survives; no orphaned active task |
| A9 | Both colony-recovery paths remain intact | Call the workforce predicate from the console against the live colony; confirm it excludes the player and that both `sys.epoch` and `sys.spawner` consume it |
| A10 | Colony automation is unaffected | `intel()` shows unchanged role counts; spawning, hauling and upgrading proceed normally |

**A5 is the condition that matters.** It is the one that proves the honesty
principle rather than assuming it. A destination inside a wall is a useful
separate check, but it yields `ERR_NO_PATH` — a rejected intent, not an accepted
one that failed to take effect.

### Fixtures, without a harness

There is no test runner, no `package.json`, and Screeps constants arrive as
server-injected globals — so any mocked fixture would need a constants shim
before it could load a module. That is its own tranche of work, and it is not
built here.

Three conditions that looked like they needed fixtures do not:

**A5 — use the drop-miner.** `role.miner.js:37` stops calling `moveTo` once the
miner sits on its container, so that tile holds a reliably stationary friendly
creep. Target it and the move is accepted while displacement fails. One
implementation note: `moveTo` treats creeps as obstacles by default, so reaching
the accepted-but-ineffective state requires pathing that ignores creeps —
otherwise the result is `ERR_NO_PATH`, which is the other test.

**A8 — wait.** A `[MOVE]` body dies of old age at ~1500 ticks, roughly 25
minutes. Observe the real death rather than simulating one. No colony asset is
sacrificed.

**A9 — factor and call.** Put the workforce count in one pure exported helper and
call it from the game console. That reads the actual number from the live colony
instead of trusting a mock.

### Deliberately deferred, not passed

**`ERR_TIRED` handling is unverified.** A MOVE-only body cannot generate fatigue,
so the only way to exercise it here would be to mock the engine — which tests the
mock's fidelity, not the game's behaviour. For a design whose load-bearing
principle is that observation beats assumption, simulating the engine to verify
engine-interaction code cuts against its own epistemics.

Deferred to the first mission carrying a loaded body, where `ERR_TIRED` must be
excluded from stall accounting. Recorded as deferred, not as passing.

Any condition not exercised is reported unverified. This is the same rule applied
to the tranche itself.

---

## Out of scope

The strategic database. Any mission executor, SURVEY included. Companions. Squad
formation or traffic management. Character persistence across body death.
Automatic body replacement. Augmentations. Body recipes. Action combinations.
External control or REST order submission. Local models. A custom pathfinder. An
event bus. A test harness. Inter-room movement. Any migration of working colony
roles onto the task layer.

This adds one controller. It does not restructure the colony.

---

## Conclude

The tranche is complete when an independently controlled entity can receive a
bounded movement objective, act in the existing world, and honestly report the
observed outcome — without compromising colony automation.

The larger architecture becomes credible only once that primitive holds.

---

## Authorization gate

Declared, not commissioned. No implementation begins without explicit approval.
