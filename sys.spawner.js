/**
 * Module: sys.spawner
 * Responsibility: Audits live creep counts against config quotas and spawns full or fallback bodies in priority order.
 * How to use: Pass a Spawn object into run(spawn) each tick.
 */
const config   = require('config');
const sysEpoch = require('sys.epoch');
const audio    = require('sys.audio');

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

        // Colony workforce only, so an independently controlled body cannot
        // suppress the pioneer bootstrap fallback below.
        const creeps = Object.values(Game.creeps).filter(
            (c) => config.isColonyCreep(c) && (!c.memory.homeRoom || c.memory.homeRoom === spawn.room.name)
        );

        const roleSpecs = sysEpoch.getRoles(spawn.room);
        const policy = sysEpoch.getPolicy(spawn.room);

        for (const spec of roleSpecs) {
            if (spec.name === 'helper' && (!policy.allowHelper || Memory.helpAlly === false)) {
                continue;
            }

            const active = creeps.filter((c) => c.memory.role === spec.name);
            const retiring = active.filter((c) => c.ticksToLive && c.ticksToLive < c.body.length * 3);
            const effective = active.length - retiring.length;
            if (effective < spec.target) {
                let chosenBody = spec.body;

                // Use fallback if 0 creeps of this role exist OR room max capacity cannot afford the full body
                const fullCost = bodyCost(spec.body);
                if (spec.fallback && (spawn.room.energyCapacityAvailable < fullCost || (active.length === 0 && spawn.room.energyAvailable < fullCost))) {
                    chosenBody = spec.fallback;
                }

                let spawnRole = spec.name;

                // Total wipe recovery: if zero creeps exist anywhere and energy is < fallback cost, spawn 200-energy pioneer to refill spawn
                if (creeps.length === 0 && config.bootstrapBody && spawn.room.energyAvailable < bodyCost(chosenBody)) {
                    chosenBody = config.bootstrapBody;
                    spawnRole = 'pioneer';
                }

                // Deadlock guard: never let an over-budget blueprint stall the entire queue
                if (bodyCost(chosenBody) > spawn.room.energyCapacityAvailable) {
                    if (Game.time % 20 === 0) {
                        console.log(`[sys.spawner] Skipping ${spec.name}: cost ${bodyCost(chosenBody)} > capacity ${spawn.room.energyCapacityAvailable}`);
                    }
                    continue;
                }

                const result = spawn.spawnCreep(chosenBody, `${spawnRole}_${Game.time}`, {
                    memory: { role: spawnRole, working: false, homeRoom: spawn.room.name }
                });

                if (result === OK) {
                    audio.queue('spawn');
                }
                break;
            }
        }
    }
};