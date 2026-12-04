/**
 * Module: lib.logistics
 * Responsibility: Centralizes working-state toggling, spawn-safe container withdrawals, and movement telemetry.
 * How to use: Call updateState(creep), acquireEnergy(creep), or moveTo(creep, target, opts) from role modules.
 */
const sysEpoch = require('sys.epoch');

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
        return creep.moveTo(target, opts);
    },

    acquireEnergy(creep) {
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

        const policy = sysEpoch.getPolicy(creep.room);
        const spawnHungry = creep.room.energyAvailable < creep.room.energyCapacityAvailable;
        const minReserve = spawnHungry ? policy.minReserve : 50;

        const dropped = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
            filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= minReserve
        });
        if (dropped) {
            if (creep.pickup(dropped) === ERR_NOT_IN_RANGE) {
                this.moveTo(creep, dropped, { visualizePathStyle: { stroke: '#ffaa00' } });
            }
            return;
        }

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

        const miners = Object.values(Game.creeps).filter((c) => c.memory.role === 'miner').length;
        const haulers = Object.values(Game.creeps).filter((c) => c.memory.role === 'hauler').length;
        if (creep.getActiveBodyparts(WORK) > 0 && (policy.allowDirectHarvest || miners === 0 || haulers === 0)) {
            const source = creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE, { ignoreCreeps: true });
            if (source && creep.harvest(source) === ERR_NOT_IN_RANGE) {
                this.moveTo(creep, source, { ignoreCreeps: true, visualizePathStyle: { stroke: '#ffaa00' } });
            }
        }
    }
};