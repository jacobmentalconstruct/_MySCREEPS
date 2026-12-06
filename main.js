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
const teamNet    = require('sys.teamnet');
const config     = require('config');

const TN_HOOKS = {
    oldNote: () => {
        const sp = Object.values(Game.spawns)[0];
        const room = sp ? sp.room : null;
        const allies = Memory.allies || [];
        const armed = room ? room.find(FIND_HOSTILE_CREEPS, {
            filter: c => !allies.includes(c.owner.username) &&
                c.body.some(p => p.hits > 0 && (p.type === ATTACK || p.type === RANGED_ATTACK || p.type === CLAIM))
        }) : [];
        return {
            v: 'ScreepsBRAIN', t: Game.time,
            rooms: room ? [room.name] : [], remotes: [], danger: [],
            underAttack: armed.length ? [room.name] : [], attacking: [],
            safeModeEnds: (room && room.controller.safeMode) ? Game.time + room.controller.safeMode : 0,
            needEnergy: false
        };
    }
};

global.sfx = sysAudio.toggle;

const roleHauler = require('role.hauler');
const rolePlayer = require('role.player');
const roleProtege = require('role.protege');

const roles = {
    player:    rolePlayer,
    protege:   roleProtege,
    pioneer:   require('role.harvester'),
    miner:     require('role.miner'),
    hauler:    roleHauler,
    harvester: roleHauler,
    helper:    require('role.helper'),
    repairer:  require('role.repairer'),
    builder:   require('role.builder'),
    upgrader:  require('role.upgrader'),
    raider:    require('role.raider'),
    claimer:   require('role.claimer'),
    rmaintain: require('role.rmaintain'),
    rminer:    require('role.rminer'),
    rhauler:   require('role.rhauler')
};

const audioBank = require('audio.bank');

global.vol = function (v) {
    if (v === undefined) return `Volume: ${audioBank.masterVolume}`;
    audioBank.masterVolume = v;
    return `Volume set to ${v}`;
};

global.boost = function (on) {
    if (on === undefined) {
        Memory.respawnBoost = !Memory.respawnBoost;
    } else {
        Memory.respawnBoost = Boolean(on);
    }
    return `Respawn boost: ${Memory.respawnBoost ? 'ON' : 'OFF'}`;
};

global.help = function () {
    return [
        '=== _ScreepsBRAIN Console ===',
        'sfx()              Toggle audio on/off',
        'vol(0.05)          Set master volume (0-0.2)',
        'boost()            Toggle respawn boost',
        'team()             Show all partner statuses',
        'team("name")       Full partner report (JSON)',
        'teamReq("energy")  Toggle energy request',
        'teamReq("defend","W23S22") Request defenders',
        'teamReq("clear")   Clear all requests',
        'intel()            Show game state snapshot',
        'epochStatus()      Show current epoch + policy',
        'Memory.allies      View/set ally whitelist',
        'Memory.allyRooms   View/set helper target rooms',
        'Memory.allyRoom    Manual helper override (or "auto")',
        'Memory.respawnBoost  true/false for boost mode',
        'Memory.helpAlly    false to disable helpers',
        '--- player (tranche A) ---',
        'pGoto(x,y)         Move player body to a position',
        'pGoto(x,y,true)    Same, ignoring creeps when pathing',
        'pStop()            Cancel the active player task',
        'pStatus()          Player body, task state, last outcome',
        'pSurvey()          Snapshot the room: sources, structures, creeps, exits',
        'pSurveyData()      Full JSON of the last survey',
        'pTraceStart()      Begin a bounded observation session',
        'pTrace()           Retrieve the current trace as JSON',
        'pTraceStop()       Stop observing (record is preserved)',
        'pSpawn(type)       Spawn a new player body: scout/worker/hauler/guard/medic',
        'pSuicide()         Retire the current player body (slot auto-reclaimed by the next one)',
        '--- ops (raid & claim) ---',
        'raid("W22S25")     Start raiding a room (auto-respawns 2 raiders)',
        'raid("W22S25",3)   Same with custom quota',
        'raid()             Stop raiding',
        'claim("W22S25")    Start claiming a room (auto-respawns claimer)',
        'claim()            Stop claiming',
        'maintain("W22S25") Maintain a claimed room (auto-respawns cheap upgrader)',
        'maintain()         Stop maintaining',
        'remote("W22S25")   Start remote mining (1 miner, 2 haulers)',
        'remote("W22S25",2,4) Custom miner/hauler counts',
        'remote()           Stop remote mining',
        'opsStatus()        Show active ops status',
        '--- protege (independent second body, driven by tools/player_agent.py) ---',
        'Memory.protege     Its own order bridge, separate from Memory.player',
        'Drive it from Python with tools/player_cli.py --target protege ...',
    ].join('\n');
};

global.raid = function (room, quota) {
    if (!room) {
        delete Memory.raidTarget;
        delete Memory.raidQuota;
        return 'Raid OFF — no new raiders will spawn.';
    }
    Memory.raidTarget = room;
    if (quota) Memory.raidQuota = quota;
    return `Raid ON → ${room} (quota: ${Memory.raidQuota || 2}). Raiders will auto-respawn.`;
};

global.claim = function (room) {
    if (!room) {
        delete Memory.claimerTarget;
        return 'Claiming OFF — no new claimers will spawn.';
    }
    Memory.claimerTarget = room;
    return `Claiming ON → ${room}. Claimer will auto-respawn until room is yours.`;
};

global.remote = function (room, miners, haulers) {
    if (!room) {
        delete Memory.remoteRoom;
        delete Memory.remoteMiners;
        delete Memory.remoteHaulers;
        return 'Remote mining OFF.';
    }
    Memory.remoteRoom = room;
    Memory.remoteMiners = miners || 1;
    Memory.remoteHaulers = haulers || 2;
    return `Remote mining ON -> ${room} (miners: ${Memory.remoteMiners}, haulers: ${Memory.remoteHaulers})`;
};

global.maintain = function (room) {
    if (!room) {
        delete Memory.maintainRoom;
        return 'Maintain OFF — no new maintainers will spawn.';
    }
    Memory.maintainRoom = room;
    return `Maintain ON → ${room}. Maintainer will auto-respawn to prevent downgrade.`;
};

global.opsStatus = function () {
    const lines = ['=== Ops Status ==='];
    lines.push(Memory.raidTarget
        ? `Raid: ON → ${Memory.raidTarget} (quota: ${Memory.raidQuota || 2})`
        : 'Raid: OFF');
    lines.push(Memory.claimerTarget
        ? `Claim: ON → ${Memory.claimerTarget}`
        : 'Claim: OFF');
    lines.push(Memory.maintainRoom
        ? `Maintain: ON → ${Memory.maintainRoom}`
        : 'Maintain: OFF');
    lines.push(Memory.remoteRoom
        ? `Remote: ON → ${Memory.remoteRoom} (miners: ${Memory.remoteMiners || 1}, haulers: ${Memory.remoteHaulers || 2})`
        : 'Remote: OFF');
    return lines.join('\n');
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

    // Reconcile the player/protege tasks even on ticks where their body no
    // longer exists.
    rolePlayer.tick();
    roleProtege.tick();

    for (const creep of Object.values(Game.creeps)) {
        if (creep.memory.role === 'harvester') {
            creep.memory.role = 'hauler';
        }
        // The hauler fallback applies to colony creeps only. Without this guard
        // an independently controlled creep is driven by hauler logic each tick.
        const handler = roles[creep.memory.role] ||
            (config.isColonyCreep(creep) ? roleHauler : null);
        if (handler) handler.run(creep);
    }

    // Auto-respawn raiders while Memory.raidTarget is set.
    if (Memory.raidTarget && primarySpawn && !primarySpawn.spawning) {
        const quota = Memory.raidQuota || 2;
        const raiders = Object.values(Game.creeps).filter(c => c.memory.role === 'raider' && c.memory.targetRoom === Memory.raidTarget);
        const active = raiders.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
        if (active.length < quota) {
            primarySpawn.spawnCreep([ATTACK, MOVE, MOVE], 'raider_' + Game.time, {
                memory: { role: 'raider', targetRoom: Memory.raidTarget }
            });
        }
    }

    // Auto-respawn claimer while Memory.claimerTarget is set.
    if (Memory.claimerTarget && primarySpawn && !primarySpawn.spawning) {
        const claimers = Object.values(Game.creeps).filter(c => c.memory.role === 'claimer');
        const active = claimers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
        if (active.length === 0) {
            primarySpawn.spawnCreep([CLAIM, MOVE, MOVE], 'claimer_' + Game.time, {
                memory: { role: 'claimer', targetRoom: Memory.claimerTarget }
            });
        }
    }

    // Auto-respawn remote miners/haulers while Memory.remoteRoom is set.
    if (Memory.remoteRoom && primarySpawn && !primarySpawn.spawning) {
        const rRoom = Memory.remoteRoom;
        const homeRoom = primarySpawn.room.name;
        const mQuota = Memory.remoteMiners || 1;
        const hQuota = Memory.remoteHaulers || 2;

        const rminers = Object.values(Game.creeps).filter(c => c.memory.role === 'rminer' && c.memory.targetRoom === rRoom);
        const activeM = rminers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
        if (activeM.length < mQuota) {
            primarySpawn.spawnCreep([WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE], 'rminer_' + Game.time, {
                memory: { role: 'rminer', targetRoom: rRoom }
            });
        } else {
            const rhaulers = Object.values(Game.creeps).filter(c => c.memory.role === 'rhauler' && c.memory.targetRoom === rRoom);
            const activeH = rhaulers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
            if (activeH.length < hQuota) {
                primarySpawn.spawnCreep([CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE], 'rhauler_' + Game.time, {
                    memory: { role: 'rhauler', targetRoom: rRoom, homeRoom: homeRoom, working: false }
                });
            }
        }
    }

    // Auto-respawn maintainer while Memory.maintainRoom is set.
    if (Memory.maintainRoom && primarySpawn && !primarySpawn.spawning) {
        const maintainers = Object.values(Game.creeps).filter(c => c.memory.role === 'rmaintain' && c.memory.targetRoom === Memory.maintainRoom);
        const active = maintainers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
        if (active.length === 0) {
            primarySpawn.spawnCreep([WORK, CARRY, MOVE], 'rmaintain_' + Game.time, {
                memory: { role: 'rmaintain', targetRoom: Memory.maintainRoom, working: false }
            });
        }
    }

    try { teamNet.tnSegments(TN_HOOKS); } catch (e) { console.log('[team net] ' + e); }
    try { teamNet.tnTick(TN_HOOKS); } catch (e) { console.log('[team net] ' + e); }

    sysAudio.flush();
};