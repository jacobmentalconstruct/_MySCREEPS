/**
 * Module: role.raider
 * Responsibility: Navigates to a target room and attacks hostile structures in priority order.
 * How to use: Spawn manually from the console with memory { role: 'raider', targetRoom: 'W22S25' }.
 *   Recommended body: [ATTACK, ATTACK, MOVE, MOVE, MOVE] (310e, 60 DPS) or [ATTACK, MOVE, MOVE] (180e, 30 DPS).
 *   Game.spawns['Spawn1'].spawnCreep([ATTACK,ATTACK,MOVE,MOVE,MOVE], 'raider_'+Game.time, {memory:{role:'raider',targetRoom:'W22S25'}})
 */

const ATTACK_PRIORITY = [
    STRUCTURE_SPAWN,
    STRUCTURE_TOWER,
    STRUCTURE_EXTENSION,
    STRUCTURE_STORAGE,
    STRUCTURE_CONTAINER,
    STRUCTURE_RAMPART
];

module.exports = {
    run(creep) {
        const targetRoom = creep.memory.targetRoom;
        if (!targetRoom) {
            creep.say('no target');
            return;
        }

        // Travel to target room via Screeps cross-room pathfinding.
        if (creep.room.name !== targetRoom) {
            const exit = creep.room.findExitTo(targetRoom);
            if (exit === ERR_NO_PATH || exit === ERR_INVALID_ARGS) {
                creep.say('no path');
                return;
            }
            const tile = creep.pos.findClosestByRange(exit);
            if (tile) creep.moveTo(tile, { visualizePathStyle: { stroke: '#ff4444' } });
            return;
        }

        // Find highest-priority hostile structure.
        let target = null;
        for (const type of ATTACK_PRIORITY) {
            const found = creep.room.find(FIND_HOSTILE_STRUCTURES, {
                filter: s => s.structureType === type
            });
            if (found.length) {
                target = creep.pos.findClosestByRange(found);
                break;
            }
        }

        if (!target) {
            // No structures left — hunt remaining creeps
            const hostile = creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS);
            if (hostile) {
                if (creep.attack(hostile) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(hostile, { visualizePathStyle: { stroke: '#ff0000' } });
                }
            } else {
                creep.say('clear');
            }
            return;
        }

        if (creep.attack(target) === ERR_NOT_IN_RANGE) {
            creep.moveTo(target, { visualizePathStyle: { stroke: '#ff0000' } });
        }
    }
};
