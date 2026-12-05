# Play Model — Layers, Missions, and the Control Surface

**Kind:** Architecture reference
**Lifecycle:** Active
**Relates to:** `tools/TRANCHE_A.md` (first commission), `tools/WORLD_MODEL_PLAN.md`
(strategic model), `tools/AVATAR_AUDIT.md` (source audit)

This document answers one question: at what altitude does a player act on this
world, and what does that demand of everything underneath.

---

## 1. Why not directional control

Shard 1 advances roughly one tick per second and never pauses. An operator
typing a direction has already lost ten ticks by the time the next one lands.
Directional control is not merely tedious — the control loop is faster than a
human can close it.

The same constraint falls out of the REST API independently: Memory endpoints
are generous enough to poll every few seconds, nowhere near tick rate. And it
falls out of the AVATAR blueprint's own section 7, which refuses unrestricted
JavaScript and direct account access.

Three independent constraints, one conclusion: **play happens at mission
altitude**, where decisions are minutes apart.

This does not make individual control illegitimate. An operator naming a
destination for one entity is playing at *task* altitude, which is a real and
supported mode. What is excluded is re-specifying physical actions tick by tick.

---

## 2. The layer stack

| Layer | Scope | Vocabulary | Driven by |
|---|---|---|---|
| 0 — Action | 1 tick, 1 creep | `move`, `harvest`, `transfer`, `build` | Task layer only |
| 1 — Task | many ticks, 1 creep, terminates | `goto`, `mine`, `fill`, `scout`, `build` | Operator or mission layer |
| 2 — Mission | many ticks, many creeps, has lifecycle | `survey`, `expedition`, `claim`, `improve`, `connect`, `trade`, `raid` | Operator or advisor |
| 3 — Doctrine | indefinite, colony-wide | standing quotas and policy | `sys.epoch` (exists) |

**Governing rule: each layer is expressed only in terms of the layer directly
below it.** A mission never calls `creep.move()`. A task never reasons about
squad composition. Violations of this rule are how the stack rots into one
undifferentiated blob of tick logic.

**Second rule: doctrine outranks missions.** If the colony is in wipe recovery
or under siege, missions suspend. Colony survival is never traded for a mission
objective, and this is enforced at mission admission rather than left to
operator discretion.

> **Caveat on reading doctrine.** `room.memory.epoch` is not a complete
> representation of threat state. The branch chain at `sys.epoch.js:205-219`
> places economic recovery ahead of siege alert, so a room with zero haulers and
> armed hostiles present reports the economic epoch and never reports siege.
> Mission admission must consume explicit conditions — hostiles present, workforce
> intact, energy floor — not an epoch identifier. Noted here; not fixed until the
> mission layer exists.

---

## 3. Layer 1 — Task

The task layer carries the entire honesty burden of the system. Everything above
it inherits whatever truthfulness it establishes, and nothing above it can
recover truthfulness it fails to establish.

### 3.1 The distinction that matters

Four concepts, routinely conflated, kept separate here:

| Concept | Meaning |
|---|---|
| **Submission** | An operation was requested. |
| **Acceptance** | The engine returned a success code. |
| **Progress** | Observation establishes relevant change. |
| **Completion** | Observation establishes the requested condition holds. |

Acceptance does not establish progress. Progress does not establish completion.

`creep.move()` returns `OK` and the engine *then* resolves movement at tick end,
where fatigue, swamp cost, or another creep occupying the tile silently consume
it. An engine return of `OK` advances a task to `active`. It never completes one.

**Completion requires an observed predicate, not an observed change.** A creep
already standing on its requested destination has completed its movement task
without moving. Demanding a transformation would be its own form of dishonesty.

### 3.2 Task states

Three states. A `reason` field carries the detail.

```
active -> complete | failed
```

| State | Meaning |
|---|---|
| `active` | Submitted and still being pursued. |
| `complete` | The objective predicate was observed to hold. |
| `failed` | Terminal without achieving the objective. `reason` says why. |

Reasons for `failed`: `blocked`, `deadline`, `no-path`, `body-lost`,
`capability`, `cancelled`, `superseded`.

A malformed order is rejected at admission and never becomes a task, so it has
no state and needs no reason — the caller gets a message instead. `superseded`
exists so that replacing an active task still produces an outcome for the one
being replaced, rather than letting it disappear.

Two deliberate collapses, both free:

- **`blocked` is a reason, not a state.** A task that is not progressing is still
  `active`; it becomes `failed`/`blocked` only when its patience window expires.
  This removes a state without losing the distinction, because an active task
  that is stalling exposes a stall marker and the tick it began.
- **Cancellation is recorded as `failed`/`cancelled`, not as completion.** The
  objective was not achieved, and calling that complete is precisely the
  dishonesty this design exists to prevent.

### 3.3 Detecting a stall

One rule, no per-task table: **has the creep's position changed within the last
N ticks?**

Earlier drafts proposed "range to target decreasing" as the progress measure.
That is wrong — a legitimate detour around an obstacle temporarily increases
range to the target while making genuine progress. Actual displacement does not
have that failure mode.

The outer bound is an absolute tick deadline on the task. Two numbers,
`patience` and `deadline`, replace a registry of per-task progress measures.

One known limit: a creep waiting out fatigue is also not displacing. A body with
no fatigue cannot hit that case, so displacement-stall is unambiguous there. For
loaded bodies, `ERR_TIRED` must be excluded from stall accounting — deferred to
the first mission that carries one.

### 3.4 Cancellation semantics

`stop` is **not a task.** It is an operation on the active task: it clears the
task so the executor stops submitting intents for it.

It cannot reverse a movement already accepted for resolution this tick.
Cancellation therefore guarantees that subsequent execution ceases — not that an
already-submitted action is undone.

### 3.5 Capabilities are read, not stored

Screeps already holds the authoritative capability declaration in `creep.body`,
and `getActiveBodyparts(type)` counts only undamaged parts. Copying that into
Memory or a database would go stale the moment a creep takes damage.

What is worth declaring is the inverse — a static map of task to required parts:

```js
const TASK_REQUIRES = { goto: [MOVE] /* mine: [WORK, MOVE], ... */ };

const can = (creep, task) =>
    TASK_REQUIRES[task].every(p => creep.getActiveBodyparts(p) > 0);
```

Three properties follow, and the third is why computing beats storing:

1. **Validation at admission** — reject a task the body cannot perform, with a
   reason, rather than discovering it mid-execution.
2. **Introspection** — the set of currently available tasks is
   `Object.keys(TASK_REQUIRES).filter(t => can(creep, t))`. That is the bounded
   action space a model would select from, derived rather than declared.
3. **Damage awareness for free** — a creep that loses its `WORK` parts
   automatically loses `mine` from its available set. No invalidation logic, and
   no way for the record to be wrong.

The codebase already does this ad hoc at `lib.logistics.js:63` and
`sys.epoch.js:154`. This formalizes an existing habit rather than adding
machinery.

Keep *requirements* ("what parts does this task need") separate from *recipes*
("what body should I spawn for this role"). Recipes already live in
`sys.epoch.js`; part costs live in `sys.spawner.js:10`. Merging them would tangle
doctrine with task validation.

---

## 4. Layer 2 — Mission

A mission is a bounded undertaking by a group, with a composition requirement, an
objective, termination conditions, and a journal.

```
declared -> forming -> moving -> operating -> returning -> complete | aborted | failed
```

State transitions are owned by in-game code. External writers submit intent only
(section 6).

### Mission record

```
id            stable identifier
type          survey | expedition | claim | improve | connect | trade | raid
objective     room, optionally position or target id
composition   required recipes and counts
members       creep names currently committed
terminate     objective met | full | tick budget | threat | recalled
budget        tick ceiling and energy ceiling
journal       ordered outcome entries
```

**Termination must be explicit.** A mission with no tick budget is a leak:
creeps committed to it are permanently unavailable to the colony. The budget also
encodes the real constraint on remote work — a creep lives about 1500 ticks, and
travel consumes it in both directions.

---

## 5. The mission vocabulary, develop-first

Ordered by build sequence. The ordering is methodological, not thematic:
non-combat missions prove the honest-reporting machinery without an adversary
actively invalidating the world model.

**M1 — SURVEY.** Enter target rooms; record features, terrain, exits, ownership;
return. Composition: one `[MOVE]` scout, 50 energy. A MOVE-only body generates no
fatigue weight at all, swamp included, so a second MOVE part buys 100 hits and
redundancy — not swamp tolerance. Terminate on rooms visited or tick budget.

**This is the correct first mission.** Its entire product is world-model content,
so it proves the mission layer and the world model against each other in one
tranche; it commits the cheapest possible body; and nothing in the colony depends
on its success.

**M2 — EXPEDITION.** Travel to a remote source, mine, return when full. One
miner, one or more couriers. The first mission whose termination depends on
*aggregate* squad state, which is precisely why it cannot live at the task layer.

**M3 — CLAIM.** Reserve or claim a controller in a surveyed room. One `CLAIM`
part costs 600 energy; plan for it.

**M4 — IMPROVE.** Build infrastructure at a chosen location. `sys.roads` already
performs a colony-local version.

**M5 — CONNECT.** A standing hauler route between two points. Does not terminate
on its own; carries a recall condition instead.

**M6 — TRADE.** Market orders. Requires a terminal (RCL 6), so genuinely future.

**M7 — RAID.** Deferred until every layer above is proven. An adversary
invalidates the world model deliberately and continuously, which is a harder
class of problem than stale data.

---

## 6. The control surface

An advisor outside the game reads state and submits intent. It does not drive
creeps and it does not evaluate code.

| Direction | Endpoint | Path | Purpose |
|---|---|---|---|
| In | `POST /api/user/memory` | `orders` | Submit a mission order |
| Out | `GET /api/user/memory` | `advisor` | Compact state report |
| Out | `GET /api/user/memory` | `journal` | Mission outcomes |

**`POST /api/user/console` is explicitly not used.** It evaluates arbitrary
JavaScript in the game context — an unbounded blast radius on a live account.
Writing a structured order to a known Memory path keeps the instruction
vocabulary as the actual interface, which makes every order issued auditable
after the fact. The native in-game console remains fine for manual operation;
that is not the same as exposing remote code execution.

### Validation rules, enforced in-game

1. Every order validated against the vocabulary. Unknown type, malformed
   objective, or unsatisfiable composition is **rejected and journaled** — never
   silently dropped.
2. Orders carry a schema version, so a stale writer cannot corrupt current state.
3. External writers append intent only; in-game code owns all state transitions.
4. Admission caps: concurrent missions, total creeps committed, and an energy
   floor below which no mission forms.
5. Explicit conditions gate admission, not an epoch identifier (see §2 caveat).

### Open when C1 is commissioned

Writing to a Memory path does not by itself give append-only semantics. Order
identity, acknowledgement, duplicate handling, and ownership of the mailbox all
need establishing. Recorded, not solved.

### Bounded payloads and privacy

Memory is capped (~2 MB; segments 100 KB), so the journal is a rolling buffer as
`Memory.intelLog` already is at `sys.intel.js:90-96`, and the advisor report is a
summary rather than a dump. Partners are identified by index, never by username.

---

## 7. Genre lineage

| Source | Contribution |
|---|---|
| **Dune II** | The order grammar: issue an order, the unit executes autonomously. Harvesting finite nodes that must be traveled to and held. |
| **Warcraft II** | Squad composition as the unit of play. Fog of war done properly — explored terrain persists while the units within it disappear, which is the observed/structural split in §8. |
| **StarCraft II** | The macro/micro distinction. Macro adopted; micro deliberately refused, because APM is exactly what this control loop cannot have. |
| **Civilization II** | Development as a legitimate path — explore, settle, improve, trade. Persistent goto. And **advisors**: a seat that reports state and recommends action, inspectable and overridable. |

The advisor seat is the one worth dwelling on. Civilization II solved the
interface question this project arrived at from the other direction, and advisory
is the honest framing — visible, auditable, refusable.

Already present in the bot: `sys.epoch` is doctrine, `sys.roads` is terrain
improvement, `sys.teamnet` is diplomacy, `Memory.intel` is a primitive advisor
report, `config.allies` is the relationship source of truth. The pieces exist;
they have never been addressed as layers.

---

## 8. What this demands of the world model

Content splits four ways, and the split determines write behaviour.

| Kind | Write behaviour | Content |
|---|---|---|
| **Observed** | Replaced by the next capture | room ownership, RCL, market orders, partner reports |
| **Structural** | Permanent once learned | terrain, room exits, source/mineral/controller positions |
| **Authored** | Never written by a capture | marks, mission journal |
| **Rules** | Source code, not data | task requirements, part costs, body recipes |

**Static features belong in the strategic model; mobile entities do not.** Creep
positions captured over REST are stale on arrival. But sources, minerals and
controllers never move — they are permanent facts, and exactly the "find nodes,
mark locations" content the mission layer needs.

Deposits and power banks are **not** structural: both decay and disappear.
They are excluded from the strategic model rather than given a transient table,
which would be machinery for data nothing currently captures.

Rules are the fourth kind because they are consumed inside the tick, and SQLite
is not reachable from in-game. They live in source. If the strategic model ever
needs a copy, the in-game definition stays authoritative.

---

## 9. Tranche order

| Tranche | Scope | Depends on |
|---|---|---|
| **A** | Task primitive — one creep, `goto`, honest reporting (`TRANCHE_A.md`) | Nothing |
| **T1-R** | SQLite writer + schema | Nothing |
| **T2** | Topology sweep, `room_exits`, `features` | T1-R |
| **M1** | SURVEY mission — squad lifecycle, feeds structural content | A, T2 |
| **C1** | Control surface — orders in, advisor out, validation | M1 |
| T3 / T4 / T5 | Market, Team Net, query tool | T1-R |
| M2 | EXPEDITION | M1 |
| M3–M5 | CLAIM, IMPROVE, CONNECT | M2 |
| M6 | TRADE | RCL 6 |
| M7 | RAID | All of the above |

A is first: it is unblocked, it is the smallest unit that establishes honest
reporting, and every layer above inherits that property or fails to.

This table is the single authority on ordering. Where another document disagrees,
this one governs.
