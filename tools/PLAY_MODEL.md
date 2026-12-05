# Play Model — Layers, Missions, and the Control Surface

**Kind:** Architecture reference
**Lifecycle:** Active, pending authorization
**Relates to:** `tools/AVATAR_AUDIT.md` (Experiment A), `tools/WORLD_MODEL_PLAN.md` (strategic model)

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

---

## 2. The layer stack

| Layer | Scope | Vocabulary | Driven by |
|---|---|---|---|
| 0 — Action | 1 tick, 1 creep | `move`, `harvest`, `transfer`, `build` | Task layer only |
| 1 — Task | many ticks, 1 creep, terminates | `goto`, `mine`, `fill`, `scout`, `build` | Mission layer |
| 2 — Mission | many ticks, many creeps, has lifecycle | `survey`, `expedition`, `claim`, `improve`, `connect`, `trade`, `raid` | Operator or advisor |
| 3 — Doctrine | indefinite, colony-wide | standing quotas and policy | `sys.epoch` (exists) |

**Governing rule: each layer is expressed only in terms of the layer directly
below it.** A mission never calls `creep.move()`. A task never reasons about
squad composition. Violations of this rule are how the stack rots into one
undifferentiated blob of tick logic.

**Second rule: doctrine outranks missions.** If the colony is in wipe recovery
or under siege, missions suspend. Colony survival is never traded for a mission
objective. This is enforced at mission admission, not left to operator
discretion.

---

## 3. Layer 1 — Task

The task layer carries the entire honesty burden of the system. Everything above
it inherits whatever truthfulness it establishes, and nothing above it can
recover truthfulness it fails to establish.

### Task states

```
pending -> active -> complete | blocked | failed | invalid
```

### The three questions, asked every tick

Every task answers all three from *observed* state, never from assumption:

1. **Am I complete?** A completion predicate evaluated against the world.
2. **Am I blocked?** A progress measure that has not improved in N ticks.
3. **Am I still valid?** Preconditions still hold — target exists, body still
   has the required part, room still reachable.

### The rule that makes it honest

An engine return of `OK` advances a task to `active`. It never advances a task
to `complete`. `creep.move()` returns `OK` and the engine then resolves movement
at tick end, where fatigue, swamp cost, or another creep occupying the tile
silently consume it.

Completion requires an observed change in the world.

### Progress measures

Blocked detection needs a cheap observable per task type:

| Task | Progress measure |
|---|---|
| `goto` | range to target decreasing |
| `mine` | own store increasing |
| `fill` | target store increasing |
| `build` | construction site progress increasing |
| `scout` | room visibility acquired |

If the measure has not improved within the task's patience window, the task
reports `blocked` with the measure's last value. It does not retry silently.

---

## 4. Layer 2 — Mission

A mission is a bounded undertaking by a group, with a composition requirement, an
objective, termination conditions, and a journal.

### Mission lifecycle

```
declared -> forming -> moving -> operating -> returning -> complete | aborted | failed
```

- **declared** — order received, not yet validated
- **forming** — composition being spawned or assigned from existing creeps
- **moving** — squad traveling to the objective
- **operating** — performing work at the objective
- **returning** — traveling home, where the mission has a return condition
- **complete / aborted / failed** — terminal; journal written

State transitions are owned by in-game code. No external writer ever sets
mission state; external writers submit intent only (see section 6).

### Mission record

```
id            stable identifier
type          survey | expedition | claim | improve | connect | trade | raid
objective     room, optionally position or target id
composition   required recipes and counts
members       creep names currently committed
terminate     conditions: objective met | full | tick budget | threat | recalled
budget        tick ceiling and energy ceiling
journal       ordered outcome entries
```

### Termination must be explicit

Every mission declares how it ends before it starts. A mission with no tick
budget is a leak: creeps committed to it are permanently unavailable to the
colony. The budget also encodes the real constraint on remote work — a creep
lives about 1500 ticks, and travel consumes it in both directions.

---

## 5. The mission vocabulary, develop-first

Ordered by build sequence. The ordering is methodological, not thematic:
non-combat missions can prove the honest-reporting machinery without an
adversary actively invalidating the world model.

### M1 — SURVEY

Enter target rooms. Record features, terrain, exits, ownership. Return.

Composition: one scout body (`[MOVE]`, 50 energy, or `[MOVE, MOVE]` for swamp
tolerance). Terminate on rooms visited or tick budget.

**This is the correct first mission**, and it supersedes the earlier
recommendation of EXPEDITION. Reasons:

- Its entire product is world-model content, so it proves the mission layer and
  the world model against each other in one tranche.
- It commits the cheapest possible body, so failure costs 50 energy.
- It carries no economic risk: nothing in the colony depends on its success.
- It has no combat surface.

### M2 — EXPEDITION

Travel to a remote source, mine, return when full.

Composition: one miner, one or more couriers. Terminate on aggregate store full,
tick budget, or threat observed. This is the Dune II harvester loop, and the
first mission whose termination condition requires *aggregate* squad state —
which is precisely why it cannot be expressed at the task layer.

### M3 — CLAIM

Reserve or claim a controller in a surveyed room.

Composition: one claimer (`CLAIM` part, 600 energy — expensive, plan for it).
Terminate on controller state changed or budget exhausted.

### M4 — IMPROVE

Build infrastructure at a location: roads, container, rampart.

Composition: builders plus energy supply. `sys.roads` already performs a
colony-local version of this; the mission generalizes it to a chosen location.

### M5 — CONNECT

Establish a standing hauler route between two points.

Unlike M1–M4 this does not terminate on its own — it is a standing order with a
recall condition. Civilization's caravan route, and the conveyor-belt-of-haulers
pattern.

### M6 — TRADE

Place or fulfil market orders. Requires a terminal (RCL 6), so genuinely future
work. Listed for vocabulary completeness.

### M7 — RAID

Deferred until every layer above is proven. An adversary invalidates the world
model deliberately and continuously, which is a different and harder class of
problem than stale data.

---

## 6. The control surface

An advisor outside the game reads state and submits intent. It does not drive
creeps and it does not evaluate code.

### Channels

| Direction | Endpoint | Path | Purpose |
|---|---|---|---|
| In | `POST /api/user/memory` | `orders` | Submit a mission order |
| Out | `GET /api/user/memory` | `advisor` | Compact state report |
| Out | `GET /api/user/memory` | `journal` | Mission outcomes |

**`POST /api/user/console` is explicitly not used.** It evaluates arbitrary
JavaScript in the game context — an unbounded blast radius on a live account.
Writing a structured order to a known Memory path keeps the instruction
vocabulary as the actual interface, which makes every order issued auditable
after the fact.

### Validation rules, enforced in-game

1. Every order is validated against the vocabulary. Unknown type, malformed
   objective, or unsatisfiable composition is **rejected and journaled** — never
   silently dropped.
2. Orders carry a schema version. A stale writer cannot corrupt current state.
3. External writers append intent only. In-game code owns all state transitions.
4. Admission caps: maximum concurrent missions, maximum creeps committed across
   all missions, and an energy floor below which no mission forms.
5. Doctrine override: wipe recovery or siege suspends mission admission
   entirely.

Rejection being visible in the journal is the point. A bad order must be
diagnosable, not mysterious.

### Bounded payloads

Screeps Memory is capped (~2 MB; segments 100 KB). The journal must be a rolling
buffer, as `Memory.intelLog` already is at `sys.intel.js:90-96`. The advisor
report is a summary, not a dump.

### Privacy

The advisor report and journal identify partners by index, never by username.
This matches the existing rule for the strategic model and for Team Net.

---

## 7. Genre lineage

Recorded because it clarifies design decisions rather than merely flattering
them.

| Source | Contribution |
|---|---|
| **Dune II** | The order grammar: issue an order, the unit executes autonomously. Harvesting finite nodes that must be traveled to and held — Screeps sources and remote mining almost exactly. |
| **Warcraft II** | Squad composition as the unit of play. Fog of war done properly: explored terrain persists on the map while the units within it disappear — which is the observed/structural split in section 8. |
| **StarCraft II** | The macro/micro distinction. The macro layer is adopted; the micro layer is deliberately refused, because APM is exactly what this control loop cannot have. |
| **Civilization II** | Development as a legitimate path — explore, settle, improve, trade. Persistent goto across turns. And **advisors**: a seat that reports state and recommends action, inspectable and overridable. |

The advisor seat is the one worth dwelling on. Civilization II solved the
interface question this project arrived at from the other direction: an agent
reading state over REST and proposing missions is an advisor, and advisory is the
honest framing — visible, auditable, and refusable.

### Already present in the bot

| Concept | Existing module |
|---|---|
| Doctrine | `sys.epoch` |
| Terrain improvement | `sys.roads` |
| Diplomacy | `sys.teamnet` |
| Primitive advisor report | `Memory.intel` via `sys.intel` |
| Relationship source of truth | `config.allies` |

The pieces exist. They have never been addressed as layers.

---

## 8. What this demands of the world model

Content splits three ways, and the split determines write behaviour. This
supersedes the flat table list in `WORLD_MODEL_PLAN.md`.

| Kind | Write behaviour | Content |
|---|---|---|
| **Observed** | Replaced by the next capture | room ownership, RCL, market orders, partner reports |
| **Structural** | Permanent once learned | terrain, room exits, feature positions |
| **Authored** | Never overwritten by a capture | marks, mission journal |

The structural kind resolves the entity question deferred in the audit. Mobile
entities were excluded from the strategic model because REST-captured positions
are stale on arrival — which remains true. But **static features never move**.
Sources, minerals and controllers are permanent facts about a room, and they are
precisely the "find nodes, mark locations" content the mission layer needs.

Structural data belongs in the strategic model. Mobile data does not.

Routes matter for the same reason: without room adjacency and travel cost, a
mission cannot determine whether a squad can reach an objective and return
inside a creep's lifespan — the binding constraint on all remote work.

---

## 9. Revised tranche order

| Tranche | Scope | Depends on |
|---|---|---|
| **A** | Task layer primitive — one creep, `goto`/`stop`, honest reporting | Nothing |
| **T1-R** | SQLite writer + schema with three content kinds | Nothing |
| **T2** | Topology sweep, `room_exits`, `features` | T1-R |
| **M1** | SURVEY mission — squad lifecycle, feeds structural content | A, T2 |
| **C1** | Control surface — orders in, advisor out, validation | M1 |
| T3 | Market capture | T1-R |
| T4 | Team Net capture | T1-R |
| T5 | Query tool + reference doc | T1-R..T4 |
| M2 | EXPEDITION | M1 |
| M3–M5 | CLAIM, IMPROVE, CONNECT | M2 |
| M6 | TRADE | RCL 6 |
| M7 | RAID | All of the above |

A remains first: it is unblocked, it is the smallest unit that establishes
honest reporting, and every layer above inherits that property or fails to.

---

## Authorization gate

Declared, not commissioned. Tranche A is the recommended first commission.
No implementation begins without explicit approval.
