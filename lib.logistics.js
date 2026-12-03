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