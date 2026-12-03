/**
 * Module: config
 * Responsibility: Centralizes RCL 1/2 population targets and 300-energy wipe-safe creep blueprints.
 * How to use: Require in sys.spawner to read role quotas and body arrays without touching execution logic.
 */
module.exports = {
    allies: [
        'Casualkilla420'
    ],
    roles: [
        {
            name: 'miner',
            target: 2,
            body: [WORK, WORK, WORK, WORK, WORK, MOVE],
            fallback: [WORK, WORK, MOVE]
        },
        {
            name: 'hauler',
            target: 2,
            body: [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE],
            fallback: [CARRY, CARRY, CARRY, MOVE, MOVE]
        },
        {
            name: 'upgrader',
            target: 1,
            body: [WORK, WORK, WORK, CARRY, MOVE, MOVE]
        },
        {
            name: 'repairer',
            target: 1,
            body: [WORK, WORK, CARRY, CARRY, MOVE, MOVE]
        },
        {
            name: 'builder',
            target: 2,
            body: [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE]
        }
    ]
};