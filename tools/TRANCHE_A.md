# Tranche A — An Observed, Individually Controlled Movement Task

**Kind:** Implementation
**Lifecycle:** Authorized and implemented. See "Verification status" below —
implementation completion, deterministic verification and live acceptance are
three different claims, and this document is where they are kept distinct.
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

## Verification status

Authorized and implemented: the executor and hazard fixes, then the
deterministic suite and live observer, in that order — see branch history
for commit identifiers.

This section is the single place that distinguishes three different claims.
Do not read "implemented" or "tests pass" as "accepted" — they are not the
same claim, and conflating them is exactly the failure this tranche exists to
prevent at the engine level.

### Deterministically verified

Run from the repository root:

```
PowerShell:  $env:NODE_PATH = "."; node test/acceptance.js
bash:        NODE_PATH=. node test/acceptance.js
```

44 assertions, exit 0 iff all pass; a failing assertion produces exit 1.
Covers: workforce classification; **A9** — H2 and H3 consumer paths, each
with a negative control; **A2** — dispatch isolation, driving the real
`main.loop()` with a property-recording creep, with a positive control;
invalid task parameters; **A4** — already-satisfied objective; **A7** —
cancellation; **A8** (fixture variant only) — body loss while a task is
active.

The observer's own lifecycle is exercised separately against the real
`role.player` executor: an active task sampled every tick with a stable task
identity; a stalled task producing exactly one terminal `blocked` sample;
`pStop()` alone — with no intervening `run()` — producing a cancellation
sample, which is the exact regression this section exists to pin down (see
the closure-pass history for this file); post-cancellation quiescence
samples that submit nothing; the trace closing itself once the
post-terminal window elapses and refusing further samples after; body loss
during an active task; capacity truncation with an accurate discarded
count; an oversized capacity request clamped to the ceiling; and both the
never-started and stopped-mid-session disabled paths.

Two safeguards guard the suite's own fixtures: the per-room-name epoch cache
(a case that doesn't advance `Game.time` silently inherits the prior case's
answer) and fixture realism (an empty `FIND_SOURCES` changes a real spawner
decision, not just a number).

This establishes that the production *decision* code is correct. It does not
and cannot establish that `creep.moveTo()` produces real displacement in the
live engine — no amount of mocking reaches that claim.

### Requires live observation

Use `pTraceStart()` / `pTrace()` / `pTraceStop()` in the game console
alongside `pGoto`/`pStop`/`pStatus`. Each sample separates the tick an engine
result was *submitted* from the tick a position is *observed* — an `OK`
recorded at tick N is never evidence that movement happened at tick N.

| Condition | Procedure |
|---|---|
| A3 — displacement, arrival | `pTraceStart(); pGoto(x,y)`; wait; `pTrace()` |
| A5 — accepted but ineffective | `pTraceStart(); pGoto(minerX, minerY, true)`; wait past patience; `pTrace()` — expect `engineResult: "OK"` repeating while `lastMoveTick` stays fixed, ending `failed/blocked` |
| A6 — legitimate detour | `pTraceStart(); pGoto(x,y)` across a wall segment; `pTrace()` — expect `range` to rise before `complete/arrived` |
| A1, A10 — acquisition, colony continuity | `pStatus()`, `intel()` before/after |
| A8 — body loss, live variant | Natural expiry (~1500 ticks); `pStatus()` / `pTrace()` after. The deterministic fixture above covers the mechanism but not a real death. |

Reaching tranche A's conclusion requires A5 specifically. The deterministic
suite and the observer are fully implemented, as they now are, before that
live condition has actually been exercised — implementation completion is not
live acceptance.

### Deferred, not failing

`ERR_TIRED` handling is unverified by design: a MOVE-only body cannot
generate fatigue, so no live case can reach it and no fixture would test
anything but a mock's fidelity. Revisit when a body carrying WORK, loaded
CARRY, or other fatigue-generating parts gives a concrete reason to.

### Measured costs

Node proxy benchmark (not Screeps CPU — Screeps meters isolate execution
time, which this cannot reproduce outside the engine):

| | Node proxy, ns/call |
|---|---|
| `run()`, tracing active | ~1400–1500 |
| `run()`, tracing disabled | ~580–610 |
| Delta attributable to the observer | ~800–950 |

Serialized trace: ~410 bytes/sample observed; ~80 KiB extrapolated at the
200-sample default capacity, against the account's ~2 MB Memory budget.

For the authoritative figure, measure ordinary dispatch rather than invoking
the player controller again outside it — an extra call submits a second,
unintended movement intent on top of whatever `main.loop()` already did that
tick, which both corrupts the measurement and the task state. Instead, read
`Game.cpu.getUsed()` once per tick, from the console, at the point console
commands execute — after that tick's `main.loop()` has already run:

```js
// Tick N, tracing off:
pTraceStop();
console.log('cpu this tick:', Game.cpu.getUsed());

// Tick N+1, tracing on:
pTraceStart();
console.log('cpu this tick:', Game.cpu.getUsed());
```

This is a total-tick figure, not an isolated player cost, so every other
system's variance (spawning, towers, hauling) is mixed into both readings.
At the sub-microsecond scale the Node proxy suggests for the observer, that
variance will likely dominate the signal — average over many ticks each way,
and treat a clean delta as unlikely rather than expected. Not yet run against
the live account. The Node figures bound the order of magnitude; they are not
a substitute for this.

## Authorization gate

Authorized and implemented. Live acceptance (A3, A5, A6, A8 live variant,
A10) remains the operator's to run — see "Verification status" above.
