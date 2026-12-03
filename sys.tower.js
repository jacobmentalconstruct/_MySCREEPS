/**
 * Module: sys.tower
 * Responsibility: Automates Tower defense against non-ally hostiles, heals damaged creeps, and repairs critical structures.
 * How to use: Pass a Room object into run(room) each tick.
 */
const config = require('config');
const audio  = require('sys.audio');

module.exports = {
    run(room) {
        if (!room) return;

        const towers = room.find(FIND_MY_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_TOWER
        });
        if (towers.length === 0) return;

        const hostiles = room.find(FIND_HOSTILE_CREEPS, {
            filter: (c) => !config.allies.includes(c.owner.username)
        });

        for (const tower of towers) {
            // 1. Engage non-ally hostiles
            if (hostiles.length > 0) {
                const target = tower.pos.findClosestByRange(hostiles);
                if (tower.attack(target) === OK) {
                    audio.queue('alert');
                }
                continue;
            }

            // 2. Heal injured friendly creeps
            const injured = tower.pos.findClosestByRange(FIND_MY_CREEPS, {
                filter: (c) => c.hits < c.hitsMax
            });
            if (injured) {
                tower.heal(injured);
                continue;
            }

            // 3. Emergency structure repair while keeping >500 reserve energy for defense
            if (tower.store[RESOURCE_ENERGY] > 500) {
                const critical = tower.pos.findClosestByRange(FIND_STRUCTURES, {
                    filter: (s) => (s.structureType === STRUCTURE_ROAD ||
                                    s.structureType === STRUCTURE_CONTAINER) &&
                                   s.hits < s.hitsMax * 0.5
                });
                if (critical) {
                    tower.repair(critical);
                }
            }
        }
    }
};