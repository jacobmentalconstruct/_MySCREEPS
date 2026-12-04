/**
 * Module: sys.intel
 * Responsibility: Per-tick game state snapshot to Memory.intel with rolling history in Memory.intelLog.
 * How to use: Call run(room) once per tick in main.js. Read Memory.intel for current state, Memory.intelLog for history. Use global.intel() in console.
 */
const config = require('config');

const LOG_SIZE = 50;
const SAMPLE_INTERVAL = 10;

module.exports = {
    run(room) {
        if (!room || !room.controller) return;

        const ctrl = room.controller;
        const creeps = Object.values(Game.creeps);
        const counts = {};
        for (const c of creeps) {
            const r = c.memory.role || 'unknown';
            counts[r] = (counts[r] || 0) + 1;
        }

        const hostiles = room.find(FIND_HOSTILE_CREEPS, {
            filter: c => !config.allies.includes(c.owner.username)
        });
        const threatUsers = [...new Set(hostiles.map(c => c.owner.username))];
        const hasClaim = hostiles.some(c => c.body.some(p => p.hits > 0 && p.type === CLAIM));

        let allyInfo = null;
        const allyRoom = Game.rooms[config.allyRoom];
        if (allyRoom) {
            const allyCreeps = allyRoom.find(FIND_CREEPS, {
                filter: c => config.allies.includes(c.owner.username)
            });
            const allySpawn = allyRoom.find(FIND_STRUCTURES, {
                filter: s => s.structureType === STRUCTURE_SPAWN
            });
            const allyTower = allyRoom.find(FIND_STRUCTURES, {
                filter: s => s.structureType === STRUCTURE_TOWER
            });
            allyInfo = {
                room: config.allyRoom,
                visible: true,
                creepCount: allyCreeps.length,
                spawnExists: allySpawn.length > 0,
                towerExists: allyTower.length > 0
            };
        } else {
            allyInfo = { room: config.allyRoom, visible: false };
        }

        let events = [];
        if (typeof room.getEventLog === 'function') {
            const log = room.getEventLog(false);
            events = log.filter(e =>
                e.event === EVENT_ATTACK ||
                e.event === EVENT_OBJECT_DESTROYED
            ).map(e => ({
                event: e.event,
                type: e.data ? e.data.type : undefined,
                target: e.objectId
            }));
        }

        const snapshot = {
            tick: Game.time,
            rcl: ctrl.level,
            rclProgress: ctrl.progress + '/' + ctrl.progressTotal,
            ticksToDowngrade: ctrl.ticksToDowngrade,
            safeMode: ctrl.safeMode || 0,
            safeModeAvail: ctrl.safeModeAvailable || 0,
            epoch: room.memory.epoch || 'INIT',
            energy: {
                available: room.energyAvailable,
                capacity: room.energyCapacityAvailable
            },
            creeps: counts,
            creepTotal: creeps.length,
            threats: {
                count: hostiles.length,
                usernames: threatUsers,
                hasClaim: hasClaim
            },
            ally: allyInfo,
            events: events
        };

        Memory.intel = snapshot;

        if (Game.time % SAMPLE_INTERVAL === 0) {
            if (!Memory.intelLog) Memory.intelLog = [];
            Memory.intelLog.push(snapshot);
            if (Memory.intelLog.length > LOG_SIZE) {
                Memory.intelLog = Memory.intelLog.slice(-LOG_SIZE);
            }
        }
    }
};

global.intel = function () {
    const s = Memory.intel;
    if (!s) return 'No intel snapshot yet.';
    const lines = [
        `=== Intel @ tick ${s.tick} ===`,
        `RCL: ${s.rcl}  Progress: ${s.rclProgress}  Downgrade: ${s.ticksToDowngrade}`,
        `SafeMode: ${s.safeMode > 0 ? s.safeMode + ' ticks' : 'OFF'} (${s.safeModeAvail} available)`,
        `Epoch: ${s.epoch}`,
        `Energy: ${s.energy.available}/${s.energy.capacity}`,
        `Creeps (${s.creepTotal}): ${Object.entries(s.creeps).map(([r, n]) => r + ':' + n).join(' ')}`,
        `Threats: ${s.threats.count}${s.threats.hasClaim ? ' [CLAIM!]' : ''} ${s.threats.usernames.join(',')}`,
        `Ally (${s.ally.room}): ${s.ally.visible ? 'visible' : 'no vision'}${s.ally.visible ? ' creeps:' + s.ally.creepCount + ' spawn:' + s.ally.spawnExists + ' tower:' + s.ally.towerExists : ''}`,
        s.events.length > 0 ? `Events: ${s.events.length} combat events this tick` : ''
    ];
    return lines.filter(Boolean).join('\n');
};
