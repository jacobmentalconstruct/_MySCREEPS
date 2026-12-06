/**
 * Module: role.settler
 * Responsibility: Bootstrap a newly-claimed room by scoring + placing a spawn
 * construction site, building it from local harvest, then upgrading the
 * controller to prevent downgrade. Temporary ops role — excluded from colony
 * workforce accounting (see config.INDEPENDENT_ROLES).
 *
 * How to use: Set Memory.settlerRoom via settle("W22S25") console command.
 * Creeps auto-spawn from home with memory { role:'settler', targetRoom, homeRoom }.
 */
const logistics = require('lib.logistics');

/**
 * Score a candidate spawn tile. Lower is better.
 * Weights: sum-of-source-distances + 0.5×controller-distance + swamp penalty
 * + wall-neighbour penalty (penalises cramped spots that starve future extensions).
 */
function scoreCandidate(x, y, terrain, occupied, sources, ctrl) {
    if (x < 2 || x > 47 || y < 2 || y > 47) return Infinity;
    if (terrain.get(x, y) === TERRAIN_MASK_WALL) return Infinity;
    if (occupied.has(`${x},${y}`)) return Infinity;

    let score = 0;
    for (const src of sources) {
        const dx = src.pos.x - x, dy = src.pos.y - y;
        score += Math.sqrt(dx * dx + dy * dy);
    }
    if (ctrl) {
        const dx = ctrl.pos.x - x, dy = ctrl.pos.y - y;
        score += Math.sqrt(dx * dx + dy * dy) * 0.5;
    }
    if (terrain.get(x, y) === TERRAIN_MASK_SWAMP) score += 15;

    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
            if (terrain.get(nx, ny) === TERRAIN_MASK_WALL) score += 2;
        }
    }
    return score;
}

function findBestSpawnTile(room) {
    const terrain = room.getTerrain();
    const occupied = new Set();
    room.find(FIND_STRUCTURES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));
    room.find(FIND_CONSTRUCTION_SITES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));

    const sources = room.find(FIND_SOURCES);
    const ctrl = room.controller;

    // Centre the search on the midpoint of the sources.
    let cx = 25, cy = 25;
    if (sources.length >= 2) {
        cx = Math.round((sources[0].pos.x + sources[1].pos.x) / 2);
        cy = Math.round((sources[0].pos.y + sources[1].pos.y) / 2);
    } else if (sources.length === 1) {
        cx = Math.round((sources[0].pos.x + 25) / 2);
        cy = Math.round((sources[0].pos.y + 25) / 2);
    }

    let best = null, bestScore = Infinity;
    const radius = 14;
    for (let x = Math.max(2, cx - radius); x <= Math.min(47, cx + radius); x++) {
        for (let y = Math.max(2, cy - radius); y <= Math.min(47, cy + radius); y++) {
            const s = scoreCandidate(x, y, terrain, occupied, sources, ctrl);
            if (s < bestScore) { bestScore = s; best = { x, y }; }
        }
    }
    return best;
}

function assignSource(creep) {
    if (creep.memory.sourceId) return;
    const sources = creep.room.find(FIND_SOURCES);
    if (!sources.length) return;
    const mySettlers = Object.values(Game.creeps).filter(
        c => c.memory.role === 'settler' &&
             c.memory.targetRoom === creep.memory.targetRoom &&
             c.id !== creep.id &&
             c.memory.sourceId
    );
    const counts = {};
    for (const s of sources) counts[s.id] = 0;
    for (const c of mySettlers) {
        if (counts[c.memory.sourceId] !== undefined) counts[c.memory.sourceId]++;
    }
    let best = sources[0];
    for (const src of sources) {
        if (counts[src.id] < counts[best.id]) best = src;
    }
    creep.memory.sourceId = best.id;
}

module.exports = {
    run(creep) {
        const targetRoom = creep.memory.targetRoom;
        if (!targetRoom) return;

        if (creep.room.name !== targetRoom) {
            const exit = creep.room.findExitTo(targetRoom);
            if (exit === ERR_NO_PATH || exit === ERR_INVALID_ARGS) { creep.say('no path'); return; }
            const exitPos = creep.pos.findClosestByPath(exit);
            if (exitPos) creep.moveTo(exitPos, { visualizePathStyle: { stroke: '#88ffcc' } });
            return;
        }

        // Place spawn site once if neither spawn nor site exist yet.
        const hasSpawn = creep.room.find(FIND_MY_STRUCTURES, {
            filter: s => s.structureType === STRUCTURE_SPAWN
        }).length > 0;
        const hasSpawnSite = creep.room.find(FIND_MY_CONSTRUCTION_SITES, {
            filter: s => s.structureType === STRUCTURE_SPAWN
        }).length > 0;

        if (!hasSpawn && !hasSpawnSite) {
            const pos = findBestSpawnTile(creep.room);
            if (pos) {
                if (creep.room.createConstructionSite(pos.x, pos.y, STRUCTURE_SPAWN) === OK) {
                    creep.say('📍');
                }
            }
        }

        assignSource(creep);
        logistics.updateState(creep);

        if (creep.memory.working) {
            // 1. Build spawn site first.
            const spawnSite = creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES, {
                filter: s => s.structureType === STRUCTURE_SPAWN
            });
            if (spawnSite) {
                if (creep.build(spawnSite) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(spawnSite, { visualizePathStyle: { stroke: '#88ffcc' } });
                }
                return;
            }
            // 2. Any other construction site.
            const anySite = creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES);
            if (anySite) {
                if (creep.build(anySite) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(anySite, { visualizePathStyle: { stroke: '#88ffcc' } });
                }
                return;
            }
            // 3. Upgrade controller to prevent downgrade.
            const ctrl = creep.room.controller;
            if (ctrl) {
                if (creep.upgradeController(ctrl) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(ctrl, { visualizePathStyle: { stroke: '#88ffcc' } });
                }
            }
        } else {
            const src = (creep.memory.sourceId && Game.getObjectById(creep.memory.sourceId)) ||
                creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE);
            if (src) {
                if (creep.harvest(src) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(src, { visualizePathStyle: { stroke: '#ffaa00' } });
                }
            }
        }
    },

    // Exported for acceptance tests only.
    _findBestSpawnTile: findBestSpawnTile,
    _scoreCandidate: scoreCandidate
};
