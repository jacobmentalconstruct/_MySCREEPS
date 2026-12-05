/**
 * Module: role.helper
 * Responsibility: Travels to ally rooms to heal friendlies, fight hostiles, and support economy.
 * Auto-targets neediest ally room, or manual override via Memory.allyRoom.
 * How to use: Set Memory.allyRooms = ['W23S22','W21S23'] and pass a 'helper' creep into run(creep).
 */
const config    = require('config');
const logistics = require('lib.logistics');
const audio     = require('sys.audio');

function scoreRoom(roomName) {
    const intel = (Memory.allyIntel || {})[roomName];
    if (!intel) return 50;
    let score = 0;
    if (intel.threats > 0) score += 100 + intel.threats * 20;
    if (intel.hasClaim) score += 200;
    if (intel.spawnHurt) score += 80;
    if (intel.lowEnergy) score += 30;
    score -= Math.min(Game.time - (intel.tick || 0), 500) * 0.1;
    return score;
}

function pickTargetRoom(creep) {
    const override = config.allyRoom;
    if (override) return override;

    const rooms = config.allyRooms;
    if (rooms.length === 0) return null;
    if (rooms.length === 1) return rooms[0];

    const helpers = Object.values(Game.creeps).filter(c => c.memory.role === 'helper');
    const assigned = {};
    for (const r of rooms) assigned[r] = 0;
    for (const h of helpers) {
        if (h.name !== creep.name && h.memory.helperTarget && assigned[h.memory.helperTarget] !== undefined) {
            assigned[h.memory.helperTarget]++;
        }
    }

    const uncovered = rooms.filter(r => assigned[r] === 0);
    if (uncovered.length > 0) {
        uncovered.sort((a, b) => scoreRoom(b) - scoreRoom(a));
        return uncovered[0];
    }

    rooms.sort((a, b) => scoreRoom(b) - scoreRoom(a));
    return rooms[0];
}

function recordIntel(room) {
    if (!Memory.allyIntel) Memory.allyIntel = {};
    const hostiles = room.find(FIND_HOSTILE_CREEPS, {
        filter: c => !config.allies.includes(c.owner.username)
    });
    const spawns = room.find(FIND_STRUCTURES, {
        filter: s => s.structureType === STRUCTURE_SPAWN
    });
    Memory.allyIntel[room.name] = {
        tick: Game.time,
        threats: hostiles.length,
        hasClaim: hostiles.some(h => h.body.some(p => p.hits > 0 && p.type === CLAIM)),
        spawnHurt: spawns.some(s => s.hits < s.hitsMax),
        lowEnergy: room.energyAvailable < 100,
        spawnCount: spawns.length
    };
}

module.exports = {
    run(creep) {
        if (!creep.memory.helperTarget || Game.time % 50 === 0) {
            creep.memory.helperTarget = pickTargetRoom(creep);
        }
        const targetRoom = creep.memory.helperTarget;
        if (!targetRoom) return;

        if (creep.room.name !== targetRoom) {
            const dest = new RoomPosition(25, 25, targetRoom);
            const res = logistics.moveTo(creep, dest, {
                reusePath: 20,
                visualizePathStyle: { stroke: '#38bdf8' }
            });
            if (res !== OK && res !== ERR_TIRED) {
                creep.say('>' + targetRoom.slice(-4));
            }
            return;
        }

        recordIntel(creep.room);

        if (creep.pos.x === 0 || creep.pos.x === 49 || creep.pos.y === 0 || creep.pos.y === 49) {
            logistics.moveTo(creep, new RoomPosition(25, 25, targetRoom));
            return;
        }

        if (creep.getActiveBodyparts(HEAL) > 0) {
            const injured = creep.room.find(FIND_CREEPS, {
                filter: (c) => (c.my || config.allies.includes(c.owner.username)) && c.hits < c.hitsMax
            });
            if (injured.length > 0) {
                injured.sort((a, b) => (a.hits / a.hitsMax) - (b.hits / b.hitsMax));
                const patient = injured[0];
                if (creep.pos.inRangeTo(patient, 1)) {
                    creep.heal(patient);
                } else {
                    creep.rangedHeal(patient);
                    logistics.moveTo(creep, patient, { visualizePathStyle: { stroke: '#4ade80' } });
                }
                return;
            }
        }

        const hostiles = creep.room.find(FIND_HOSTILE_CREEPS, {
            filter: (c) => !config.allies.includes(c.owner.username)
        });

        if (hostiles.length > 0 && creep.getActiveBodyparts(RANGED_ATTACK) > 0) {
            const target = creep.pos.findClosestByRange(hostiles);
            const dist = creep.pos.getRangeTo(target);

            if (dist <= 3) {
                if (creep.rangedAttack(target) === OK) {
                    audio.queue('alert');
                }
                if (dist <= 2 && target.getActiveBodyparts(ATTACK) > 0) {
                    const fleePath = PathFinder.search(creep.pos, { pos: target.pos, range: 4 }, { flee: true });
                    if (fleePath.path.length > 0) {
                        creep.moveByPath(fleePath.path);
                    }
                }
            } else {
                logistics.moveTo(creep, target, { range: 3, visualizePathStyle: { stroke: '#ef4444' } });
            }
            return;
        }

        if (creep.getActiveBodyparts(WORK) > 0 && creep.getActiveBodyparts(CARRY) > 0) {
            logistics.updateState(creep);

            if (creep.memory.working) {
                let target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                    filter: (s) => (s.structureType === STRUCTURE_SPAWN ||
                                    s.structureType === STRUCTURE_EXTENSION) &&
                                   s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
                });

                if (!target) {
                    target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                        filter: (s) => s.structureType === STRUCTURE_TOWER &&
                                       s.store.getFreeCapacity(RESOURCE_ENERGY) > 100
                    });
                }

                if (target) {
                    if (creep.transfer(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                        logistics.moveTo(creep, target, { visualizePathStyle: { stroke: '#38bdf8' } });
                    }
                    return;
                }

                const defenses = creep.room.find(FIND_STRUCTURES, {
                    filter: (s) => (s.structureType === STRUCTURE_RAMPART || s.structureType === STRUCTURE_WALL) &&
                                   s.hits < 50000
                });
                if (defenses.length > 0) {
                    defenses.sort((a, b) => a.hits - b.hits);
                    if (creep.repair(defenses[0]) === ERR_NOT_IN_RANGE) {
                        logistics.moveTo(creep, defenses[0], { visualizePathStyle: { stroke: '#00ff88' } });
                    }
                }
            } else {
                const dropped = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
                    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= 30
                });
                if (dropped) {
                    if (creep.pickup(dropped) === ERR_NOT_IN_RANGE) {
                        logistics.moveTo(creep, dropped, { visualizePathStyle: { stroke: '#ffaa00' } });
                    }
                    return;
                }

                const box = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                    filter: (s) => s.structureType === STRUCTURE_CONTAINER && s.store[RESOURCE_ENERGY] >= 50
                });
                if (box) {
                    if (creep.withdraw(box, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                        logistics.moveTo(creep, box, { visualizePathStyle: { stroke: '#ffaa00' } });
                    }
                    return;
                }

                const source = creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE);
                if (source) {
                    if (creep.harvest(source) === ERR_NOT_IN_RANGE) {
                        logistics.moveTo(creep, source, { visualizePathStyle: { stroke: '#ffaa00' } });
                    }
                }
            }
        }
    }
};
