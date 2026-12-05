# AVATAR — Builder Audit and Experiment A Plan

**Kind:** Audit + Implementation plan
**Lifecycle:** Active, pending authorization
**Responds to:** Project AVATAR blueprint, section 8 (Immediate builder directive)
**Amends:** `tools/WORLD_MODEL_PLAN.md` (scope revision, see Part 3)
**Superseded in part by:** `tools/PLAY_MODEL.md` — the layer architecture, mission
vocabulary and control surface. Where the two differ on ordering or on the first
mission, `PLAY_MODEL.md` governs.

---

## Part 1 — Audit (directive items 1–4)

### 1.1 The central finding: there are two world models, not one

The AVATAR blueprint treats "the world model" as one artifact. The audit says it
cannot be. Section 3.3's questions and section 3.5's guidance point at two
different systems with incompatible properties:

| | Tactical model | Strategic model |
|---|---|---|
| Question it answers | Where am I? What is next to me? Can I step there? | Who owns that room? What is energy selling for? Is an ally under attack? |
| Source | Live `Game` objects, inside the tick | Screeps REST API, outside the game |
| Staleness | Zero | Minutes to hours |
| Lives in | JavaScript, in-game, `Memory` for carry-over | SQLite, on disk |
| Consumer | Entity controllers | A human or agent reasoning between sessions |

`tools/WORLD_MODEL_PLAN.md` describes the strategic model exclusively. It is a
REST-fed SQLite database refreshed by running `capture.bat`. Every question in
AVATAR section 3.3 except "what rooms connect to this room?" and "when was this
last observed?" is a tactical question that must be answered from live `Game`
state inside the tick.

This is not a defect in either document. It means **Experiment A is not blocked
on the world model, and should not wait for it.** Attempting to serve embodied
control from the SQLite model would feed a creep positional data that is minutes
stale — worse than useless.

Section 3.5 already states the correct principle ("use the live game state when
possible"). The audit's recommendation is to promote that from a caveat to the
governing rule: **the tactical model is a thin query layer over `Game`, holding
only what must survive loss of visibility.**

### 1.2 AVATAR requirements already satisfied by existing code

Four requirements the blueprint asks for are already true. No work needed.

**Shared relationship information (3.4).** `config.js:15` exposes
`Memory.allies` through a single getter. It is consumed by `sys.tower.js:13`,
`sys.intel.js:24`, `sys.epoch.js:153`, and `main.js:22`. The blueprint's demand
that "all systems should consume the same established relationship information"
is satisfied today.

**Threat behavior represented separately from ownership (3.4).** Both
`sys.epoch.js:8` (`DANGER_PARTS`) and `sys.tower.js:21-28` classify danger by
*body composition*, independent of who owns the creep. Ownership and threat are
already orthogonal.

**No competing spatial engine (3.1).** `lib.logistics.js:18-20` is a bare
passthrough to `creep.moveTo`. There is no custom pathfinder, no cached cost
matrix, no traffic manager. The blueprint's instruction to reuse Screeps
pathfinding rather than build a rival is satisfied by default — there is nothing
to displace.

**Player body gets tower healing for free.** `sys.tower.js:70-72` heals any
creep matching `c.my || allies.includes(...)`. A player creep is `my`, so it is
already covered by defensive healing with no changes.

### 1.3 Genuine gaps

**G1 — No observation persistence or uncertainty tri-state.** `sys.intel.js:88`
overwrites `Memory.intel` wholesale each tick; `sys.intel.js:90-96` keeps a
50-entry rolling log sampled every 10 ticks. Nothing records *per-entity* or
*per-room* last-seen information. There is no representation of
observed / previously-observed / unknown. AVATAR 3.4 requires this and it does
not exist in any form.

**G2 — No room exits or adjacency in the strategic schema.** AVATAR 3.1 asks for
"room exits and neighboring room relationships." The schema in
`WORLD_MODEL_PLAN.md` has no exits table and no neighbor columns. Real gap,
cheap to close.

**G3 — No traffic or mutual-exclusion layer.** Creeps in this bot block each
other, and roles work around it case by case — `role.miner.js:37-43` manually
checks `container.pos.lookFor(LOOK_CREEPS)` before moving. There is no shared
mechanism for "do not stand where another friendly creep needs to be." This is
the single largest hidden cost in Experiment B (see 1.5).

**G4 — No entity representation anywhere.** AVATAR 3.2 asks for one. The audit
recommends **not** adding entities to the SQLite schema: creep positions
captured over REST are stale before they land. Entities belong in the tactical
model, read live from `Game` and persisted only where visibility is lost.

### 1.4 Reusable machinery, and the hazards in it

**Reusable as-is:**

- `lib.logistics.moveTo` — thin enough to use directly or bypass without conflict.
- `config.allies` — the relationship source of truth.
- `sys.audio.queue` — feedback channel for instruction outcomes, already wired.
- `sys.tower` healing — covers the player body with no change.
- Console global pattern — `main.js:52-93` establishes the idiom for exposing
  operator commands (`sfx`, `vol`, `boost`, `intel`, `epochStatus`).

**Hazard H1 — the dispatch fallback will hijack the player creep.**

`main.js:112`:

```js
const handler = roles[creep.memory.role] || roleHauler;
```

A creep with `memory.role === 'player'` matches no key in `roles` and is
therefore driven by hauler logic every tick. The blueprint's control-ownership
requirement ("exactly one controller should own its instruction stream") is
violated by default. This is the one genuinely blocking integration point, and
it is a three-line fix.

**Hazard H2 — a surviving player creep suppresses wipe recovery.**

`sys.epoch.js:146-147` counts *all* creeps into `ctx.creeps`.
`sys.epoch.js:198` gates the recovery override on `ctx.creeps === 0`:

```js
if (ctx.creeps === 0) { active = RECOVERY_OVERRIDE ... }
```

If the colony is wiped but the player body survives, `ctx.creeps === 1`, so
`RECOVERY_OVERRIDE` never engages. The colony falls through to base policy —
`minReserve` 50–300 instead of 20, and possibly `allowDirectHarvest: false`
instead of `true`. A single player creep could measurably slow recovery from a
total wipe. The same count gates `ctx.creeps > 0` at `sys.epoch.js:238` and
`:252`.

**This must be guarded in Experiment A, not deferred.** It is a latent
availability bug, not a cosmetic one.

**Non-hazard — quota accounting is already safe.** `sys.spawner.js:39` filters
by `c.memory.role === spec.name`. A `player` role matches no spec, so it neither
inflates nor deflates any quota. Colony spawning is unaffected by the player
body's existence.

### 1.5 Two corrections to the blueprint's cost estimates

**Experiment B's following behavior is not a configuration value.** "Follow the
player while maintaining a configurable distance" and "avoid obstructing the
player's movement" are a mutual-exclusion problem (G3). Two creeps attempting to
hold station near each other in a corridor will deadlock — each is the obstacle
the other is pathing around. This needs an explicit yield rule, not a distance
constant. Budget for it accordingly.

**The proposed sentry body is not a defender.** `TOUGH, ATTACK, MOVE, MOVE` at
190 energy delivers 30 damage per tick, and one unboosted `TOUGH` adds 10 hits.
For Experiment B's stated purpose — prove an entity acts contextually — this is
fine, and defensive behavior is explicitly deferred. It should not be mistaken
for a combat-capable unit.

---

## Part 2 — Experiment A (directive items 5–6)

### Establish

Colony automation runs and survives. Every creep is driven by a role module
selected in `main.js:108-114`. No creep is individually addressable; there is no
instruction channel, and no mechanism anywhere in the codebase distinguishes
"the engine accepted my intent" from "the world changed."

### Expected outcome

One creep exists that colony logic does not touch. An operator issues an
instruction to it from the console. On the following tick the system reports
whether the world actually changed, distinguishing acceptance from effect.

### Stop conditions

| # | Condition | Verification |
|---|---|---|
| A1 | A player body exists and is identified | `pWho()` returns its name, position, body |
| A2 | Colony roles continue functioning | `intel()` shows unchanged role counts; no role errors in console |
| A3 | Player creep is never driven by a colony role | Dispatch skips it; hauler logic never runs on it |
| A4 | A directional instruction produces observed movement | `pMove(TOP)`; next tick reports position changed by expected delta |
| A5 | Movement can be stopped | `pStop()`; position stable across 3+ ticks |
| A6 | Coordinate movement works | `pGoto(x, y)`; position converges toward target |
| A7 | Blocked movement is reported as blocked, not completed | Instruct movement into a wall; result is `blocked`, not `completed` |
| A8 | A surviving player body does not suppress wipe recovery | `ctx.creeps` excludes player roles; verified by reading epoch policy with only a player alive |

A7 is the acceptance criterion that matters most. It is the one that proves the
observation loop is real rather than assumed.

### Steps

**Step 1 — Dispatch isolation and the recovery guard.**
Add a `PLAYER_ROLES` set. In `main.js`, route those roles to the player
controller instead of the `roleHauler` fallback. In `sys.epoch.js:buildContext`,
exclude player roles from `ctx.creeps` so H2 cannot occur.
*Satisfies A2, A3, A8.*

**Step 2 — The player controller.**
New `role.player.js`. Reads `creep.memory.cmd`, validates it against the body's
actual capabilities, submits the action, and records `posBefore` plus the engine
return code. On the following tick it compares actual position to `posBefore`
and resolves the instruction to `completed`, `blocked`, or `failed`.

Instruction lifecycle, concretely:

```
tick N    console writes  memory.cmd = { type, args, issued: Game.time, state: 'received' }
tick N    controller      validates -> state 'submitted', stores posBefore, calls creep.move()
tick N+1  controller      compares pos to posBefore -> 'completed' | 'blocked' | 'failed'
```

A return of `OK` from `creep.move()` advances the instruction to `submitted`
only. It never advances it to `completed`. Fatigue, a blocking creep, and swamp
cost all produce `OK` followed by no movement.
*Satisfies A4, A5, A7.*

**Step 3 — Console interface.**
Globals following the `main.js:52-93` idiom: `pWho()`, `pMove(dir)`, `pStop()`,
`pGoto(x, y)`, and `pSay(msg)`. Register `player` in the `roles` map so dispatch
resolves it explicitly rather than by fallback.
*Satisfies A1, A6.*

**Step 4 — Body acquisition.**
Spawn `[MOVE, MOVE, WORK, CARRY]` (250 energy) manually from the console rather
than adding it to epoch quotas. Rationale: a quota entry would auto-replace the
body on death, which contradicts the character/body separation the blueprint
defers to a later stage, and would compete in the spawner's priority loop.
Manual spawning keeps the body explicitly operator-owned.

Spawn when `energyCapacityAvailable >= 550` (epoch E2 or later) so the draw is
not material. At E1 with a 300 cap, 250 energy is a meaningful diversion.

### Constraints

**In scope:** `role.player.js`; dispatch edit in `main.js`; `ctx.creeps` guard in
`sys.epoch.js`; console globals; one manually spawned body.

**Out of scope:** the companion (Experiment B); characters surviving body death;
body recipes; augmentations; combos; controller substitution; any local model;
any external control server; any new persistence layer; any change to
`lib.logistics`, `sys.tower`, `sys.spawner`, or role modules.

Total expected footprint: one new file, two small edits to existing files.

---

## Part 3 — Revised world model scope

`WORLD_MODEL_PLAN.md` remains valid as the **strategic** model. Four changes,
all now applied to that document:

**R1 — Reframed explicitly as strategic.** Its purpose is between-session
reasoning about geography, ownership, market, and ally posture. It is not, and
should not become, the source of tactical awareness for an entity controller.

**R2 — G2 closed. Room adjacency added.** New `room_exits` table in tranche T2,
where the data is already being fetched. Route planning depends on it: without
adjacency and travel cost, no mission can determine whether a squad can reach an
objective and return inside a creep's lifespan.

**R3 — G4 resolved by splitting it.** Mobile entities stay out of the strategic
schema; REST-captured positions are stale on arrival. But static features never
move, so a `features` table now holds sources, minerals and controllers with
positions and harvest-tile counts. **Structural data belongs in the strategic
model; mobile data does not.** `rooms` also gains an `observed` tri-state
(`live` / `remembered` / `unknown`) and `last_seen_tick`, encoding AVATAR 3.4
where it belongs.

**R4 — Authored content separated from observed.** New `marks` and
`mission_journal` tables that the capture writer has no write path to, enforced
by a table allowlist rather than convention. Operator beliefs and mission
history are not observations and must survive every capture. Stop condition S12
exists to catch regressions here, which are the kind that fail silently.

The tactical half of G1 — per-entity last-seen surviving loss of room
visibility — is deferred until a controller genuinely needs it. Tranche A does
not; it operates entirely within a visible owned room.

### Tranche order

Superseded by `PLAY_MODEL.md` section 9, which is authoritative. In summary:
tranche **A** (task-layer primitive) first, as it is unblocked and everything
above inherits its honesty or fails to; then **T1-R** and **T2** to establish
structural content; then **M1 (SURVEY)** as the first mission; then the control
surface.

**One reversal worth recording.** Part 2 of this document and the AVATAR
blueprint both proposed an expedition-style objective as the first group
activity. `PLAY_MODEL.md` supersedes that with **SURVEY**, because a survey's
entire product is world-model content — it proves the mission layer and the
world model against each other in a single tranche, commits a 50-energy body, and
risks nothing the colony depends on.

Experiment B (the companion) is folded into the mission layer rather than kept
as a separate experiment. Its hard part was never companionship; it was G3, the
missing traffic rule, which any multi-creep mission must solve.

---

## Authorization gate

Declared, not commissioned. Experiment A is the recommended first tranche.
No implementation begins without explicit approval.
