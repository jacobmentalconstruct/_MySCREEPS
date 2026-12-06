/**
 * Module: role.hauler
 * Responsibility: Collects energy from assigned home containers (one hauler per source) or dropped piles,
 *   with a reservation lock so multiple haulers never converge on the same container.
 * How to use: Pass a Creep assigned the 'hauler' role into run(creep).
 */
const logistics = require('lib.logistics');

function sourceContainers(room) {
    return room.find(FIND_STRUCTURES, {
        filter: s => s.structureType === STRUCTURE_CONTAINER &&
                     (!room.controller || !s.pos.inRangeTo(room.controller, 3))
    });
}

// Assign the least-contested source container as this hauler's home.
function assignHome(creep) {
    const containers = sourceContainers(creep.room);
    if (containers.length === 0) return;

    const tally = {};
    for (const c of containers) tally[c.id] = 0;
    for (const c of Object.values(Game.creeps)) {
        if (c.memory.role === 'hauler' && c.id !== creep.id && tally[c.memory.homeContainer] !== undefined) {
            tally[c.memory.homeContainer]++;
        }
    }
    containers.sort((a, b) => tally[a.id] - tally[b.id]);
    creep.memory.homeContainer = containers[0].id;
}

module.exports = {
    run(creep) {
        logistics.updateState(creep);

        // Release reservation when switching to delivery mode.
        if (creep.memory.working) delete creep.memory.targetContainer;

        // Invalidate home if the container was destroyed.
        if (creep.memory.homeContainer && !Game.getObjectById(creep.memory.homeContainer)) {
            delete creep.memory.homeContainer;
        }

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

            // Priority 3: Storage
            if (!target && creep.room.storage && creep.room.storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
                target = creep.room.storage;
            }

            // Priority 4: Dedicated Controller-side container (within range 3 of Controller)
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
                if (creep.pickup(dropped[0]) === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, dropped[0], { visualizePathStyle: { stroke: '#ffaa00' } });
                }
                return;
            }

            // 2. Assign home container on first run (one hauler per source container).
            if (!creep.memory.homeContainer) assignHome(creep);

            // Build the set of containers already claimed by other haulers this tick.
            const claimed = new Set(
                Object.values(Game.creeps)
                    .filter(c => c.memory.role === 'hauler' && c.id !== creep.id && c.memory.targetContainer)
                    .map(c => c.memory.targetContainer)
            );

            const allSource = sourceContainers(creep.room);
            const available = allSource.filter(s => s.store[RESOURCE_ENERGY] >= minTake);

            // Pick: home first → unclaimed fallback → any with energy → low-energy fallback.
            let pick = available.find(c => c.id === creep.memory.homeContainer) ||
                       available.find(c => !claimed.has(c.id)) ||
                       (available.sort((a, b) => b.store[RESOURCE_ENERGY] - a.store[RESOURCE_ENERGY]), available[0]) ||
                       null;

            // Low-energy fallback: containers just built start empty; accept any energy > 0
            // so haulers don't freeze during the transition from drop-mining to container-mining.
            if (!pick) {
                const trickle = allSource.filter(s => s.store[RESOURCE_ENERGY] > 0);
                trickle.sort((a, b) => b.store[RESOURCE_ENERGY] - a.store[RESOURCE_ENERGY]);
                pick = trickle.find(c => c.id === creep.memory.homeContainer) ||
                       trickle.find(c => !claimed.has(c.id)) ||
                       trickle[0] || null;
            }

            if (pick) {
                creep.memory.targetContainer = pick.id;
                if (creep.withdraw(pick, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                    if (!logistics.shouldHold(creep, pick.pos, 1, 2)) {
                        logistics.moveTo(creep, pick, { visualizePathStyle: { stroke: '#ffaa00' } });
                    }
                }
            } else if (allSource.length > 0) {
                // No energy anywhere yet — stay near home container so haulers are in position
                // when miners start filling it rather than idling across the room.
                const idle = allSource.find(c => c.id === creep.memory.homeContainer) || allSource[0];
                if (!creep.pos.inRangeTo(idle, 1) && !logistics.shouldHold(creep, idle.pos, 1, 2)) {
                    logistics.moveTo(creep, idle, { visualizePathStyle: { stroke: '#555555' } });
                }
                delete creep.memory.targetContainer;
            }
        }
    }
};
