# AVATAR — Source Audit

**Kind:** Audit
**Lifecycle:** Active (findings), superseded (planning)
**Responds to:** Project AVATAR blueprint §8, Immediate builder directive

This document holds **findings about the existing source** and nothing else.
Planning moved out to avoid two documents drifting apart:

- Layer architecture, mission vocabulary, control surface, tranche order →
  `tools/PLAY_MODEL.md` (authoritative)
- Strategic model schema and tranches → `tools/WORLD_MODEL_PLAN.md`
- The first commission → `tools/TRANCHE_A.md`

---

## 1. The central finding: there are two world models, not one

The blueprint treats "the world model" as one artifact. It cannot be.

| | Tactical | Strategic |
|---|---|---|
| Answers | Where am I? What is next to me? Can I step there? | Who owns that room? What is energy selling for? Is a partner under attack? |
| Source | Live `Game` objects, inside the tick | REST API, outside the game |
| Staleness | Zero | Minutes to hours |
| Lives in | JavaScript, `Memory` for carry-over | SQLite, on disk |
| Consumer | Entity controllers | An agent reasoning between sessions |

Every question in blueprint §3.3 except room connectivity and last-observed time
is tactical, and must be answered from live `Game` state. Serving embodied
control from a REST-fed database would feed a creep positional data that is
minutes stale — worse than useless.

Blueprint §3.5 already states the correct principle. The audit's recommendation
was to promote it from caveat to governing rule, which `PLAY_MODEL.md` does.

**Consequence: the first tranche is not blocked on the world model.**

---

## 2. Requirements already satisfied

Four blueprint requirements are already true in the code. No work needed.

**Shared relationship information (§3.4).** `config.js:15` exposes
`Memory.allies` through one getter, consumed by `sys.tower.js:13`,
`sys.intel.js:24`, `sys.epoch.js:153` and `main.js:22`.

**Threat separated from ownership (§3.4).** `sys.epoch.js:8` (`DANGER_PARTS`)
and `sys.tower.js:21-28` both classify danger by *body composition*, independent
of who owns the creep.

**No competing spatial engine (§3.1).** `lib.logistics.js:18-20` is a bare
passthrough to `creep.moveTo`. No custom pathfinder, no cached cost matrix, no
traffic manager — nothing to displace.

**Experimental bodies get tower healing free.** `sys.tower.js:70-72` heals any
creep matching `c.my || allies.includes(...)`.

---

## 3. Gaps

**G1 — No observation persistence or uncertainty tri-state.** `sys.intel.js:88`
overwrites `Memory.intel` wholesale each tick; `:90-96` keeps a 50-entry log
sampled every 10 ticks. Nothing records per-entity or per-room last-seen
information, and there is no observed / previously-observed / unknown
distinction. Blueprint §3.4 requires it.

*Strategic half resolved:* `rooms.observed` and `rooms.last_seen_tick`.
*Tactical half deferred* until a controller needs it.

**G2 — No room adjacency.** Resolved: `room_exits`, tranche T2. Without
adjacency and travel cost no mission can determine whether a squad can reach an
objective and return inside a creep's lifespan.

**G3 — No traffic or mutual-exclusion layer.** Creeps block each other and roles
work around it case by case — `role.miner.js:37-43` manually checks
`container.pos.lookFor(LOOK_CREEPS)` before moving. There is no shared rule for
"do not stand where another friendly creep needs to be." This is the largest
hidden cost in any multi-creep mission, and it is why the companion experiment
folded into the mission layer rather than standing alone.

**G4 — No entity representation.** Resolved by splitting it. Mobile entities stay
out of the strategic model; static features do not. `features` holds sources,
minerals and controllers. Deposits and power banks are excluded because they
decay.

---

## 4. Reusable machinery

`lib.logistics.moveTo` (thin enough to use or bypass), `config.allies`,
`sys.audio.queue` for outcome feedback, `sys.tower` healing, and the console
global idiom at `main.js:52-93`.

---

## 5. Hazards

### H1 — The dispatch fallback hijacks any non-colony creep

`main.js:112`:

```js
const handler = roles[creep.memory.role] || roleHauler;
```

A creep whose role matches no key is driven by hauler logic every tick. The
blueprint's control-ownership requirement is violated by default.

### H2 — A surviving non-colony creep suppresses the epoch recovery override

`sys.epoch.js:146-147` counts *all* creeps into `ctx.creeps`. `:198` gates the
recovery override on `ctx.creeps === 0`. If the colony is wiped but an
independently controlled body survives, `ctx.creeps === 1`, `RECOVERY_OVERRIDE`
never engages, and the colony recovers on base policy — `minReserve` 50–300
instead of 20, possibly with `allowDirectHarvest: false`. The same count gates
`:238` and `:252`.

### H3 — The same creep also suppresses the spawner's pioneer fallback

`sys.spawner.js:29` builds `creeps` from `Object.values(Game.creeps)`,
unfiltered. `:54` gates the 200-energy bootstrap body on `creeps.length === 0`.

So one surviving independent creep disables **both** recovery paths. Fixing only
`sys.epoch.js` leaves half the hazard in place. Both consumers must share one
interpretation of the colony workforce.

*Found during external review, not in the original audit pass.*

### H4 — The epoch identifier does not represent siege state

The branch chain in `sys.epoch.js:205-219` orders economic recovery ahead of
siege alert:

```
ctx.creeps === 0            -> RECOVERY_OVERRIDE
ctx.miners/haulers === 0    -> urgent prepend, base policy
ctx.armedHostiles > 0       -> O1_SIEGE_ALERT
```

A room with zero haulers *and* armed hostiles reports the economic epoch and
never reports siege. Anything keying admission off `room.memory.epoch` would be
blind to an active attack. Mission admission must consume explicit conditions.

*Found during external review.*

### Non-hazard — quota accounting is already safe

`sys.spawner.js:39` filters by `c.memory.role === spec.name`, so a role matching
no spec neither inflates nor deflates any quota. Ordinary quota accounting needs
no change; only the two unfiltered recovery counts do.

---

## 6. Corrections to blueprint cost estimates

**Companion following is not a configuration value.** "Follow at a configurable
distance, avoid obstructing" is a mutual-exclusion problem (G3). Two creeps
holding station near each other in a corridor deadlock — each is the obstacle the
other paths around. This needs an explicit yield rule, not a distance constant.

**The proposed sentry body is not a defender.** `TOUGH, ATTACK, MOVE, MOVE` at
190 energy delivers 30 damage per tick, and one unboosted `TOUGH` adds 10 hits.
Adequate for proving contextual behaviour, which is all it claims. Not combat
capable.

---

## 7. Correction to this audit

The original Experiment A plan proposed a 250-energy `[MOVE, MOVE, WORK, CARRY]`
body and estimated "one new file and two small edits."

Both were wrong. A movement primitive needs only `[MOVE]` at 50 energy — `WORK`
and `CARRY` are pure cost and add fatigue weight. And the footprint is larger,
because H3 reaches `sys.spawner.js` and a shared workforce predicate needs one
home. See `TRANCHE_A.md` for the corrected scope.
