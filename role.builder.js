/**
 * Module: role.builder
 * Responsibility: Prioritizes building Extensions and Containers before Roads, delegating to role.upgrader when idle.
 * How to use: Pass a Creep assigned the 'builder' role into run(creep).
 */
const logistics    = require('lib.logistics');
const roleUpgrader = require('role.upgrader');
const audio        = require('sys.audio');

module.exports = {
    run(creep) {
        const sites = creep.room.find(FIND_CONSTRUCTION_SITES);
        if (sites.length === 0) {
            roleUpgrader.run(creep);
            return;
        }

        logistics.updateState(creep);

        if (creep.memory.working) {
            const critical = sites.filter((s) =>
                s.structureType === STRUCTURE_EXTENSION ||
                s.structureType === STRUCTURE_CONTAINER
            );
            const pool = critical.length > 0 ? critical : sites;
            const target = creep.pos.findClosestByPath(pool);

            if (target) {
                const result = creep.build(target);
                if (result === ERR_NOT_IN_RANGE) {
                    logistics.moveTo(creep, target, { visualizePathStyle: { stroke: '#00ff88' } });
                } else if (result === OK) {
                    creep.say('🔨');
                    audio.queue('build');
                }
            }
        } else {
            logistics.acquireEnergy(creep);
        }
    }
};