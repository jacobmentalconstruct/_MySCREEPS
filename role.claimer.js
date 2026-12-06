/**
 * Module: role.claimer
 * Responsibility: Travels to a target room, attacks a hostile controller until unowned, then claims it.
 * How to use: Spawn manually from the console with memory { role: 'claimer', targetRoom: 'W22S25' }.
 *   Body: [CLAIM, MOVE, MOVE] (700e).
 *   Game.spawns['FirstHome_Spawn'].spawnCreep([CLAIM,MOVE,MOVE],'claimer_'+Game.time,{memory:{role:'claimer',targetRoom:'W22S25'}})
 */

module.exports = {
    run(creep) {
        const targetRoom = creep.memory.targetRoom;
        if (!targetRoom) { creep.say('no target'); return; }

        if (creep.room.name !== targetRoom) {
            const exit = creep.room.findExitTo(targetRoom);
            if (exit === ERR_NO_PATH || exit === ERR_INVALID_ARGS) { creep.say('no path'); return; }
            creep.moveTo(creep.pos.findClosestByRange(exit), { visualizePathStyle: { stroke: '#ffff00' } });
            return;
        }

        const ctrl = creep.room.controller;
        if (!ctrl) { creep.say('no ctrl'); return; }

        // Already ours
        if (ctrl.my) { creep.say('claimed!'); return; }

        // Unowned — claim it
        if (!ctrl.owner) {
            if (creep.claimController(ctrl) === ERR_NOT_IN_RANGE) {
                creep.moveTo(ctrl, { visualizePathStyle: { stroke: '#00ff00' } });
            }
            return;
        }

        // Owned by someone else — drain their downgrade timer
        if (creep.attackController(ctrl) === ERR_NOT_IN_RANGE) {
            creep.moveTo(ctrl, { visualizePathStyle: { stroke: '#ff8800' } });
        }
    }
};
