/**
 * Module: role.miner
 * Responsibility: Assigns one stationary drop-miner per source, parking on its adjacent container without stalling if the tile is blocked.
 * How to use: Pass a Creep assigned the 'miner' role into run(creep).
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

    const miners = Object.values(Game.creeps).filter((c) => c.memory.role === 'miner' && c.id !== creep.id);
    const northCount = miners.filter((c) => c.memory.sourceId === sources[0].id).length;

    const chosen = (northCount < 1 || sources.length === 1) ? sources[0] : sources[1];
    creep.memory.sourceId = chosen.id;
    return chosen;
}

module.exports = {
    run(creep) {
        const source = getAssignedSource(creep);
        if (!source) return;

        const container = source.pos.findInRange(FIND_STRUCTURES, 1, {
            filter: (s) => s.structureType === STRUCTURE_CONTAINER
        })[0];

        // Step onto the container when free, but never skip harvesting if already adjacent to the source
        if (container && !creep.pos.isEqualTo(container.pos)) {
            const occupied = container.pos.lookFor(LOOK_CREEPS).length > 0;
            if (!occupied) {
                logistics.moveTo(creep, container.pos, { visualizePathStyle: { stroke: '#ffaa00' } });
                if (!creep.pos.inRangeTo(source, 1)) return;
            }
        }

        const result = creep.harvest(source);
        if (result === ERR_NOT_IN_RANGE) {
            logistics.moveTo(creep, source, { visualizePathStyle: { stroke: '#ffaa00' } });
        } else if (result === OK) {
            creep.say('⛏️');
            audio.queue('harvest');
        }
    }
};