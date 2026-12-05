/**
 * Module: role.repairer
 * Responsibility: Repairs decaying roads and containers below 80% HP, delegating to role.builder when none need work.
 * How to use: Pass a Creep assigned the 'repairer' role into run(creep).
 */
const logistics   = require('lib.logistics');
const roleBuilder = require('role.builder');
const sysEpoch    = require('sys.epoch');
const audio       = require('sys.audio');

const CORE_TYPES = [STRUCTURE_SPAWN, STRUCTURE_TOWER, STRUCTURE_EXTENSION];

module.exports = {
    run(creep) {
        const rampartCap = sysEpoch.getPolicy(creep.room).rampartTarget || 0;
        const damaged = creep.room.find(FIND_STRUCTURES, {
            filter: (s) => {
                if (CORE_TYPES.includes(s.structureType)) return s.hits < s.hitsMax;
                if (s.structureType === STRUCTURE_RAMPART) return rampartCap > 0 && s.hits < Math.min(rampartCap, s.hitsMax);
                return (s.structureType === STRUCTURE_ROAD || s.structureType === STRUCTURE_CONTAINER) && s.hits < s.hitsMax * 0.8;
            }
        });

        if (damaged.length === 0) {
            roleBuilder.run(creep);
            return;
        }

        logistics.updateState(creep);

        if (creep.memory.working) {
            damaged.sort((a, b) => (a.hits / a.hitsMax) - (b.hits / b.hitsMax));
            const result = creep.repair(damaged[0]);
            if (result === ERR_NOT_IN_RANGE) {
                logistics.moveTo(creep, damaged[0], { visualizePathStyle: { stroke: '#ff5555' } });
            } else if (result === OK) {
                creep.say('🔧');
                audio.queue('build');
            }
        } else {
            logistics.acquireEnergy(creep);
        }
    }
};