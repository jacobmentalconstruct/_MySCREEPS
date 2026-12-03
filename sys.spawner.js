/**
 * Module: sys.spawner
 * Responsibility: Audits live creep counts against config quotas and spawns full or fallback bodies in priority order.
 * How to use: Pass a Spawn object into run(spawn) each tick.
 */
const config = require('config');
const audio  = require('sys.audio');

const PART_COST = {
    [WORK]: 100,
    [CARRY]: 50,
    [MOVE]: 50,
    [ATTACK]: 80,
    [RANGED_ATTACK]: 150,
    [HEAL]: 250,
    [CLAIM]: 600,
    [TOUGH]: 10
};

function bodyCost(body) {
    return body.reduce((sum, part) => sum + (PART_COST[part] || 0), 0);
}

module.exports = {
    run(spawn) {
        if (!spawn || spawn.spawning) return;

        const creeps = Object.values(Game.creeps);

        for (const spec of config.roles) {
            const active = creeps.filter((c) => c.memory.role === spec.name);
            if (active.length < spec.target) {
                let chosenBody = spec.body;

                // If 0 creeps of a critical role exist and room energy is below full cost, use the 250-energy fallback
                if (active.length === 0 && spec.fallback && spawn.room.energyAvailable < bodyCost(spec.body)) {
                    chosenBody = spec.fallback;
                }

                const result = spawn.spawnCreep(chosenBody, `${spec.name}_${Game.time}`, {
                    memory: { role: spec.name, working: false }
                });

                if (result === OK) {
                    audio.queue('spawn');
                }
                break;
            }
        }
    }
};