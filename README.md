# _MySCREEPS (deprecated)

> **This repository is deprecated.** The machinery has been extracted and published as [jacobmentalconstruct/_ScreepsBRAIN](https://github.com/jacobmentalconstruct/_ScreepsBRAIN). This repository preserves the full development history and is kept for recovery purposes; active development continues in _ScreepsBRAIN.

---

Autonomous Screeps bot for Shard 1 (W23S24). Modular architecture with append-only epoch progression, ally life-support, and a browser-side Web Audio synth.

## Architecture

```
main.js                 Game loop: housekeeping -> epoch -> spawn -> tower -> intel -> roles -> audio
  sys.memory.js         Purge stale creep memory
  sys.epoch.js          Progression ladder (E1-E4) + emergency overlays (O0 wipe, O1 siege)
  sys.spawner.js        Reads epoch roles, spawns in priority order with fallback bodies
  sys.tower.js          Tower defense (CLAIM > healers > closest), ally healing, Safe Mode
  sys.intel.js          Per-tick state snapshot to Memory.intel + rolling history
  sys.audio.js          Web Audio synth driver (logUnsafe injection)
  audio.bank.js         Declarative sound patch table

config.js               Allies whitelist, bootstrap body, ally room target

lib.logistics.js        Shared: working-state toggle, energy acquisition, spawn-safe withdrawals

role.miner.js           Stationary drop-miner, one per source
role.hauler.js          Collects from containers/drops, fills spawn/extensions/towers/controller
role.builder.js         Builds by epoch priority, falls back to upgrading
role.repairer.js        Repairs decay (core > containers/roads > ramparts), falls back to building
role.upgrader.js        Controller upgrader
role.helper.js          Ally room support: harvest, fill spawn, repair, ranged attack, heal
role.harvester.js       Pioneer role for total wipe recovery
```

## Epoch System

The bot progresses through ordered epochs based on RCL and energy capacity. Each epoch defines role quotas, body compositions, and policy flags. Emergency overlays activate on top of the current base epoch.

| Epoch | Trigger | Key Policy |
|---|---|---|
| E1_RCL2_BOOTSTRAP | Always (default) | Direct harvest allowed, build extensions first |
| E2_RCL2_SCALED | RCL 2 + 550 cap | Bigger bodies, rampart target 50k |
| E3_RCL3_FORTIFY | RCL 3 | Tower first in build priority, rampart 150k |
| E4_RCL3_ACTIVE | RCL 3 + tower built | Full defense, rampart 300k |

**Overlays:**
- **O0_WIPE_RECOVERY** — Triggers on total wipe (0 creeps). Minimal roster: 1 miner + 1 hauler.
- **Soft recovery** — Single miner/hauler death prepends the missing role to spawn queue without dropping to full recovery.
- **O1_SIEGE_ALERT** — Armed hostiles detected. Disables helper, boosts rampart target.
- **Downgrade critical** — `ticksToDowngrade < 4000`: bumps upgrader target by 1.

## Allies

Allies are stored in `Memory.allies` (not in code) to keep player names off GitHub. Set once in the Screeps console:

```
Memory.allies = ['AllyName1', 'AllyName2']
```

The helper targets `config.allyRoom` (defaults to W23S24, overridable via `Memory.allyRoom`). Tower heals allied creeps automatically.

Set the helper target room in console: `Memory.allyRoom = 'W22S24'`

## Defense

- **Safe Mode:** Triggers on CLAIM creep detection OR critical structure damage (spawn/tower/extension), not road decay.
- **Tower priority:** CLAIM parts > HEAL parts > closest by range.
- **Tower healing:** Heals own creeps AND allied creeps.

## Console Commands

| Command | Description |
|---|---|
| `intel()` | Print current game state snapshot |
| `epochStatus()` | Print current epoch and policy |
| `sfx()` | Toggle audio on/off |

## Intel System

`sys.intel.js` writes a snapshot to `Memory.intel` every tick and samples to `Memory.intelLog` every 10 ticks (rolling buffer of 50). Any agent reading a Memory dump gets full game state context.

Fields: tick, RCL, progress, ticksToDowngrade, safeMode, epoch, energy, creep counts by role, threat info (count, usernames, hasClaim), ally room visibility and status, combat events.

## Audio

Browser-side Web Audio synth injected via `console.logUnsafe`. Gentle ambient retro palette:
- **harvest** — sine glide, A3 to D4
- **build** — sine double-tap, E4-G4 resolve to B4-C5
- **upgrade** — sine arpeggio, A4-C5-E5-G5 bloom
- **spawn** — sine fanfare, C4-G4-C5
- **alert** — sawtooth brass, F3-B2 tritone drop

Config cached per-tick to avoid redundant `logUnsafe` bandwidth.

## Threat Context

**Jumpp** — Active hostile neighbor. Known tactics: T3-boosted wreckers, tower-drain attacks, CLAIM creeps to lock Safe Mode and downgrade controllers. Never overwrite room signs.

## Roadmap

- [ ] RCL 3 + Tower (immediate priority)
- [ ] Dynamic body scaling from energyCapacityAvailable
- [ ] sys.warlog.js — fight recorder via room.getEventLog()
- [ ] Controller-lock ramparts + tower-adjacent shelter
- [ ] Living-battery haulers for sustained tower defense
- [ ] E5_RCL4_STORAGE epoch tier
- [ ] Multi-room expansion
