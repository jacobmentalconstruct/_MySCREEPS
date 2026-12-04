/**
 * Module: config
 * Responsibility: Centralizes ally whitelists, role quotas, 550-cap creep blueprints, and 300-energy wipe-safe fallbacks.
 * How to use: Require in sys.spawner and sys.tower to read configuration without touching execution logic.
 */
module.exports = {
    allyRoom: 'E58N9',
    bootstrapBody: [WORK, CARRY, MOVE],
    allies: [
        'Casualkilla420',
        'Psyche'
    ]
};