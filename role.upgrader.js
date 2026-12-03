/**
 * Module: role.upgrader
 * Responsibility: Draws energy via lib.logistics and upgrades the Room Controller, emitting telemetry only on OK results.
 * How to use: Pass a Creep assigned the 'upgrader' role into run(creep).
 */
const logistics = require('lib.logistics');
const audio     = require('sys.audio');

module.exports = {
    run(creep) {
        logistics.updateState(creep);

        if (creep.memory.working) {
            const result = creep.upgradeController(creep.room.controller);
            if (result === ERR_NOT_IN_RANGE) {
                logistics.moveTo(creep, creep.room.controller, { visualizePathStyle: { stroke: '#ffffff' } });
            } else if (result === OK) {
                creep.say('⚡');
                audio.queue('upgrade');
            }
        } else {
            logistics.acquireEnergy(creep);
        }
    }
};