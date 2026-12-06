/**
 * Module: role.player
 * Responsibility: Executes one bounded movement task for an individually controlled creep and reports its outcome from observed state.
 * How to use: Registered under the 'player' role in main.js. Call tick() once per tick. Drive from the console with pGoto(x, y), pStop(), pStatus(), pSurvey(), pSurveyData(). Observe with pTraceStart(), pTrace(), pTraceStop(). Change bodies with pSpawn(type) and pSuicide() — a body is fixed for its lifetime, so trying a different one is always spawn-new/retire-old, never an in-place upgrade. Known types: scout, worker, hauler, guard, medic (BODY_TEMPLATES).
 */
const config = require('config');
const playerBody = require('lib.playerBody');
const BODY_TEMPLATES = playerBody.BODY_TEMPLATES;

// Rules: which body parts a task requires. Capabilities themselves are never
// stored — they are read live from getActiveBodyparts, so a damaged creep
// loses tasks from its available set without any bookkeeping.
const TASK_REQUIRES = { goto: [MOVE] };

// Both bounded values are starting points, not established answers. Too short
// calls ordinary traffic terminal; too long conceals a genuine stall.
const PATIENCE = 10;
const DEADLINE = 300;

// Found through real use: a body quietly aged out to under 600 ticks left
// with nothing surfacing it — a human or agent only sees ticksToLive if
// they think to check. This threshold is a starting point, not tuned.
const TTL_WARNING = 150;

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
// return — overhead per inactive tick is one property check and an early return.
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
    // Room is checked too -- (x,y) alone is ambiguous across rooms, and
    // without this a creep merely passing through a room that happens to
    // share the target's local coordinates would be declared arrived.
    if (creep.room.name === task.room && creep.pos.x === task.x && creep.pos.y === task.y) {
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
    // ERR_TIRED stall is not yet distinguished from obstruction.
    if (Game.time - task.lastMoveTick >= PATIENCE) {
        finish(mem, 'failed', 'blocked');
        return;
    }

    // Submit, and retain what is needed to judge the consequence next tick.
    // An OK here establishes acceptance only. It never establishes arrival.
    task.posBefore = { x: creep.pos.x, y: creep.pos.y };
    task.lastResult = creep.moveTo(
        new RoomPosition(task.x, task.y, task.room),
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
        case 'goto': result = doGoto(order.x, order.y, order.ignoreCreeps === true, order.room); break;
        case 'stop': result = doStop(); break;
        case 'trace_start': result = doTraceStart(order.capacity); break;
        case 'trace_stop': result = doTraceStop(); break;
        case 'survey': result = doSurvey(); break;
        case 'scan': result = doScan(); break;
        case 'spawn': result = doSpawn(order.playerType); break;
        case 'suicide': result = doSuicide(); break;
        case 'scout': result = doScout(order.rooms, order.returnAfter); break;
        case 'scout_cancel': result = doScoutCancel(); break;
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
            playerBody.closeHistory(mem, mem.creep);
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

        playerBody.recordRoomSighting(creep.room);

        const task = mem.task;
        if (task) {
            executeTask(mem, creep, task);
            recordSample(mem, creep, task);
            return;
        }

        // No active task. Advance an in-progress scout mission before falling
        // through to the quiescence tail (scout may issue a new goto task).
        if (advanceScout(mem, creep)) return;
        recordQuiescenceSample(mem, creep);
    }
};

// Each do* function performs the action and returns a plain result object
// {accepted, reason?, message, ...}, shared verbatim by the matching console
// global (which returns only .message, preserving existing console UX) and
// by reconcileOrder (which stores the whole object as the order's answer).

function doGoto(x, y, ignoreCreeps, room) {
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

    // room defaults to wherever the creep currently is, preserving the old
    // same-room-only behavior for every caller that does not pass one. A
    // caller that loaded a different room's view and clicked a spot in it
    // (e.g. the GUI) must pass that room explicitly, or (x,y) is read as
    // local coordinates in the creep's CURRENT room instead -- which is
    // exactly the bug this parameter exists to fix.
    const targetRoom = room || creep.room.name;

    // A sequence number, not just the tick, so two orders issued within the
    // same tick — e.g. a Memory-order bridge draining a queue — get distinct
    // ids instead of colliding on `goto@<tick>`.
    mem.seq = (mem.seq || 0) + 1;
    mem.task = {
        id: `goto@${Game.time}#${mem.seq}`,
        type: 'goto',
        x: x,
        y: y,
        room: targetRoom,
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
        message: `goto (${x},${y}) in ${targetRoom} issued tick ${Game.time}, deadline ${mem.task.deadline}` +
            (ignoreCreeps === true ? ' [ignoreCreeps]' : '')
    };
}

function doStop() {
    const mem = store();
    // Cancel any active scout mission so it doesn't resume after the stop.
    let scoutNote = '';
    if (mem.scout && mem.scout.phase !== 'done') {
        mem.scout.phase = 'done';
        scoutNote = ' Scout mission cancelled.';
    }
    if (!mem.task) {
        if (scoutNote) return { accepted: true, message: `No active task.${scoutNote}` };
        return { accepted: false, reason: 'no-task', message: 'No active task.' };
    }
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

    return { accepted: true, message: `Task cancelled. No further movement intents will be submitted.${scoutNote}` };
}

// Spawns a new player body from a named template and logs it to history.
// Does not touch the current body or mem.creep — the new creep claims the
// slot itself, the first tick it calls run() (see run()'s "claim the slot
// if empty or its holder is gone"), which is also how a slot recovers after
// doSuicide() or any other death with nothing waiting to replace it.
function doSpawn(type) {
    return playerBody.spawnBody(store(), type, 'player', resultName);
}

// suicide() works on any body regardless of parts — it is always available,
// unlike the task-bound capabilities in TASK_REQUIRES.
function doSuicide() {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    return playerBody.suicideBody(mem, creep, resultName);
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

    const snapshot = playerBody.survey(creep, Memory.allies || []);
    mem.survey = snapshot;

    return {
        accepted: true,
        message: `Surveyed ${snapshot.room} @ (${snapshot.pos.x},${snapshot.pos.y}): ` +
            `self [${snapshot.self.parts.join(',')}] ${snapshot.self.hits}/${snapshot.self.hitsMax}hp, ` +
            `${snapshot.sources.length} source(s), ${snapshot.minerals.length} mineral(s), ` +
            `${snapshot.structures.length} structure(s), ${snapshot.creeps.length} other creep(s), ` +
            `controller ${snapshot.controller ? snapshot.controller.relation : 'none'}, ` +
            `${Object.keys(snapshot.exits).length} exit(s)`
    };
}

function doScan() {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No player body.' };
    }

    const room = creep.room;
    const ctrl = room.controller;
    const L = [];
    L.push(`=== SCAN: ${room.name} @ tick ${Game.time} ===`);
    L.push(`Player at (${creep.pos.x},${creep.pos.y})  TTL: ${creep.ticksToLive}`);

    if (ctrl) {
        const owner = ctrl.owner ? ctrl.owner.username : null;
        const reserver = ctrl.reservation ? ctrl.reservation.username : null;
        L.push(`\n--- Controller ---`);
        L.push(`Owner: ${owner || 'none'}  RCL: ${ctrl.level}  My: ${ctrl.my || false}`);
        if (ctrl.reservation) L.push(`Reserved by: ${reserver}  ticks: ${ctrl.reservation.ticksToEnd}`);
        L.push(`ticksToDowngrade: ${ctrl.ticksToDowngrade || 'n/a'}`);
        L.push(`progress: ${ctrl.progress}/${ctrl.progressTotal}`);
        if (ctrl.safeMode) L.push(`SAFE MODE: ${ctrl.safeMode} ticks remaining`);
    } else {
        L.push('Controller: none');
    }

    const sources = room.find(FIND_SOURCES);
    L.push(`\n--- Sources (${sources.length}) ---`);
    for (const s of sources) {
        L.push(`  (${s.pos.x},${s.pos.y}) energy: ${s.energy}/${s.energyCapacity}`);
    }

    const hostiles = room.find(FIND_HOSTILE_CREEPS);
    L.push(`\n--- Hostile creeps (${hostiles.length}) ---`);
    for (const h of hostiles) {
        const parts = h.body.map(p => p.type);
        const unique = [...new Set(parts)];
        L.push(`  ${h.owner.username}: ${h.name} at (${h.pos.x},${h.pos.y}) [${unique.join(',')}] TTL:${h.ticksToLive}`);
    }

    const structs = room.find(FIND_STRUCTURES);
    const byType = {};
    for (const s of structs) {
        byType[s.structureType] = (byType[s.structureType] || 0) + 1;
    }
    L.push(`\n--- Structures ---`);
    for (const [type, count] of Object.entries(byType)) {
        L.push(`  ${type}: ${count}`);
    }

    const towers = structs.filter(s => s.structureType === STRUCTURE_TOWER);
    if (towers.length > 0) {
        L.push(`\n--- Towers ---`);
        for (const t of towers) {
            L.push(`  (${t.pos.x},${t.pos.y}) energy: ${t.store ? t.store[RESOURCE_ENERGY] : '?'} owner: ${t.owner ? t.owner.username : '?'}`);
        }
    }

    const myCreeps = room.find(FIND_CREEPS).filter(c => c.my);
    L.push(`\n--- My creeps in room (${myCreeps.length}) ---`);
    for (const c of myCreeps) {
        L.push(`  ${c.memory.role || '?'}: ${c.name} at (${c.pos.x},${c.pos.y}) TTL:${c.ticksToLive}`);
    }

    const msg = L.join('\n');
    mem.lastScan = { room: room.name, tick: Game.time, text: msg };
    return { accepted: true, message: msg };
}

// --- Scout mission -----------------------------------------------------------
// A scout mission is a list of rooms to visit in order. On each tick where
// no task is running, advanceScout() checks the current room: if the creep
// is already there, it surveys and advances the index; otherwise it issues a
// goto to room centre (25,25) and returns. Screeps pathfinding handles all
// cross-room travel automatically via RoomPosition. The survey snapshot is
// stored both in mem.survey (last survey, as usual) and in Memory.scoutLog
// per room (persistent, board-state readable). Stop() also cancels the scout.

function advanceScout(mem, creep) {
    const sc = mem.scout;
    if (!sc || sc.phase === 'done') return false;

    const targetRoom = sc.rooms[sc.index];
    if (targetRoom === undefined) {
        // All rooms visited
        sc.phase = 'done';
        if (sc.returnAfter && sc.origin) {
            doGoto(sc.originPos.x, sc.originPos.y, false, sc.origin);
            return true;
        }
        return false;
    }

    if (creep.room.name === targetRoom) {
        // Arrived — survey the room and persist to scoutLog
        const snapshot = playerBody.survey(creep, Memory.allies || []);
        mem.survey = snapshot;
        if (!Memory.scoutLog) Memory.scoutLog = {};
        Memory.scoutLog[targetRoom] = {
            tick:         snapshot.tick,
            pos:          { x: creep.pos.x, y: creep.pos.y },
            sources:      snapshot.sources,
            minerals:     snapshot.minerals,
            structures:   snapshot.structures,
            controller:   snapshot.controller,
            hostileCount: snapshot.creeps.filter(c => c.relation === 'hostile').length,
            exits:        snapshot.exits
        };
        sc.index++;
        // Check done after increment
        if (sc.index >= sc.rooms.length) {
            sc.phase = 'done';
            if (sc.returnAfter && sc.origin) {
                doGoto(sc.originPos.x, sc.originPos.y, false, sc.origin);
                return true;
            }
            return false;
        }
    }

    // Move toward the current target's centre; Screeps handles cross-room routing.
    doGoto(25, 25, false, sc.rooms[sc.index]);
    return true;
}

function doScout(rooms, returnAfter) {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No player body. Spawn one with memory { role: "player" }.' };
    }
    if (!Array.isArray(rooms) || rooms.length === 0) {
        return { accepted: false, reason: 'invalid', message: 'rooms must be a non-empty array of room names.' };
    }
    mem.scout = {
        rooms:      rooms,
        index:      0,
        origin:     creep.room.name,
        originPos:  { x: creep.pos.x, y: creep.pos.y },
        returnAfter: returnAfter === true,
        phase:      'active',
        startedAt:  Game.time
    };
    return {
        accepted: true,
        message: `Scout started: ${rooms.length} room(s) [${rooms.join(', ')}]${returnAfter ? ', will return to origin' : ''}`
    };
}

function doScoutCancel() {
    const mem = store();
    if (!mem.scout || mem.scout.phase === 'done') {
        return { accepted: false, reason: 'no-scout', message: 'No active scout mission.' };
    }
    const done = mem.scout.index;
    const total = mem.scout.rooms.length;
    mem.scout.phase = 'done';
    return { accepted: true, message: `Scout cancelled after ${done}/${total} rooms.` };
}

global.pScout = function (rooms, returnAfter) {
    return doScout(rooms, returnAfter).message;
};

global.pScoutCancel = function () {
    return doScoutCancel().message;
};

global.pScan = function () {
    return doScan().message;
};

global.pGoto = function (x, y, ignoreCreeps, room) {
    return doGoto(x, y, ignoreCreeps, room).message;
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
        const ttlNote = creep.ticksToLive < TTL_WARNING ? '  ** DYING SOON — spawn a replacement **' : '';
        lines.push(`Parts: ${creep.body.map((p) => p.type).join(',')}  TTL: ${creep.ticksToLive}${ttlNote}`);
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
