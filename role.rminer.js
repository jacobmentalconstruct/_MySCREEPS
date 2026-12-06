/**
 * Module: role.rminer
 * Responsibility: Travels to a remote room and mines a source into a container (or the ground).
 * How to use: Set Memory.remoteRoom. Creep auto-spawns from main.js.
 */
module.exports = {
    run(creep) {
        const targetRoom = creep.memory.targetRoom;
        if (!targetRoom) return;

        if (creep.room.name !== targetRoom) {
            const exit = creep.room.findExitTo(targetRoom);
            const exitPos = creep.pos.findClosestByPath(exit);
            if (exitPos) {
                creep.moveTo(exitPos, { visualizePathStyle: { stroke: '#ffaa00' } });
            }
            return;
        }

        // Retreat toward home if dangerous hostiles enter the remote room.
        if (creep.memory.homeRoom) {
            const danger = creep.room.find(FIND_HOSTILE_CREEPS, {
                filter: c => c.body.some(p => p.hits > 0 &&
                    (p.type === ATTACK || p.type === RANGED_ATTACK))
            });
            if (danger.length > 0) {
                const exit = creep.room.findExitTo(creep.memory.homeRoom);
                const exitPos = creep.pos.findClosestByPath(exit);
                if (exitPos) creep.moveTo(exitPos, { visualizePathStyle: { stroke: '#ff0000' } });
                return;
            }
        }

        const source = creep.memory.sourceId ? Game.getObjectById(creep.memory.sourceId) : null;
        if (!source) {
            const sources = creep.room.find(FIND_SOURCES);
            const miners = Object.values(Game.creeps).filter(
                c => c.memory.role === 'rminer' && c.memory.targetRoom === targetRoom && c.id !== creep.id
            );
            const taken = new Set(miners.map(c => c.memory.sourceId));
            const free = sources.find(s => !taken.has(s.id)) || sources[0];
            if (free) creep.memory.sourceId = free.id;
            return;
        }

        const container = source.pos.findInRange(FIND_STRUCTURES, 1, {
            filter: s => s.structureType === STRUCTURE_CONTAINER
        })[0];

        // Place a container adjacent to the source if none exists and no site is pending.
        if (!container) {
            const site = source.pos.findInRange(FIND_CONSTRUCTION_SITES, 1, {
                filter: s => s.structureType === STRUCTURE_CONTAINER
            })[0];
            if (!site) {
                const terrain = creep.room.getTerrain();
                for (let dx = -1; dx <= 1; dx++) {
                    for (let dy = -1; dy <= 1; dy++) {
                        if (dx === 0 && dy === 0) continue;
                        const x = source.pos.x + dx, y = source.pos.y + dy;
                        if (x < 1 || x > 48 || y < 1 || y > 48) continue;
                        if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
                        if (creep.room.createConstructionSite(x, y, STRUCTURE_CONTAINER) === OK) break;
                    }
                }
            }
        }

        if (container && !creep.pos.isEqualTo(container.pos)) {
            creep.moveTo(container, { visualizePathStyle: { stroke: '#ffaa00' } });
            return;
        }

        if (creep.harvest(source) === ERR_NOT_IN_RANGE) {
            creep.moveTo(source, { visualizePathStyle: { stroke: '#ffaa00' } });
        }
    }
};
