/**
 * Module: main
 * Responsibility: Top-level game loop orchestrating housekeeping, spawning, tower defense, role dispatch, and audio flushing.
 * How to use: Entry point executed automatically by Screeps on every game tick.
 */
const sysMemory  = require('sys.memory');
const sysSpawner = require('sys.spawner');
const sysTower   = require('sys.tower');
const sysAudio   = require('sys.audio');

global.sfx = sysAudio.toggle;

const roleHauler = require('role.hauler');

const roles = {
    miner:     require('role.miner'),
    hauler:    roleHauler,
    harvester: roleHauler, // Legacy alias so surviving harvesters unfreeze and haul energy
    repairer:  require('role.repairer'),
    builder:   require('role.builder'),
    upgrader:  require('role.upgrader')
};

module.exports.loop = function () {
    sysMemory.run();

    const primarySpawn = Object.values(Game.spawns)[0];
    sysSpawner.run(primarySpawn);

    if (primarySpawn) {
        sysTower.run(primarySpawn.room);
    }

    for (const creep of Object.values(Game.creeps)) {
        const handler = roles[creep.memory.role];
        if (handler) {
            handler.run(creep);
        }
    }

    sysAudio.flush();
};