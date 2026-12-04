module.exports = {
    run(room) {
        if (Game.time % 500 !== 0) return;
        if (!room.controller || room.controller.level < 2) return;

        const spawn = room.find(FIND_MY_SPAWNS)[0];
        if (!spawn) return;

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
    }
};
