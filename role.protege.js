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
 * guessing from a single moveTo return code. follow is a continuous mode
 * (no outcome, no deadline) that tracks the player body's live position;
 * within the player's room and within LEASH_RADIUS of it, it wanders to
 * unvisited points of interest from Memory.roomAtlas (lib.playerBody's
 * recordRoomSighting) instead of beelining to the exact tile.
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

function doGoto(x, y, room) {
    const mem = store();
    const creep = Game.creeps[mem.creep];
    if (!creep) {
        return { accepted: false, reason: 'no-body', message: 'No protege body. Spawn one with pSpawn-style spawn order.' };
    }
    if (!can(creep, 'goto')) {
        return { accepted: false, reason: 'no-bodypart', message: 'This body has no MOVE part.' };
    }
    // goto and follow are exclusive modes -- starting one always replaces
    // the other, same as a goto replacing an in-flight goto.
    mem.follow = null;
    if (mem.task) {
        finish(mem, 'failed', 'superseded');
    }
    // Defaults to the creep's current room, same as role.player.js's
    // doGoto -- see that function's comment for why an explicit room is
    // needed at all.
    const targetRoom = room || creep.room.name;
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
        lastMoveTick: Game.time
    };
    return { accepted: true, taskId: mem.task.id, message: `Heading to (${x},${y}) in ${targetRoom}` };
}

// 'follow' is a continuous mode, not a bounded task -- it has no deadline
// and no completion state, because there is no fixed destination to
// arrive at: it persists until stop, a new goto, or a new follow order
// replaces it. mem.last is never touched by it, so it leaves no false
// "outcome" for tools/protege_knowledge.py to tally against a coordinate.
function doFollow() {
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
    mem.follow = { active: true, visited: [] };
    return { accepted: true, message: 'Following the player.' };
}

function doStop() {
    const mem = store();
    const wasFollowing = !!(mem.follow && mem.follow.active);
    mem.follow = null;
    if (!mem.task) {
        return wasFollowing
            ? { accepted: true, message: 'Stopped following.' }
            : { accepted: false, reason: 'no-task', message: 'Not moving.' };
    }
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
        case 'goto': result = doGoto(order.x, order.y, order.room); break;
        case 'follow': result = doFollow(); break;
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

    // Room is checked too -- (x,y) alone is ambiguous across rooms.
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
    if (Game.time - task.lastMoveTick >= PATIENCE) {
        finish(mem, 'failed', 'blocked');
        return;
    }

    task.posBefore = { x: creep.pos.x, y: creep.pos.y };
    task.lastResult = creep.moveTo(new RoomPosition(task.x, task.y, task.room));

    if (task.lastResult === ERR_NO_PATH) {
        finish(mem, 'failed', 'no-path');
    }
}

// How far from the mentor's live position a wander target is allowed to
// be -- a leash, not a free roam. Chosen as a starting point, not tuned:
// large enough to reach a room's own sources, small enough that "lost
// track of the mentor" can never happen as a side effect of wandering.
const LEASH_RADIUS = 10;

function chebyshev(x1, y1, x2, y2) {
    return Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2));
}

// Picks the nearest not-yet-visited point of interest from the room atlas
// that is also within the leash of the mentor's current position -- a POI
// outside the leash is never a candidate, so wandering can never pull the
// protege away from the mentor by itself. 'visited' is per follow-session
// (role.protege.js resets it on a fresh follow order or a room change),
// not a permanent memory -- the point is to look around once per visit,
// not to never revisit a source again.
function nearestUnvisitedPOI(atlas, visited, mentorPos, creepPos) {
    if (!atlas) return null;
    const candidates = [];
    (atlas.sources || []).forEach((s) => candidates.push({ id: `s:${s.id}`, x: s.x, y: s.y }));
    if (atlas.mineral) candidates.push({ id: `m:${atlas.mineral.id}`, x: atlas.mineral.x, y: atlas.mineral.y });
    if (atlas.controller) candidates.push({ id: 'c', x: atlas.controller.x, y: atlas.controller.y });

    const inLeash = candidates.filter((c) =>
        visited.indexOf(c.id) === -1 && chebyshev(c.x, c.y, mentorPos.x, mentorPos.y) <= LEASH_RADIUS);
    if (inLeash.length === 0) return null;

    inLeash.sort((a, b) => chebyshev(a.x, a.y, creepPos.x, creepPos.y) - chebyshev(b.x, b.y, creepPos.x, creepPos.y));
    return inLeash[0];
}

// The mentor's body may be missing for a tick or two between its own
// spawn/suicide cycles -- that is not a following failure, just nothing to
// follow yet, so it is a silent skip, not a recorded outcome. Within the
// mentor's room and within leash range, it wanders to an unvisited point
// of interest from the room atlas instead of beelining to the mentor's
// exact tile -- that beeline remains the fallback once nothing is left to
// investigate, or the moment the leash would otherwise be exceeded.
function followTarget(creep, mem) {
    const mentorMem = Memory.player;
    const target = mentorMem && mentorMem.creep && Game.creeps[mentorMem.creep];
    if (!target) return;

    // Different rooms: (x,y) alone is meaningless across them -- a raw
    // chebyshev of the two local coordinates can read as "already there"
    // purely by coincidence, and a bare creep.moveTo(x, y) (no room) is
    // read as a LOCAL target in the creep's own current room, not a
    // cross-room move at all. That silently stranded the protege wandering
    // its own room instead of ever heading for the exit. A RoomPosition
    // naming the mentor's actual room is required for moveTo to route
    // toward it (and across the room border) at all.
    if (creep.pos.roomName !== target.pos.roomName) {
        mem.follow.visited = []; // left the mentor's room -- nothing here was "visited" there
        creep.moveTo(new RoomPosition(target.pos.x, target.pos.y, target.pos.roomName));
        return;
    }

    playerBody.recordRoomSighting(creep.room);

    if (chebyshev(creep.pos.x, creep.pos.y, target.pos.x, target.pos.y) > LEASH_RADIUS) {
        // strayed too far -- the leash always wins
        creep.moveTo(new RoomPosition(target.pos.x, target.pos.y, target.pos.roomName));
        return;
    }

    const atlas = Memory.roomAtlas && Memory.roomAtlas[creep.room.name];
    const poi = nearestUnvisitedPOI(atlas, mem.follow.visited || [], target.pos, creep.pos);

    if (!poi) {
        if (chebyshev(creep.pos.x, creep.pos.y, target.pos.x, target.pos.y) > 1) {
            creep.moveTo(new RoomPosition(target.pos.x, target.pos.y, target.pos.roomName));
        }
        return;
    }

    if (chebyshev(creep.pos.x, creep.pos.y, poi.x, poi.y) <= 1) {
        mem.follow.visited = mem.follow.visited || [];
        mem.follow.visited.push(poi.id);
        return;
    }
    creep.moveTo(poi.x, poi.y);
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

        if (mem.follow && mem.follow.active) {
            followTarget(creep, mem);
            return;
        }
        if (!mem.task) return;
        executeTask(mem, creep, mem.task);
    }
};
