/**
 * Module: role.protege
 * Responsibility: Executes a minimal order vocabulary (goto, stop, survey,
 * spawn, suicide) for a second, independently controlled body, so it can
 * coexist with role.player's body rather than timesharing the same slot.
 * How to use: Registered under the 'protege' role in main.js. Call tick()
 * once per tick. Intended issuer is tools/player_agent.py (an Ollama-driven
 * loop) via Memory.protege.order — the same order-bridge shape role.player
 * already uses, just under its own Memory key and its own, much simpler
 * movement model: no stall detection, no deadline, just "move toward target
 * until there, or until told otherwise."
 */
const playerBody = require('lib.playerBody');

const RESULT_NAMES = {};
RESULT_NAMES[OK] = 'OK';
RESULT_NAMES[ERR_NOT_OWNER] = 'ERR_NOT_OWNER';
RESULT_NAMES[ERR_NO_PATH] = 'ERR_NO_PATH';
RESULT_NAMES[ERR_BUSY] = 'ERR_BUSY';
RESULT_NAMES[ERR_INVALID_TARGET] = 'ERR_INVALID_TARGET';
RESULT_NAMES[ERR_TIRED] = 'ERR_TIRED';
RESULT_NAMES[ERR_NO_BODYPART] = 'ERR_NO_BODYPART';

function resultName(code) {
    if (code === null || code === undefined) return 'none';
    return RESULT_NAMES[code] !== undefined ? RESULT_NAMES[code] : String(code);
}

// Memory.protege, not creep.memory, for the same reason role.player uses
// Memory.player: sys.memory.run() deletes Memory.creeps for the dead before
// a death could otherwise be reported or its history closed out.
function store() {
    if (!Memory.protege) {
        Memory.protege = { creep: '', target: null, lastResult: null };
    }
    return Memory.protege;
}

function doGoto(x, y) {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No protege body. Spawn one with pSpawn-style spawn order.' };
    }
    if (creep.getActiveBodyparts(MOVE) === 0) {
        return { accepted: false, reason: 'no-bodypart', message: 'This body has no MOVE part.' };
    }
    mem.target = { x: x, y: y };
    return { accepted: true, message: `Heading to (${x},${y})` };
}

function doStop() {
    const mem = store();
    if (!mem.target) return { accepted: false, reason: 'no-target', message: 'Not moving.' };
    mem.target = null;
    return { accepted: true, message: 'Stopped.' };
}

function doSurvey() {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No protege body. Spawn one first.' };
    }
    mem.survey = playerBody.survey(creep, Memory.allies || []);
    return {
        accepted: true,
        message: `Surveyed ${mem.survey.room} @ (${mem.survey.pos.x},${mem.survey.pos.y}): ` +
            `self [${mem.survey.self.parts.join(',')}] ${mem.survey.self.hits}/${mem.survey.self.hitsMax}hp, ` +
            `${mem.survey.sources.length} source(s), ${mem.survey.creeps.length} other creep(s)`
    };
}

function doSpawn(type) {
    return playerBody.spawnBody(store(), type, 'protege', resultName);
}

function doSuicide() {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    return playerBody.suicideBody(mem, creep, resultName);
}

function reconcileOrder(mem) {
    const order = Memory.protege && Memory.protege.order;
    if (!order || !order.id || mem.lastHandledOrderId === order.id) return;
    mem.lastHandledOrderId = order.id;

    let result;
    switch (order.type) {
        case 'goto': result = doGoto(order.x, order.y); break;
        case 'stop': result = doStop(); break;
        case 'survey': result = doSurvey(); break;
        case 'spawn': result = doSpawn(order.playerType); break;
        case 'suicide': result = doSuicide(); break;
        default: result = { accepted: false, reason: 'unknown-type', message: `Unknown order type: ${order.type}` };
    }

    mem.orderResult = Object.assign({ id: order.id, resolvedAt: Game.time }, result);
}

module.exports = {
    tick() {
        const mem = store();
        reconcileOrder(mem);
        if (mem.creep && !Game.creeps[mem.creep]) {
            playerBody.closeHistory(mem, mem.creep);
        }
    },

    run(creep) {
        const mem = store();

        // Claim the slot if it is empty or its holder is gone — same pattern
        // role.player uses, so a new body takes over automatically once the
        // old one is gone, with no manual hand-off step.
        if (!mem.creep || !Game.creeps[mem.creep]) {
            mem.creep = creep.name;
        }
        if (mem.creep !== creep.name) return;

        if (!mem.target) return;
        if (creep.pos.x === mem.target.x && creep.pos.y === mem.target.y) {
            mem.target = null;
            return;
        }
        mem.lastResult = creep.moveTo(mem.target.x, mem.target.y);
    }
};
