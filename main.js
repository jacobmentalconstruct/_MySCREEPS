/**
 * Module: main
 * Responsibility: Top-level game loop orchestrating housekeeping, spawning, tower defense, role dispatch, and audio flushing.
 * How to use: Entry point executed automatically by Screeps on every game tick.
 */
const sysMemory  = require('sys.memory');
const sysEpoch   = require('sys.epoch');
const sysSpawner = require('sys.spawner');
const sysTower   = require('sys.tower');
const sysAudio   = require('sys.audio');
const sysIntel   = require('sys.intel');
const sysHud     = require('sys.hud');
const sysRoads   = require('sys.roads');

global.sfx = sysAudio.toggle;

const roleHauler = require('role.hauler');

const roles = {
    pioneer:   require('role.harvester'),
    miner:     require('role.miner'),
    hauler:    roleHauler,
    harvester: roleHauler,
    helper:    require('role.helper'),
    repairer:  require('role.repairer'),
    builder:   require('role.builder'),
    upgrader:  require('role.upgrader')
};

global.epochStatus = function () {
    const sp = Object.values(Game.spawns)[0];
    if (!sp) return 'No spawn';
    const p = sysEpoch.getPolicy(sp.room);
    return `${sp.room.name}: ${sp.room.memory.epoch} (base: ${sp.room.memory.epochBase}) | policy=${JSON.stringify(p)}`;
};

module.exports.loop = function () {
    sysMemory.run();

    const primarySpawn = Object.values(Game.spawns)[0];
    if (primarySpawn) {
        sysEpoch.run(primarySpawn.room);
        sysSpawner.run(primarySpawn);
        sysTower.run(primarySpawn.room);
        sysIntel.run(primarySpawn.room);
        sysHud.run(primarySpawn.room);
        sysRoads.run(primarySpawn.room);
    }

    for (const creep of Object.values(Game.creeps)) {
        if (creep.memory.role === 'harvester') {
            creep.memory.role = 'hauler';
        }
        const handler = roles[creep.memory.role] || roleHauler;
        handler.run(creep);
    }

    sysAudio.flush();
};