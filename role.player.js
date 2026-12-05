/**
 * Module: role.player
 * Responsibility: Executes one bounded movement task for an individually controlled creep and reports its outcome from observed state.
 * How to use: Registered under the 'player' role in main.js. Call tick() once per tick. Drive from the console with pGoto(x, y), pStop(), pStatus().
 */
const config = require('config');

// Rules: which body parts a task requires. Capabilities themselves are never
// stored — they are read live from getActiveBodyparts, so a damaged creep
// loses tasks from its available set without any bookkeeping.
const TASK_REQUIRES = { goto: [MOVE] };

// Both bounded values are starting points, not established answers. Too short
// calls ordinary traffic terminal; too long conceals a genuine stall.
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

// The task record lives at Memory.player, not in creep.memory: sys.memory.run()
// deletes Memory.creeps for dead creeps at the start of every tick, which would
// destroy the evidence before a death could be reported as a failure.
function store() {
    if (!Memory.player) {
        Memory.player = { creep: '', task: null, last: null };
    }
    return Memory.player;
}

function can(creep, type) {
    const parts = TASK_REQUIRES[type] || [];
    return parts.every((p) => creep.getActiveBodyparts(p) > 0);
}

function finish(mem, state, reason) {
    const task = mem.task;
    if (!task) return;
    task.state = state;
    task.reason = reason;
    task.endedAt = Game.time;
    mem.last = task;
    mem.task = null;
}

module.exports = {
    /**
     * Reconciles a task whose assigned body no longer exists. Must run every
     * tick, including ticks where run() is never called because the creep died.
     */
    tick() {
        const mem = store();
        if (!mem.task) return;
        if (mem.creep && !Game.creeps[mem.creep]) {
            finish(mem, 'failed', 'body-lost');
        }
    },

    run(creep) {
        const mem = store();

        // Claim the slot if it is empty or its holder is gone.
        if (!mem.creep || !Game.creeps[mem.creep]) {
            mem.creep = creep.name;
        }
        if (mem.creep !== creep.name) return;

        const task = mem.task;
        if (!task) return;

        // Observe displacement since the intent submitted last tick. Actual
        // movement is the progress measure; range to target is not, because a
        // legitimate detour increases range while making real progress.
        if (task.posBefore &&
            (task.posBefore.x !== creep.pos.x || task.posBefore.y !== creep.pos.y)) {
            task.lastMoveTick = Game.time;
        }

        // Predicate before stall and deadline, so arriving on the final tick
        // counts as completion. Completion asserts an observed condition, not
        // an observed change: a creep already here has completed without moving.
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

        // A MOVE-only body generates no fatigue weight, so a stall here is
        // unambiguously obstruction. A loaded body would also stall while
        // waiting out ERR_TIRED, which this does not yet distinguish — see
        // TRANCHE_A.md, deferred conditions.
        if (Game.time - task.lastMoveTick >= PATIENCE) {
            finish(mem, 'failed', 'blocked');
            return;
        }

        // Submit, and retain what is needed to judge the consequence next tick.
        // An OK here establishes acceptance only. It never establishes arrival.
        task.posBefore = { x: creep.pos.x, y: creep.pos.y };
        task.lastResult = creep.moveTo(
            new RoomPosition(task.x, task.y, creep.room.name),
            {
                ignoreCreeps: task.ignoreCreeps === true,
                visualizePathStyle: { stroke: '#00ffff' }
            }
        );

        if (task.lastResult === ERR_NO_PATH) {
            finish(mem, 'failed', 'no-path');
        }
    }
};

global.pGoto = function (x, y, ignoreCreeps) {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return 'No player body. Spawn one with memory { role: "player" }.';
    }
    // 1-48, not 0-49: the border ring is exit tiles. Standing on one moves the
    // creep to the adjacent room, after which the task's room-relative target
    // would follow it. sys.epoch.js:126 treats the interior the same way.
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        x < 1 || x > 48 || y < 1 || y > 48) {
        return 'Invalid target: x and y must be integers in 1-48 (border tiles are exits).';
    }
    if (!can(creep, 'goto')) {
        return 'Body cannot move: no active MOVE part.';
    }

    // Never let a task vanish without an outcome.
    if (mem.task) {
        finish(mem, 'failed', 'superseded');
    }

    mem.task = {
        type: 'goto',
        x: x,
        y: y,
        issued: Game.time,
        deadline: Game.time + DEADLINE,
        state: 'active',
        reason: '',
        posBefore: null,
        lastResult: null,
        lastMoveTick: Game.time,
        ignoreCreeps: ignoreCreeps === true
    };

    return `goto (${x},${y}) issued tick ${Game.time}, deadline ${mem.task.deadline}` +
           (ignoreCreeps === true ? ' [ignoreCreeps]' : '');
};

global.pStop = function () {
    const mem = store();
    if (!mem.task) return 'No active task.';
    // Recorded as a failure, not a completion: the objective was not achieved.
    finish(mem, 'failed', 'cancelled');
    return 'Task cancelled. No further movement intents will be submitted.';
};

global.pStatus = function () {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    const lines = ['=== Player ==='];

    if (!creep) {
        lines.push(`Body: ${mem.creep || '(none)'} - not alive`);
    } else {
        lines.push(`Body: ${creep.name} at (${creep.pos.x},${creep.pos.y}) in ${creep.room.name}`);
        lines.push(`Parts: ${creep.body.map((p) => p.type).join(',')}  TTL: ${creep.ticksToLive}`);
        lines.push(`Counted as colony workforce: ${config.isColonyCreep(creep)}`);
    }

    const t = mem.task;
    if (t) {
        lines.push(`Task: ${t.type} -> (${t.x},${t.y})  state: ${t.state}`);
        lines.push(`  issued ${t.issued}  deadline ${t.deadline}  now ${Game.time}`);
        lines.push(`  last displacement tick ${t.lastMoveTick} (${Game.time - t.lastMoveTick} ago, patience ${PATIENCE})`);
        lines.push(`  last engine result: ${resultName(t.lastResult)}`);
    } else {
        lines.push('Task: none active');
    }

    const l = mem.last;
    if (l) {
        lines.push(`Last outcome: ${l.type} -> (${l.x},${l.y})  ${l.state}/${l.reason}  ended tick ${l.endedAt}`);
    }

    return lines.join('\n');
};
