/**
 * Module: config
 * Responsibility: Centralizes ally whitelists, role quotas, 550-cap creep blueprints, and 300-energy wipe-safe fallbacks.
 * How to use: Require in sys.spawner and sys.tower to read configuration without touching execution logic.
 */
module.exports = {
    get allyRoom() {
        return Memory.allyRoom || 'W23S24';
    },
    bootstrapBody: [WORK, CARRY, MOVE],
    get allies() {
        return Memory.allies || [];
    }
};