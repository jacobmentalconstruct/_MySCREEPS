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

const CODE_REV = 'd277d4e';

const HOME_ROOM = 'W23S24';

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
    rhauler:   require('role.rhauler'),
    settler:   require('role.settler')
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
        'pScan()            Telemetry scan of the room the player is in',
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
        'claim("W22S25",2)  Claim with 2 simultaneous claimers',
        'claim()            Stop claiming',
        'maintain("W22S25") Maintain a claimed room (auto-respawns cheap upgrader)',
        'maintain()         Stop maintaining',
        'remote("W22S24")   Add remote room (1 miner, 2 haulers)',
        'remote("W22S24",2,4) Custom miner/hauler counts',
        'remote("W22S24",0) Remove that remote room',
        'remote()           Stop ALL remote mining',
        'settle("W22S25")   Bootstrap a new colony (auto-respawns settlers)',
        'settle("W22S25",2) Same with custom settler quota',
        'settle()           Stop settler ops',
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

global.claim = function (room, quota) {
    if (!room) {
        delete Memory.claimerTarget;
        delete Memory.claimerQuota;
        return 'Claiming OFF — no new claimers will spawn.';
    }
    Memory.claimerTarget = room;
    if (quota) Memory.claimerQuota = quota;
    return `Claiming ON → ${room} (quota: ${Memory.claimerQuota || 1}). Claimers will auto-respawn.`;
};

global.remote = function (room, miners, haulers) {
    if (!room) {
        Memory.remoteRooms = [];
        return 'Remote mining OFF — all rooms cleared.';
    }
    if (!Memory.remoteRooms) Memory.remoteRooms = [];
    // remote("W22S24", 0) removes that room
    if (miners === 0) {
        Memory.remoteRooms = Memory.remoteRooms.filter(e => e.room !== room);
        return `Remote mining stopped for ${room}. ${Memory.remoteRooms.length} room(s) remaining.`;
    }
    const existing = Memory.remoteRooms.find(e => e.room === room);
    if (existing) {
        if (miners !== undefined) existing.miners = miners;
        if (haulers !== undefined) existing.haulers = haulers;
        return `Remote mining updated → ${room} (miners: ${existing.miners}, haulers: ${existing.haulers})`;
    }
    const entry = { room, miners: miners || 1, haulers: haulers || 2 };
    Memory.remoteRooms.push(entry);
    return `Remote mining ON → ${room} (miners: ${entry.miners}, haulers: ${entry.haulers}). ${Memory.remoteRooms.length} room(s) active.`;
};

global.maintain = function (room) {
    if (!room) {
        delete Memory.maintainRoom;
        return 'Maintain OFF — no new maintainers will spawn.';
    }
    Memory.maintainRoom = room;
    return `Maintain ON → ${room}. Maintainer will auto-respawn to prevent downgrade.`;
};

global.settle = function (room, quota) {
    if (!room) {
        delete Memory.settlerRoom;
        delete Memory.settlerQuota;
        return 'Settler ops OFF — no new settlers will spawn.';
    }
    Memory.settlerRoom = room;
    if (quota) Memory.settlerQuota = quota;
    return `Settler ops ON → ${room} (quota: ${Memory.settlerQuota || 3}). Settlers will auto-respawn from home.`;
};

global.opsStatus = function () {
    const lines = ['=== Ops Status ==='];
    lines.push(Memory.raidTarget
        ? `Raid: ON → ${Memory.raidTarget} (quota: ${Memory.raidQuota || 2})`
        : 'Raid: OFF');
    lines.push(Memory.claimerTarget
        ? `Claim: ON → ${Memory.claimerTarget} (×${Memory.claimerQuota || 1})`
        : 'Claim: OFF');
    lines.push(Memory.maintainRoom
        ? `Maintain: ON → ${Memory.maintainRoom}`
        : 'Maintain: OFF');
    if (Memory.remoteRooms && Memory.remoteRooms.length) {
        for (const e of Memory.remoteRooms) {
            lines.push(`Remote: ON → ${e.room} (miners: ${e.miners || 1}, haulers: ${e.haulers || 2})`);
        }
    } else {
        lines.push('Remote: OFF');
    }
    lines.push(Memory.settlerRoom
        ? `Settle: ON → ${Memory.settlerRoom} (quota: ${Memory.settlerQuota || 3})`
        : 'Settle: OFF');
    return lines.join('\n');
};

global.epochStatus = function () {
    const sp = Object.values(Game.spawns)[0];
    if (!sp) return 'No spawn';
    const p = sysEpoch.getPolicy(sp.room);
    return `${sp.room.name}: ${sp.room.memory.epoch} (base: ${sp.room.memory.epochBase}) | policy=${JSON.stringify(p)}`;
};

global.telemetry = function () {
    const L = [];
    const sp = Object.values(Game.spawns)[0];
    const home = sp ? sp.room : null;
    const homeCtrl = home ? home.controller : null;

    L.push('=== TELEMETRY SNAPSHOT ===');
    L.push(`Game.time: ${Game.time}`);
    L.push(`Code rev: ${CODE_REV}`);

    L.push('\n--- W22S24 Controller ---');
    if (homeCtrl) {
        L.push(`RCL: ${homeCtrl.level}  progress: ${homeCtrl.progress}/${homeCtrl.progressTotal} (${(homeCtrl.progress / homeCtrl.progressTotal * 100).toFixed(1)}%)`);
        L.push(`ticksToDowngrade: ${homeCtrl.ticksToDowngrade}`);
    } else {
        L.push('(no home controller)');
    }

    L.push('\n--- W22S25 Controller ---');
    const r25 = Game.rooms['W22S25'];
    if (r25 && r25.controller) {
        const c25 = r25.controller;
        L.push(`owner: ${c25.owner ? c25.owner.username : 'none'}  RCL: ${c25.level}  ticksToDowngrade: ${c25.ticksToDowngrade}`);
    } else {
        L.push('(no visibility)');
    }

    L.push('\n--- Epoch & Ops ---');
    L.push(global.epochStatus());
    L.push(global.opsStatus());
    L.push(`Memory.maintainRoom: ${Memory.maintainRoom || 'OFF'}`);
    const remoteList = (Memory.remoteRooms || []).map(e => `${e.room}(m${e.miners || 1}/h${e.haulers || 2})`).join(', ');
    L.push(`Remote rooms: ${remoteList || 'OFF'}`);

    L.push('\n--- Creeps by role ---');
    const byRole = {};
    for (const c of Object.values(Game.creeps)) {
        const r = c.memory.role || 'unknown';
        if (!byRole[r]) byRole[r] = [];
        byRole[r].push(c.ticksToLive || '?');
    }
    for (const [role, ttls] of Object.entries(byRole).sort()) {
        ttls.sort((a, b) => (a === '?' ? 1 : b === '?' ? -1 : a - b));
        L.push(`  ${role}: ${ttls.length}  TTLs=[${ttls.join(',')}]`);
    }

    L.push('\n--- Home economy ---');
    if (home) {
        L.push(`energy: ${home.energyAvailable}/${home.energyCapacityAvailable}`);

        const storage = home.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_STORAGE })[0];
        const storageSite = home.find(FIND_MY_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_STORAGE })[0];
        L.push(`storage: ${storage ? 'YES energy=' + storage.store[RESOURCE_ENERGY] : storageSite ? 'UNDER CONSTRUCTION' : 'NONE'}`);

        const ctrlBox = homeCtrl ? homeCtrl.pos.findInRange(FIND_STRUCTURES, 3, {
            filter: s => s.structureType === STRUCTURE_CONTAINER
        })[0] : null;
        L.push(`ctrl-container: ${ctrlBox ? 'energy=' + ctrlBox.store[RESOURCE_ENERGY] : 'none'}`);

        const ramparts = home.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_RAMPART });
        const rampSites = home.find(FIND_MY_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_RAMPART });
        const lowestHits = ramparts.length > 0 ? Math.min(...ramparts.map(r => r.hits)) : '-';
        L.push(`ramparts: ${ramparts.length} built, ${rampSites.length} sites, lowest=${lowestHits}`);

        const towers = home.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_TOWER });
        L.push(`towers: ${towers.map(t => 'e=' + t.store[RESOURCE_ENERGY]).join(', ') || 'none'}`);
    }

    L.push('\n--- Spawn utilization ---');
    if (sp) {
        if (!Memory._spawnStats) Memory._spawnStats = { busy: 0, total: 0, windowStart: Game.time };
        const st = Memory._spawnStats;
        st.total++;
        if (sp.spawning) st.busy++;
        const window = st.total;
        const pct = window > 0 ? (st.busy / window * 100).toFixed(1) : '0.0';
        L.push(`${sp.name}: ${pct}% busy over ${window} ticks (since t=${st.windowStart})  ${sp.spawning ? 'SPAWNING ' + sp.spawning.name : 'IDLE'}`);
    }

    L.push('\n--- Remote (W22S25) ---');
    if (r25) {
        const rSources = r25.find(FIND_SOURCES);
        for (const src of rSources) {
            const cont = src.pos.findInRange(FIND_STRUCTURES, 1, { filter: s => s.structureType === STRUCTURE_CONTAINER })[0];
            L.push(`  source ${src.id}: ${cont ? 'container e=' + cont.store[RESOURCE_ENERGY] : 'no container'}`);
        }
    } else {
        L.push('(no visibility)');
    }
    const delivered = Memory._remoteDelivered || 0;
    L.push(`cumulative energy delivered home: ${delivered}`);

    return L.join('\n');
};

function collectTelemetryData() {
    const sp = Object.values(Game.spawns)[0];
    const home = sp ? sp.room : null;
    const homeCtrl = home ? home.controller : null;
    const r25 = Game.rooms['W22S25'];
    const data = { tick: Game.time, codeRev: CODE_REV };

    if (homeCtrl) {
        data.home = {
            rcl: homeCtrl.level, progress: homeCtrl.progress,
            progressTotal: homeCtrl.progressTotal,
            ticksToDowngrade: homeCtrl.ticksToDowngrade
        };
    }
    if (r25 && r25.controller) {
        data.w22s25 = {
            owner: r25.controller.owner ? r25.controller.owner.username : null,
            rcl: r25.controller.level,
            ticksToDowngrade: r25.controller.ticksToDowngrade
        };
    }
    if (home) {
        data.epoch = home.memory.epoch || null;
        data.epochBase = home.memory.epochBase || null;
        const policy = sysEpoch.getPolicy(home);
        data.policy = policy;
        data.energy = home.energyAvailable;
        data.energyCap = home.energyCapacityAvailable;

        const storage = home.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_STORAGE })[0];
        const storageSite = home.find(FIND_MY_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_STORAGE })[0];
        data.storage = storage ? { exists: true, energy: storage.store[RESOURCE_ENERGY] }
            : storageSite ? { exists: false, building: true } : { exists: false, building: false };

        const ctrlBox = homeCtrl ? homeCtrl.pos.findInRange(FIND_STRUCTURES, 3, {
            filter: s => s.structureType === STRUCTURE_CONTAINER
        })[0] : null;
        data.ctrlContainer = ctrlBox ? ctrlBox.store[RESOURCE_ENERGY] : null;

        const ramparts = home.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_RAMPART });
        const rampSites = home.find(FIND_MY_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_RAMPART });
        data.ramparts = {
            built: ramparts.length, sites: rampSites.length,
            lowestHits: ramparts.length > 0 ? Math.min(...ramparts.map(r => r.hits)) : null
        };

        const towers = home.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_TOWER });
        data.towers = towers.map(t => ({ energy: t.store[RESOURCE_ENERGY] }));
    }

    data.ops = {
        maintainRoom: Memory.maintainRoom || null,
        remoteRooms: Memory.remoteRooms || [],
        raidTarget: Memory.raidTarget || null,
        claimerTarget: Memory.claimerTarget || null
    };

    const creepsByRole = {};
    for (const c of Object.values(Game.creeps)) {
        const role = c.memory.role || 'unknown';
        if (!creepsByRole[role]) creepsByRole[role] = [];
        creepsByRole[role].push({ name: c.name, ttl: c.ticksToLive || null, room: c.room ? c.room.name : null });
    }
    data.creeps = creepsByRole;

    if (sp) {
        if (!Memory._spawnStats) Memory._spawnStats = { busy: 0, total: 0, windowStart: Game.time };
        const st = Memory._spawnStats;
        st.total++;
        if (sp.spawning) st.busy++;
        data.spawn = {
            name: sp.name, spawning: sp.spawning ? sp.spawning.name : null,
            busyPct: st.total > 0 ? Math.round(st.busy / st.total * 1000) / 10 : 0,
            windowTicks: st.total, windowStart: st.windowStart
        };
    }

    if (r25) {
        const remoteSources = r25.find(FIND_SOURCES);
        data.remoteSources = remoteSources.map(src => {
            const cont = src.pos.findInRange(FIND_STRUCTURES, 1, { filter: s => s.structureType === STRUCTURE_CONTAINER })[0];
            return { id: src.id, containerEnergy: cont ? cont.store[RESOURCE_ENERGY] : null };
        });
    }
    data.remoteDelivered = Memory._remoteDelivered || 0;

    return data;
}

module.exports.loop = function () {
    sysMemory.run();

    const ownedSpawns = Object.values(Game.spawns);
    const homeSpawn = ownedSpawns.find(s => s.room.name === HOME_ROOM) || ownedSpawns[0];

    // Per-room: epoch progression, spawning, tower defense, intel, HUD, roads.
    for (const spawn of ownedSpawns) {
        sysEpoch.run(spawn.room);
        sysSpawner.run(spawn);
        sysTower.run(spawn.room);
        sysIntel.run(spawn.room);
        sysHud.run(spawn.room);
        sysRoads.run(spawn.room);
    }

    // Claimers get spawn priority from homeSpawn while a target is set.
    if (homeSpawn && Memory.claimerTarget && !homeSpawn.spawning) {
        const targetRoomObj = Game.rooms[Memory.claimerTarget];
        if (targetRoomObj && targetRoomObj.controller && targetRoomObj.controller.my) {
            console.log(`[main] ${Memory.claimerTarget} controller claimed — claimer ops halted automatically`);
            delete Memory.claimerTarget;
            delete Memory.claimerQuota;
        } else {
            const cQuota = Memory.claimerQuota || 1;
            const claimers = Object.values(Game.creeps).filter(c => c.memory.role === 'claimer');
            const active = claimers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
            if (active.length < cQuota) {
                const cap = homeSpawn.room.energyCapacityAvailable;
                const body = cap >= 1300 ? [CLAIM, CLAIM, MOVE, MOVE] : [CLAIM, MOVE, MOVE];
                homeSpawn.spawnCreep(body, 'claimer_' + Game.time, {
                    memory: { role: 'claimer', targetRoom: Memory.claimerTarget }
                });
            }
        }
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
    if (Memory.raidTarget && homeSpawn && !homeSpawn.spawning) {
        const quota = Memory.raidQuota || 2;
        const raiders = Object.values(Game.creeps).filter(c => c.memory.role === 'raider' && c.memory.targetRoom === Memory.raidTarget);
        const active = raiders.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
        if (active.length < quota) {
            homeSpawn.spawnCreep([ATTACK, MOVE, MOVE], 'raider_' + Game.time, {
                memory: { role: 'raider', targetRoom: Memory.raidTarget }
            });
        }
    }

    // Auto-respawn remote miners/haulers for all rooms in Memory.remoteRooms.
    // Spawns at most one creep per tick; iterates rooms in order so each gets
    // its miners before haulers, and earlier rooms get priority over later ones.
    if (Memory.remoteRooms && Memory.remoteRooms.length && homeSpawn && !homeSpawn.spawning) {
        outer: for (const entry of Memory.remoteRooms) {
            const { room: rRoom, miners: mQuota = 1, haulers: hQuota = 2 } = entry;
            const rminers = Object.values(Game.creeps).filter(
                c => c.memory.role === 'rminer' && c.memory.targetRoom === rRoom
            );
            const activeM = rminers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
            if (activeM.length < mQuota) {
                homeSpawn.spawnCreep(
                    [WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE], 'rminer_' + Game.time,
                    { memory: { role: 'rminer', targetRoom: rRoom, homeRoom: HOME_ROOM } }
                );
                break outer;
            }
            const rhaulers = Object.values(Game.creeps).filter(
                c => c.memory.role === 'rhauler' && c.memory.targetRoom === rRoom
            );
            const activeH = rhaulers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
            if (activeH.length < hQuota) {
                homeSpawn.spawnCreep(
                    [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE], 'rhauler_' + Game.time,
                    { memory: { role: 'rhauler', targetRoom: rRoom, homeRoom: HOME_ROOM, working: false } }
                );
                break outer;
            }
        }
    }

    // Auto-respawn maintainer while Memory.maintainRoom is set.
    if (Memory.maintainRoom && homeSpawn && !homeSpawn.spawning) {
        const maintainers = Object.values(Game.creeps).filter(c => c.memory.role === 'rmaintain' && c.memory.targetRoom === Memory.maintainRoom);
        const active = maintainers.filter(c => !c.ticksToLive || c.ticksToLive >= 100);
        if (active.length === 0) {
            homeSpawn.spawnCreep([WORK, CARRY, MOVE], 'rmaintain_' + Game.time, {
                memory: { role: 'rmaintain', targetRoom: Memory.maintainRoom, working: false }
            });
        }
    }

    // Auto-respawn settlers while Memory.settlerRoom is set.
    if (Memory.settlerRoom && homeSpawn && !homeSpawn.spawning) {
        const sRoom = Memory.settlerRoom;
        const targetRoomObj = Game.rooms[sRoom];
        // Once the room has its own spawn, settler mission is complete.
        if (targetRoomObj && targetRoomObj.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_SPAWN }).length > 0) {
            console.log(`[main] ${sRoom} spawn built — settler ops halted automatically`);
            delete Memory.settlerRoom;
            delete Memory.settlerQuota;
        } else {
            const quota = Memory.settlerQuota || 3;
            const settlers = Object.values(Game.creeps).filter(c => c.memory.role === 'settler' && c.memory.targetRoom === sRoom);
            const active = settlers.filter(c => !c.ticksToLive || c.ticksToLive >= 50);
            if (active.length < quota) {
                const cap = homeSpawn.room.energyCapacityAvailable;
                const body = cap >= 500
                    ? [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE]
                    : [WORK, WORK, CARRY, CARRY, MOVE, MOVE];
                homeSpawn.spawnCreep(body, 'settler_' + Game.time, {
                    memory: { role: 'settler', targetRoom: sRoom, homeRoom: HOME_ROOM, working: false }
                });
            }
        }
    }

    if (Memory._telemetryRequest) {
        Memory.telemetry = collectTelemetryData();
        delete Memory._telemetryRequest;
    }

    try { teamNet.tnSegments(TN_HOOKS); } catch (e) { console.log('[team net] ' + e); }
    try { teamNet.tnTick(TN_HOOKS); } catch (e) { console.log('[team net] ' + e); }

    sysAudio.flush();
};