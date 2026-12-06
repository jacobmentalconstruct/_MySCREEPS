/**
 * Module: config
 * Responsibility: Centralizes ally whitelists, role quotas, 550-cap creep blueprints, and 300-energy wipe-safe fallbacks.
 * How to use: Require in sys.spawner and sys.tower to read configuration without touching execution logic.
 */

// Roles driven by an individual controller rather than colony automation.
// Excluded from workforce counts so an experimental body cannot suppress
// wipe recovery in sys.epoch or sys.spawner.
// Remote ops roles (rminer, rhauler, rmaintain) and tactical ops (claimer,
// raider) are excluded: a home-room wipe must trigger RECOVERY_OVERRIDE
// even when these bodies are still alive in other rooms.
const INDEPENDENT_ROLES = ['player', 'protege', 'claimer', 'raider', 'rminer', 'rhauler', 'rmaintain', 'settler'];

module.exports = {
    independentRoles: INDEPENDENT_ROLES,

    isColonyCreep(creep) {
        return !INDEPENDENT_ROLES.includes(creep.memory.role);
    },

    get allyRooms() {
        return Memory.allyRooms || [];
    },
    get allyRoom() {
        if (Memory.allyRoom && Memory.allyRoom !== 'auto') return Memory.allyRoom;
        return null;
    },
    bootstrapBody: [WORK, CARRY, MOVE],
    get allies() {
        return Memory.allies || [];
    }
};