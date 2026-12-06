/**
 * Module: lib.logistics
 * Responsibility: Centralizes working-state toggling, spawn-safe container withdrawals, and movement telemetry.
 * How to use: Call updateState(creep), acquireEnergy(creep), or moveTo(creep, target, opts) from role modules.
 */
const sysEpoch = require('sys.epoch');

module.exports = {
    // Count creeps within radius of pos, excluding self.
    nearbyCount(creep, pos, radius) {
        return pos.findInRange(FIND_CREEPS, radius)
                  .filter(c => c.id !== creep.id).length;
    },

    // True when the approach zone is full AND the creep isn't already inside it.
    // Never gates a creep that is already committed (within radius) — that would
    // cause oscillation as it tries to back out of a space it already occupies.
    shouldHold(creep, pos, radius, maxOccupants) {
        if (creep.pos.inRangeTo(pos, radius)) return false;
        return this.nearbyCount(creep, pos, radius) >= maxOccupants;
    },

    updateState(creep) {
        if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) {
            creep.memory.working = false;
        }
        if (!creep.memory.working && creep.store.getFreeCapacity() === 0) {
            creep.memory.working = true;
        }
    },

    // Ticks without displacement before we punch through with ignoreCreeps.
    // Low enough to un-knot quickly; high enough not to trigger on fatigue pauses.
    // Fatigue ticks are skipped from the count so loaded creeps don't false-fire.
    moveTo(creep, target, opts) {
        const STALL_PATIENCE = 3;

        const lx = creep.memory._lx;
        const ly = creep.memory._ly;
        const moved = lx === undefined || lx !== creep.pos.x || ly !== creep.pos.y;

        if (moved || creep.fatigue > 0) {
            creep.memory._sc = 0;
        } else {
            creep.memory._sc = (creep.memory._sc || 0) + 1;
        }
        creep.memory._lx = creep.pos.x;
        creep.memory._ly = creep.pos.y;

        const stalling = creep.memory._sc >= STALL_PATIENCE;
        const moveOpts = stalling ? Object.assign({}, opts, { ignoreCreeps: true }) : opts;
        return creep.moveTo(target, moveOpts);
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

        const storage = creep.room.storage;
        if (storage && storage.store[RESOURCE_ENERGY] >= minReserve) {
            if (creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                this.moveTo(creep, storage, { visualizePathStyle: { stroke: '#ffaa00' } });
            }
            return;
        }

        const container = creep.pos.findClosestByPath(FIND_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_CONTAINER &&
                           s.store[RESOURCE_ENERGY] >= minReserve
        });
        if (container) {
            if (creep.withdraw(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                if (!this.shouldHold(creep, container.pos, 1, 2)) {
                    this.moveTo(creep, container, { visualizePathStyle: { stroke: '#ffaa00' } });
                }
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