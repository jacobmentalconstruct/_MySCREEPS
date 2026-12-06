/**
 * Module: test/shim
 * Responsibility: Minimal engine shim so the bot's production modules can be
 * required and exercised under plain Node, outside Screeps.
 *
 * This is not a simulator. It does not model movement, pathfinding, fatigue
 * or combat. It exists only so production decision logic (sys.epoch,
 * sys.spawner, config predicates, main's dispatch) can run against
 * controlled inputs and be asserted on directly — the same functions that
 * run in the live game, not a reimplementation of their logic.
 *
 * Invocation (from the repository root):
 *   PowerShell : $env:NODE_PATH = "."; node test/acceptance.js
 *   bash       : NODE_PATH=. node test/acceptance.js
 *
 * NODE_PATH=. is required because production modules use bare
 * require('config') style names, resolved by Screeps at runtime and by
 * Node's NODE_PATH here.
 */

const CONSTANTS = {
    OK: 0, ERR_NOT_OWNER: -1, ERR_NO_PATH: -2, ERR_BUSY: -4,
    ERR_NOT_FOUND: -5, ERR_NOT_ENOUGH_RESOURCES: -6, ERR_INVALID_TARGET: -7,
    ERR_FULL: -8, ERR_NOT_IN_RANGE: -9, ERR_INVALID_ARGS: -10,
    ERR_TIRED: -11, ERR_NO_BODYPART: -12,

    MOVE: 'move', WORK: 'work', CARRY: 'carry', ATTACK: 'attack',
    RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', CLAIM: 'claim', TOUGH: 'tough',

    STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension',
    STRUCTURE_CONTAINER: 'container', STRUCTURE_RAMPART: 'rampart',
    STRUCTURE_TOWER: 'tower', STRUCTURE_ROAD: 'road', STRUCTURE_STORAGE: 'storage',

    FIND_SOURCES: 105, FIND_SOURCES_ACTIVE: 104, FIND_CREEPS: 101,
    FIND_HOSTILE_CREEPS: 103, FIND_STRUCTURES: 107, FIND_MY_STRUCTURES: 108,
    FIND_HOSTILE_STRUCTURES: 109,
    FIND_DROPPED_RESOURCES: 106, FIND_CONSTRUCTION_SITES: 111, FIND_MINERALS: 116,
    FIND_MY_CONSTRUCTION_SITES: 112, FIND_MY_SPAWNS: 113,
    FIND_EXIT_TOP: 1, FIND_EXIT_RIGHT: 3, FIND_EXIT_BOTTOM: 5, FIND_EXIT_LEFT: 7,

    LOOK_CREEPS: 'creep', TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2,
    RESOURCE_ENERGY: 'energy',
    EVENT_ATTACK: 'attack', EVENT_OBJECT_DESTROYED: 'objectDestroyed',

    CONTROLLER_STRUCTURES: {
        extension: { 0: 0, 1: 0, 2: 5, 3: 10, 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 },
        tower: { 0: 0, 1: 0, 2: 0, 3: 1, 4: 1, 5: 2, 6: 2, 7: 3, 8: 6 },
        rampart: { 0: 0, 1: 0, 2: 2500, 3: 2500, 4: 2500, 5: 2500, 6: 2500, 7: 2500, 8: 2500 }
    }
};
Object.assign(global, CONSTANTS);

global.RoomPosition = function (x, y, roomName) {
    this.x = x; this.y = y; this.roomName = roomName;
};
global.RoomVisual = function () {
    return { text() {}, rect() {}, line() {}, circle() {} };
};

let tickCounter = 1000;

/** Advances the shared tick counter. Call this between test cases that must
 * not share sys.epoch's per-tick cache (keyed by room name, not by content —
 * see the epoch-cache safeguard test). */
function nextTick() {
    tickCounter += 1;
    if (global.Game) global.Game.time = tickCounter;
    return tickCounter;
}

/** Fresh Game/Memory/RawMemory for one test case. Does not reset the tick
 * counter, so cache-isolation is the caller's explicit responsibility. */
function resetGame() {
    global.Game = {
        creeps: {}, spawns: {}, rooms: {}, time: tickCounter,
        cpu: { getUsed: () => 0, limit: 20, tickLimit: 500, bucket: 10000 },
        map: { describeExits: () => ({}) }
    };
    global.Memory = {};
    global.RawMemory = { segments: {}, setPublicSegments() {}, setActiveSegments() {} };
}

/**
 * Builds a room fixture. find() throws for any FIND_* type not explicitly
 * stubbed in opts.find, rather than defaulting to [] — a permissive default
 * is exactly how the fixture-fidelity trap hides an unmodeled dependency
 * (measured directly: an empty FIND_SOURCES silently changed a spawner
 * decision from pioneer/[work,carry,move] to hauler/[carry,carry,move]).
 */
function makeRoom(opts) {
    opts = opts || {};
    const findResults = opts.find || {};
    return {
        name: opts.name || 'W23S24',
        memory: {},
        energyAvailable: opts.energyAvailable || 0,
        energyCapacityAvailable: opts.energyCapacityAvailable || 300,
        controller: Object.assign({
            level: 1, my: true, ticksToDowngrade: 20000, upgradeBlocked: false,
            progress: 0, progressTotal: 100, safeMode: 0, safeModeAvailable: 1,
            safeModeCooldown: 0,
            pos: Object.assign({ x: 25, y: 25, findInRange: () => [] }, opts.controllerPos || {})
        }, opts.controller || {}),
        find(type) {
            if (Object.prototype.hasOwnProperty.call(findResults, type)) {
                return findResults[type];
            }
            throw new Error(
                `shim.makeRoom: find(${type}) not stubbed for room "${opts.name}" — ` +
                `supply opts.find[${type}] explicitly rather than defaulting to []`
            );
        },
        getTerrain: () => ({ get: () => (opts.terrain || 0) }),
        visual: new RoomVisual()
    };
}

/**
 * A creep whose every property access is recorded, via Proxy. Used to
 * establish which handler touched a creep (A2) without guessing from
 * side effects alone.
 */
function makeRecordingCreep(opts, touchedLog, moveLog) {
    const base = Object.assign({
        pos: { x: 0, y: 0 },
        body: [{ type: 'move', hits: 100 }],
        ticksToLive: 1400,
        getActiveBodyparts: (t) => (t === MOVE ? 1 : 0),
        moveTo: (target) => { moveLog.push({ x: target.x, y: target.y }); return OK; },
        say: () => OK
    }, opts);

    return new Proxy(base, {
        get(target, prop) {
            if (typeof prop === 'string') touchedLog.push(prop);
            return target[prop];
        }
    });
}

module.exports = { nextTick, resetGame, makeRoom, makeRecordingCreep, tick: () => tickCounter };
