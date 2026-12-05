/**
 * Module: role.player
 * Responsibility: Executes one bounded movement task for an individually controlled creep and reports its outcome from observed state.
 * How to use: Registered under the 'player' role in main.js. Call tick() once per tick. Drive from the console with pGoto(x, y), pStop(), pStatus(), pSurvey(), pSurveyData(). Observe with pTraceStart(), pTrace(), pTraceStop(). Change bodies with pSpawn(type) and pSuicide() — a body is fixed for its lifetime, so trying a different one is always spawn-new/retire-old, never an in-place upgrade. Known types: scout, worker, hauler, guard, medic (BODY_TEMPLATES).
 */
const config = require('config');

// Rules: which body parts a task requires. Capabilities themselves are never
// stored — they are read live from getActiveBodyparts, so a damaged creep
// loses tasks from its available set without any bookkeeping.
const TASK_REQUIRES = { goto: [MOVE] };

// Named body templates for experimentation. A creep's body is fixed for its
// lifetime — Screeps has no way to add parts to a live creep — so trying a
// different shape means spawning a new body and retiring the old one, never
// mutating one in place.
const BODY_TEMPLATES = {
    scout: [MOVE],
    worker: [WORK, CARRY, MOVE],
    hauler: [CARRY, CARRY, MOVE, MOVE],
    guard: [ATTACK, MOVE, MOVE],
    medic: [HEAL, MOVE]
};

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
        Memory.player = { creep: '', task: null, last: null, seq: 0 };
    }
    return Memory.player;
}

// Closes out the history entry for whichever body just died, independent of
// whether a task was active. Memory.player (and its history) lives at the
// Memory root, not creep.memory, specifically so this survives the body
// that earned it — sys.memory.run() deletes Memory.creeps for the dead
// before this ever gets a chance to run otherwise.
function closeHistory(mem) {
    if (!mem.history || !mem.creep) return;
    const open = mem.history.find((h) => h.name === mem.creep && !h.diedAt);
    if (open) open.diedAt = Game.time;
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

// --- Observation -----------------------------------------------------------
// An opt-in, bounded trace of player task execution. The observer reads
// outcomes; it never participates in the decisions it records. When no
// session is active, every call below is one property check and an early
// return — see tools/TRANCHE_A.md for the measured cost of that path.
//
// Contract: each sample separates the tick an engine result was SUBMITTED
// (engineResultTick) from the tick a position is OBSERVED. An OK recorded at
// tick N is not evidence that movement happened at tick N — the consequence,
// if any, shows up as a position change in the following sample.

const MAX_TRACE_CAPACITY = 200;
const POST_TERMINAL_WINDOW = 5;

// A sample's state is 'active' only while its task is still being pursued.
// Any other state (re)starts the post-terminal countdown; an 'active' sample
// always clears it, so a new task started right after a supersede or
// cancellation does not inherit a stale countdown from the task it replaced.
function pushSample(trace, sample) {
    trace.samples.push(sample);
    if (trace.firstRetainedTick === null) trace.firstRetainedTick = sample.tick;
    trace.lastRetainedTick = sample.tick;

    if (trace.samples.length > trace.capacity) {
        trace.samples.shift();
        trace.discarded += 1;
        trace.firstRetainedTick = trace.samples[0].tick;
    }

    if (sample.state === 'active') {
        trace.terminalAt = null;
    } else {
        if (trace.terminalAt === null) trace.terminalAt = sample.tick;
        if (sample.tick - trace.terminalAt >= POST_TERMINAL_WINDOW) {
            trace.active = false;
        }
    }
}

// Records one tick of a task that is still active, or the single tick on
// which it just ended (call this once, right after finish() — the state and
// reason it reads come from the same task object finish() just updated).
function recordSample(mem, creep, task) {
    const trace = mem.trace;
    if (!trace || !trace.active) return;

    const dest = { x: task.x, y: task.y };
    let occupants = null;
    if (typeof creep.room.lookForAt === 'function') {
        occupants = creep.room.lookForAt(LOOK_CREEPS, dest.x, dest.y)
            .map((c) => c.name)
            .filter((n) => n !== creep.name);
    }

    pushSample(trace, {
        tick: Game.time,
        taskId: task.id,
        creep: creep.name,
        room: creep.room.name,
        pos: { x: creep.pos.x, y: creep.pos.y },
        dest: dest,
        range: Math.max(Math.abs(creep.pos.x - dest.x), Math.abs(creep.pos.y - dest.y)),
        state: task.state,
        reason: task.reason || '',
        // null unless something was submitted THIS tick — never the stale
        // result of a previous tick's submission.
        engineResult: task.submittedThisTick ? resultName(task.lastResult) : null,
        engineResultTick: task.submittedThisTick ? Game.time : null,
        lastMoveTick: task.lastMoveTick,
        destOccupants: occupants
    });
}

// Continues the record after a task has ended, for up to POST_TERMINAL_WINDOW
// ticks, so cancellation, arrival and blockage are followed by visible
// quiescence rather than the trace simply going silent the instant mem.task
// is cleared. Requires a live creep to observe position/room from — there is
// no equivalent tail after body-loss (see recordBodyLossSample).
function recordQuiescenceSample(mem, creep) {
    const trace = mem.trace;
    if (!trace || !trace.active) return;
    const last = mem.last;
    if (!last) return;

    const dest = { x: last.x, y: last.y };
    let occupants = null;
    if (typeof creep.room.lookForAt === 'function') {
        occupants = creep.room.lookForAt(LOOK_CREEPS, dest.x, dest.y)
            .map((c) => c.name)
            .filter((n) => n !== creep.name);
    }

    pushSample(trace, {
        tick: Game.time,
        taskId: last.id,
        creep: creep.name,
        room: creep.room.name,
        pos: { x: creep.pos.x, y: creep.pos.y },
        dest: dest,
        range: Math.max(Math.abs(creep.pos.x - dest.x), Math.abs(creep.pos.y - dest.y)),
        state: last.state,
        reason: last.reason || '',
        engineResult: null,
        engineResultTick: null,
        lastMoveTick: last.lastMoveTick,
        destOccupants: occupants,
        quiescence: true
    });
}

function recordBodyLossSample(mem, task) {
    const trace = mem.trace;
    if (!trace || !trace.active) return;

    // No post-terminal tail follows this one: the body is gone, so there is
    // no position or room left to observe on a subsequent tick. This is the
    // single piece of evidence for this task's end, not the start of a tail.
    pushSample(trace, {
        tick: Game.time,
        taskId: task.id,
        creep: mem.creep,
        room: null,
        pos: task.posBefore || null,
        dest: { x: task.x, y: task.y },
        range: null,
        state: task.state,
        reason: task.reason || '',
        engineResult: null,
        engineResultTick: null,
        lastMoveTick: task.lastMoveTick,
        destOccupants: null,
        note: 'body-lost: position is last known, not freshly observed this tick'
    });

    // Close the session explicitly rather than leaving it "active" forever.
    // pushSample's own window logic cannot do this: it only closes once the
    // window has elapsed on a LATER sample, and body-loss produces no later
    // sample — there is no creep left to call run() with. Without this, a
    // body-lost trace would sit at active:true indefinitely with a stale
    // terminalAt, never honestly reporting that it has concluded.
    trace.active = false;
}

// --- Execution ---------------------------------------------------------------

function executeTask(mem, creep, task) {
    task.submittedThisTick = false;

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
    task.submittedThisTick = true;

    if (task.lastResult === ERR_NO_PATH) {
        finish(mem, 'failed', 'no-path');
    }
}

// --- Order bridge ------------------------------------------------------------
// An order is a single instruction written to Memory.player.order by
// something outside the console (the Python CLI/GUI bridge). It carries its
// own id so reconciliation is idempotent: a bridge that retries a write it is
// unsure landed will not cause the same instruction to execute twice. The
// bridge itself — not this module — is responsible for not overwriting an
// order it has not yet seen resolved; this module only guarantees each id it
// sees is acted on exactly once and answered in orderResult.

function reconcileOrder(mem) {
    const order = Memory.player && Memory.player.order;
    if (!order || !order.id || mem.lastHandledOrderId === order.id) return;
    mem.lastHandledOrderId = order.id;

    let result;
    switch (order.type) {
        case 'goto': result = doGoto(order.x, order.y, order.ignoreCreeps === true); break;
        case 'stop': result = doStop(); break;
        case 'trace_start': result = doTraceStart(order.capacity); break;
        case 'trace_stop': result = doTraceStop(); break;
        case 'survey': result = doSurvey(); break;
        case 'spawn': result = doSpawn(order.playerType); break;
        case 'suicide': result = doSuicide(); break;
        default: result = { accepted: false, reason: 'unknown-type', message: `Unknown order type: ${order.type}` };
    }

    mem.orderResult = Object.assign({ id: order.id, resolvedAt: Game.time }, result);
}

module.exports = {
    /**
     * Reconciles a task whose assigned body no longer exists, and any pending
     * order from the bridge. Must run every tick, including ticks where run()
     * is never called because the creep died.
     */
    tick() {
        const mem = store();
        reconcileOrder(mem);
        if (mem.creep && !Game.creeps[mem.creep]) {
            closeHistory(mem);
        }
        if (!mem.task) return;
        if (mem.creep && !Game.creeps[mem.creep]) {
            const task = mem.task;
            finish(mem, 'failed', 'body-lost');
            recordBodyLossSample(mem, task);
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
        if (task) {
            executeTask(mem, creep, task);
            recordSample(mem, creep, task);
            return;
        }

        // No active task. If one just ended, continue its post-terminal tail
        // (recordQuiescenceSample no-ops once the trace has closed itself).
        recordQuiescenceSample(mem, creep);
    }
};

// Each do* function performs the action and returns a plain result object
// {accepted, reason?, message, ...}, shared verbatim by the matching console
// global (which returns only .message, preserving existing console UX) and
// by reconcileOrder (which stores the whole object as the order's answer).

function doGoto(x, y, ignoreCreeps) {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No player body. Spawn one with memory { role: "player" }.' };
    }
    // 1-48, not 0-49: the border ring is exit tiles. Standing on one moves the
    // creep to the adjacent room, after which the task's room-relative target
    // would follow it. sys.epoch.js:126 treats the interior the same way.
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        x < 1 || x > 48 || y < 1 || y > 48) {
        return { accepted: false, reason: 'invalid-target', message: 'Invalid target: x and y must be integers in 1-48 (border tiles are exits).' };
    }
    if (!can(creep, 'goto')) {
        return { accepted: false, reason: 'capability', message: 'Body cannot move: no active MOVE part.' };
    }

    // Never let a task vanish without an outcome — including in the trace.
    if (mem.task) {
        const superseded = mem.task;
        finish(mem, 'failed', 'superseded');
        superseded.submittedThisTick = false; // nothing was submitted this call
        recordSample(mem, creep, superseded);
    }

    // A sequence number, not just the tick, so two orders issued within the
    // same tick — e.g. a Memory-order bridge draining a queue — get distinct
    // ids instead of colliding on `goto@<tick>`.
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
        lastMoveTick: Game.time,
        ignoreCreeps: ignoreCreeps === true
    };

    return {
        accepted: true,
        taskId: mem.task.id,
        message: `goto (${x},${y}) issued tick ${Game.time}, deadline ${mem.task.deadline}` +
            (ignoreCreeps === true ? ' [ignoreCreeps]' : '')
    };
}

function doStop() {
    const mem = store();
    if (!mem.task) return { accepted: false, reason: 'no-task', message: 'No active task.' };
    const task = mem.task;
    // Recorded as a failure, not a completion: the objective was not achieved.
    finish(mem, 'failed', 'cancelled');
    task.submittedThisTick = false; // this call submitted nothing

    const creep = Game.creeps[mem.creep];
    if (creep) {
        recordSample(mem, creep, task);
    } else {
        recordBodyLossSample(mem, task);
    }

    return { accepted: true, message: 'Task cancelled. No further movement intents will be submitted.' };
}

// Spawns a new player body from a named template and logs it to history.
// Does not touch the current body or mem.creep — the new creep claims the
// slot itself, the first tick it calls run() (see run()'s "claim the slot
// if empty or its holder is gone"), which is also how a slot recovers after
// doSuicide() or any other death with nothing waiting to replace it.
function doSpawn(type) {
    const body = BODY_TEMPLATES[type];
    if (!body) {
        return {
            accepted: false, reason: 'unknown-type',
            message: `Unknown player type "${type}". Known: ${Object.keys(BODY_TEMPLATES).join(', ')}`
        };
    }

    const spawn = Object.values(Game.spawns).find((s) => !s.spawning);
    if (!spawn) {
        return { accepted: false, reason: 'no-spawn', message: 'No idle spawn available.' };
    }

    const name = `player_${type}_${Game.time}`;
    const result = spawn.spawnCreep(body, name, { memory: { role: 'player', playerType: type } });
    if (result !== OK) {
        return { accepted: false, reason: 'spawn-failed', message: `spawnCreep failed: ${resultName(result)}` };
    }

    const mem = store();
    if (!mem.history) mem.history = [];
    mem.history.push({ type: type, name: name, spawnedAt: Game.time, diedAt: null });

    return { accepted: true, message: `Spawning ${type} [${body.join(',')}] as ${name}` };
}

// suicide() works on any body regardless of parts — it is always available,
// unlike the task-bound capabilities in TASK_REQUIRES.
function doSuicide() {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No player body. Spawn one with memory { role: "player" }.' };
    }

    const result = creep.suicide();
    if (result !== OK) {
        return { accepted: false, reason: 'suicide-failed', message: `suicide() failed: ${resultName(result)}` };
    }

    return { accepted: true, message: `${creep.name} suicided. The slot will be claimed by the next player-role body.` };
}

// A survey is a snapshot, not a task: it has no progress, no deadline, no
// stall to detect — it reports what is observed in the room this tick and
// is done. It does not touch mem.task at all, so it never competes with or
// interrupts a goto in progress. Requires no body part: any creep, even one
// with no WORK/ATTACK/CLAIM at all, can look around.
function doSurvey() {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No player body. Spawn one with memory { role: "player" }.' };
    }

    const room = creep.room;
    const allies = Memory.allies || [];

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

    // 'relation' reuses the same ally list the rest of the colony already
    // trusts (Memory.allies) — not a second classification scheme.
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

    // Self-state: what the body itself can currently do, read live from the
    // same getActiveBodyparts pattern TASK_REQUIRES already relies on, not
    // tracked separately — a damaged or re-equipped body reports accurately
    // with no bookkeeping to go stale.
    const carryCapacity = creep.store.getCapacity();
    const self = {
        hits: creep.hits,
        hitsMax: creep.hitsMax,
        fatigue: creep.fatigue,
        ticksToLive: creep.ticksToLive,
        parts: creep.body.map((p) => p.type),
        carry: Object.assign({}, creep.store),
        carryCapacity: carryCapacity
    };

    mem.survey = {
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

    return {
        accepted: true,
        message: `Surveyed ${room.name} @ (${creep.pos.x},${creep.pos.y}): ` +
            `self [${self.parts.join(',')}] ${self.hits}/${self.hitsMax}hp, ` +
            `${sources.length} source(s), ${minerals.length} mineral(s), ` +
            `${structures.length} structure(s), ${creeps.length} other creep(s), ` +
            `controller ${controller ? controller.relation : 'none'}, ` +
            `${Object.keys(exits).length} exit(s)`
    };
}

global.pGoto = function (x, y, ignoreCreeps) {
    return doGoto(x, y, ignoreCreeps).message;
};

global.pStop = function () {
    return doStop().message;
};

global.pSurvey = function () {
    return doSurvey().message;
};

global.pSurveyData = function () {
    const mem = store();
    if (!mem.survey) return 'No survey yet. Call pSurvey() first.';
    return JSON.stringify(mem.survey, null, 2);
};

global.pSpawn = function (type) {
    return doSpawn(type).message;
};

global.pSuicide = function () {
    return doSuicide().message;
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
        lines.push(`Task: ${t.id}  ${t.type} -> (${t.x},${t.y})  state: ${t.state}`);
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

    const order = Memory.player && Memory.player.order;
    if (order) {
        const r = mem.orderResult;
        const resolved = r && r.id === order.id;
        lines.push(`Order: ${order.id}  ${order.type}  ${resolved ? `resolved: ${r.message}` : 'awaiting next tick'}`);
    }

    if (mem.history && mem.history.length > 0) {
        lines.push('History:');
        for (const h of mem.history.slice(-5)) {
            const lifespan = h.diedAt ? `${h.diedAt - h.spawnedAt} ticks` : 'alive';
            lines.push(`  ${h.name} (${h.type})  spawned ${h.spawnedAt}  ${lifespan}`);
        }
    }

    return lines.join('\n');
};

function doTraceStart(capacity) {
    const mem = store();
    // Clamped, not merely defaulted: an arbitrarily large request must not
    // bypass the bound this contract is built around.
    const requested = (Number.isInteger(capacity) && capacity > 0) ? capacity : MAX_TRACE_CAPACITY;
    mem.trace = {
        active: true,
        capacity: Math.min(requested, MAX_TRACE_CAPACITY),
        samples: [],
        discarded: 0,
        firstRetainedTick: null,
        lastRetainedTick: null,
        terminalAt: null,
        startedTick: Game.time
    };
    return {
        accepted: true,
        capacity: mem.trace.capacity,
        message: `Trace session started tick ${Game.time}, capacity ${mem.trace.capacity}. ` +
            'Prior evidence discarded.'
    };
}

function doTraceStop() {
    const mem = store();
    if (!mem.trace) return { accepted: false, reason: 'no-trace', message: 'No trace session.' };
    mem.trace.active = false;
    return {
        accepted: true,
        message: `Trace stopped tick ${Game.time}. ` +
            `${mem.trace.samples.length} samples retained, ${mem.trace.discarded} discarded.`
    };
}

global.pTraceStart = function (capacity) {
    return doTraceStart(capacity).message;
};

global.pTraceStop = function () {
    return doTraceStop().message;
};

global.pTrace = function () {
    const mem = store();
    if (!mem.trace) return 'No trace session. Call pTraceStart() first.';
    const t = mem.trace;
    return JSON.stringify({
        active: t.active,
        capacity: t.capacity,
        startedTick: t.startedTick,
        retainedCount: t.samples.length,
        discardedCount: t.discarded,
        firstRetainedTick: t.firstRetainedTick,
        lastRetainedTick: t.lastRetainedTick,
        truncated: t.discarded > 0,
        samples: t.samples
    }, null, 2);
};
