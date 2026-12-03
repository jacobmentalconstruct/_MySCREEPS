# Project Tree + Filedump

This combined export includes the project tree first, followed by the captured file dump.

---

# Project Tree

This standalone tree is intended as a lightweight project surface map. It can be shared without the full filedump so an agent can see the project shape, identify missing/unincluded files, and request specific follow-up uploads when needed.

The SQLite snapshot remains the authoritative truth source for the manifest, selected file contents, skipped paths, exclusion rules, mapper state, and environment hints.

- Source root: `C:\Users\jacob\AppData\Local\Screeps\scripts\screeps.com\default`
- Snapshot: `default_snapshot.sqlite3`
- Generated: `2026-12-03T10:26:51`

```text
[x] 📁 default/
    [x] 📄 audio.bank.js
    [x] 📄 config.js
    [x] 📄 lib.logistics.js
    [x] 📄 main.js
    [x] 📄 role.builder.js
    [x] 📄 role.harvester.js
    [x] 📄 role.hauler.js
    [x] 📄 role.miner.js
    [x] 📄 role.repairer.js
    [x] 📄 role.upgrader.js
    [x] 📄 sys.audio.js
    [x] 📄 sys.memory.js
    [x] 📄 sys.spawner.js
    [x] 📄 sys.tower.js
```

---

# Project Filedump

- Source root: `C:\Users\jacob\AppData\Local\Screeps\scripts\screeps.com\default`
- Snapshot: `default_snapshot.sqlite3`
- Generated: `2026-12-03T10:26:51`
- Captured files: `14`

---

## FILE: `audio.bank.js`

```javascript
/**
 * Module: audio.bank
 * Responsibility: Declarative sound patch table controlling volume, filter warmth, multi-note motifs, and per-instance variance.
 * How to use: Edit values freely and commit; sys.audio automatically hot-reloads changes into the browser client.
 */
module.exports = {
    masterVolume: 0.1,
    filterCutoff: 1200, // Low-pass filter in Hz (lower = warmer/softer, higher = brighter)
    staggerMs: 52,      // Delay between concurrent voices on the same tick

    sounds: {
        step: {
            enabled: true,
            notes: [[105, 48, 0.032]],
            wave: 'sine',
            gain: 0.28,
            pitchJitter: 0.16,
            maxVoices: 3,
            instanceDetune: 0.08
        },
        harvest: {
            enabled: true,
            notes: [[240, 320, 0.055]],
            wave: 'sine',
            gain: 0.42,
            pitchJitter: 0.07,
            maxVoices: 2,
            instanceDetune: 0.12 // Two miners harmonize a ~whole-step apart when striking together
        },
        build: {
            enabled: true,
            notes: [
                [360, 440, 0.045],
                [480, 560, 0.055]
            ],
            wave: 'triangle',
            gain: 0.45,
            pitchJitter: 0.05,
            maxVoices: 2,
            instanceDetune: 0.06
        },
        upgrade: {
            enabled: true,
            notes: [
                [330, 330, 0.065],
                [440, 440, 0.065],
                [659, 698, 0.140]
            ],
            wave: 'sine',
            gain: 0.65,
            pitchJitter: 0.02,
            maxVoices: 1,
            instanceDetune: 0.00
        },
        spawn: {
            enabled: true,
            notes: [
                [392, 392, 0.080],
                [587, 659, 0.160]
            ],
            wave: 'triangle',
            gain: 0.75,
            pitchJitter: 0.00,
            maxVoices: 1,
            instanceDetune: 0.00
        },
        alert: {
            enabled: true,
            notes: [
                [210, 140, 0.130],
                [195, 125, 0.170]
            ],
            wave: 'triangle',
            gain: 0.90,
            pitchJitter: 0.00,
            maxVoices: 1,
            instanceDetune: 0.00
        }
    }
};
```

---

## FILE: `config.js`

```javascript
/**
 * Module: config
 * Responsibility: Centralizes RCL 1/2 population targets and 300-energy wipe-safe creep blueprints.
 * How to use: Require in sys.spawner to read role quotas and body arrays without touching execution logic.
 */
module.exports = {
    allies: [
        'Casualkilla420'
    ],
    roles: [
        {
            name: 'miner',
            target: 2,
            body: [WORK, WORK, WORK, WORK, WORK, MOVE],
            fallback: [WORK, WORK, MOVE]
        },
        {
            name: 'hauler',
            target: 2,
            body: [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE],
            fallback: [CARRY, CARRY, CARRY, MOVE, MOVE]
        },
        {
            name: 'upgrader',
            target: 1,
            body: [WORK, WORK, WORK, CARRY, MOVE, MOVE]
        },
        {
            name: 'repairer',
            target: 1,
            body: [WORK, WORK, CARRY, CARRY, MOVE, MOVE]
        },
        {
            name: 'builder',
            target: 2,
            body: [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE]
        }
    ]
};
```

---

## FILE: `lib.logistics.js`

```javascript
/**
 * Module: lib.logistics
 * Responsibility: Centralizes working-state toggling, spawn-safe container withdrawals, and movement telemetry.
 * How to use: Call updateState(creep), acquireEnergy(creep), or moveTo(creep, target, opts) from role modules.
 */
const audio = require('sys.audio');

module.exports = {
    updateState(creep) {
        if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) {
            creep.memory.working = false;
        }
        if (!creep.memory.working && creep.store.getFreeCapacity() === 0) {
            creep.memory.working = true;
        }
    },

    moveTo(creep, target, opts) {
        const result = creep.moveTo(target, opts);
        if (result === OK) {
            audio.queue('step');
        }
        return result;
    },

    acquireEnergy(creep) {
        // 1. Upgraders always check for a dedicated container near the Controller first
        if (creep.memory.role === 'upgrader' && creep.room.controller) {
            const ctrlBox = creep.room.controller.pos.findInRange(FIND_STRUCTURES, 3, {
                filter: (s) => s.structureType === STRUCTURE_CONTAINER &&
                               s.store[RESOURCE_ENERGY] > 0
            })[0];
            if (ctrlBox) {
                if (creep.withdraw(ctrlBox, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                    this.moveTo(creep, ctrlBox, { visualizePathStyle: { stroke: '#ffaa00' } });
                }
                return;
            }
        }

        // Reserve source containers for haulers whenever Spawn/Extensions are hungry (unless container is >500)
        const spawnHungry = creep.room.energyAvailable < creep.room.energyCapacityAvailable;
        const minReserve = spawnHungry ? 500 : 50;

        // 2. Pick up excess dropped energy
        const dropped = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
            filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= minReserve
        });
        if (dropped) {
            if (creep.pickup(dropped) === ERR_NOT_IN_RANGE) {
                this.moveTo(creep, dropped, { visualizePathStyle: { stroke: '#ffaa00' } });
            }
            return;
        }

        // 3. Withdraw from stocked container above the spawn-protection threshold
        const container = creep.pos.findClosestByPath(FIND_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_CONTAINER &&
                           s.store[RESOURCE_ENERGY] >= minReserve
        });
        if (container) {
            if (creep.withdraw(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                this.moveTo(creep, container, { visualizePathStyle: { stroke: '#ffaa00' } });
            }
            return;
        }

        // 4. Fallback direct harvest if no miners or haulers are alive yet
        const miners = Object.values(Game.creeps).filter((c) => c.memory.role === 'miner');
        const haulers = Object.values(Game.creeps).filter((c) => c.memory.role === 'hauler' || c.memory.role === 'harvester');
        if (miners.length === 0 || haulers.length === 0) {
            const source = creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE, { ignoreCreeps: true });
            if (source && creep.harvest(source) === ERR_NOT_IN_RANGE) {
                this.moveTo(creep, source, { ignoreCreeps: true, visualizePathStyle: { stroke: '#ffaa00' } });
            }
        }
    }
};
```

---

## FILE: `main.js`

```javascript
/**
 * Module: main
 * Responsibility: Top-level game loop orchestrating housekeeping, spawning, tower defense, role dispatch, and audio flushing.
 * How to use: Entry point executed automatically by Screeps on every game tick.
 */
const sysMemory  = require('sys.memory');
const sysSpawner = require('sys.spawner');
const sysTower   = require('sys.tower');
const sysAudio   = require('sys.audio');

global.sfx = sysAudio.toggle;

const roleHauler = require('role.hauler');

const roles = {
    miner:     require('role.miner'),
    hauler:    roleHauler,
    harvester: roleHauler, // Legacy alias so surviving harvesters unfreeze and haul energy
    repairer:  require('role.repairer'),
    builder:   require('role.builder'),
    upgrader:  require('role.upgrader')
};

module.exports.loop = function () {
    sysMemory.run();

    const primarySpawn = Object.values(Game.spawns)[0];
    sysSpawner.run(primarySpawn);

    if (primarySpawn) {
        sysTower.run(primarySpawn.room);
    }

    for (const creep of Object.values(Game.creeps)) {
        const handler = roles[creep.memory.role];
        if (handler) {
            handler.run(creep);
        }
    }

    sysAudio.flush();
};
```

---

## FILE: `role.builder.js`

```javascript
/**
 * Module: role.builder
 * Responsibility: Prioritizes building Extensions and Containers before Roads, delegating to role.upgrader when idle.
 * How to use: Pass a Creep assigned the 'builder' role into run(creep).
 */
const logistics    = require('lib.logistics');
const roleUpgrader = require('role.upgrader');
const audio        = require('sys.audio');

module.exports = {
    run(creep) {
        const sites = creep.room.find(FIND_CONSTRUCTION_SITES);
        if (sites.length === 0) {
            roleUpgrader.run(creep);
            return;
        }

        logistics.updateState(creep);

        if (creep.memory.working) {
            const critical = sites.filter((s) =>
                s.structureType === STRUCTURE_EXTENSION ||
                s.structureType === STRUCTURE_CONTAINER
            );
            const pool = critical.length > 0 ? critical : sites;
            const target = creep.pos.findClosestByPath(pool);

            if (target) {
                const result = creep.build(target);
                if (result === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, target, { visualizePathStyle: { stroke: '#00ff88' } });
                } else if (result === OK) {
                    creep.say('🔨');
                    audio.queue('build');
                }
            }
        } else {
            logistics.acquireEnergy(creep);
        }
    }
};
```

---

## FILE: `role.harvester.js`

```javascript
/**
 * Module: role.harvester
 * Responsibility: Assigns harvesters across room sources and fills Spawn/Extensions/Containers, emitting telemetry only on OK results.
 * How to use: Pass a Creep assigned the 'harvester' role into run(creep).
 */
const logistics = require('lib.logistics');
const audio     = require('sys.audio');

function getAssignedSource(creep) {
    if (creep.memory.sourceId) {
        const cached = Game.getObjectById(creep.memory.sourceId);
        if (cached) return cached;
    }

    const sources = creep.room.find(FIND_SOURCES);
    if (sources.length === 0) return null;

    sources.sort((a, b) => a.pos.y - b.pos.y);

    const harvesters = Object.values(Game.creeps).filter((c) => c.memory.role === 'harvester' && c.id !== creep.id);
    const northCount = harvesters.filter((c) => c.memory.sourceId === sources[0].id).length;

    const chosen = (northCount < 1 || sources.length === 1) ? sources[0] : sources[1];
    creep.memory.sourceId = chosen.id;
    return chosen;
}

module.exports = {
    run(creep) {
        logistics.updateState(creep);

        if (creep.memory.working) {
            let target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                filter: (s) => (s.structureType === STRUCTURE_EXTENSION ||
                                s.structureType === STRUCTURE_SPAWN) &&
                                s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
            });

            if (!target) {
                target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                    filter: (s) => s.structureType === STRUCTURE_CONTAINER &&
                                   s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
                });
            }

            if (target) {
                const result = creep.transfer(target, RESOURCE_ENERGY);
                if (result === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, target, { visualizePathStyle: { stroke: '#ffffff' } });
                } else if (result === OK) {
                    creep.say('🚚');
                }
            }
        } else {
            const source = getAssignedSource(creep);
            if (source) {
                const result = creep.harvest(source);
                if (result === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, source, { ignoreCreeps: true, visualizePathStyle: { stroke: '#ffaa00' } });
                } else if (result === OK) {
                    creep.say('⛏️');
                    audio.queue('harvest');
                }
            }
        }
    }
};
```

---

## FILE: `role.hauler.js`

```javascript
/**
 * Module: role.hauler
 * Responsibility: Collects energy from the fullest source containers or dropped piles and delivers to Spawn, Extensions, Towers, and Controller containers.
 * How to use: Pass a Creep assigned the 'hauler' role into run(creep).
 */
const logistics = require('lib.logistics');

module.exports = {
    run(creep) {
        logistics.updateState(creep);

        if (creep.memory.working) {
            // Priority 1: Spawn and Extensions
            let target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                filter: (s) => (s.structureType === STRUCTURE_EXTENSION ||
                                s.structureType === STRUCTURE_SPAWN) &&
                                s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
            });

            // Priority 2: Towers (RCL 3+)
            if (!target) {
                target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                    filter: (s) => s.structureType === STRUCTURE_TOWER &&
                                   s.store.getFreeCapacity(RESOURCE_ENERGY) > 150
                });
            }

            // Priority 3: Dedicated Controller-side container (within range 3 of Controller)
            if (!target && creep.room.controller) {
                target = creep.room.controller.pos.findInRange(FIND_STRUCTURES, 3, {
                    filter: (s) => s.structureType === STRUCTURE_CONTAINER &&
                                   s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
                })[0];
            }

            if (target) {
                const result = creep.transfer(target, RESOURCE_ENERGY);
                if (result === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, target, { visualizePathStyle: { stroke: '#ffffff' } });
                } else if (result === OK) {
                    creep.say('🚚');
                }
            }
        } else {
            const spawnHungry = creep.room.energyAvailable < creep.room.energyCapacityAvailable;
            const minTake = spawnHungry ? 20 : 50;

            // 1. Pick up dropped energy piles left by drop-miners
            const dropped = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
                filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= minTake
            });
            if (dropped) {
                if (creep.pickup(dropped) === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, dropped, { visualizePathStyle: { stroke: '#ffaa00' } });
                }
                return;
            }

            // 2. Drain whichever non-controller container is fullest
            const containers = creep.room.find(FIND_STRUCTURES, {
                filter: (s) => s.structureType === STRUCTURE_CONTAINER &&
                               s.store[RESOURCE_ENERGY] >= minTake &&
                               (!creep.room.controller || !s.pos.inRangeTo(creep.room.controller, 3))
            });

            if (containers.length > 0) {
                containers.sort((a, b) => b.store[RESOURCE_ENERGY] - a.store[RESOURCE_ENERGY]);
                if (creep.withdraw(containers[0], RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, containers[0], { visualizePathStyle: { stroke: '#ffaa00' } });
                }
            }
        }
    }
};
```

---

## FILE: `role.miner.js`

```javascript
/**
 * Module: role.miner
 * Responsibility: Assigns one stationary drop-miner per source, parking on its adjacent container without stalling if the tile is blocked.
 * How to use: Pass a Creep assigned the 'miner' role into run(creep).
 */
const logistics = require('lib.logistics');
const audio     = require('sys.audio');

function getAssignedSource(creep) {
    if (creep.memory.sourceId) {
        const cached = Game.getObjectById(creep.memory.sourceId);
        if (cached) return cached;
    }

    const sources = creep.room.find(FIND_SOURCES);
    if (sources.length === 0) return null;

    sources.sort((a, b) => a.pos.y - b.pos.y);

    const miners = Object.values(Game.creeps).filter((c) => c.memory.role === 'miner' && c.id !== creep.id);
    const northCount = miners.filter((c) => c.memory.sourceId === sources[0].id).length;

    const chosen = (northCount < 1 || sources.length === 1) ? sources[0] : sources[1];
    creep.memory.sourceId = chosen.id;
    return chosen;
}

module.exports = {
    run(creep) {
        const source = getAssignedSource(creep);
        if (!source) return;

        const container = source.pos.findInRange(FIND_STRUCTURES, 1, {
            filter: (s) => s.structureType === STRUCTURE_CONTAINER
        })[0];

        // Step onto the container when free, but never skip harvesting if already adjacent to the source
        if (container && !creep.pos.isEqualTo(container.pos)) {
            const occupied = container.pos.lookFor(LOOK_CREEPS).length > 0;
            if (!occupied) {
                logistics.moveTo(creep, container.pos, { visualizePathStyle: { stroke: '#ffaa00' } });
                if (!creep.pos.inRangeTo(source, 1)) return;
            }
        }

        const result = creep.harvest(source);
        if (result === ERR_NOT_IN_RANGE) {
            logistics.moveTo(creep, source, { visualizePathStyle: { stroke: '#ffaa00' } });
        } else if (result === OK) {
            creep.say('⛏️');
            audio.queue('harvest');
        }
    }
};
```

---

## FILE: `role.repairer.js`

```javascript
/**
 * Module: role.repairer
 * Responsibility: Repairs decaying roads and containers below 80% HP, delegating to role.builder when none need work.
 * How to use: Pass a Creep assigned the 'repairer' role into run(creep).
 */
const logistics   = require('lib.logistics');
const roleBuilder = require('role.builder');
const audio       = require('sys.audio');

module.exports = {
    run(creep) {
        const damaged = creep.room.find(FIND_STRUCTURES, {
            filter: (s) => (s.structureType === STRUCTURE_ROAD ||
                            s.structureType === STRUCTURE_CONTAINER) &&
                           s.hits < s.hitsMax * 0.8
        });

        if (damaged.length === 0) {
            roleBuilder.run(creep);
            return;
        }

        logistics.updateState(creep);

        if (creep.memory.working) {
            damaged.sort((a, b) => (a.hits / a.hitsMax) - (b.hits / b.hitsMax));
            const result = creep.repair(damaged[0]);
            if (result === ERR_NOT_IN_RANGE) {
                logistics.moveTo(creep, damaged[0], { visualizePathStyle: { stroke: '#ff5555' } });
            } else if (result === OK) {
                creep.say('🔧');
                audio.queue('build');
            }
        } else {
            logistics.acquireEnergy(creep);
        }
    }
};
```

---

## FILE: `role.upgrader.js`

```javascript
/**
 * Module: role.upgrader
 * Responsibility: Draws energy via lib.logistics and upgrades the Room Controller, emitting telemetry only on OK results.
 * How to use: Pass a Creep assigned the 'upgrader' role into run(creep).
 */
const logistics = require('lib.logistics');
const audio     = require('sys.audio');

module.exports = {
    run(creep) {
        logistics.updateState(creep);

        if (creep.memory.working) {
            const result = creep.upgradeController(creep.room.controller);
            if (result === ERR_NOT_IN_RANGE) {
                logistics.moveTo(creep, creep.room.controller, { visualizePathStyle: { stroke: '#ffffff' } });
            } else if (result === OK) {
                creep.say('⚡');
                audio.queue('upgrade');
            }
        } else {
            logistics.acquireEnergy(creep);
        }
    }
};
```

---

## FILE: `sys.audio.js`

```javascript
/**
 * Module: sys.audio
 * Responsibility: Counts game action events per tick up to patch voice limits and drives the hot-reloadable browser Web Audio synth.
 * How to use: Call queue(event) during the tick, flush() at the end of main.loop(), and toggle() (or global sfx()) to mute.
 */
const bank = require('audio.bank');

const SYNTH_BOOTSTRAP = `
<script>
(function() {
    if (document.body && !document.getElementById('screeps-sfx-toggle')) {
        const btn = document.createElement('button');
        btn.id = 'screeps-sfx-toggle';
        btn.textContent = 'SFX: ON';
        btn.style.cssText = 'position:fixed;bottom:48px;left:72px;z-index:99999;background:#1E1E2F;color:#5eead4;border:1px solid #5eead4;border-radius:0;padding:4px 8px;font:11px monospace;cursor:pointer;opacity:0.9;';
        btn.onclick = function() { if (window.screepsSfx) window.screepsSfx.toggle(); };
        document.body.appendChild(btn);
    }

    if (window.screepsSfx && window.screepsSfx.version === 2) return;

    const AC = window.AudioContext || window.webkitAudioContext;
    let ctx;
    let masterFilter;

    window.screepsSfx = {
        version: 2,
        muted: false,
        cfg: null,

        configure(cfg) {
            this.cfg = cfg;
            if (masterFilter && cfg && cfg.filterCutoff) {
                masterFilter.frequency.value = cfg.filterCutoff;
            }
        },

        toggle() {
            this.muted = !this.muted;
            if (!this.muted && ctx && ctx.state === 'suspended') {
                ctx.resume().catch(() => {});
            }
            const btn = document.getElementById('screeps-sfx-toggle');
            if (btn) {
                btn.textContent = this.muted ? 'SFX: OFF' : 'SFX: ON';
                btn.style.color = this.muted ? '#888' : '#5eead4';
                btn.style.borderColor = this.muted ? '#555' : '#5eead4';
            }
        },

        playVoice(k, voiceIndex) {
            if (this.muted || !this.cfg || !AC) return;
            const patch = this.cfg.sounds && this.cfg.sounds[k];
            if (!patch || !patch.enabled || !patch.notes) return;

            if (!ctx) {
                ctx = new AC();
                masterFilter = ctx.createBiquadFilter();
                masterFilter.type = 'lowpass';
                masterFilter.frequency.value = this.cfg.filterCutoff || 1200;
                masterFilter.Q.value = 0.7;
                masterFilter.connect(ctx.destination);
            }

            if (ctx.state === 'suspended') {
                ctx.resume().catch(() => {});
            }

            const jitter = patch.pitchJitter || 0;
            const randDrift = jitter > 0 ? 1 + (Math.random() * 2 - 1) * jitter : 1;

            // Alternate pitch up/down and stereo pan left/right for concurrent instances
            const sign = voiceIndex === 0 ? 0 : (voiceIndex % 2 === 1 ? 1 : -1);
            const tier = Math.ceil(voiceIndex / 2);
            const instanceShift = 1 + sign * tier * (patch.instanceDetune || 0);
            const pitchMult = randDrift * instanceShift;

            const masterVol = this.cfg.masterVolume !== undefined ? this.cfg.masterVolume : 0.06;
            const peak = Math.max(0.001, masterVol * (patch.gain || 0.5));

            let panner = null;
            if (ctx.createStereoPanner && voiceIndex > 0) {
                panner = ctx.createStereoPanner();
                panner.pan.value = Math.max(-0.7, Math.min(0.7, sign * 0.35 * tier));
                panner.connect(masterFilter);
            }
            const dest = panner || masterFilter;

            let offset = 0;
            patch.notes.forEach(([f1, f2, dur]) => {
                const o = ctx.createOscillator();
                const g = ctx.createGain();
                const t = ctx.currentTime + offset;

                o.type = patch.wave || 'sine';
                o.frequency.setValueAtTime(Math.max(20, f1 * pitchMult), t);
                o.frequency.exponentialRampToValueAtTime(Math.max(20, f2 * pitchMult), t + dur);

                const attack = Math.min(0.008, dur * 0.25);
                g.gain.setValueAtTime(0.0001, t);
                g.gain.linearRampToValueAtTime(peak, t + attack);
                g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

                o.connect(g);
                g.connect(dest);

                o.start(t);
                o.stop(t + dur + 0.005);

                offset += dur * 0.92;
            });
        },

        playBatch(entries) {
            const stagger = (this.cfg && this.cfg.staggerMs) || 50;
            let slot = 0;
            entries.forEach(([k, count]) => {
                for (let v = 0; v < count; v++) {
                    const delay = slot * stagger;
                    slot++;
                    setTimeout(() => this.playVoice(k, v), delay);
                }
            });
        }
    };
})();
</script>
`.replace(/\r?\n/g, '');

const tickCounts = new Map();

function isEnabled() {
    return Memory.audio !== false;
}

module.exports = {
    toggle() {
        Memory.audio = !isEnabled();
        if (!Memory.audio) {
            tickCounts.clear();
        }
        console.log('[sys.audio] ' + (Memory.audio ? 'ON' : 'OFF'));
        return Memory.audio;
    },

    queue(event) {
        if (!isEnabled()) return;
        const patch = bank.sounds && bank.sounds[event];
        if (!patch || !patch.enabled) return;

        const max = patch.maxVoices || 1;
        const current = tickCounts.get(event) || 0;
        if (current < max) {
            tickCounts.set(event, current + 1);
        }
    },

    flush() {
        if (!isEnabled() || tickCounts.size === 0) return;

        const payload = JSON.stringify(Array.from(tickCounts.entries()));
        const cfgPayload = JSON.stringify(bank);
        tickCounts.clear();

        if (typeof console.logUnsafe !== 'function') {
            console.log('[sys.audio] logUnsafe unavailable.');
            return;
        }

        console.logUnsafe(
            SYNTH_BOOTSTRAP +
            '<script>if(window.screepsSfx){window.screepsSfx.configure(' +
            cfgPayload +
            ');window.screepsSfx.playBatch(' +
            payload +
            ');}</script>'
        );
    }
};
```

---

## FILE: `sys.memory.js`

```javascript
/**
 * Module: sys.memory
 * Responsibility: Purges stale memory entries for creeps that no longer exist.
 * How to use: Call run() once at the start of every tick in main.
 */
module.exports = {
    run() {
        for (const name in Memory.creeps) {
            if (!Game.creeps[name]) {
                delete Memory.creeps[name];
            }
        }
    }
};
```

---

## FILE: `sys.spawner.js`

```javascript
/**
 * Module: sys.spawner
 * Responsibility: Audits live creep counts against config quotas and spawns full or fallback bodies in priority order.
 * How to use: Pass a Spawn object into run(spawn) each tick.
 */
const config = require('config');
const audio  = require('sys.audio');

const PART_COST = {
    [WORK]: 100,
    [CARRY]: 50,
    [MOVE]: 50,
    [ATTACK]: 80,
    [RANGED_ATTACK]: 150,
    [HEAL]: 250,
    [CLAIM]: 600,
    [TOUGH]: 10
};

function bodyCost(body) {
    return body.reduce((sum, part) => sum + (PART_COST[part] || 0), 0);
}

module.exports = {
    run(spawn) {
        if (!spawn || spawn.spawning) return;

        const creeps = Object.values(Game.creeps);

        for (const spec of config.roles) {
            const active = creeps.filter((c) => c.memory.role === spec.name);
            if (active.length < spec.target) {
                let chosenBody = spec.body;

                // If 0 creeps of a critical role exist and room energy is below full cost, use the 250-energy fallback
                if (active.length === 0 && spec.fallback && spawn.room.energyAvailable < bodyCost(spec.body)) {
                    chosenBody = spec.fallback;
                }

                const result = spawn.spawnCreep(chosenBody, `${spec.name}_${Game.time}`, {
                    memory: { role: spec.name, working: false }
                });

                if (result === OK) {
                    audio.queue('spawn');
                }
                break;
            }
        }
    }
};
```

---

## FILE: `sys.tower.js`

```javascript
/**
 * Module: sys.tower
 * Responsibility: Automates Tower defense against non-ally hostiles, heals damaged creeps, and repairs critical structures.
 * How to use: Pass a Room object into run(room) each tick.
 */
const config = require('config');
const audio  = require('sys.audio');

module.exports = {
    run(room) {
        if (!room) return;

        const towers = room.find(FIND_MY_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_TOWER
        });
        if (towers.length === 0) return;

        const hostiles = room.find(FIND_HOSTILE_CREEPS, {
            filter: (c) => !config.allies.includes(c.owner.username)
        });

        for (const tower of towers) {
            // 1. Engage non-ally hostiles
            if (hostiles.length > 0) {
                const target = tower.pos.findClosestByRange(hostiles);
                if (tower.attack(target) === OK) {
                    audio.queue('alert');
                }
                continue;
            }

            // 2. Heal injured friendly creeps
            const injured = tower.pos.findClosestByRange(FIND_MY_CREEPS, {
                filter: (c) => c.hits < c.hitsMax
            });
            if (injured) {
                tower.heal(injured);
                continue;
            }

            // 3. Emergency structure repair while keeping >500 reserve energy for defense
            if (tower.store[RESOURCE_ENERGY] > 500) {
                const critical = tower.pos.findClosestByRange(FIND_STRUCTURES, {
                    filter: (s) => (s.structureType === STRUCTURE_ROAD ||
                                    s.structureType === STRUCTURE_CONTAINER) &&
                                   s.hits < s.hitsMax * 0.5
                });
                if (critical) {
                    tower.repair(critical);
                }
            }
        }
    }
};
```
