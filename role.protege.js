/**
 * Module: role.protege
 * Responsibility: Executes a minimal order vocabulary (goto, stop, survey,
 * spawn, suicide) for a second, independently controlled body, so it can
 * coexist with role.player's body rather than timesharing the same slot.
 * How to use: Registered under the 'protege' role in main.js. Call tick()
 * once per tick. Intended issuer is tools/player_agent.py (an Ollama-driven
 * loop) via Memory.protege.order — the same order-bridge shape role.player
 * already uses, just under its own Memory key. goto is a bounded task with
 * stall/deadline detection and a recorded outcome (mem.last), the same shape
 * role.player.js uses — needed so an outside caller (tools/player_agent.py)
 * can learn a destination's real engine-determined outcome instead of
 * guessing from a single moveTo return code.
 */
const playerBody = require('lib.playerBody');

const TASK_REQUIRES = { goto: [MOVE] };

// Same starting points as role.player.js's PATIENCE/DEADLINE -- not
// independently tuned for this body.
const PATIENCE = 10;
const DEADLINE = 300;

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
        Memory.protege = { creep: '', task: null, last: null, seq: 0 };
    }
    return Memory.protege;
}

function can(creep, type) {
    const parts = TASK_REQUIRES[type] || [];
    return parts.every((p) => creep.getActiveBodyparts(p) > 0);
}

// Mirrors role.player.js's finish(): the only place a task's outcome is
// decided, so mem.last always reflects a real engine-observed result
// (arrived, blocked, no-path, deadline, cancelled) rather than a guess.
function finish(mem, state, reason) {
    const task = mem.task;
    if (!task) return;
    task.state = state;
    task.reason = reason;
    task.endedAt = Game.time;
    mem.last = task;
    mem.task = null;
}

function doGoto(x, y) {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No protege body. Spawn one with pSpawn-style spawn order.' };
    }
    if (!can(creep, 'goto')) {
        return { accepted: false, reason: 'no-bodypart', message: 'This body has no MOVE part.' };
    }
    if (mem.task) {
        finish(mem, 'failed', 'superseded');
    }
    mem.seq = (mem.seq || 0) + 1;
    mem.task = {
        id: `goto@${Game.time}#${mem.seq}`,
        type: 'goto',
        x: x,
        y: y,
        issued: Game.time,
        deadline: Game.time + DEADLINE,
        state: 'active',
        reason: '',
        posBefore: null,
        lastResult: null,
        lastMoveTick: Game.time
    };
    return { accepted: true, taskId: mem.task.id, message: `Heading to (${x},${y})` };
}

function doStop() {
    const mem = store();
    if (!mem.task) return { accepted: false, reason: 'no-task', message: 'Not moving.' };
    finish(mem, 'failed', 'cancelled');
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

// Mirrors role.player.js's executeTask(): observes displacement, then
// checks arrival/capability/deadline/stall before submitting a new moveTo.
// Order matters -- arrival is checked before stall/deadline so arriving on
// the final tick counts as completion, not a race against the clock.
function executeTask(mem, creep, task) {
    if (task.posBefore &&
        (task.posBefore.x !== creep.pos.x || task.posBefore.y !== creep.pos.y)) {
        task.lastMoveTick = Game.time;
    }

    if (creep.pos.x === task.x && creep.pos.y === task.y) {
        finish(mem, 'complete', 'arrived');
        return;
    }
    if (!can(creep, task.type)) {
        finish(mem, 'failed', 'capability');
        return;
    }
    if (Game.time >= task.deadline) {
        finish(mem, 'failed', 'deadline');
        return;
    }
    if (Game.time - task.lastMoveTick >= PATIENCE) {
        finish(mem, 'failed', 'blocked');
        return;
    }

    task.posBefore = { x: creep.pos.x, y: creep.pos.y };
    task.lastResult = creep.moveTo(task.x, task.y);

    if (task.lastResult === ERR_NO_PATH) {
        finish(mem, 'failed', 'no-path');
    }
}

module.exports = {
    tick() {
        const mem = store();
        reconcileOrder(mem);
        if (mem.creep && !Game.creeps[mem.creep]) {
            if (mem.task) finish(mem, 'failed', 'body-lost');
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

        if (!mem.task) return;
        executeTask(mem, creep, mem.task);
    }
};
