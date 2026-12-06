/**
 * Module: sys.epoch
 * Responsibility: Append-only progression epoch registry (RCL 1-3+) with emergency overlays and per-epoch behavior policies.
 * How to use: Call run(room) once per tick in main.js; read getRoles(room) in sys.spawner.js and getPolicy(room) in logistics/roles.
 */
const config = require('config');

const DANGER_PARTS = [ATTACK, RANGED_ATTACK, WORK, CLAIM];

// Append new progression milestones to the bottom of EPOCHS without altering earlier entries.
const EPOCHS = [
    {
        id: 'E1_RCL2_BOOTSTRAP',
        enterWhen: () => true,
        policy: {
            minReserve: 50,
            allowDirectHarvest: true,
            buildPriority: [STRUCTURE_EXTENSION, STRUCTURE_CONTAINER],
            rampartTarget: 0,
            allowHelper: true
        },
        roles: [
            // miner/hauler targets swapped from the prior 2/3 split (live tuning,
            // uncommitted by design -- TODO: note the reasoning here when settled)
            { name: 'miner',    target: 4, body: [WORK, WORK, MOVE], fallback: [WORK, WORK, MOVE] },
            { name: 'hauler',   target: 2, body: [CARRY, CARRY, CARRY, MOVE, MOVE], fallback: [CARRY, CARRY, MOVE] },
            { name: 'upgrader', target: 1, body: [WORK, WORK, CARRY, MOVE], fallback: [WORK, CARRY, MOVE] },
            { name: 'helper',   target: 1, body: [WORK, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, MOVE, MOVE] },
            { name: 'builder',  target: 2, body: [WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, MOVE] },
            { name: 'repairer', target: 1, body: [WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, MOVE] }
        ]
    },
    {
        id: 'E2_RCL2_SCALED',
        enterWhen: (room, ctx) => ctx.rcl >= 2 && ctx.cap >= 550,
        policy: {
            minReserve: 200,
            allowDirectHarvest: false,
            buildPriority: [STRUCTURE_EXTENSION, STRUCTURE_CONTAINER, STRUCTURE_RAMPART],
            rampartTarget: 50000,
            allowHelper: true
        },
        roles: [
            { name: 'miner',    target: 2, body: [WORK, WORK, WORK, WORK, WORK, MOVE], fallback: [WORK, WORK, MOVE] },
            { name: 'hauler',   target: 4, body: [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE], fallback: [CARRY, CARRY, CARRY, MOVE, MOVE] },
            { name: 'helper',   target: 1, body: [WORK, CARRY, RANGED_ATTACK, MOVE, MOVE, MOVE], fallback: [WORK, CARRY, MOVE, MOVE] },
            { name: 'upgrader', target: 2, body: [WORK, WORK, WORK, CARRY, MOVE, MOVE], fallback: [WORK, WORK, CARRY, MOVE] },
            { name: 'builder',  target: 2, body: [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] },
            { name: 'repairer', target: 1, body: [WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] }
        ]
    },
    {
        id: 'E3_RCL3_FORTIFY',
        enterWhen: (room, ctx) => ctx.rcl >= 3,
        policy: {
            minReserve: 250,
            allowDirectHarvest: false,
            buildPriority: [STRUCTURE_TOWER, STRUCTURE_EXTENSION, STRUCTURE_CONTAINER, STRUCTURE_RAMPART],
            rampartTarget: 150000,
            allowHelper: true
        },
        roles: [
            { name: 'miner',    target: 2, body: [WORK, WORK, WORK, WORK, WORK, MOVE], fallback: [WORK, WORK, MOVE] },
            { name: 'hauler',   target: 4, body: [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE], fallback: [CARRY, CARRY, CARRY, MOVE, MOVE] },
            { name: 'builder',  target: 2, body: [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] },
            { name: 'helper',   target: 1, body: [WORK, CARRY, RANGED_ATTACK, MOVE, MOVE, MOVE], fallback: [WORK, CARRY, MOVE, MOVE] },
            { name: 'upgrader', target: 1, body: [WORK, WORK, WORK, CARRY, MOVE, MOVE], fallback: [WORK, WORK, CARRY, MOVE] },
            { name: 'repairer', target: 1, body: [WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] }
        ]
    },
    {
        id: 'E4_RCL3_ACTIVE',
        enterWhen: (room, ctx) => ctx.rcl >= 3 && ctx.towers > 0,
        policy: {
            minReserve: 300,
            allowDirectHarvest: false,
            buildPriority: [STRUCTURE_TOWER, STRUCTURE_EXTENSION, STRUCTURE_RAMPART, STRUCTURE_CONTAINER],
            rampartTarget: 300000,
            allowHelper: true
        },
        roles: [
            { name: 'miner',    target: 2, body: [WORK, WORK, WORK, WORK, WORK, MOVE], fallback: [WORK, WORK, MOVE] },
            { name: 'hauler',   target: 4, body: [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE], fallback: [CARRY, CARRY, CARRY, MOVE, MOVE] },
            { name: 'helper',   target: 1, body: [WORK, CARRY, RANGED_ATTACK, MOVE, MOVE, MOVE], fallback: [WORK, CARRY, MOVE, MOVE] },
            { name: 'upgrader', target: 4, body: [WORK, WORK, WORK, WORK, WORK, CARRY, MOVE, MOVE], fallback: [WORK, WORK, CARRY, MOVE] },
            { name: 'builder',  target: 1, body: [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] },
            { name: 'repairer', target: 1, body: [WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] }
        ]
    },
    {
        id: 'E5_RCL4_STORAGE',
        enterWhen: (room, ctx) => ctx.rcl >= 4,
        policy: {
            minReserve: 500,
            allowDirectHarvest: false,
            buildPriority: [STRUCTURE_STORAGE, STRUCTURE_TOWER, STRUCTURE_EXTENSION, STRUCTURE_RAMPART, STRUCTURE_CONTAINER],
            rampartTarget: 500000,
            allowHelper: true,
            reserveBands: { recovery: 5000, stabilize: 25000, grow: 50000, surplus: 100000 }
        },
        roles: [
            { name: 'miner',    target: 2, body: [WORK, WORK, WORK, WORK, WORK, MOVE], fallback: [WORK, WORK, MOVE] },
            { name: 'hauler',   target: 4, body: [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE], fallback: [CARRY, CARRY, CARRY, MOVE, MOVE] },
            { name: 'helper',   target: 1, body: [WORK, CARRY, RANGED_ATTACK, MOVE, MOVE, MOVE], fallback: [WORK, CARRY, MOVE, MOVE] },
            { name: 'upgrader', target: 4, body: [WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE], fallback: [WORK, WORK, CARRY, MOVE] },
            { name: 'builder',  target: 2, body: [WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] },
            { name: 'repairer', target: 1, body: [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] }
        ]
    },
    {
        // Remote income is confirmed by demonstrated deliveries, not by the
        // authorization flag alone. Requires evidence (>= 5000 energy delivered
        // home) and meaningful reserves. A persistent flag provides hysteresis:
        // once unlocked, E6 remains active until storage crashes below 3000.
        id: 'E6_RCL4_REMOTE_INCOME',
        enterWhen: (room, ctx) => {
            if (ctx.rcl < 4 || !room.storage) return false;
            const stored = room.storage.store[RESOURCE_ENERGY];
            if (stored >= 10000 && (Memory._remoteDelivered || 0) >= 5000) {
                Memory._e6Active = true;
            }
            if (Memory._e6Active && stored < 3000) {
                Memory._e6Active = false;
            }
            return Memory._e6Active === true;
        },
        policy: {
            minReserve: 1500,
            allowDirectHarvest: false,
            buildPriority: [STRUCTURE_STORAGE, STRUCTURE_TOWER, STRUCTURE_EXTENSION, STRUCTURE_RAMPART, STRUCTURE_CONTAINER],
            rampartTarget: 750000,
            allowHelper: true,
            reserveBands: { recovery: 10000, stabilize: 50000, grow: 100000, surplus: 200000 }
        },
        roles: [
            { name: 'miner',    target: 2, body: [WORK, WORK, WORK, WORK, WORK, MOVE], fallback: [WORK, WORK, MOVE] },
            { name: 'hauler',   target: 5, body: [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE], fallback: [CARRY, CARRY, CARRY, MOVE, MOVE] },
            { name: 'helper',   target: 1, body: [WORK, CARRY, RANGED_ATTACK, MOVE, MOVE, MOVE], fallback: [WORK, CARRY, MOVE, MOVE] },
            { name: 'upgrader', target: 6, body: [WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE], fallback: [WORK, WORK, CARRY, MOVE] },
            { name: 'builder',  target: 2, body: [WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] },
            { name: 'repairer', target: 1, body: [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE], fallback: [WORK, CARRY, CARRY, MOVE, MOVE] }
        ]
    }
];

const RECOVERY_OVERRIDE = {
    id: 'O0_WIPE_RECOVERY',
    policy: {
        minReserve: 20,
        allowDirectHarvest: true,
        buildPriority: [STRUCTURE_EXTENSION, STRUCTURE_CONTAINER],
        rampartTarget: 0,
        allowHelper: false
    },
    roles: [
        { name: 'miner',  target: 1, body: [WORK, WORK, MOVE], fallback: [WORK, WORK, MOVE] },
        { name: 'hauler', target: 1, body: [CARRY, CARRY, CARRY, MOVE, MOVE], fallback: [CARRY, CARRY, MOVE] }
    ]
};

function helperTarget() {
    const rooms = (Memory.allyRooms || []).length;
    return Math.max(rooms, 1);
}

let tickCache = {};
let cacheTime = -1;

function minerTarget(room) {
    const sources = room.find(FIND_SOURCES);
    const cap = room.energyCapacityAvailable;
    if (cap >= 550) return sources.length;
    let total = 0;
    const terrain = room.getTerrain();
    for (const source of sources) {
        let openTiles = 0;
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue;
                const x = source.pos.x + dx;
                const y = source.pos.y + dy;
                if (x < 1 || x > 48 || y < 1 || y > 48) continue;
                if (terrain.get(x, y) !== TERRAIN_MASK_WALL) openTiles++;
            }
        }
        const workParts = cap >= 300 ? 2 : 1;
        const minersNeeded = Math.min(Math.ceil(10 / (workParts * 2)), openTiles);
        total += minersNeeded;
    }
    return total;
}

function controllerBoxEnergy(room) {
    if (!room.controller) return 0;
    const box = room.controller.pos.findInRange(FIND_STRUCTURES, 3, {
        filter: s => s.structureType === STRUCTURE_CONTAINER
    })[0];
    return box ? box.store[RESOURCE_ENERGY] : 0;
}

function buildContext(room) {
    // Colony workforce only. An independently controlled body must not count
    // toward ctx.creeps, or a lone survivor suppresses RECOVERY_OVERRIDE.
    const creeps = Object.values(Game.creeps).filter(
        (c) => config.isColonyCreep(c) && (!c.memory.homeRoom || c.memory.homeRoom === room.name)
    );
    const miners = creeps.filter((c) => c.memory.role === 'miner').length;
    const haulers = creeps.filter((c) => c.memory.role === 'hauler').length;
    const towers = room.find(FIND_MY_STRUCTURES, {
        filter: (s) => s.structureType === STRUCTURE_TOWER
    }).length;
    const armedHostiles = room.find(FIND_HOSTILE_CREEPS, {
        filter: (c) => !config.allies.includes(c.owner.username) &&
                       c.body.some((p) => p.hits > 0 && DANGER_PARTS.includes(p.type))
    }).length;

    const ctrl = room.controller;
    const downgradeCritical = Boolean(
        ctrl &&
        ctrl.my &&
        !ctrl.upgradeBlocked &&
        ctrl.ticksToDowngrade < 4000
    );

    const respawnProtected = Boolean(Memory.respawnBoost);

    return {
        creeps: creeps.length,
        miners,
        haulers,
        towers,
        armedHostiles,
        downgradeCritical,
        respawnProtected,
        rcl: ctrl ? ctrl.level : 1,
        cap: room.energyCapacityAvailable,
        boxEnergy: controllerBoxEnergy(room)
    };
}

function resolve(room) {
    if (cacheTime !== Game.time) {
        tickCache = {};
        cacheTime = Game.time;
    }
    if (tickCache[room.name]) return tickCache[room.name];

    const ctx = buildContext(room);
    let base = EPOCHS[0];
    for (let i = EPOCHS.length - 1; i >= 0; i--) {
        if (EPOCHS[i].enterWhen(room, ctx)) {
            base = EPOCHS[i];
            break;
        }
    }

    let active;
    if (ctx.creeps === 0) {
        active = {
            id: RECOVERY_OVERRIDE.id,
            baseId: base.id,
            policy: RECOVERY_OVERRIDE.policy,
            roles: RECOVERY_OVERRIDE.roles
        };
    } else if (ctx.miners === 0 || ctx.haulers === 0) {
        const urgent = [];
        if (ctx.miners === 0) {
            urgent.push(base.roles.find(r => r.name === 'miner') || RECOVERY_OVERRIDE.roles[0]);
        }
        if (ctx.haulers === 0) {
            urgent.push(base.roles.find(r => r.name === 'hauler') || RECOVERY_OVERRIDE.roles[1]);
        }
        active = {
            id: base.id,
            baseId: base.id,
            policy: base.policy,
            roles: urgent.concat(base.roles)
        };
    } else if (ctx.armedHostiles > 0) {
        active = {
            id: 'O1_SIEGE_ALERT',
            baseId: base.id,
            policy: Object.assign({}, base.policy, {
                allowHelper: false,
                rampartTarget: Math.max(base.policy.rampartTarget, 300000)
            }),
            roles: base.roles
        };
    } else {
        active = {
            id: base.id,
            baseId: base.id,
            policy: base.policy,
            roles: base.roles
        };
    }

    if (ctx.downgradeCritical && ctx.creeps > 0) {
        const boosted = active.roles.map(r => {
            if (r.name === 'upgrader') {
                return Object.assign({}, r, { target: r.target + 1 });
            }
            return r;
        });
        const hasUpgrader = boosted.some(r => r.name === 'upgrader');
        if (!hasUpgrader) {
            boosted.unshift({ name: 'upgrader', target: 1, body: [WORK, CARRY, MOVE], fallback: [WORK, CARRY, MOVE] });
        }
        active = Object.assign({}, active, { roles: boosted });
    }

    if (ctx.respawnProtected && ctx.creeps > 0) {
        // GROWTH must not override SIEGE: if we are already in a siege overlay,
        // preserve at least one repairer and the existing rampartTarget so that
        // defenders can maintain ramparts during the boost period.
        const underSiege = active.id === 'O1_SIEGE_ALERT';
        const boomExtra = 2 + Math.floor(Math.max(0, ctx.boxEnergy - 1000) / 500);
        const boomCap = 9;
        const boosted = active.roles.map(r => {
            if (r.name === 'upgrader') return Object.assign({}, r, { target: Math.min(r.target + boomExtra, boomCap) });
            if (r.name === 'builder') return Object.assign({}, r, { target: Math.max(r.target, 2) });
            if (r.name === 'repairer') return Object.assign({}, r, { target: underSiege ? Math.max(r.target, 1) : 0 });
            if (r.name === 'helper') return Object.assign({}, r, { target: 0 });
            return r;
        });
        active = Object.assign({}, active, {
            id: active.id + '_BOOST',
            roles: boosted,
            policy: Object.assign({}, active.policy, {
                allowHelper: false,
                rampartTarget: underSiege ? active.policy.rampartTarget : 0
            })
        });
    }

    const mt = minerTarget(room);
    if (mt !== 2) {
        active = Object.assign({}, active, {
            roles: active.roles.map(r => r.name === 'miner' ? Object.assign({}, r, { target: mt }) : r)
        });
    }

    const ht = helperTarget();
    if (!ctx.respawnProtected) {
        active = Object.assign({}, active, {
            roles: active.roles.map(r => r.name === 'helper' ? Object.assign({}, r, { target: ht }) : r)
        });
    }

    // Enforce reserve bands: scale upgrader targets relative to storage level.
    // Without storage the buffer cannot be measured; skip silently.
    // downgradeCritical overlay adds +1 upgrader independently and is not affected.
    const rBands = active.policy.reserveBands;
    if (rBands && room.storage) {
        const stored = room.storage.store[RESOURCE_ENERGY];
        let scale;
        if (stored < rBands.recovery)    scale = 0;
        else if (stored < rBands.stabilize) scale = 0.5;
        else if (stored < rBands.grow)   scale = 0.75;
        else                              scale = 1;
        if (scale < 1) {
            active = Object.assign({}, active, {
                roles: active.roles.map(r => {
                    if (r.name !== 'upgrader') return r;
                    return Object.assign({}, r, { target: Math.floor(r.target * scale) });
                })
            });
        }
    }

    tickCache[room.name] = active;
    return active;
}

module.exports = {
    run(room) {
        if (!room) return null;
        const state = resolve(room);
        if (room.memory.epoch !== state.id) {
            console.log(`[sys.epoch] ${room.name}: ${room.memory.epoch || 'INIT'} -> ${state.id} (tier: ${state.baseId})`);
            room.memory.epoch = state.id;
        }
        room.memory.epochBase = state.baseId;
        return state;
    },

    getRoles(room) {
        if (!room) return EPOCHS[0].roles;
        return resolve(room).roles;
    },

    getPolicy(room) {
        if (!room) return EPOCHS[0].policy;
        return resolve(room).policy;
    }
};
