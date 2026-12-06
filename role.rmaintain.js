/**
 * Module: role.rmaintain
 * Responsibility: Cheap remote maintenance creep that harvests in a claimed room and upgrades its controller to prevent downgrade.
 * How to use: Set Memory.maintainRoom to the target room name. The creep auto-spawns from main.js.
 */
const logistics = require('lib.logistics');

module.exports = {
    run(creep) {
        const targetRoom = creep.memory.targetRoom;
        if (!targetRoom) return;

        if (creep.room.name !== targetRoom) {
            const exit = creep.room.findExitTo(targetRoom);
            const exitPos = creep.pos.findClosestByPath(exit);
            if (exitPos) {
                creep.moveTo(exitPos, { visualizePathStyle: { stroke: '#88ff88' } });
            }
            return;
        }

        logistics.updateState(creep);

        if (creep.memory.working) {
            const ctrl = creep.room.controller;
            if (ctrl) {
                const result = creep.upgradeController(ctrl);
                if (result === ERR_NOT_IN_RANGE) {
                    creep.moveTo(ctrl, { visualizePathStyle: { stroke: '#88ff88' } });
                } else if (result === OK) {
                    creep.say('🔧');
                }
            }
        } else {
            const source = creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE);
            if (source) {
                const result = creep.harvest(source);
                if (result === ERR_NOT_IN_RANGE) {
                    creep.moveTo(source, { visualizePathStyle: { stroke: '#ffaa00' } });
                }
            }
        }
    }
};
