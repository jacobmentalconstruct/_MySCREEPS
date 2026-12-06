/**
 * Module: lib.playerBody
 * Responsibility: Shared, Memory-key-agnostic helpers for an independently
 * controlled body — body templates, a room+self survey snapshot, and the
 * spawn/suicide/history lifecycle a body goes through when it is retired
 * and replaced rather than upgraded in place.
 * How to use: Required by role.player and role.protege, each of which owns
 * its own Memory slot, task model and order vocabulary. Nothing here reads
 * or writes Memory directly — callers pass in the store object they own.
 */

// A creep's body is fixed for its lifetime — Screeps has no way to add parts
// to a live creep — so trying a different shape means spawning a new body
// and retiring the old one, never mutating one in place.
const BODY_TEMPLATES = {
    scout: [MOVE],
    worker: [WORK, CARRY, MOVE],
    hauler: [CARRY, CARRY, MOVE, MOVE],
    guard: [ATTACK, MOVE, MOVE],
    medic: [HEAL, MOVE]
};

/**
 * Builds a room + self snapshot for the given creep. Pure function of
 * engine state and the ally whitelist — does not touch Memory at all; the
 * caller decides where (if anywhere) to store the result.
 */
function survey(creep, allies) {
    allies = allies || [];
    const room = creep.room;

    const sources = room.find(FIND_SOURCES).map((s) => ({
        id: s.id, x: s.pos.x, y: s.pos.y, energy: s.energy, energyCapacity: s.energyCapacity
    }));

    const minerals = room.find(FIND_MINERALS).map((m) => ({
        id: m.id, x: m.pos.x, y: m.pos.y, mineralType: m.mineralType, density: m.density
    }));

    const structures = room.find(FIND_STRUCTURES).map((s) => ({
        id: s.id, x: s.pos.x, y: s.pos.y, structureType: s.structureType,
        my: s.my === true, hits: s.hits !== undefined ? s.hits : null
    }));

    const creeps = room.find(FIND_CREEPS)
        .filter((c) => c.name !== creep.name)
        .map((c) => ({
            name: c.name,
            x: c.pos.x,
            y: c.pos.y,
            relation: c.my ? 'me' : (c.owner && allies.includes(c.owner.username) ? 'ally' : 'hostile'),
            role: c.my ? c.memory.role : null
        }));

    const controller = room.controller ? {
        x: room.controller.pos.x,
        y: room.controller.pos.y,
        my: room.controller.my === true,
        level: room.controller.level,
        relation: room.controller.my ? 'me' :
            (!room.controller.owner ? 'unowned' :
                (allies.includes(room.controller.owner.username) ? 'ally' : 'hostile'))
    } : null;

    const exits = (typeof Game.map !== 'undefined' && Game.map.describeExits) ?
        Game.map.describeExits(room.name) : {};

    const self = {
        hits: creep.hits,
        hitsMax: creep.hitsMax,
        fatigue: creep.fatigue,
        ticksToLive: creep.ticksToLive,
        parts: creep.body.map((p) => p.type),
        carry: Object.assign({}, creep.store),
        carryCapacity: creep.store.getCapacity()
    };

    return {
        tick: Game.time,
        room: room.name,
        pos: { x: creep.pos.x, y: creep.pos.y },
        self: self,
        sources: sources,
        minerals: minerals,
        structures: structures,
        creeps: creeps,
        controller: controller,
        exits: exits
    };
}

// How often a room's atlas entry is worth refreshing. Visibility data
// (sources, mineral, controller ownership) changes slowly -- re-running
// room.find() every tick a body happens to stand there would be pure waste.
const ROOM_ATLAS_REFRESH = 100;

/**
 * Records what a room actually contains -- sources, mineral, controller
 * ownership, structures, and hostile presence -- the moment a body is
 * physically present to see it. This is intel the colony cannot get any
 * other way: Game.rooms/room.find() only returns real data for a room
 * something of yours currently occupies -- a neighboring or enemy room is
 * otherwise a blank the colony has never mapped. Memory.roomAtlas is
 * shared across every role that calls this (role.player, role.protege),
 * so either body's presence extends it. Throttled per room, not per call,
 * so a body idling in one room costs one room.find() burst every
 * ROOM_ATLAS_REFRESH ticks, not one per tick. discoveredAt is set once and
 * never touched again, so it stays the room's true first-sighting tick
 * across any number of later refreshes.
 */
function recordRoomSighting(room, allies) {
    allies = allies || Memory.allies || [];
    if (!Memory.roomAtlas) Memory.roomAtlas = {};
    const existing = Memory.roomAtlas[room.name];
    if (existing && Game.time - existing.lastSeen < ROOM_ATLAS_REFRESH) return;

    const sources = room.find(FIND_SOURCES).map((s) => ({ id: s.id, x: s.pos.x, y: s.pos.y }));
    const minerals = room.find(FIND_MINERALS);
    const mineral = minerals.length ?
        { id: minerals[0].id, x: minerals[0].pos.x, y: minerals[0].pos.y, mineralType: minerals[0].mineralType } :
        null;
    const controller = room.controller ? {
        x: room.controller.pos.x,
        y: room.controller.pos.y,
        my: room.controller.my === true,
        level: room.controller.level || 0,
        reservedBy: (room.controller.reservation && room.controller.reservation.username) || null
    } : null;

    // Only ownable structure types carry `.my` at all (roads/containers/
    // walls do not) -- a tri-state, not a boolean: true mine, false someone
    // else's, null not an ownable type at all. Collapsing `undefined` into
    // `false` here would count every road and wall as "foreign."
    const structures = room.find(FIND_STRUCTURES).map((s) => ({
        id: s.id, x: s.pos.x, y: s.pos.y, structureType: s.structureType,
        my: s.my === true ? true : (s.my === false ? false : null),
        hits: s.hits !== undefined ? s.hits : null
    }));
    const foreignStructureCount = structures.filter((s) => s.my === false).length;

    const hostileCreepCount = room.find(FIND_CREEPS)
        .filter((c) => !c.my && !(c.owner && allies.includes(c.owner.username)))
        .length;

    Memory.roomAtlas[room.name] = {
        discoveredAt: (existing && existing.discoveredAt) ? existing.discoveredAt : Game.time,
        lastSeen: Game.time,
        sources: sources,
        mineral: mineral,
        controller: controller,
        structures: structures,
        hostileCreepCount: hostileCreepCount,
        foreignStructureCount: foreignStructureCount
    };
}

/**
 * Spawns a new body from a named template under the given role, and logs
 * it to mem.history. Does not touch the caller's "which creep is active"
 * field — the new creep claims that itself, the first tick it calls run().
 */
function spawnBody(mem, type, roleName, resultName) {
    const body = BODY_TEMPLATES[type];
    if (!body) {
        return {
            accepted: false, reason: 'unknown-type',
            message: `Unknown body type "${type}". Known: ${Object.keys(BODY_TEMPLATES).join(', ')}`
        };
    }

    const spawn = Object.values(Game.spawns).find((s) => !s.spawning);
    if (!spawn) {
        return { accepted: false, reason: 'no-spawn', message: 'No idle spawn available.' };
    }

    const name = `${roleName}_${type}_${Game.time}`;
    const result = spawn.spawnCreep(body, name, { memory: { role: roleName, playerType: type } });
    if (result !== OK) {
        return { accepted: false, reason: 'spawn-failed', message: `spawnCreep failed: ${resultName(result)}` };
    }

    if (!mem.history) mem.history = [];
    mem.history.push({ type: type, name: name, spawnedAt: Game.time, diedAt: null });

    return { accepted: true, message: `Spawning ${type} [${body.join(',')}] as ${name}` };
}

/** suicide() works on any body regardless of parts. */
function suicideBody(mem, creep, resultName) {
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No body. Spawn one first.' };
    }
    const result = creep.suicide();
    if (result !== OK) {
        return { accepted: false, reason: 'suicide-failed', message: `suicide() failed: ${resultName(result)}` };
    }
    return { accepted: true, message: `${creep.name} suicided. The slot will be claimed by the next body of its role.` };
}

/**
 * Closes out the history entry for whichever body just died, independent
 * of any task state. Callers hold mem at the Memory root (not creep.memory)
 * specifically so this survives the body that earned it.
 */
function closeHistory(mem, deadName) {
    if (!mem.history || !deadName) return;
    const open = mem.history.find((h) => h.name === deadName && !h.diedAt);
    if (open) open.diedAt = Game.time;
}

module.exports = { BODY_TEMPLATES, survey, spawnBody, suicideBody, closeHistory, recordRoomSighting };
