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
            if (this.shouldRushExtensions(creep)) {
                const site = creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES, {
                    filter: s => s.structureType === STRUCTURE_EXTENSION
                });
                if (site) {
                    const result = creep.build(site);
                    if (result === ERR_NOT_IN_RANGE) {
                        logistics.moveTo(creep, site, { visualizePathStyle: { stroke: '#f0e040' } });
                    } else if (result === OK) {
                        creep.say('🔨ext');
                        audio.queue('build');
                    }
                    return;
                }
            }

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
    },

    shouldRushExtensions(creep) {
        const rcl = creep.room.controller ? creep.room.controller.level : 0;
        if (rcl < 2 || rcl > 3) return false;
        const extSites = creep.room.find(FIND_MY_CONSTRUCTION_SITES, {
            filter: s => s.structureType === STRUCTURE_EXTENSION
        });
        if (extSites.length === 0) return false;
        const upgraders = Object.values(Game.creeps).filter(
            c => c.memory.role === 'upgrader' && c.room.name === creep.room.name
        );
        const myIndex = upgraders.sort((a, b) => a.name.localeCompare(b.name))
            .indexOf(creep);
        return myIndex > 0;
    }
};