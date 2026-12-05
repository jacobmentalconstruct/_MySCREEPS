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

            // 1. Pick up biggest dropped energy pile first
            const dropped = creep.room.find(FIND_DROPPED_RESOURCES, {
                filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= minTake
            });
            if (dropped.length > 0) {
                dropped.sort((a, b) => b.amount - a.amount);
                const target = dropped[0];
                if (creep.pickup(target) === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, target, { visualizePathStyle: { stroke: '#ffaa00' } });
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