/**
 * Module: role.harvester
 * Responsibility: Assigns harvesters across room sources and fills Spawn/Extensions/Containers, emitting telemetry only on OK results.
 * How to use: Pass a Creep assigned the 'harvester' role into run(creep).
 */
const logistics = require('lib.logistics');
const audio     = require('sys.audio');

function getAssignedSource(creep) {
    if (creep.memory.sourceId) {
        const cached = Game.getObjectById(creep.memory.sourceId);
        if (cached) return cached;
    }

    const sources = creep.room.find(FIND_SOURCES);
    if (sources.length === 0) return null;

    sources.sort((a, b) => a.pos.y - b.pos.y);

    const harvesters = Object.values(Game.creeps).filter((c) => c.memory.role === 'harvester' && c.id !== creep.id);
    const northCount = harvesters.filter((c) => c.memory.sourceId === sources[0].id).length;

    const chosen = (northCount < 1 || sources.length === 1) ? sources[0] : sources[1];
    creep.memory.sourceId = chosen.id;
    return chosen;
}

module.exports = {
    run(creep) {
        logistics.updateState(creep);

        if (creep.memory.working) {
            let target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                filter: (s) => (s.structureType === STRUCTURE_EXTENSION ||
                                s.structureType === STRUCTURE_SPAWN) &&
                                s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
            });

            if (!target) {
                target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                    filter: (s) => s.structureType === STRUCTURE_CONTAINER &&
                                   s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
                });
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
            const source = getAssignedSource(creep);
            if (source) {
                const result = creep.harvest(source);
                if (result === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, source, { ignoreCreeps: true, visualizePathStyle: { stroke: '#ffaa00' } });
                } else if (result === OK) {
                    creep.say('⛏️');
                    audio.queue('harvest');
                }
            }
        }
    }
};