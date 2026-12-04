/**
 * Module: role.helper
 * Responsibility: Travels to an ally's room to heal friendly creeps, kite/shoot hostiles, and repair damaged ramparts/walls.
 * How to use: Set ALLY_ROOM to your friend's room name and pass a Creep assigned the 'helper' role into run(creep).
 */
const config    = require('config');
const logistics = require('lib.logistics');
const audio     = require('sys.audio');

module.exports = {
    run(creep) {
        const targetRoom = config.allyRoom;
        if (!targetRoom) return;

        // 1. Travel to the ally's room first using multi-room RoomPosition pathing
        if (creep.room.name !== targetRoom) {
            const dest = new RoomPosition(25, 25, targetRoom);
            const res = logistics.moveTo(creep, dest, {
                reusePath: 20,
                visualizePathStyle: { stroke: '#38bdf8' }
            });
            if (res !== OK && res !== ERR_TIRED) {
                creep.say('⚠️' + res);
            }
            return;
        }

        // Keep off room border tiles so creeps don't bounce back out
        if (creep.pos.x === 0 || creep.pos.x === 49 || creep.pos.y === 0 || creep.pos.y === 49) {
            logistics.moveTo(creep, new RoomPosition(25, 25, targetRoom));
            return;
        }

        // 2. Always heal injured friendlies (yourself or allies) and move toward the most injured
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

        // 3. Engage non-ally hostiles from range 3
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
                // Back up if a melee attacker gets within 2 tiles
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

        // 4. Between waves, gather energy in ally room and support ally economy
        if (creep.getActiveBodyparts(WORK) > 0 && creep.getActiveBodyparts(CARRY) > 0) {
            logistics.updateState(creep);

            if (creep.memory.working) {
                // Priority 1: Fill ally spawn/extensions (keeps ally alive)
                let target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                    filter: (s) => (s.structureType === STRUCTURE_SPAWN ||
                                    s.structureType === STRUCTURE_EXTENSION) &&
                                   s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
                });

                // Priority 2: Fill ally towers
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

                // Priority 3: Repair weak ramparts/walls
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
                // Gather energy: dropped → containers → harvest source directly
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

                // Harvest source directly — the critical fallback when ally has no economy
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