/**
 * Module: role.rhauler
 * Responsibility: Hauls energy from a remote room's containers/drops back to the home room's storage or spawn.
 * How to use: Set Memory.remoteRoom. Creep auto-spawns from main.js.
 */
const logistics = require('lib.logistics');

module.exports = {
    run(creep) {
        const targetRoom = creep.memory.targetRoom;
        const homeRoom = creep.memory.homeRoom;
        if (!targetRoom || !homeRoom) return;

        // Retreat from dangerous hostiles while in the remote room.
        if (creep.room.name === targetRoom) {
            const danger = creep.room.find(FIND_HOSTILE_CREEPS, {
                filter: c => c.body.some(p => p.hits > 0 &&
                    (p.type === ATTACK || p.type === RANGED_ATTACK))
            });
            if (danger.length > 0) {
                const exit = creep.room.findExitTo(homeRoom);
                const exitPos = creep.pos.findClosestByPath(exit);
                if (exitPos) creep.moveTo(exitPos, { visualizePathStyle: { stroke: '#ff0000' } });
                return;
            }
        }

        logistics.updateState(creep);

        if (creep.memory.working) {
            if (creep.room.name !== homeRoom) {
                const exit = creep.room.findExitTo(homeRoom);
                const exitPos = creep.pos.findClosestByPath(exit);
                if (exitPos) {
                    creep.moveTo(exitPos, { visualizePathStyle: { stroke: '#ffffff' } });
                }
                return;
            }

            let target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                filter: s => (s.structureType === STRUCTURE_EXTENSION ||
                              s.structureType === STRUCTURE_SPAWN) &&
                              s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
            });
            if (!target && creep.room.storage && creep.room.storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
                target = creep.room.storage;
            }
            if (target) {
                const delivering = creep.store[RESOURCE_ENERGY];
                const result = creep.transfer(target, RESOURCE_ENERGY);
                if (result === OK) {
                    Memory._remoteDelivered = (Memory._remoteDelivered || 0) + delivering;
                } else if (result === ERR_NOT_IN_RANGE) {
                    creep.moveTo(target, { visualizePathStyle: { stroke: '#ffffff' } });
                }
            }
        } else {
            if (creep.room.name !== targetRoom) {
                const exit = creep.room.findExitTo(targetRoom);
                const exitPos = creep.pos.findClosestByPath(exit);
                if (exitPos) {
                    creep.moveTo(exitPos, { visualizePathStyle: { stroke: '#ffaa00' } });
                }
                return;
            }

            const dropped = creep.room.find(FIND_DROPPED_RESOURCES, {
                filter: r => r.resourceType === RESOURCE_ENERGY && r.amount >= 50
            });
            if (dropped.length > 0) {
                dropped.sort((a, b) => b.amount - a.amount);
                if (creep.pickup(dropped[0]) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(dropped[0], { visualizePathStyle: { stroke: '#ffaa00' } });
                }
                return;
            }

            const container = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                filter: s => s.structureType === STRUCTURE_CONTAINER && s.store[RESOURCE_ENERGY] >= 50
            });
            if (container) {
                if (creep.withdraw(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(container, { visualizePathStyle: { stroke: '#ffaa00' } });
                }
            }
        }
    }
};
