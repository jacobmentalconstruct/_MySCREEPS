module.exports = {
    run(room) {
        if (!room.controller || !room.controller.my) return;

        const spawn = room.find(FIND_MY_SPAWNS)[0];
        if (!spawn) return;

        if (Game.time % 100 === 0) {
            this.placeContainers(room, spawn);
        }
        if (Game.time % 100 === 10) {
            this.placeExtensions(room, spawn);
        }
        if (Game.time % 100 === 30) {
            this.placeTowers(room, spawn);
        }
        if (Game.time % 100 === 40) {
            this.placeRamparts(room, spawn);
        }
        if (Game.time % 500 === 20) {
            this.placeRoads(room, spawn);
        }
    },

    placeRoads(room, spawn) {
        if (room.controller.level < 2) return;

        const sources = room.find(FIND_SOURCES);
        const targets = sources.map(s => s.pos).concat([room.controller.pos]);

        for (const target of targets) {
            const path = room.findPath(spawn.pos, target, {
                ignoreCreeps: true,
                swampCost: 2,
                plainCost: 2
            });
            for (const step of path) {
                const existing = room.lookForAt(LOOK_STRUCTURES, step.x, step.y)
                    .concat(room.lookForAt(LOOK_CONSTRUCTION_SITES, step.x, step.y));
                const hasRoad = existing.some(s => s.structureType === STRUCTURE_ROAD);
                if (!hasRoad) {
                    room.createConstructionSite(step.x, step.y, STRUCTURE_ROAD);
                }
            }
        }
    },

    placeContainers(room, spawn) {
        const containers = room.find(FIND_STRUCTURES, {
            filter: s => s.structureType === STRUCTURE_CONTAINER
        });
        const containerSites = room.find(FIND_MY_CONSTRUCTION_SITES, {
            filter: s => s.structureType === STRUCTURE_CONTAINER
        });
        const existing = containers.length + containerSites.length;

        const sources = room.find(FIND_SOURCES);
        for (const source of sources) {
            const nearbyContainer = source.pos.findInRange(FIND_STRUCTURES, 1, {
                filter: s => s.structureType === STRUCTURE_CONTAINER
            });
            const nearbySite = source.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, 1, {
                filter: s => s.structureType === STRUCTURE_CONTAINER
            });
            if (nearbyContainer.length > 0 || nearbySite.length > 0) continue;
            if (existing >= 5) break;

            const terrain = room.getTerrain();
            const spots = [];
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    if (dx === 0 && dy === 0) continue;
                    const x = source.pos.x + dx;
                    const y = source.pos.y + dy;
                    if (x < 1 || x > 48 || y < 1 || y > 48) continue;
                    if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
                    spots.push({ x, y, dist: spawn.pos.getRangeTo(x, y) });
                }
            }
            if (spots.length === 0) continue;
            spots.sort((a, b) => a.dist - b.dist);
            room.createConstructionSite(spots[0].x, spots[0].y, STRUCTURE_CONTAINER);
        }

        // Controller container
        const ctrlContainer = room.controller.pos.findInRange(FIND_STRUCTURES, 2, {
            filter: s => s.structureType === STRUCTURE_CONTAINER
        });
        const ctrlSite = room.controller.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, 2, {
            filter: s => s.structureType === STRUCTURE_CONTAINER
        });
        if (ctrlContainer.length === 0 && ctrlSite.length === 0 && existing < 5) {
            const terrain = room.getTerrain();
            const spots = [];
            for (let dx = -2; dx <= 2; dx++) {
                for (let dy = -2; dy <= 2; dy++) {
                    if (dx === 0 && dy === 0) continue;
                    const x = room.controller.pos.x + dx;
                    const y = room.controller.pos.y + dy;
                    if (x < 1 || x > 48 || y < 1 || y > 48) continue;
                    if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
                    if (room.controller.pos.getRangeTo(x, y) > 2) continue;
                    spots.push({ x, y, dist: spawn.pos.getRangeTo(x, y) });
                }
            }
            if (spots.length > 0) {
                spots.sort((a, b) => a.dist - b.dist);
                room.createConstructionSite(spots[0].x, spots[0].y, STRUCTURE_CONTAINER);
            }
        }
    },

    placeExtensions(room, spawn) {
        if (room.controller.level < 2) return;

        const maxExtensions = CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][room.controller.level];
        const built = room.find(FIND_MY_STRUCTURES, {
            filter: s => s.structureType === STRUCTURE_EXTENSION
        }).length;
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES, {
            filter: s => s.structureType === STRUCTURE_EXTENSION
        }).length;

        const needed = maxExtensions - built - sites;
        if (needed <= 0) return;

        const terrain = room.getTerrain();
        const occupied = new Set();
        room.find(FIND_STRUCTURES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));
        room.find(FIND_MY_CONSTRUCTION_SITES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));

        const candidates = [];
        for (let r = 2; r <= 5; r++) {
            for (let dx = -r; dx <= r; dx++) {
                for (let dy = -r; dy <= r; dy++) {
                    if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                    const x = spawn.pos.x + dx;
                    const y = spawn.pos.y + dy;
                    if (x < 2 || x > 47 || y < 2 || y > 47) continue;
                    if (terrain.get(x, y) !== 0) continue;
                    if (occupied.has(`${x},${y}`)) continue;
                    candidates.push({ x, y, dist: spawn.pos.getRangeTo(x, y) });
                }
            }
        }

        candidates.sort((a, b) => a.dist - b.dist);
        let placed = 0;
        for (const spot of candidates) {
            if (placed >= needed) break;
            if (room.createConstructionSite(spot.x, spot.y, STRUCTURE_EXTENSION) === OK) {
                placed++;
            }
        }
    },

    placeTowers(room, spawn) {
        if (room.controller.level < 3) return;

        const maxTowers = CONTROLLER_STRUCTURES[STRUCTURE_TOWER][room.controller.level];
        const built = room.find(FIND_MY_STRUCTURES, {
            filter: s => s.structureType === STRUCTURE_TOWER
        }).length;
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES, {
            filter: s => s.structureType === STRUCTURE_TOWER
        }).length;

        const needed = maxTowers - built - sites;
        if (needed <= 0) return;

        const terrain = room.getTerrain();
        const occupied = new Set();
        room.find(FIND_STRUCTURES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));
        room.find(FIND_MY_CONSTRUCTION_SITES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));

        const candidates = [];
        for (let r = 2; r <= 5; r++) {
            for (let dx = -r; dx <= r; dx++) {
                for (let dy = -r; dy <= r; dy++) {
                    if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                    const x = spawn.pos.x + dx;
                    const y = spawn.pos.y + dy;
                    if (x < 2 || x > 47 || y < 2 || y > 47) continue;
                    if (terrain.get(x, y) !== 0) continue;
                    if (occupied.has(`${x},${y}`)) continue;
                    candidates.push({ x, y, dist: spawn.pos.getRangeTo(x, y) });
                }
            }
        }

        candidates.sort((a, b) => a.dist - b.dist);
        let placed = 0;
        for (const spot of candidates) {
            if (placed >= needed) break;
            if (room.createConstructionSite(spot.x, spot.y, STRUCTURE_TOWER) === OK) {
                placed++;
            }
        }
    },

    placeRamparts(room, spawn) {
        if (room.controller.level < 2) return;

        const maxRamparts = CONTROLLER_STRUCTURES[STRUCTURE_RAMPART][room.controller.level];
        const built = room.find(FIND_MY_STRUCTURES, {
            filter: s => s.structureType === STRUCTURE_RAMPART
        }).length;
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES, {
            filter: s => s.structureType === STRUCTURE_RAMPART
        }).length;

        const needed = maxRamparts - built - sites;
        if (needed <= 0) return;

        const terrain = room.getTerrain();
        const occupied = new Set();
        room.find(FIND_STRUCTURES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));
        room.find(FIND_MY_CONSTRUCTION_SITES).forEach(s => occupied.add(`${s.pos.x},${s.pos.y}`));

        // Seal the room's own border — every plain, unoccupied exit tile is a
        // place a hostile creep could walk in from an adjacent room.
        const candidates = [];
        for (let i = 0; i <= 49; i++) {
            for (const [x, y] of [[i, 0], [i, 49], [0, i], [49, i]]) {
                if (terrain.get(x, y) !== 0) continue;
                const key = `${x},${y}`;
                if (occupied.has(key)) continue;
                candidates.push({ x, y, dist: spawn.pos.getRangeTo(x, y) });
            }
        }

        const seen = new Set();
        const deduped = candidates.filter(c => {
            const key = `${c.x},${c.y}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        deduped.sort((a, b) => a.dist - b.dist);

        let placed = 0;
        for (const spot of deduped) {
            if (placed >= needed) break;
            if (room.createConstructionSite(spot.x, spot.y, STRUCTURE_RAMPART) === OK) {
                placed++;
            }
        }
    }
};
