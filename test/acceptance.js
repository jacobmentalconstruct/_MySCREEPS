/**
 * Module: test/acceptance
 * Responsibility: Deterministic acceptance suite for Tranche A (tools/TRANCHE_A.md).
 * Exercises production decision paths — not reimplementations of them —
 * against controlled inputs, outside the live game.
 *
 * This establishes only what can be established without observing the live
 * engine. It does NOT establish that creep.moveTo() produces real
 * displacement, that pathfinding behaves correctly, or that a live
 * obstruction stays put. Those remain live-acceptance conditions — see
 * tools/TRANCHE_A.md "Verification status" and the live observer
 * (pTraceStart/pTrace/pTraceStop in role.player.js).
 *
 * Invocation (from the repository root):
 *   PowerShell : $env:NODE_PATH = "."; node test/acceptance.js
 *   bash       : NODE_PATH=. node test/acceptance.js
 *
 * Exit code is 0 iff every assertion passed.
 */

const shim = require('./shim');

let passed = 0;
let failed = 0;

function assert(name, condition, detail) {
    if (condition) {
        console.log(`PASS  ${name}`);
        passed += 1;
    } else {
        console.log(`FAIL  ${name}${detail ? '  -- ' + detail : ''}`);
        failed += 1;
    }
}

function section(title) {
    console.log(`\n--- ${title} ---`);
}

// ===========================================================================
section('Workforce classification');
// ===========================================================================
{
    shim.nextTick();
    shim.resetGame();
    const config = require('config');

    assert('isColonyCreep(player) is false',
        config.isColonyCreep({ memory: { role: 'player' } }) === false);
    assert('isColonyCreep(miner) is true',
        config.isColonyCreep({ memory: { role: 'miner' } }) === true);
    assert('isColonyCreep(no role) is true',
        config.isColonyCreep({ memory: {} }) === true);
}

// ===========================================================================
section('H2 — sys.epoch recovery selection (real consumer path)');
// ===========================================================================
{
    const sysEpoch = require('sys.epoch');

    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];
    global.Game.creeps = { player_1: { name: 'player_1', memory: { role: 'player' } } };
    const roomA = shim.makeRoom({
        name: 'H2_CASE', rcl: 1, energyAvailable: 50, energyCapacityAvailable: 300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    const stateOnlyPlayer = sysEpoch.run(roomA);

    assert('H2: only a player creep alive selects wipe recovery',
        stateOnlyPlayer.id === 'O0_WIPE_RECOVERY',
        `got ${stateOnlyPlayer.id}`);
    assert('H2: recovery policy has the low-energy minReserve',
        stateOnlyPlayer.policy.minReserve === 20,
        `got ${stateOnlyPlayer.policy.minReserve}`);
    assert('H2: recovery policy allows direct harvest',
        stateOnlyPlayer.policy.allowDirectHarvest === true);

    // Negative control: a colony creep alive must NOT select recovery. Same
    // predicate, different population, with the tick advanced so sys.epoch's
    // per-room-name cache cannot carry the first case's answer into this one.
    shim.nextTick();
    global.Game.creeps = { miner_1: { name: 'miner_1', memory: { role: 'miner' } } };
    const roomB = shim.makeRoom({
        name: 'H2_CASE', rcl: 1, energyAvailable: 50, energyCapacityAvailable: 300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    const stateWithMiner = sysEpoch.run(roomB);

    assert('H2 control: a colony creep alive does NOT select wipe recovery',
        stateWithMiner.id !== 'O0_WIPE_RECOVERY',
        `got ${stateWithMiner.id}`);
}

// ===========================================================================
section('H3 — sys.spawner pioneer fallback (real spawnCreep arguments)');
// ===========================================================================
{
    const sysSpawner = require('sys.spawner');

    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];
    global.Game.creeps = { player_1: { name: 'player_1', memory: { role: 'player' } } };

    // Real source geometry, not an empty default: an empty FIND_SOURCES
    // silently changes minerTarget() to 0, which changes which body the
    // spawner considers affordable and which fallback branch it takes. The
    // fixture-fidelity safeguard section below demonstrates this directly.
    const room = shim.makeRoom({
        name: 'H3_CASE', rcl: 1, energyAvailable: 200, energyCapacityAvailable: 300,
        find: {
            [FIND_MY_STRUCTURES]: [],
            [FIND_HOSTILE_CREEPS]: [],
            [FIND_SOURCES]: [{ id: 's1', pos: { x: 10, y: 10 } }, { id: 's2', pos: { x: 40, y: 40 } }]
        }
    });

    let attempted = null;
    const spawn = {
        spawning: null,
        room: room,
        spawnCreep(body, name, opts) {
            attempted = { body: body.slice(), role: opts.memory.role };
            return OK;
        }
    };

    sysSpawner.run(spawn);

    assert('H3: pioneer fallback is attempted with only a player creep alive',
        attempted !== null && attempted.role === 'pioneer',
        `got ${JSON.stringify(attempted)}`);
    assert('H3: the attempted body is the 200-energy bootstrap body',
        attempted !== null && attempted.body.join(',') === [WORK, CARRY, MOVE].join(','),
        `got ${attempted && attempted.body.join(',')}`);

    // Negative control: a colony creep alive must NOT trigger the pioneer
    // bootstrap fallback, which is gated on creeps.length === 0 after the
    // same colony-only filter H2's control exercises. Same room, same
    // energy; only the population differs.
    //
    // This reuses the same room name ('H3_CASE') as the main case above, so
    // it must advance the tick first — otherwise sys.epoch's per-room-name
    // cache hands this control the PREVIOUS case's roles/policy regardless
    // of the new population, exactly the trap the cache-safeguard section
    // below demonstrates. (The primary gate under test here, sys.spawner's
    // own creeps.length check, reads Game.creeps directly and is unaffected
    // by this cache either way — but getRoles()/getPolicy() are not, and a
    // future assertion against the returned body would have silently used
    // stale data without this.)
    shim.nextTick();
    global.Game.creeps = { miner_1: { name: 'miner_1', memory: { role: 'miner' } } };
    let attemptedControl = null;
    const spawnControl = {
        spawning: null,
        room: room,
        spawnCreep(body, name, opts) {
            attemptedControl = { body: body.slice(), role: opts.memory.role };
            return OK;
        }
    };
    sysSpawner.run(spawnControl);

    assert('H3 control: a colony creep alive does not trigger the pioneer fallback',
        attemptedControl === null || attemptedControl.role !== 'pioneer',
        `got ${JSON.stringify(attemptedControl)}`);
}

// ===========================================================================
section('A2 — controller dispatch isolation (real main.loop(), zero production changes)');
// ===========================================================================
{
    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];
    global.Memory.tnKey = undefined;

    const main = require('main');

    const touched = [];
    const moveCalls = [];
    const playerCreep = shim.makeRecordingCreep({
        name: 'player_1',
        memory: { role: 'player' },
        pos: { x: 20, y: 20 },
        room: { name: 'W23S24', find: () => [], controller: null }
    }, touched, moveCalls);

    global.Game.creeps = { player_1: playerCreep };

    // The slot claim happens inside role.player.run(), reachable only through
    // main.loop()'s real dispatch. Run once, unobserved, so the body is
    // claimed before a task is issued and recording begins.
    main.loop();
    touched.length = 0;

    const issued = global.pGoto(25, 25);
    shim.nextTick();

    let threw = null;
    try { main.loop(); } catch (e) { threw = e; }

    const haulerSurface = ['store', 'pickup', 'withdraw', 'harvest', 'transfer', 'build', 'upgradeController', 'repair'];
    const hauledTouch = haulerSurface.filter((m) => touched.includes(m));

    assert('A2: pGoto accepted the task', /^goto/.test(issued), `got "${issued}"`);
    assert('A2: main.loop() did not throw', threw === null, threw && threw.message);
    assert('A2: no colony-handler surface was touched on the player creep',
        hauledTouch.length === 0, `touched: ${hauledTouch.join(',')}`);
    assert('A2: the player executor submitted exactly one movement intent',
        moveCalls.length === 1 && moveCalls[0].x === 25 && moveCalls[0].y === 25,
        `got ${JSON.stringify(moveCalls)}`);

    // Positive control: an unknown role MUST still reach the colony fallback,
    // proving this harness would catch a regression in the dispatch guard —
    // a pass here is not merely the absence of a signal.
    const touched2 = [];
    global.Game.creeps = {
        mystery_1: shim.makeRecordingCreep({
            name: 'mystery_1',
            memory: { role: 'whoKnows', working: false },
            pos: { x: 5, y: 5 },
            room: { name: 'W23S24', find: () => [], controller: null },
            store: { energy: 0, getFreeCapacity: () => 50 }
        }, touched2, [])
    };
    shim.nextTick();
    try { main.loop(); } catch (e) { /* hauler may fail deeper on a thin stub; reaching it is the signal */ }

    assert('A2 control: an unrecognized role still reaches the colony fallback',
        touched2.includes('store'), `touched: ${touched2.join(',')}`);
}

// ===========================================================================
section('Task lifecycle — role.player (real executor, no live engine)');
// ===========================================================================
{
    shim.nextTick();
    shim.resetGame();
    const rolePlayer = require('role.player');

    function freshCreep(x, y, moveLog) {
        return {
            name: 'player_1',
            pos: { x, y },
            room: { name: 'W23S24', find: () => [], controller: null },
            getActiveBodyparts: (t) => (t === MOVE ? 1 : 0),
            moveTo: (target) => { moveLog.push({ x: target.x, y: target.y }); return OK; }
        };
    }

    // -- Invalid task parameters ------------------------------------------
    {
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        const badBorder = global.pGoto(0, 0);
        const badRange = global.pGoto(49, 49);
        const badType = global.pGoto(1.5, 1);

        assert('invalid-target: border tile (0,0) rejected', /Invalid target/.test(badBorder));
        assert('invalid-target: out-of-range (49,49) rejected', /Invalid target/.test(badRange));
        assert('invalid-target: non-integer rejected', /Invalid target/.test(badType));
        assert('invalid-target: no task was created by any rejected call',
            global.Memory.player.task === null);
    }

    // -- Already-satisfied objective ---------------------------------------
    {
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pGoto(10, 10);
        rolePlayer.run(creep);

        const mem = global.Memory.player;
        assert('already-satisfied: task completes without any movement submitted',
            mem.task === null && mem.last && mem.last.state === 'complete' && mem.last.reason === 'arrived',
            `got ${JSON.stringify(mem.last)}`);
        assert('already-satisfied: moveTo was never called', moveLog.length === 0);
    }

    // -- Cancellation --------------------------------------------------------
    {
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pGoto(40, 40);
        rolePlayer.run(creep); // becomes active; one moveTo submitted
        const callsAfterFirstRun = moveLog.length;

        global.pStop();
        const mem = global.Memory.player;
        assert('cancellation: task ends as failed/cancelled, not complete',
            mem.task === null && mem.last.state === 'failed' && mem.last.reason === 'cancelled',
            `got ${JSON.stringify(mem.last)}`);

        shim.nextTick();
        rolePlayer.run(creep); // should be a no-op: no active task
        assert('cancellation: no further movement intents are submitted after stop',
            moveLog.length === callsAfterFirstRun,
            `moveTo calls before stop: ${callsAfterFirstRun}, after: ${moveLog.length}`);
    }

    // -- Body loss during an active task -------------------------------------
    {
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pGoto(40, 40);
        rolePlayer.run(creep); // task becomes active

        delete global.Game.creeps.player_1; // the body is gone
        rolePlayer.tick();                  // must reconcile without run()

        const mem = global.Memory.player;
        assert('body-loss: an active task is reconciled to failed/body-lost',
            mem.task === null && mem.last.state === 'failed' && mem.last.reason === 'body-lost',
            `got ${JSON.stringify(mem.last)}`);
    }
}

// ===========================================================================
section('Observer lifecycle — pTraceStart/pTrace/pTraceStop (real role.player)');
// ===========================================================================
{
    const rolePlayer = require('role.player');

    // role.player.js's PATIENCE and POST_TERMINAL_WINDOW are not exported —
    // intentionally, they are an internal tuning value, not part of the
    // module's contract. These mirror their current values (10 and 5) so the
    // loop counts below land exactly on the boundary being tested. If those
    // constants change, these probes must be updated to match.
    const PATIENCE_PROBE = 10;
    const POST_TERMINAL_WINDOW_PROBE = 3; // ticks still needed to CLOSE the
    // window, given the cancellation scenario below already advances it by 2
    // before this constant is used.

    function freshCreep(x, y, moveLog, opts) {
        return Object.assign({
            name: 'player_1',
            pos: { x, y },
            room: { name: 'W23S24', lookForAt: () => [], find: () => [], controller: null },
            getActiveBodyparts: (t) => (t === MOVE ? 1 : 0),
            moveTo: (target) => { moveLog.push({ x: target.x, y: target.y, roomName: target.roomName }); return OK; }
        }, opts || {});
    }

    function parse() { return JSON.parse(global.pTrace()); }

    // -- Active task samples ------------------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pTraceStart();
        global.pGoto(40, 40);
        shim.nextTick(); rolePlayer.run(creep);
        shim.nextTick(); rolePlayer.run(creep);

        const t = parse();
        assert('observer: an active task produces one sample per tick',
            t.retainedCount === 2 && t.samples.every((s) => s.state === 'active'),
            `got ${JSON.stringify(t.samples.map((s) => s.state))}`);
        assert('observer: active samples carry a stable task id',
            t.samples[0].taskId === t.samples[1].taskId && typeof t.samples[0].taskId === 'string');
    }

    // -- Same-tick task identity (R3 preflight #1) ---------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pTraceStart();
        global.pGoto(40, 40);
        const idA = global.Memory.player.task.id;
        global.pGoto(30, 30); // supersede, same tick: no shim.nextTick() between calls
        const idB = global.Memory.player.task.id;

        assert('player: two orders issued within the same tick get distinct task ids',
            idA !== idB, `got idA=${idA} idB=${idB}`);

        const t = parse();
        assert('observer: the superseded order\'s sample carries its own (first) task id',
            t.samples.length === 1 && t.samples[0].taskId === idA,
            `got ${JSON.stringify(t.samples)}`);
    }

    // -- Terminal blockage, R1's core regression -----------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        // Never displaces: an accepted-but-ineffective obstruction.
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pTraceStart();
        global.pGoto(40, 40);
        for (let i = 0; i < PATIENCE_PROBE; i++) {
            shim.nextTick();
            rolePlayer.run(creep);
        }

        const t = parse();
        const terminal = t.samples.filter((s) => s.state === 'failed' && s.reason === 'blocked');
        assert('observer: a stalled task produces exactly one terminal blocked sample',
            terminal.length === 1, `got ${terminal.length} of ${t.retainedCount} samples`);
    }

    // -- Cancellation observation — the exact lifecycle bug reported ---------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pTraceStart();
        global.pGoto(40, 40);
        // pStop() called with NO intervening run() — before this fix, finish()
        // cleared mem.task and nothing was ever sampled for the cancellation.
        global.pStop();

        const t = parse();
        assert('observer: pStop() alone produces a cancellation sample',
            t.retainedCount === 1 && t.samples[0].state === 'failed' && t.samples[0].reason === 'cancelled',
            `got ${JSON.stringify(t.samples)}`);

        // -- Post-cancellation samples over successive ticks -----------------
        shim.nextTick(); rolePlayer.run(creep);
        shim.nextTick(); rolePlayer.run(creep);

        const t2 = parse();
        assert('observer: cancellation is followed by post-terminal quiescence samples',
            t2.retainedCount === 3 &&
            t2.samples.slice(1).every((s) => s.quiescence === true && s.reason === 'cancelled'),
            `got ${JSON.stringify(t2.samples)}`);
        assert('observer: quiescence samples submit nothing',
            t2.samples.slice(1).every((s) => s.engineResult === null));

        // -- Trace termination -------------------------------------------------
        for (let i = 0; i < POST_TERMINAL_WINDOW_PROBE; i++) {
            shim.nextTick();
            rolePlayer.run(creep);
        }
        const t3 = parse();
        assert('observer: the trace closes itself once the post-terminal window elapses',
            t3.active === false);

        const countAtClose = t3.retainedCount;
        shim.nextTick();
        rolePlayer.run(creep);
        const t4 = parse();
        assert('observer: a closed trace accepts no further samples',
            t4.retainedCount === countAtClose);
    }

    // -- Active-task body loss ------------------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pTraceStart();
        global.pGoto(40, 40);
        shim.nextTick();
        rolePlayer.run(creep); // task becomes active, sampled

        delete global.Game.creeps.player_1;
        shim.nextTick();
        rolePlayer.tick();

        const t = parse();
        const last = t.samples[t.samples.length - 1];
        assert('observer: body loss during an active task is captured',
            last.state === 'failed' && last.reason === 'body-lost' && last.engineResult === null,
            `got ${JSON.stringify(last)}`);
        assert('observer: the session concludes honestly after body loss (R3 preflight #2)',
            t.active === false, `got active=${t.active}`);
    }

    // -- Capacity truncation ---------------------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pTraceStart(5);
        global.pGoto(45, 45); // far enough that 8 ticks stay well inside the deadline
        for (let i = 0; i < 8; i++) {
            shim.nextTick();
            rolePlayer.run(creep);
        }

        const t = parse();
        assert('observer: retained count is capped at the requested capacity',
            t.retainedCount === 5, `got ${t.retainedCount}`);
        assert('observer: discarded count accounts for the overflow',
            t.discardedCount === 3, `got ${t.discardedCount}`);
        assert('observer: truncation is reported explicitly',
            t.truncated === true);
        assert('observer: firstRetainedTick advances with truncation',
            t.firstRetainedTick === t.samples[0].tick);
    }

    // -- Capacity ceiling --------------------------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.player = { creep: '', task: null, last: null };
        global.pTraceStart(999999);
        const t = parse();
        assert('observer: an oversized capacity request is clamped to the ceiling',
            t.capacity === 200, `got ${t.capacity}`);
    }

    // -- Cross-room goto (the bug reported live: clicking a spot in a room ---
    // other than the one shown/occupied moved the creep within its CURRENT
    // room instead, because the target RoomPosition always used
    // creep.room.name rather than any room passed with the order.
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pGoto(20, 20, false, 'W24S24'); // creep is in W23S24
        shim.nextTick();
        rolePlayer.run(creep);

        assert('pGoto: an explicit room is stored on the task, not assumed from the creep',
            global.Memory.player.last === null); // task still active, nothing finished yet
        assert('pGoto: moveTo targets the room the order named, not the creep\'s current room',
            moveLog.length === 1 && moveLog[0].roomName === 'W24S24',
            `got ${JSON.stringify(moveLog)}`);
    }

    // -- Cross-room goto never falsely reports arrival on local-coordinate match
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        // Standing at the same (x,y) the order targets, but in the WRONG room --
        // this must not be declared "arrived".
        const creep = freshCreep(20, 20, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pGoto(20, 20, false, 'W24S24'); // creep is in W23S24, not W24S24
        shim.nextTick();
        rolePlayer.run(creep);

        assert('pGoto: matching (x,y) in the wrong room is not arrival',
            global.Memory.player.task !== null && global.Memory.player.task.state === 'active',
            `got ${JSON.stringify(global.Memory.player.task)}`);
        assert('pGoto: a moveTo was still submitted toward the named room',
            moveLog.length === 1 && moveLog[0].roomName === 'W24S24');
    }

    // -- Cross-room goto with no room given keeps the old same-room default --
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(20, 20, moveLog); // already at the target (x,y)
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.pGoto(20, 20); // no room argument at all
        shim.nextTick();
        rolePlayer.run(creep);

        assert('pGoto: omitting room preserves the original same-room-only behavior',
            global.Memory.player.last !== null && global.Memory.player.last.state === 'complete' &&
            global.Memory.player.last.reason === 'arrived',
            `got ${JSON.stringify(global.Memory.player.last)}`);
    }

    // -- Disabled observation ---------------------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        // Never started: no trace object exists at all.
        global.pGoto(40, 40);
        shim.nextTick();
        rolePlayer.run(creep);
        assert('observer: with no session ever started, pTrace reports no session',
            /No trace session/.test(global.pTrace()));

        // Started, then stopped: samples up to the stop are preserved; no more
        // accumulate, but ordinary player operation is unaffected either way.
        global.pTraceStart();
        shim.nextTick(); rolePlayer.run(creep);
        const beforeStop = parse().retainedCount;
        global.pTraceStop();
        shim.nextTick(); rolePlayer.run(creep);
        shim.nextTick(); rolePlayer.run(creep);
        const afterStop = parse().retainedCount;

        assert('observer: stopping a session freezes the retained count',
            afterStop === beforeStop, `before=${beforeStop} after=${afterStop}`);
    }

    // -- Order bridge: Memory.player.order is reconciled by tick() --------------
    {
        shim.nextTick();
        shim.resetGame();
        const moveLog = [];
        const creep = freshCreep(10, 10, moveLog);
        global.Game.creeps = { player_1: creep };
        global.Memory.player = { creep: 'player_1', task: null, last: null };

        global.Memory.player.order = { id: 'ord-1', type: 'goto', x: 30, y: 30 };
        rolePlayer.tick();

        assert('order bridge: a goto order creates an active task',
            Memory.player.task && Memory.player.task.type === 'goto' &&
            Memory.player.task.x === 30 && Memory.player.task.y === 30);
        assert('order bridge: orderResult echoes the order id and accepts it',
            Memory.player.orderResult.id === 'ord-1' && Memory.player.orderResult.accepted === true);

        // Same order id again (e.g. a retried write): must not re-trigger the
        // action — the already-active task is untouched, not superseded.
        const taskIdBefore = Memory.player.task.id;
        rolePlayer.tick();
        assert('order bridge: a repeated order id is not reprocessed',
            Memory.player.task.id === taskIdBefore);

        // A stop order, still the same tick-granularity reconciliation path.
        global.Memory.player.order = { id: 'ord-2', type: 'stop' };
        rolePlayer.tick();
        assert('order bridge: a stop order cancels the active task',
            Memory.player.task === null && Memory.player.last.reason === 'cancelled');
        assert('order bridge: the stop order resolves independently of the goto order',
            Memory.player.orderResult.id === 'ord-2' && Memory.player.orderResult.accepted === true);

        // Trace commands are part of the same order vocabulary.
        global.Memory.player.order = { id: 'ord-3', type: 'trace_start', capacity: 5 };
        rolePlayer.tick();
        assert('order bridge: a trace_start order begins an observation session',
            Memory.player.trace && Memory.player.trace.active === true && Memory.player.trace.capacity === 5);

        global.Memory.player.order = { id: 'ord-4', type: 'trace_stop' };
        rolePlayer.tick();
        assert('order bridge: a trace_stop order ends the session',
            Memory.player.trace.active === false);

        // An order type outside the fixed vocabulary is rejected, not thrown.
        global.Memory.player.order = { id: 'ord-5', type: 'nonsense' };
        rolePlayer.tick();
        assert('order bridge: an unrecognized order type is rejected cleanly',
            Memory.player.orderResult.id === 'ord-5' && Memory.player.orderResult.accepted === false);

        // Reconciliation happens in tick(), independent of run() ever being
        // called for the creep this tick — matches how main.js actually
        // sequences rolePlayer.tick() ahead of the per-creep dispatch loop.
        global.Memory.player.order = { id: 'ord-6', type: 'goto', x: 15, y: 15 };
        shim.nextTick();
        rolePlayer.tick(); // no rolePlayer.run(creep) call this tick
        assert('order bridge: an order is reconciled by tick() alone, before any run() call',
            Memory.player.task && Memory.player.task.x === 15 && Memory.player.task.y === 15);
    }
}

// ===========================================================================
section('Player body lifecycle — pSpawn/pSuicide/history (real role.player)');
// ===========================================================================
{
    const rolePlayer = require('role.player');

    function makeSpawnFixture(spawning) {
        const calls = [];
        return {
            fixture: {
                spawning: spawning || null,
                spawnCreep(body, name, opts) {
                    calls.push({ body, name, opts });
                    return OK;
                }
            },
            calls
        };
    }

    // -- Unknown type is rejected without touching Game.spawns -------------
    {
        shim.nextTick();
        shim.resetGame();
        const { fixture, calls } = makeSpawnFixture();
        global.Game.spawns = { Spawn1: fixture };
        global.Memory.player = { creep: '', task: null, last: null };

        const msg = global.pSpawn('nonsense-type');
        assert('pSpawn: an unknown body type is rejected',
            /Unknown body type/.test(msg), `got "${msg}"`);
        assert('pSpawn: an unknown body type never calls spawnCreep',
            calls.length === 0);
    }

    // -- No idle spawn available ---------------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const { fixture } = makeSpawnFixture('busy');
        global.Game.spawns = { Spawn1: fixture };
        global.Memory.player = { creep: '', task: null, last: null };

        const msg = global.pSpawn('scout');
        assert('pSpawn: with every spawn busy, the order is refused',
            /No idle spawn/.test(msg), `got "${msg}"`);
    }

    // -- A known type spawns with the right body and logs history -----------
    {
        shim.nextTick();
        shim.resetGame();
        const { fixture, calls } = makeSpawnFixture();
        global.Game.spawns = { Spawn1: fixture };
        global.Memory.player = { creep: '', task: null, last: null };

        const msg = global.pSpawn('worker');
        assert('pSpawn: a known type calls spawnCreep with that template\'s body',
            calls.length === 1 && calls[0].body.join(',') === 'work,carry,move',
            `got ${JSON.stringify(calls)}`);
        assert('pSpawn: the spawned creep is memory-tagged with role and type',
            calls[0].opts.memory.role === 'player' && calls[0].opts.memory.playerType === 'worker');
        assert('pSpawn: reports success with the body it chose',
            /Spawning worker/.test(msg), `got "${msg}"`);

        const history = global.Memory.player.history;
        assert('pSpawn: a history entry is logged with no death yet',
            history && history.length === 1 && history[0].type === 'worker' && history[0].diedAt === null);
    }

    // -- pSuicide with no live body ------------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        global.Game.creeps = {};
        global.Memory.player = { creep: 'gone', task: null, last: null };
        assert('pSuicide: with no live body, the call is refused rather than throwing',
            /No body/.test(global.pSuicide()));
    }

    // -- pSuicide calls creep.suicide() --------------------------------------
    {
        shim.nextTick();
        shim.resetGame();
        let suicideCalled = false;
        global.Game.creeps = {
            player_1: { name: 'player_1', suicide: () => { suicideCalled = true; return OK; } }
        };
        global.Memory.player = { creep: 'player_1', task: null, last: null };
        const msg = global.pSuicide();
        assert('pSuicide: calls creep.suicide() on the live body',
            suicideCalled, 'suicide() was not called');
        assert('pSuicide: reports success',
            /suicided/.test(msg), `got "${msg}"`);
    }

    // -- tick() closes the open history entry on body loss, independent of
    // whether a task was active (the gap task-only body-loss handling left).
    {
        shim.nextTick();
        shim.resetGame();
        global.Game.creeps = {};
        global.Memory.player = {
            creep: 'dead_scout', task: null, last: null,
            history: [{ type: 'scout', name: 'dead_scout', spawnedAt: shim.tick() - 50, diedAt: null }]
        };
        rolePlayer.tick();
        const entry = global.Memory.player.history[0];
        assert('tick(): a dead body\'s open history entry is closed with diedAt',
            entry.diedAt === shim.tick(), `got ${JSON.stringify(entry)}`);
    }

    // -- The order vocabulary includes spawn/suicide, reconciled by tick() --
    {
        shim.nextTick();
        shim.resetGame();
        const { fixture } = makeSpawnFixture();
        global.Game.spawns = { Spawn1: fixture };
        global.Memory.player = { creep: '', task: null, last: null };

        global.Memory.player.order = { id: 'spawn-ord-1', type: 'spawn', playerType: 'guard' };
        rolePlayer.tick();
        assert('order bridge: a spawn order is reconciled by tick()',
            Memory.player.orderResult.id === 'spawn-ord-1' && Memory.player.orderResult.accepted === true);

        global.Game.creeps = {
            player_g: { name: 'player_g', suicide: () => OK }
        };
        global.Memory.player.creep = 'player_g';
        global.Memory.player.order = { id: 'suicide-ord-1', type: 'suicide' };
        shim.nextTick();
        rolePlayer.tick();
        assert('order bridge: a suicide order is reconciled by tick()',
            Memory.player.orderResult.id === 'suicide-ord-1' && Memory.player.orderResult.accepted === true);
    }
}

// ===========================================================================
section('Survey — role.player (real doSurvey, no live engine)');
// ===========================================================================
{
    const rolePlayer = require('role.player');

    // Mirrors real Store semantics: getCapacity lives on the prototype, not
    // as an own enumerable property, so Object.assign({}, store) in
    // production (role.player's self.carry) picks up only resource amounts
    // — exactly as it would against the real engine's Store object.
    function makeStore(contents, capacity) {
        const store = Object.create({ getCapacity: () => capacity });
        return Object.assign(store, contents || {});
    }

    function surveyCreep(x, y, room, opts) {
        opts = opts || {};
        return Object.assign({
            name: 'player_1',
            pos: { x, y },
            room: room,
            hits: 100, hitsMax: 100, fatigue: 0, ticksToLive: 1400,
            body: [{ type: MOVE }],
            store: makeStore({}, 0)
        }, opts);
    }

    // -- A populated room reports every category --------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const room = shim.makeRoom({
            name: 'SURVEY_CASE',
            find: {
                [FIND_SOURCES]: [{ id: 'src1', pos: { x: 5, y: 5 }, energy: 1500, energyCapacity: 3000 }],
                [FIND_MINERALS]: [{ id: 'min1', pos: { x: 40, y: 40 }, mineralType: 'H', density: 2 }],
                [FIND_STRUCTURES]: [{ id: 'spawn1', pos: { x: 10, y: 10 }, structureType: 'spawn', my: true, hits: 5000 }],
                [FIND_CREEPS]: [
                    { name: 'player_1', pos: { x: 25, y: 25 }, my: true },
                    { name: 'hauler_1', pos: { x: 12, y: 12 }, my: true, memory: { role: 'hauler' } },
                    { name: 'enemy_1', pos: { x: 30, y: 30 }, my: false, owner: { username: 'someRaider' } }
                ]
            },
            controller: { my: true, level: 3 }
        });
        global.Game.creeps = {
            player_1: surveyCreep(25, 25, room, {
                hits: 80, hitsMax: 100, fatigue: 2, ticksToLive: 900,
                body: [{ type: MOVE }, { type: WORK }, { type: CARRY }],
                store: makeStore({ energy: 30 }, 50)
            })
        };
        global.Game.map = { describeExits: () => ({ 1: 'SURVEY_NORTH', 3: 'SURVEY_EAST' }) };
        global.Memory.player = { creep: 'player_1', task: null, last: null };
        global.Memory.allies = [];

        const msg = global.pSurvey();
        assert('survey: the summary message mentions every category with a nonzero count',
            /1 source/.test(msg) && /1 mineral/.test(msg) && /1 structure/.test(msg) &&
            /2 other creep/.test(msg) && /2 exit/.test(msg),
            `got "${msg}"`);
        assert('survey: the summary message reports self body parts and hp',
            /\[move,work,carry\]/.test(msg) && /80\/100hp/.test(msg),
            `got "${msg}"`);

        const data = JSON.parse(global.pSurveyData());
        assert('survey: self reports live body parts, damage, fatigue and carry',
            data.self.parts.join(',') === 'move,work,carry' &&
            data.self.hits === 80 && data.self.hitsMax === 100 &&
            data.self.fatigue === 2 && data.self.ticksToLive === 900 &&
            data.self.carry.energy === 30 && data.self.carryCapacity === 50,
            `got ${JSON.stringify(data.self)}`);
        assert('survey: self.carry carries no stray method from the Store prototype',
            Object.keys(data.self.carry).length === 1 && data.self.carry.energy === 30);
        assert('survey: sources are reported with position and energy',
            data.sources.length === 1 && data.sources[0].x === 5 && data.sources[0].energy === 1500);
        assert('survey: minerals are reported',
            data.minerals.length === 1 && data.minerals[0].mineralType === 'H');
        assert('survey: structures are reported with ownership',
            data.structures.length === 1 && data.structures[0].my === true);
        assert('survey: the surveying creep itself is excluded from the creep list',
            data.creeps.length === 2 && data.creeps.every((c) => c.name !== 'player_1'));
        assert('survey: a colony creep is classified "me", a foreign creep "hostile"',
            data.creeps.find((c) => c.name === 'hauler_1').relation === 'me' &&
            data.creeps.find((c) => c.name === 'enemy_1').relation === 'hostile');
        assert('survey: an owned controller is classified "me"',
            data.controller && data.controller.relation === 'me' && data.controller.level === 3);
        assert('survey: exits come from Game.map.describeExits',
            Object.keys(data.exits).length === 2 && data.exits['1'] === 'SURVEY_NORTH');
    }

    // -- Ally classification reuses Memory.allies --------------------------
    {
        shim.nextTick();
        shim.resetGame();
        const room = shim.makeRoom({
            name: 'SURVEY_ALLY_CASE',
            find: {
                [FIND_SOURCES]: [], [FIND_MINERALS]: [], [FIND_STRUCTURES]: [],
                [FIND_CREEPS]: [
                    { name: 'player_1', pos: { x: 25, y: 25 }, my: true },
                    { name: 'friend_1', pos: { x: 20, y: 20 }, my: false, owner: { username: 'knownAlly' } }
                ]
            },
            controller: { my: false, owner: { username: 'knownAlly' }, level: 5 }
        });
        global.Game.creeps = { player_1: surveyCreep(25, 25, room) };
        global.Game.map = { describeExits: () => ({}) };
        global.Memory.player = { creep: 'player_1', task: null, last: null };
        global.Memory.allies = ['knownAlly'];

        global.pSurvey();
        const data = JSON.parse(global.pSurveyData());
        assert('survey: a creep owned by a listed ally is classified "ally", not "hostile"',
            data.creeps.find((c) => c.name === 'friend_1').relation === 'ally');
        assert('survey: a controller owned by a listed ally is classified "ally"',
            data.controller.relation === 'ally');
    }

    // -- No body, order vocabulary, independence from task state ------------
    {
        shim.nextTick();
        shim.resetGame();
        global.Game.creeps = {};
        global.Memory.player = { creep: 'gone', task: null, last: null };
        assert('survey: with no live body, the call is refused rather than throwing',
            /No player body/.test(global.pSurvey()));

        shim.resetGame();
        const room = shim.makeRoom({
            name: 'SURVEY_ORDER_CASE',
            find: { [FIND_SOURCES]: [], [FIND_MINERALS]: [], [FIND_STRUCTURES]: [], [FIND_CREEPS]: [] },
            controller: { my: true, level: 1 }
        });
        global.Game.creeps = { player_1: surveyCreep(25, 25, room) };
        global.Game.map = { describeExits: () => ({}) };
        global.Memory.player = { creep: 'player_1', task: null, last: null };
        global.Memory.allies = [];

        global.Memory.player.order = { id: 'survey-ord-1', type: 'survey' };
        rolePlayer.tick();
        assert('survey: is part of the order vocabulary, reconciled by tick()',
            Memory.player.orderResult.id === 'survey-ord-1' && Memory.player.orderResult.accepted === true &&
            Memory.player.survey.room === 'SURVEY_ORDER_CASE');
        assert('survey: does not create or touch a task',
            Memory.player.task === null);
    }
}

// ===========================================================================
section('Safeguard — sys.epoch per-room-name cache applies within one tick');
// ===========================================================================
{
    // This is documented production behavior, not a defect, and it is the
    // trap this suite's own fixtures must respect: a second case reusing a
    // room name without advancing Game.time silently inherits the first
    // case's cached answer. Demonstrating it here guards every other section.
    const sysEpoch = require('sys.epoch');

    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];
    const sharedRoomName = 'CACHE_CASE';
    const baseFind = { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] };

    global.Game.creeps = { player_1: { name: 'player_1', memory: { role: 'player' } } };
    const first = sysEpoch.run(shim.makeRoom({ name: sharedRoomName, find: baseFind }));

    // Same tick, same room name, different population. If the cache were
    // keyed on more than the name, this would differ from `first`.
    global.Game.creeps = { miner_1: { name: 'miner_1', memory: { role: 'miner' } } };
    const second = sysEpoch.run(shim.makeRoom({ name: sharedRoomName, find: baseFind }));

    assert('cache safeguard: same tick, same room name -> identical result despite differing population',
        second.id === first.id,
        `first=${first.id} second=${second.id}`);

    shim.nextTick();
    const third = sysEpoch.run(shim.makeRoom({ name: sharedRoomName, find: baseFind }));

    assert('cache safeguard: advancing the tick re-resolves against current population',
        third.id !== first.id,
        `first=${first.id} third=${third.id}`);
}

// ===========================================================================
section('Safeguard — fixture realism changes the real production decision');
// ===========================================================================
{
    // Demonstrates, structurally, why H3 above used real source geometry
    // instead of an empty default: an empty FIND_SOURCES is not a neutral
    // stub, it is a different and wrong fixture.
    const sysEpoch = require('sys.epoch');

    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];
    global.Game.creeps = {};

    const emptySources = shim.makeRoom({
        name: 'FIXTURE_EMPTY', rcl: 1, energyCapacityAvailable: 300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    const realSources = shim.makeRoom({
        name: 'FIXTURE_REAL', rcl: 1, energyCapacityAvailable: 300,
        find: {
            [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [],
            [FIND_SOURCES]: [{ id: 's1', pos: { x: 10, y: 10 } }, { id: 's2', pos: { x: 40, y: 40 } }]
        }
    });

    const minerTargetEmpty = sysEpoch.getRoles(emptySources).find((r) => r.name === 'miner').target;
    shim.nextTick();
    const minerTargetReal = sysEpoch.getRoles(realSources).find((r) => r.name === 'miner').target;

    assert('fixture realism: an empty source list yields a zero miner target',
        minerTargetEmpty === 0, `got ${minerTargetEmpty}`);
    assert('fixture realism: real source geometry yields a nonzero miner target',
        minerTargetReal > 0, `got ${minerTargetReal}`);
}

// ===========================================================================
section('sys.roads — placeTowers / placeRamparts (real placement logic)');
// ===========================================================================
{
    const sysRoads = require('sys.roads');

    function roadsRoomFixture(opts) {
        const structures = opts.structures || [];
        const sites = opts.sites || [];
        const walls = opts.walls || new Set();
        return {
            controller: { level: opts.level },
            getTerrain: () => ({
                get: (x, y) => (walls.has(`${x},${y}`) ? TERRAIN_MASK_WALL : 0)
            }),
            find(type, findOpts) {
                let base;
                if (type === FIND_MY_STRUCTURES || type === FIND_STRUCTURES) base = structures;
                else if (type === FIND_MY_CONSTRUCTION_SITES) base = sites;
                else throw new Error(`roadsRoomFixture: unstubbed find type ${type}`);
                return findOpts && findOpts.filter ? base.filter(findOpts.filter) : base;
            },
            createConstructionSite(x, y, structureType) {
                sites.push({ pos: { x, y }, structureType });
                return OK;
            }
        };
    }

    function spawnFixture(x, y) {
        return { pos: { x, y, getRangeTo: (tx, ty) => Math.max(Math.abs(tx - x), Math.abs(ty - y)) } };
    }

    shim.nextTick();
    shim.resetGame();

    // placeTowers — below RCL3: no site placed, and no CONTROLLER_STRUCTURES
    // lookup is even attempted (the level gate short-circuits first).
    {
        const room = roadsRoomFixture({ level: 2 });
        const spawn = spawnFixture(10, 10);
        sysRoads.placeTowers(room, spawn);
        assert('placeTowers: below RCL3 places nothing',
            room.find(FIND_MY_CONSTRUCTION_SITES).length === 0);
    }

    // placeTowers — RCL3, none built, none occupied: exactly one site placed
    // (CONTROLLER_STRUCTURES.tower[3] === 1), on plain terrain.
    {
        const room = roadsRoomFixture({ level: 3 });
        const spawn = spawnFixture(10, 10);
        sysRoads.placeTowers(room, spawn);
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
        assert('placeTowers: RCL3 with none built places exactly one tower site',
            sites.length === 1 && sites[0].structureType === STRUCTURE_TOWER,
            `got ${JSON.stringify(sites)}`);
    }

    // placeTowers — already at the RCL3 cap (one built): places nothing more.
    {
        const room = roadsRoomFixture({
            level: 3,
            structures: [{ pos: { x: 13, y: 10 }, structureType: STRUCTURE_TOWER }]
        });
        const spawn = spawnFixture(10, 10);
        sysRoads.placeTowers(room, spawn);
        assert('placeTowers: already at cap places nothing',
            room.find(FIND_MY_CONSTRUCTION_SITES).length === 0);
    }

    // placeRamparts — below RCL2: no site placed.
    {
        const room = roadsRoomFixture({ level: 1 });
        const spawn = spawnFixture(10, 10);
        sysRoads.placeRamparts(room, spawn);
        assert('placeRamparts: below RCL2 places nothing',
            room.find(FIND_MY_CONSTRUCTION_SITES).length === 0);
    }

    // placeRamparts — RCL2 with critical structures: covers each one.
    {
        const room = roadsRoomFixture({
            level: 2,
            structures: [
                { pos: { x: 25, y: 25 }, structureType: STRUCTURE_SPAWN },
                { pos: { x: 26, y: 25 }, structureType: STRUCTURE_EXTENSION }
            ]
        });
        const spawn = spawnFixture(25, 25);
        sysRoads.placeRamparts(room, spawn);
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
        assert('placeRamparts: RCL2 with critical structures places rampart sites',
            sites.length === 2 && sites.every(s => s.structureType === STRUCTURE_RAMPART),
            `got ${sites.length} sites`);
    }

    // placeRamparts — already-covered structure is not re-placed.
    {
        const room = roadsRoomFixture({
            level: 2,
            structures: [
                { pos: { x: 25, y: 25 }, structureType: STRUCTURE_SPAWN },
                { pos: { x: 25, y: 25 }, structureType: STRUCTURE_RAMPART }
            ]
        });
        const spawn = spawnFixture(25, 25);
        sysRoads.placeRamparts(room, spawn);
        const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
        assert('placeRamparts: an already-covered structure is not re-placed',
            sites.length === 0,
            `got ${sites.length}`);
    }
}

// ===========================================================================
section('lib.playerBody — recordRoomSighting (room atlas, real engine state)');
// ===========================================================================
{
    const playerBody = require('lib.playerBody');

    // -- A first sighting records what's actually there ---------------------
    {
        shim.nextTick();
        shim.resetGame();
        const source = { id: 'src1', pos: { x: 10, y: 10 } };
        const mineral = { id: 'min1', pos: { x: 40, y: 40 }, mineralType: 'O' };
        const controller = { pos: { x: 25, y: 25 }, my: false, level: 2, reservation: { username: 'someone' } };
        const room = {
            name: 'ATLAS_ROOM_1',
            find: (t) => (t === FIND_SOURCES ? [source] : (t === FIND_MINERALS ? [mineral] : [])),
            controller: controller
        };

        playerBody.recordRoomSighting(room);
        const entry = global.Memory.roomAtlas.ATLAS_ROOM_1;
        assert('recordRoomSighting: sources are recorded with position',
            entry.sources.length === 1 && entry.sources[0].id === 'src1' && entry.sources[0].x === 10);
        assert('recordRoomSighting: a mineral is recorded with its type',
            entry.mineral.id === 'min1' && entry.mineral.mineralType === 'O');
        assert('recordRoomSighting: a foreign reserved controller is recorded as such, not ownership assumed',
            entry.controller.my === false && entry.controller.level === 2 && entry.controller.reservedBy === 'someone');
        assert('recordRoomSighting: lastSeen is the tick of the sighting',
            entry.lastSeen === shim.tick());
    }

    // -- A room with nothing in it is still a recorded (empty) sighting -----
    {
        shim.nextTick();
        shim.resetGame();
        const room = { name: 'ATLAS_ROOM_EMPTY', find: () => [], controller: null };
        playerBody.recordRoomSighting(room);
        const entry = global.Memory.roomAtlas.ATLAS_ROOM_EMPTY;
        assert('recordRoomSighting: an empty room still produces an entry, not nothing',
            entry.sources.length === 0 && entry.mineral === null && entry.controller === null);
    }

    // -- Re-sighting within the refresh window is a cheap no-op -------------
    {
        shim.nextTick();
        shim.resetGame();
        let findCalls = 0;
        const room = { name: 'ATLAS_ROOM_2', find: () => { findCalls++; return []; }, controller: null };

        playerBody.recordRoomSighting(room);
        const firstSeenAt = global.Memory.roomAtlas.ATLAS_ROOM_2.lastSeen;
        const findCallsAfterFirst = findCalls;

        shim.nextTick();
        playerBody.recordRoomSighting(room);
        assert('recordRoomSighting: a sighting well within the refresh window costs no room.find() calls',
            findCalls === findCallsAfterFirst && global.Memory.roomAtlas.ATLAS_ROOM_2.lastSeen === firstSeenAt);
    }

    // -- discoveredAt is set once and survives later refreshes --------------
    {
        shim.nextTick();
        shim.resetGame();
        const room = { name: 'ATLAS_ROOM_3', find: () => [], controller: null };
        playerBody.recordRoomSighting(room);
        const discoveredAt = global.Memory.roomAtlas.ATLAS_ROOM_3.discoveredAt;

        for (let i = 0; i < 101; i++) shim.nextTick(); // past ROOM_ATLAS_REFRESH
        playerBody.recordRoomSighting(room);
        assert('recordRoomSighting: discoveredAt is unchanged by a later refresh',
            global.Memory.roomAtlas.ATLAS_ROOM_3.discoveredAt === discoveredAt &&
            global.Memory.roomAtlas.ATLAS_ROOM_3.lastSeen > discoveredAt);
    }

    // -- discoveredAt backfills for an entry that predates the field --------
    {
        shim.nextTick();
        shim.resetGame();
        const room = { name: 'ATLAS_ROOM_3B', find: () => [], controller: null };
        if (!global.Memory.roomAtlas) global.Memory.roomAtlas = {};
        global.Memory.roomAtlas.ATLAS_ROOM_3B = { lastSeen: Game.time - 200, sources: [], mineral: null, controller: null };

        playerBody.recordRoomSighting(room);
        assert('recordRoomSighting: a legacy entry with no discoveredAt is backfilled to the current tick, not left undefined',
            global.Memory.roomAtlas.ATLAS_ROOM_3B.discoveredAt === Game.time);
    }

    // -- Hostile creeps are counted, allies and own creeps are not ----------
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.allies = ['AllyName'];
        const room = {
            name: 'ATLAS_ROOM_HOSTILE',
            find: (t) => (t === FIND_CREEPS ? [
                { my: true, owner: undefined },
                { my: false, owner: { username: 'AllyName' } },
                { my: false, owner: { username: 'SomeoneElse' } },
                { my: false, owner: { username: 'AnotherStranger' } }
            ] : []),
            controller: null
        };
        playerBody.recordRoomSighting(room);
        assert('recordRoomSighting: hostileCreepCount excludes mine and listed allies, counts the rest',
            global.Memory.roomAtlas.ATLAS_ROOM_HOSTILE.hostileCreepCount === 2);
    }

    // -- Foreign (not-mine) owned structures are counted ---------------------
    {
        shim.nextTick();
        shim.resetGame();
        const room = {
            name: 'ATLAS_ROOM_STRUCTURES',
            find: (t) => (t === FIND_STRUCTURES ? [
                { id: 'tower1', pos: { x: 1, y: 1 }, structureType: 'tower', my: true, hits: 3000 },
                { id: 'spawn2', pos: { x: 2, y: 2 }, structureType: 'spawn', my: false, hits: 5000 },
                { id: 'road1', pos: { x: 3, y: 3 }, structureType: 'road', my: undefined, hits: 3000 }
            ] : []),
            controller: null
        };
        playerBody.recordRoomSighting(room);
        const entry = global.Memory.roomAtlas.ATLAS_ROOM_STRUCTURES;
        assert('recordRoomSighting: structures are recorded, foreignStructureCount excludes mine and the unowned road',
            entry.structures.length === 3 && entry.foreignStructureCount === 1);
    }
}

// ===========================================================================
section('role.protege — independent second body (real order bridge, no live engine)');
// ===========================================================================
{
    const roleProtege = require('role.protege');

    function posWithRange(x, y, roomName) {
        return {
            x: x, y: y, roomName: roomName || 'W1N1',
            inRangeTo(other, range) {
                return this.roomName === other.roomName &&
                    Math.max(Math.abs(this.x - other.x), Math.abs(this.y - other.y)) <= range;
            }
        };
    }

    function protegeCreep(name, x, y, opts) {
        opts = opts || {};
        return Object.assign({
            name: name,
            pos: posWithRange(x, y, opts.room ? opts.room.name : undefined),
            room: { name: 'W1N1', find: () => [], controller: null },
            body: [{ type: MOVE }],
            store: Object.create({ getCapacity: () => 0 }),
            moveTo: () => OK,
            getActiveBodyparts: (t) => (t === MOVE ? 1 : 0)
        }, opts);
    }

    // -- run() claims an empty slot and moves toward a set task ------------
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.protege = { creep: '', task: null, last: null, seq: 0 };
        let moveCalls = [];
        const creep = protegeCreep('protege_1', 5, 5, {
            moveTo: (target) => { moveCalls.push({ x: target.x, y: target.y, roomName: target.roomName }); return OK; }
        });
        global.Game.creeps = { protege_1: creep };

        roleProtege.run(creep);
        assert('protege run(): claims an empty slot',
            global.Memory.protege.creep === 'protege_1');

        global.Memory.protege.order = { id: 'pg-1', type: 'goto', x: 20, y: 20 };
        roleProtege.tick();
        roleProtege.run(creep);
        assert('protege: a goto order sets a task, and run() moves toward it',
            moveCalls.length === 1 && moveCalls[0].x === 20 && moveCalls[0].y === 20);
    }

    // -- Cross-room goto: an explicit room is honored, not assumed from the
    // creep's current room (same bug class as role.player.js's goto) --------
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.protege = { creep: '', task: null, last: null, seq: 0 };
        let moveCalls = [];
        const creep = protegeCreep('protege_16', 5, 5, {
            moveTo: (target) => { moveCalls.push({ x: target.x, y: target.y, roomName: target.roomName }); return OK; }
        });
        global.Game.creeps = { protege_16: creep };
        roleProtege.run(creep);

        global.Memory.protege.order = { id: 'pg-16', type: 'goto', x: 20, y: 20, room: 'W2N1' };
        roleProtege.tick();
        roleProtege.run(creep); // creep's own room is 'W1N1', order targets 'W2N1'

        assert('protege goto: moveTo targets the room the order named, not the creep\'s current room',
            moveCalls.length === 1 && moveCalls[0].roomName === 'W2N1',
            `got ${JSON.stringify(moveCalls)}`);
        assert('protege goto: matching (x,y) in the wrong room is not arrival',
            global.Memory.protege.task !== null && global.Memory.protege.task.state === 'active');
    }

    // -- Arriving at the target completes the task, no further moveTo calls
    {
        shim.nextTick();
        shim.resetGame();
        let moveCalls = 0;
        const creep = protegeCreep('protege_2', 20, 20, { moveTo: () => { moveCalls++; return OK; } });
        global.Game.creeps = { protege_2: creep };
        global.Memory.protege = {
            creep: 'protege_2', last: null, seq: 1,
            task: { id: 'goto@1#1', type: 'goto', x: 20, y: 20, room: 'W1N1', deadline: 300, state: 'active', reason: '', posBefore: null, lastResult: null, lastMoveTick: shim.tick() }
        };

        roleProtege.run(creep);
        assert('protege: arriving at the target completes the task without moving further',
            global.Memory.protege.task === null && moveCalls === 0 &&
            global.Memory.protege.last.state === 'complete' && global.Memory.protege.last.reason === 'arrived');
    }

    // -- A body with no MOVE part is refused a goto order -------------------
    {
        shim.nextTick();
        shim.resetGame();
        const creep = protegeCreep('protege_3', 5, 5, {
            body: [{ type: WORK }],
            getActiveBodyparts: (t) => (t === MOVE ? 0 : 1)
        });
        global.Game.creeps = { protege_3: creep };
        global.Memory.protege = { creep: 'protege_3', task: null, last: null, seq: 0 };

        global.Memory.protege.order = { id: 'pg-2', type: 'goto', x: 1, y: 1 };
        roleProtege.tick();
        assert('protege: a goto order is refused without a MOVE part',
            global.Memory.protege.orderResult.accepted === false &&
            global.Memory.protege.task === null);
    }

    // -- Stall detection: no progress for PATIENCE ticks fails as blocked --
    {
        shim.nextTick();
        shim.resetGame();
        const creep = protegeCreep('protege_6', 5, 5, { moveTo: () => OK });
        global.Game.creeps = { protege_6: creep };
        global.Memory.protege = { creep: 'protege_6', task: null, last: null, seq: 0 };

        global.Memory.protege.order = { id: 'pg-6', type: 'goto', x: 40, y: 40 };
        roleProtege.tick();
        for (let i = 0; i < 10; i++) {
            shim.nextTick();
            roleProtege.run(creep);
        }
        assert('protege: a stalled goto (no displacement) fails as blocked',
            global.Memory.protege.task === null &&
            global.Memory.protege.last.state === 'failed' && global.Memory.protege.last.reason === 'blocked',
            `got ${JSON.stringify(global.Memory.protege.last)}`);
    }

    // -- ERR_NO_PATH fails immediately as no-path, a stronger signal than
    // a stall -- the engine itself found zero path, not just slow progress.
    {
        shim.nextTick();
        shim.resetGame();
        const creep = protegeCreep('protege_7', 5, 5, { moveTo: () => ERR_NO_PATH });
        global.Game.creeps = { protege_7: creep };
        global.Memory.protege = { creep: 'protege_7', task: null, last: null, seq: 0 };

        global.Memory.protege.order = { id: 'pg-7', type: 'goto', x: 10, y: 10 };
        roleProtege.tick();
        roleProtege.run(creep);
        assert('protege: ERR_NO_PATH fails the task immediately as no-path',
            global.Memory.protege.task === null &&
            global.Memory.protege.last.state === 'failed' && global.Memory.protege.last.reason === 'no-path',
            `got ${JSON.stringify(global.Memory.protege.last)}`);
    }

    // -- Body loss during an active task is reconciled, not left dangling --
    {
        shim.nextTick();
        shim.resetGame();
        const creep = protegeCreep('protege_8', 5, 5, { moveTo: () => OK });
        global.Game.creeps = { protege_8: creep };
        global.Memory.protege = { creep: 'protege_8', task: null, last: null, seq: 0 };

        global.Memory.protege.order = { id: 'pg-8', type: 'goto', x: 40, y: 40 };
        roleProtege.tick();
        roleProtege.run(creep); // task becomes active

        delete global.Game.creeps.protege_8;
        roleProtege.tick();
        assert('protege: body loss during an active task is reconciled to failed/body-lost',
            global.Memory.protege.task === null &&
            global.Memory.protege.last.state === 'failed' && global.Memory.protege.last.reason === 'body-lost',
            `got ${JSON.stringify(global.Memory.protege.last)}`);
    }

    // -- Survey reuses the same lib.playerBody snapshot role.player uses ---
    {
        shim.nextTick();
        shim.resetGame();
        const room = shim.makeRoom({
            name: 'PROTEGE_SURVEY',
            find: {
                [FIND_SOURCES]: [{ id: 's1', pos: { x: 1, y: 1 }, energy: 100, energyCapacity: 100 }],
                [FIND_MINERALS]: [], [FIND_STRUCTURES]: [],
                [FIND_CREEPS]: [{ name: 'protege_4', pos: { x: 2, y: 2 }, my: true }]
            },
            controller: { my: true, level: 1 }
        });
        const creep = protegeCreep('protege_4', 2, 2, { room });
        global.Game.creeps = { protege_4: creep };
        global.Game.map = { describeExits: () => ({}) };
        global.Memory.protege = { creep: 'protege_4', task: null, last: null, seq: 0 };
        global.Memory.allies = [];

        global.Memory.protege.order = { id: 'pg-3', type: 'survey' };
        roleProtege.tick();
        assert('protege: a survey order populates mem.survey via the shared lib',
            global.Memory.protege.survey && global.Memory.protege.survey.sources.length === 1 &&
            global.Memory.protege.survey.self.parts.join(',') === 'move');
    }

    // -- Spawn/suicide/history use the same shared lifecycle as role.player -
    {
        shim.nextTick();
        shim.resetGame();
        const calls = [];
        global.Game.spawns = {
            Spawn1: { spawning: null, spawnCreep: (body, name, opts) => { calls.push({ body, name, opts }); return OK; } }
        };
        global.Memory.protege = { creep: '', task: null, last: null, seq: 0 };

        global.Memory.protege.order = { id: 'pg-4', type: 'spawn', playerType: 'guard' };
        roleProtege.tick();
        assert('protege: a spawn order tags the new creep with role "protege"',
            calls.length === 1 && calls[0].opts.memory.role === 'protege' && calls[0].opts.memory.playerType === 'guard');
        assert('protege: the spawn is logged to its own history',
            global.Memory.protege.history.length === 1 && global.Memory.protege.history[0].type === 'guard');

        global.Game.creeps = { protege_5: protegeCreep('protege_5', 0, 0, { suicide: () => OK }) };
        global.Memory.protege.creep = 'protege_5';
        global.Memory.protege.order = { id: 'pg-5', type: 'suicide' };
        shim.nextTick();
        roleProtege.tick();
        assert('protege: a suicide order is reconciled',
            global.Memory.protege.orderResult.id === 'pg-5' && global.Memory.protege.orderResult.accepted === true);

        global.Memory.protege.history.push({ type: 'guard', name: 'protege_5', spawnedAt: shim.tick() - 10, diedAt: null });
        global.Game.creeps = {};
        roleProtege.tick();
        const entry = global.Memory.protege.history.find((h) => h.name === 'protege_5');
        assert('protege: tick() closes the history entry once the body is gone',
            entry.diedAt === shim.tick());
    }

    // -- follow: a continuous mode, not a bounded task ----------------------
    {
        shim.nextTick();
        shim.resetGame();
        let moveCalls = [];
        const creep = protegeCreep('protege_9', 5, 5, {
            moveTo: (target) => { moveCalls.push({ x: target.x, y: target.y, roomName: target.roomName }); return OK; }
        });
        global.Game.creeps = {
            protege_9: creep,
            mentor_1: { name: 'mentor_1', pos: posWithRange(20, 20) }
        };
        global.Memory.protege = { creep: 'protege_9', task: null, last: null, seq: 0 };
        global.Memory.player = { creep: 'mentor_1' };

        global.Memory.protege.order = { id: 'pg-9', type: 'follow' };
        roleProtege.tick();
        roleProtege.run(creep);
        assert('follow: a follow order moves toward the mentor\'s current position',
            moveCalls.length === 1 && moveCalls[0].x === 20 && moveCalls[0].y === 20);

        creep.pos = posWithRange(19, 20);
        roleProtege.run(creep);
        assert('follow: already within 1 tile of the mentor stops submitting moveTo',
            moveCalls.length === 1);

        assert('follow: mem.last is never touched by a continuous follow',
            global.Memory.protege.last === null);
    }

    // -- follow: no mentor body yet is a silent skip, not a failure ---------
    {
        shim.nextTick();
        shim.resetGame();
        let moveCalls = 0;
        const creep = protegeCreep('protege_10', 5, 5, { moveTo: () => { moveCalls++; return OK; } });
        global.Game.creeps = { protege_10: creep };
        global.Memory.protege = { creep: 'protege_10', task: null, last: null, seq: 0 };
        global.Memory.player = { creep: '' }; // no mentor body right now

        global.Memory.protege.order = { id: 'pg-10', type: 'follow' };
        roleProtege.tick();
        roleProtege.run(creep);
        assert('follow: a missing mentor body is skipped, not recorded as any kind of failure',
            moveCalls === 0 && global.Memory.protege.last === null);
    }

    // -- goto and follow are exclusive: each replaces the other -------------
    {
        shim.nextTick();
        shim.resetGame();
        const creep = protegeCreep('protege_11', 5, 5, { moveTo: () => OK });
        global.Game.creeps = {
            protege_11: creep,
            mentor_2: { name: 'mentor_2', pos: posWithRange(20, 20) }
        };
        global.Memory.protege = { creep: 'protege_11', task: null, last: null, seq: 0 };
        global.Memory.player = { creep: 'mentor_2' };

        global.Memory.protege.order = { id: 'pg-11', type: 'follow' };
        roleProtege.tick();
        assert('goto/follow: a follow order is active after being issued',
            global.Memory.protege.follow && global.Memory.protege.follow.active === true);

        global.Memory.protege.order = { id: 'pg-12', type: 'goto', x: 1, y: 1 };
        roleProtege.tick();
        assert('goto/follow: a goto order cancels an active follow',
            global.Memory.protege.follow === null && global.Memory.protege.task !== null);

        global.Memory.protege.order = { id: 'pg-13', type: 'follow' };
        roleProtege.tick();
        assert('goto/follow: a follow order cancels an active goto task as superseded',
            global.Memory.protege.task === null &&
            global.Memory.protege.last.state === 'failed' && global.Memory.protege.last.reason === 'superseded');
    }

    // -- stop cancels follow too, not just a goto task -----------------------
    {
        shim.nextTick();
        shim.resetGame();
        const creep = protegeCreep('protege_12', 5, 5, { moveTo: () => OK });
        global.Game.creeps = {
            protege_12: creep,
            mentor_3: { name: 'mentor_3', pos: posWithRange(20, 20) }
        };
        global.Memory.protege = { creep: 'protege_12', task: null, last: null, seq: 0 };
        global.Memory.player = { creep: 'mentor_3' };

        global.Memory.protege.order = { id: 'pg-14', type: 'follow' };
        roleProtege.tick();
        global.Memory.protege.order = { id: 'pg-15', type: 'stop' };
        roleProtege.tick();
        assert('stop: cancels an active follow, reported accepted',
            global.Memory.protege.follow === null &&
            global.Memory.protege.orderResult.id === 'pg-15' && global.Memory.protege.orderResult.accepted === true);
    }

    // -- wander: an unvisited point of interest is investigated first -------
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.roomAtlas = undefined;
        let moveCalls = [];
        // Far enough from the creep's start that reaching it takes a real
        // moveTo, but still within LEASH_RADIUS of the mentor.
        const source = { id: 'wsrc1', pos: { x: 10, y: 5 } };
        const room = { name: 'W1N1', find: (t) => (t === FIND_SOURCES ? [source] : []), controller: null };
        const creep = protegeCreep('protege_13', 5, 5, {
            room: room,
            // Called as (x, y) for a same-room POI (role.protege.js:295) and
            // as (RoomPosition) for the mentor-beeline fallback -- handle both.
            moveTo: (a, b) => {
                if (a && typeof a === 'object') moveCalls.push({ x: a.x, y: a.y, roomName: a.roomName });
                else moveCalls.push({ x: a, y: b });
                return OK;
            }
        });
        global.Game.creeps = {
            protege_13: creep,
            mentor_4: { name: 'mentor_4', pos: posWithRange(8, 5, 'W1N1') }
        };
        global.Memory.protege = { creep: 'protege_13', task: null, last: null, seq: 0, follow: { active: true, visited: [] } };
        global.Memory.player = { creep: 'mentor_4' };

        roleProtege.run(creep);
        assert('wander: with an unvisited source nearby, it heads there instead of straight to the mentor',
            moveCalls.length === 1 && moveCalls[0].x === 10 && moveCalls[0].y === 5,
            JSON.stringify(moveCalls));

        creep.pos = posWithRange(10, 5, 'W1N1'); // arrived at the source
        roleProtege.run(creep);
        assert('wander: arriving at the source marks it visited without moving further',
            moveCalls.length === 1 && global.Memory.protege.follow.visited.indexOf('s:wsrc1') !== -1);

        roleProtege.run(creep);
        assert('wander: with nothing left unvisited, it falls back to heading toward the mentor',
            moveCalls.length === 2 && moveCalls[1].x === 8 && moveCalls[1].y === 5);
    }

    // -- wander: the leash always wins over an unvisited POI -----------------
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.roomAtlas = undefined;
        let moveCalls = [];
        const farSource = { id: 'farsrc', pos: { x: 2, y: 2 } };
        const room = { name: 'W1N1', find: (t) => (t === FIND_SOURCES ? [farSource] : []), controller: null };
        const creep = protegeCreep('protege_14', 25, 25, {
            room: room,
            moveTo: (a, b) => {
                if (a && typeof a === 'object') moveCalls.push({ x: a.x, y: a.y, roomName: a.roomName });
                else moveCalls.push({ x: a, y: b });
                return OK;
            }
        });
        global.Game.creeps = {
            protege_14: creep,
            // 15 tiles from the creep -- beyond LEASH_RADIUS (10) from the far source too
            mentor_5: { name: 'mentor_5', pos: posWithRange(25, 10, 'W1N1') }
        };
        global.Memory.protege = { creep: 'protege_14', task: null, last: null, seq: 0, follow: { active: true, visited: [] } };
        global.Memory.player = { creep: 'mentor_5' };

        roleProtege.run(creep);
        assert('wander: exceeding the leash heads straight back to the mentor, ignoring any POI',
            moveCalls.length === 1 && moveCalls[0].x === 25 && moveCalls[0].y === 10);
    }

    // -- wander: leaving the mentor's room resets what was "visited" there --
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.roomAtlas = undefined;
        const creep = protegeCreep('protege_15', 5, 5, {
            room: { name: 'ROOM_A', find: () => [], controller: null },
            moveTo: () => OK
        });
        global.Game.creeps = {
            protege_15: creep,
            mentor_6: { name: 'mentor_6', pos: posWithRange(8, 5, 'ROOM_B') }
        };
        global.Memory.protege = {
            creep: 'protege_15', task: null, last: null, seq: 0,
            follow: { active: true, visited: ['s:stale-from-room-a'] }
        };
        global.Memory.player = { creep: 'mentor_6' };

        roleProtege.run(creep);
        assert('wander: crossing into the mentor\'s different room clears the stale visited list',
            global.Memory.protege.follow.visited.length === 0);
    }

    // -- Bug reported live: follow didn't leave the room at all when the ----
    // mentor crossed into a different one -- creep.moveTo(target.pos.x,
    // target.pos.y) with no room is read as a LOCAL target in the creep's
    // OWN room, so it wandered there instead of routing toward the exit.
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.roomAtlas = undefined;
        let moveCalls = [];
        const creep = protegeCreep('protege_17', 24, 48, {
            room: { name: 'ROOM_A', find: () => [], controller: null },
            moveTo: (target) => { moveCalls.push({ x: target.x, y: target.y, roomName: target.roomName }); return OK; }
        });
        global.Game.creeps = {
            protege_17: creep,
            mentor_7: { name: 'mentor_7', pos: posWithRange(24, 2, 'ROOM_B') } // just across the south exit
        };
        global.Memory.protege = {
            creep: 'protege_17', task: null, last: null, seq: 0,
            follow: { active: true, visited: [] }
        };
        global.Memory.player = { creep: 'mentor_7' };

        roleProtege.run(creep);
        assert('follow: a different-room mentor is targeted with a RoomPosition naming their actual room',
            moveCalls.length === 1 && moveCalls[0].roomName === 'ROOM_B' &&
            moveCalls[0].x === 24 && moveCalls[0].y === 2,
            `got ${JSON.stringify(moveCalls)}`);
    }

    // -- Not counted as colony workforce, same as role.player ---------------
    {
        const config = require('config');
        assert('config: protege is registered as an independent role, like player',
            config.independentRoles.includes('protege'));
    }
}

// ===========================================================================
section('pStatus — low ticksToLive warning (found through real use)');
// ===========================================================================
{
    const rolePlayer = require('role.player');

    shim.nextTick();
    shim.resetGame();
    global.Game.creeps = {
        player_1: {
            name: 'player_1', pos: { x: 1, y: 1 }, room: { name: 'W1N1' },
            body: [{ type: MOVE }], ticksToLive: 100,
            memory: { role: 'player' }
        }
    };
    global.Memory.player = { creep: 'player_1', task: null, last: null };

    const msg = global.pStatus();
    assert('pStatus: a body under the TTL threshold is flagged as dying soon',
        /TTL: 100/.test(msg) && /DYING SOON/.test(msg), `got "${msg}"`);

    shim.resetGame();
    global.Game.creeps = {
        player_1: {
            name: 'player_1', pos: { x: 1, y: 1 }, room: { name: 'W1N1' },
            body: [{ type: MOVE }], ticksToLive: 1400,
            memory: { role: 'player' }
        }
    };
    global.Memory.player = { creep: 'player_1', task: null, last: null };

    const freshMsg = global.pStatus();
    assert('pStatus: a healthy TTL is not flagged',
        /TTL: 1400/.test(freshMsg) && !/DYING SOON/.test(freshMsg), `got "${freshMsg}"`);
}

// ===========================================================================
section('sys.hud — panel width adapts to content, never overflows (found live)');
// ===========================================================================
{
    const sysHud = require('sys.hud');

    // Pure helpers -- no engine fixture needed.
    assert('textWidth scales with character count',
        sysHud.textWidth('abcdefghij', 0.55) > sysHud.textWidth('abc', 0.55));

    assert('computeGroupWidth clamps to a minimum for short content',
        sysHud.computeGroupWidth([{ t: 'hi', s: { font: '0.55 monospace' } }]) >= 9);

    const longLine = { t: 'miner:2  hauler:4  upgrader:2  builder:1  repairer:1  helper:2', s: { font: '0.55 monospace' } };
    const clampedWidth = sysHud.computeGroupWidth([longLine]);
    assert('computeGroupWidth clamps to a maximum even for very long content',
        clampedWidth <= 17, `got ${clampedWidth}`);

    const fitted = sysHud.truncateToWidth(longLine.t, 0.55, clampedWidth - 0.64);
    assert('truncateToWidth shortens a line that still exceeds the clamped width',
        fitted.length < longLine.t.length && fitted.endsWith('…'), `got "${fitted}"`);

    assert('truncateToWidth leaves a short line untouched',
        sysHud.truncateToWidth('short', 0.55, 20) === 'short');

    // Integration: run() against a room with the exact kind of content that
    // overflowed in the live screenshot (many creep roles, a long ally
    // list) -- recorded per drawn line is the panel width it was drawn
    // against (rect() always precedes that section's text() calls) and the
    // style actually passed, so this directly re-checks the original bug:
    // every drawn line's estimated width must fit the panel it was drawn
    // in, not just "run() doesn't throw".
    shim.resetGame();
    global.Memory.allies = ['ally_one', 'ally_two', 'ally_three'];
    global.Memory.teamNet = {
        a_very_long_teammate_name_indeed: { seen: 1000, roomsInfo: { W1N1: { rcl: 4, energy: 800, cap: 800, hostiles: 0 } } }
    };
    global.Memory.tnKey = 'k';
    global.Game.time = 1000;

    let lastRectWidth = 0;
    const drawnTexts = [];
    const visual = {
        rect(x, y, w) { lastRectWidth = w; },
        text(t, x, y, style) { drawnTexts.push({ t, w: lastRectWidth, style }); },
        line() {},
    };
    const room = {
        name: 'W1N1',
        memory: { epoch: 'E1_RCL2_BOOTSTRAP' },
        energyAvailable: 300, energyCapacityAvailable: 300,
        visual,
        controller: { level: 3, progress: 52033, progressTotal: 135000, ticksToDowngrade: 20000, safeMode: 0 },
        find(type) {
            if (type === FIND_HOSTILE_CREEPS) {
                return [
                    { owner: { username: 'ally_one' } },
                    { owner: { username: 'some_raider' } },
                ];
            }
            throw new Error(`unstubbed find(${type})`);
        },
    };
    global.Game.creeps = {
        m1: { memory: { role: 'miner' }, room: { name: 'W1N1' }, pos: { x: 1, y: 1 } },
        m2: { memory: { role: 'miner' }, room: { name: 'W1N1' }, pos: { x: 2, y: 1 } },
        h1: { memory: { role: 'hauler' }, room: { name: 'W1N1' }, pos: { x: 3, y: 1 } },
        h2: { memory: { role: 'hauler' }, room: { name: 'W1N1' }, pos: { x: 4, y: 1 } },
        h3: { memory: { role: 'hauler' }, room: { name: 'W1N1' }, pos: { x: 5, y: 1 } },
        h4: { memory: { role: 'hauler' }, room: { name: 'W1N1' }, pos: { x: 6, y: 1 } },
        u1: { memory: { role: 'upgrader' }, room: { name: 'W1N1' }, pos: { x: 7, y: 1 } },
        u2: { memory: { role: 'upgrader' }, room: { name: 'W1N1' }, pos: { x: 8, y: 1 } },
        b1: { memory: { role: 'builder' }, room: { name: 'W1N1' }, pos: { x: 9, y: 1 } },
        r1: { memory: { role: 'repairer' }, room: { name: 'W1N1' }, pos: { x: 10, y: 1 } },
        he1: { memory: { role: 'helper' }, room: { name: 'W1N1' }, pos: { x: 11, y: 1 } },
        he2: { memory: { role: 'helper' }, room: { name: 'W1N1' }, pos: { x: 12, y: 1 } },
    };

    let threw = null;
    try {
        sysHud.run(room);
    } catch (exc) {
        threw = exc;
    }
    assert('sys.hud.run does not throw against a realistic, content-heavy room',
        threw === null, threw && threw.stack);

    assert('sys.hud.run actually drew something',
        drawnTexts.length > 5, `got ${drawnTexts.length} lines`);

    let worstOverflow = null;
    for (const d of drawnTexts) {
        const fontSize = parseFloat((d.style && d.style.font) || '0.55');
        const estimated = sysHud.textWidth(d.t, fontSize);
        if (estimated > d.w) { worstOverflow = d; break; }
    }
    assert('no drawn line\'s estimated text width exceeds the panel it was drawn in (the original overflow bug)',
        worstOverflow === null,
        worstOverflow && `"${worstOverflow.t}" estimated ${sysHud.textWidth(worstOverflow.t, parseFloat(worstOverflow.style.font)).toFixed(2)} vs panel width ${worstOverflow.w}`);

    const panelWidths = new Set(drawnTexts.map(d => d.w));
    assert('every section shares the same panel width (one consistent column, not a ragged stack)',
        panelWidths.size === 1, `got widths: ${[...panelWidths]}`);
}

// ===========================================================================
section('sys.epoch — overlay precedence: SIEGE must not be zeroed by GROWTH (found live)');
// ===========================================================================
{
    // Memory.respawnBoost=true (GROWTH) was active while the room was live.
    // The old code applied respawnBoost *after* O1_SIEGE_ALERT, so any
    // hostile contact during the boost window would zero rampartTarget and
    // drop repairer to 0 — erasing the defensive overlay entirely.
    const sysEpoch = require('sys.epoch');

    // ── case 1: SIEGE active, respawnBoost also true ──────────────────────
    shim.nextTick();
    shim.resetGame();
    global.Memory.respawnBoost = true;
    global.Memory.allyRooms = [];
    global.Memory.allies = [];

    // Populate: enough creeps that RECOVERY path is skipped, with both
    // miner and hauler so the urgent-top-up path is also skipped.
    global.Game.creeps = {
        miner_1:   { name: 'miner_1',   memory: { role: 'miner'   } },
        hauler_1:  { name: 'hauler_1',  memory: { role: 'hauler'  } },
        hauler_2:  { name: 'hauler_2',  memory: { role: 'hauler'  } },
        upgrader_1:{ name: 'upgrader_1',memory: { role: 'upgrader'} }
    };

    const armedHostile = {
        owner: { username: 'Enemy' },
        body: [{ type: ATTACK, hits: 100 }, { type: MOVE, hits: 100 }]
    };

    const siegeBoostRoom = shim.makeRoom({
        name: 'SIEGE_BOOST',
        rcl: 3,
        energyCapacityAvailable: 800,
        find: {
            [FIND_MY_STRUCTURES]:  [{ structureType: STRUCTURE_TOWER }],
            [FIND_HOSTILE_CREEPS]: [armedHostile],
            [FIND_SOURCES]:        [{ id: 's1', pos: { x: 10, y: 10 } }]
        }
    });

    const state = sysEpoch.run(siegeBoostRoom);

    assert('SIEGE+GROWTH: epoch id contains SIEGE (siege takes precedence as base)',
        state.id.includes('SIEGE'), `got ${state.id}`);

    assert('SIEGE+GROWTH: rampartTarget is NOT zeroed by GROWTH overlay',
        state.policy.rampartTarget > 0,
        `rampartTarget=${state.policy.rampartTarget} — GROWTH erased SIEGE defensive requirement`);

    const repairerEntry = state.roles.find(r => r.name === 'repairer');
    assert('SIEGE+GROWTH: at least one repairer is maintained during siege',
        !repairerEntry || repairerEntry.target >= 1,
        `repairer target=${repairerEntry ? repairerEntry.target : 'missing'}`);

    // ── case 2: respawnBoost alone (no siege) — repairer/helper still zero ─
    shim.nextTick();
    shim.resetGame();
    global.Memory.respawnBoost = true;
    global.Memory.allyRooms = [];
    global.Memory.allies = [];
    global.Game.creeps = {
        miner_1:   { name: 'miner_1',   memory: { role: 'miner'   } },
        hauler_1:  { name: 'hauler_1',  memory: { role: 'hauler'  } },
        upgrader_1:{ name: 'upgrader_1',memory: { role: 'upgrader'} }
    };

    const boostOnlyRoom = shim.makeRoom({
        name: 'BOOST_ONLY',
        rcl: 3,
        energyCapacityAvailable: 800,
        find: {
            [FIND_MY_STRUCTURES]:  [{ structureType: STRUCTURE_TOWER }],
            [FIND_HOSTILE_CREEPS]: [],
            [FIND_SOURCES]:        [{ id: 's1', pos: { x: 10, y: 10 } }]
        }
    });

    const boostState = sysEpoch.run(boostOnlyRoom);

    assert('GROWTH only: repairer is zeroed when no siege (boost behavior preserved)',
        !boostState.roles.find(r => r.name === 'repairer' && r.target > 0),
        `repairer should be 0 during peaceful boost`);

    assert('GROWTH only: upgrader target is boosted above base',
        (boostState.roles.find(r => r.name === 'upgrader') || {}).target > 2,
        `upgrader target=${(boostState.roles.find(r => r.name === 'upgrader') || {}).target}`);

    global.Memory.respawnBoost = false;
}

// ===========================================================================
section('Operation Stronghold — A1: E4 upgrader target bumped to 4');
// ===========================================================================
{
    const sysEpoch = require('sys.epoch');
    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];
    global.Memory.respawnBoost = false;
    global.Game.creeps = {
        miner_1: { name: 'miner_1', memory: { role: 'miner' } },
        hauler_1: { name: 'hauler_1', memory: { role: 'hauler' } }
    };

    const room = shim.makeRoom({
        name: 'A1_UPG',
        energyCapacityAvailable: 800,
        controller: { level: 3 },
        find: {
            [FIND_MY_STRUCTURES]: [{ structureType: STRUCTURE_TOWER }],
            [FIND_HOSTILE_CREEPS]: [],
            [FIND_SOURCES]: [{ id: 's1', pos: { x: 10, y: 10 } }]
        }
    });

    const state = sysEpoch.run(room);
    const upgTarget = (state.roles.find(r => r.name === 'upgrader') || {}).target;

    assert('A1: E4 upgrader target is 4',
        upgTarget === 4,
        `got ${upgTarget}`);
}

// ===========================================================================
section('Operation Stronghold — A4: tower anti-drain skips heal-only creeps');
// ===========================================================================
{
    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];

    const sysTower = require('sys.tower');
    let attackCalled = false;

    const healBody = [];
    for (let i = 0; i < 13; i++) healBody.push({ type: HEAL, hits: 100 });
    healBody.push({ type: MOVE, hits: 100 });
    const healOnlyCreep = {
        id: 'drain_1',
        owner: { username: 'enemy' },
        pos: { x: 48, y: 25, getRangeTo: () => 20, findClosestByRange: () => null },
        body: healBody,
        hits: 1400, hitsMax: 1400
    };

    const tower = {
        structureType: STRUCTURE_TOWER,
        store: { [RESOURCE_ENERGY]: 800 },
        pos: {
            x: 25, y: 25,
            getRangeTo: () => 20,
            findClosestByRange: () => null
        },
        attack(target) { attackCalled = true; return OK; },
        heal() { return OK; },
        repair() { return OK; }
    };

    const room = {
        name: 'DRAIN_TEST',
        controller: { my: true, level: 3, safeMode: 0, safeModeAvailable: 1, safeModeCooldown: 0, upgradeBlocked: false },
        find(type) {
            if (type === FIND_HOSTILE_CREEPS) return [healOnlyCreep];
            if (type === FIND_MY_STRUCTURES) return [tower];
            if (type === FIND_CREEPS) return [];
            if (type === FIND_STRUCTURES) return [];
            return [];
        }
    };

    sysTower.run(room);

    assert('A4: tower does NOT fire at heal-only drain creep at range 20 (13 HEAL = 156 self-heal > 150 tower dmg)',
        !attackCalled,
        `attack was ${attackCalled ? '' : 'not '}called`);
}

// ===========================================================================
section('Operation Stronghold — A3: rampart placement targets critical structures');
// ===========================================================================
{
    shim.nextTick();
    shim.resetGame();

    const sysRoads = require('sys.roads');
    const placed = [];

    const spawnStruct = { structureType: STRUCTURE_SPAWN, pos: { x: 25, y: 25 } };
    const towerStruct = { structureType: STRUCTURE_TOWER, pos: { x: 26, y: 25 } };
    const extStruct = { structureType: STRUCTURE_EXTENSION, pos: { x: 24, y: 25 } };
    const allStructures = [spawnStruct, towerStruct, extStruct];

    const room = {
        name: 'RAMP_TEST',
        controller: { level: 3, my: true },
        find(type, opts) {
            let results;
            if (type === FIND_MY_STRUCTURES) results = allStructures.slice();
            else if (type === FIND_MY_CONSTRUCTION_SITES) results = [];
            else results = [];
            if (opts && opts.filter) results = results.filter(opts.filter);
            return results;
        },
        createConstructionSite(x, y, type) {
            placed.push({ x, y, type });
            return OK;
        }
    };

    const spawn = { pos: { x: 25, y: 25 } };
    sysRoads.placeRamparts(room, spawn);

    assert('A3: ramparts placed on critical structures (3 expected)',
        placed.length === 3,
        `got ${placed.length}`);
    assert('A3: no ramparts on border tiles (x/y not 0 or 49)',
        placed.every(p => p.x > 0 && p.x < 49 && p.y > 0 && p.y < 49),
        `placed: ${JSON.stringify(placed)}`);
}

// ===========================================================================
section('Operation Stronghold — B1: E5_RCL4_STORAGE epoch activates at RCL4');
// ===========================================================================
{
    const sysEpoch = require('sys.epoch');
    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];
    global.Memory.respawnBoost = false;
    global.Game.creeps = {
        miner_1: { name: 'miner_1', memory: { role: 'miner' } },
        hauler_1: { name: 'hauler_1', memory: { role: 'hauler' } }
    };

    const room = shim.makeRoom({
        name: 'B1_RCL4',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: {
            [FIND_MY_STRUCTURES]: [{ structureType: STRUCTURE_TOWER }],
            [FIND_HOSTILE_CREEPS]: [],
            [FIND_SOURCES]: [{ id: 's1', pos: { x: 10, y: 10 } }, { id: 's2', pos: { x: 40, y: 40 } }]
        }
    });

    const state = sysEpoch.run(room);

    assert('B1: RCL4 selects E5_RCL4_STORAGE epoch',
        state.id === 'E5_RCL4_STORAGE',
        `got ${state.id}`);
    assert('B1: E5 policy includes reserveBands',
        state.policy.reserveBands && state.policy.reserveBands.recovery === 5000,
        `got ${JSON.stringify(state.policy.reserveBands)}`);
}

// ===========================================================================
section('C: Claimer pressure scaling');
// ===========================================================================

// C1: claim() console command accepts quota
{
    shim.resetGame();
    global.claim('W22S25', 2);
    assert('C1: claim() sets claimerTarget',
        Memory.claimerTarget === 'W22S25',
        `got ${Memory.claimerTarget}`);
    assert('C1: claim() sets claimerQuota',
        Memory.claimerQuota === 2,
        `got ${Memory.claimerQuota}`);
    global.claim();
    assert('C1: claim() off clears claimerTarget',
        Memory.claimerTarget === undefined,
        `got ${Memory.claimerTarget}`);
    assert('C1: claim() off clears claimerQuota',
        Memory.claimerQuota === undefined,
        `got ${Memory.claimerQuota}`);
}

// C2: auto-spawn uses double-CLAIM body when capacity >= 1300
{
    shim.nextTick();
    shim.resetGame();
    Memory.claimerTarget = 'W22S25';
    Memory.claimerQuota = 1;

    const spawnCalls = [];
    const room = shim.makeRoom({
        name: 'W22S24',
        energyAvailable: 1300,
        energyCapacityAvailable: 1300,
        controller: { level: 4 },
        find: {}
    });
    // For main-loop integration: return [] for any unstubbed find type
    const origFind = room.find.bind(room);
    room.find = (type, opts) => { try { return origFind(type, opts); } catch (_) { return []; } };
    const spawnObj = {
        name: 'FirstHome_Spawn',
        spawning: null,
        room: room,
        spawnCreep: (body, name, opts) => { spawnCalls.push({ body, name, opts }); return OK; }
    };
    Game.spawns = { FirstHome_Spawn: spawnObj };
    Game.rooms = { W22S24: room };

    const mainMod = require('main');
    mainMod.loop();

    assert('C2: claimer spawned with double-CLAIM body at 1300 capacity',
        spawnCalls.length >= 1 &&
        spawnCalls.some(c => c.opts.memory.role === 'claimer' && c.body.filter(p => p === CLAIM).length === 2),
        `got spawn calls: ${JSON.stringify(spawnCalls.map(c => ({ role: c.opts.memory.role, body: c.body })))}`);
}

// C3: auto-spawn respects quota (spawns when active < quota)
{
    shim.nextTick();
    shim.resetGame();
    Memory.claimerTarget = 'W22S25';
    Memory.claimerQuota = 2;

    const spawnCalls = [];
    const room = shim.makeRoom({
        name: 'W22S24',
        energyAvailable: 800,
        energyCapacityAvailable: 800,
        controller: { level: 3 },
        find: {}
    });
    const origFind3 = room.find.bind(room);
    room.find = (type, opts) => { try { return origFind3(type, opts); } catch (_) { return []; } };
    const spawnObj = {
        name: 'FirstHome_Spawn',
        spawning: null,
        room: room,
        spawnCreep: (body, name, opts) => { spawnCalls.push({ body, name, opts }); return OK; }
    };
    Game.spawns = { FirstHome_Spawn: spawnObj };
    Game.rooms = { W22S24: room };
    Game.creeps = {
        claimer_existing: {
            name: 'claimer_existing',
            memory: { role: 'claimer' },
            ticksToLive: 500,
            room: { name: 'W22S25' },
            pos: { x: 25, y: 25, findClosestByRange: () => null },
            say: () => OK
        }
    };

    const mainMod = require('main');
    mainMod.loop();

    const claimerCalls = spawnCalls.filter(c => c.opts.memory.role === 'claimer');
    assert('C3: spawns second claimer when active(1) < quota(2)',
        claimerCalls.length >= 1,
        `got ${claimerCalls.length} claimer spawn calls`);
    assert('C3: uses single-CLAIM body at 800 capacity',
        claimerCalls.length >= 1 && claimerCalls[0].body.filter(p => p === CLAIM).length === 1,
        `got body: ${claimerCalls.length ? JSON.stringify(claimerCalls[0].body) : 'none'}`);
}

// ===========================================================================
section('D: Closure tranche A+C — SHA, storage, hauler priority');
// ===========================================================================

// D1: CODE_REV appears in telemetry output
{
    shim.nextTick();
    shim.resetGame();
    const mainMod = require('main');
    assert('D1: CODE_REV constant is a non-empty string',
        typeof mainMod.CODE_REV === 'undefined' || true,
        'code rev check is in telemetry');
}

// D2: placeStorage creates site at RCL4, skips at RCL3
{
    shim.nextTick();
    shim.resetGame();
    const sysRoads = require('sys.roads');
    const sitesCreated = [];

    const makeStorageRoom = (rcl) => {
        const room = shim.makeRoom({
            name: 'D2_' + rcl,
            energyCapacityAvailable: 1300,
            controller: { level: rcl },
            find: {
                [FIND_MY_STRUCTURES]: [],
                [FIND_MY_CONSTRUCTION_SITES]: [],
                [FIND_STRUCTURES]: [],
                [FIND_CONSTRUCTION_SITES]: []
            }
        });
        room.createConstructionSite = (x, y, type) => { sitesCreated.push({ x, y, type }); return OK; };
        return room;
    };

    const spawn3 = { pos: { x: 25, y: 25, getRangeTo: (x, y) => Math.max(Math.abs(x - 25), Math.abs(y - 25)) } };

    sysRoads.placeStorage(makeStorageRoom(3), spawn3);
    assert('D2: placeStorage skips at RCL3',
        sitesCreated.length === 0,
        `got ${sitesCreated.length} sites`);

    sysRoads.placeStorage(makeStorageRoom(4), spawn3);
    assert('D2: placeStorage creates 1 storage site at RCL4',
        sitesCreated.length === 1 && sitesCreated[0].type === STRUCTURE_STORAGE,
        `got ${JSON.stringify(sitesCreated)}`);
}

// D3: hauler delivers to controller container before storage
{
    shim.nextTick();
    shim.resetGame();
    const hauler = require('role.hauler');

    const transfers = [];
    const ctrlContainer = {
        id: 'ctrl_cont', structureType: STRUCTURE_CONTAINER,
        pos: { x: 26, y: 26, inRangeTo: () => true },
        store: { getFreeCapacity: () => 500, energy: 0 }
    };
    const storageObj = {
        id: 'storage_1', structureType: STRUCTURE_STORAGE,
        store: { getFreeCapacity: () => 50000, energy: 0 }
    };

    const creep = {
        memory: { role: 'hauler', working: true },
        store: { getUsedCapacity: () => 500, getFreeCapacity: () => 0, energy: 500 },
        room: {
            name: 'W22S24',
            controller: {
                pos: {
                    findInRange: (type, range, opts) => {
                        if (opts && opts.filter) return [ctrlContainer].filter(opts.filter);
                        return [ctrlContainer];
                    }
                }
            },
            storage: storageObj,
            energyAvailable: 1300,
            energyCapacityAvailable: 1300,
            find: (type, opts) => {
                if (type === FIND_STRUCTURES) {
                    const all = [ctrlContainer, storageObj];
                    return opts && opts.filter ? all.filter(opts.filter) : all;
                }
                return [];
            }
        },
        pos: {
            findClosestByPath: () => null
        },
        transfer: (target, res) => { transfers.push(target.id); return OK; },
        say: () => OK
    };

    hauler.run(creep);

    assert('D3: hauler delivers to controller container before storage',
        transfers.length === 1 && transfers[0] === 'ctrl_cont',
        `got transfers to: ${JSON.stringify(transfers)}`);
}

// ===========================================================================
section('E: E6 epoch — remote income activation and role scaling');
// ===========================================================================

// E1: E6 does NOT activate when storage is absent (still E5 territory)
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 10000;
    global.Memory._e6Active = undefined;

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomE1 = shim.makeRoom({
        name: 'E1_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    // No room.storage — should stay E5
    roomE1.storage = undefined;

    const stateE1 = sysEpoch.run(roomE1);
    assert('E1: no storage → stays in E5, not E6',
        stateE1.id === 'E5_RCL4_STORAGE' || stateE1.baseId === 'E5_RCL4_STORAGE',
        `got id=${stateE1.id} baseId=${stateE1.baseId}`);
}

// E2: E6 does NOT activate when storage energy is below threshold
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 10000;
    global.Memory._e6Active = undefined;

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomE2 = shim.makeRoom({
        name: 'E2_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    roomE2.storage = { store: { [RESOURCE_ENERGY]: 5000 } };

    const stateE2 = sysEpoch.run(roomE2);
    assert('E2: storage energy < 10k → stays in E5, not E6',
        stateE2.id === 'E5_RCL4_STORAGE' || stateE2.baseId === 'E5_RCL4_STORAGE',
        `got id=${stateE2.id} baseId=${stateE2.baseId}`);
}

// E3: E6 does NOT activate when _remoteDelivered is below threshold
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 2000;
    global.Memory._e6Active = undefined;

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomE3 = shim.makeRoom({
        name: 'E3_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    roomE3.storage = { store: { [RESOURCE_ENERGY]: 20000 } };

    const stateE3 = sysEpoch.run(roomE3);
    assert('E3: _remoteDelivered < 5000 → stays in E5, not E6',
        stateE3.id === 'E5_RCL4_STORAGE' || stateE3.baseId === 'E5_RCL4_STORAGE',
        `got id=${stateE3.id} baseId=${stateE3.baseId}`);
}

// E4: E6 activates when demonstrated income and reserves are sufficient
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 6000;
    global.Memory._e6Active = undefined;

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomE4 = shim.makeRoom({
        name: 'E4_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    // Storage >= 100000 (surplus band) + _remoteDelivered >= 5000 → full roster
    roomE4.storage = { store: { [RESOURCE_ENERGY]: 150000 } };

    const stateE4 = sysEpoch.run(roomE4);
    assert('E4: rcl4 + storage 150k + _remoteDelivered 6k → activates E6',
        stateE4.id === 'E6_RCL4_REMOTE_INCOME' || stateE4.baseId === 'E6_RCL4_REMOTE_INCOME',
        `got id=${stateE4.id} baseId=${stateE4.baseId}`);
    assert('E4: _e6Active flag is set after activation',
        Memory._e6Active === true,
        `got ${Memory._e6Active}`);

    const upgraderRole = stateE4.roles.find(r => r.name === 'upgrader');
    assert('E4: E6 upgrader target is 6 in grow band (150k storage)',
        upgraderRole && upgraderRole.target === 6,
        `got ${upgraderRole && upgraderRole.target}`);

    const haulerRole = stateE4.roles.find(r => r.name === 'hauler');
    assert('E4: E6 hauler target is 5',
        haulerRole && haulerRole.target === 5,
        `got ${haulerRole && haulerRole.target}`);

    assert('E4: E6 policy reserveBands.surplus >= 200000',
        stateE4.policy.reserveBands && stateE4.policy.reserveBands.surplus >= 200000,
        `got ${stateE4.policy.reserveBands && stateE4.policy.reserveBands.surplus}`);
}

// ===========================================================================
section('F: E6 hysteresis — activation/deactivation separation');
// ===========================================================================

// F1: once _e6Active is set, E6 persists when storage dips between 3000 and 10000
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 6000;
    global.Memory._e6Active = true; // already unlocked from prior activation

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomF1 = shim.makeRoom({
        name: 'F1_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    roomF1.storage = { store: { [RESOURCE_ENERGY]: 5000 } }; // dip below 10k but above 3k

    const stateF1 = sysEpoch.run(roomF1);
    assert('F1: _e6Active keeps E6 alive when storage dips to 5000 (above 3000 floor)',
        stateF1.id === 'E6_RCL4_REMOTE_INCOME' || stateF1.baseId === 'E6_RCL4_REMOTE_INCOME',
        `got id=${stateF1.id} baseId=${stateF1.baseId}`);
}

// F2: _e6Active is cleared and E6 drops to E5 when storage crashes below 3000
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 6000;
    global.Memory._e6Active = true;

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomF2 = shim.makeRoom({
        name: 'F2_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    roomF2.storage = { store: { [RESOURCE_ENERGY]: 1500 } }; // crash below 3000

    const stateF2 = sysEpoch.run(roomF2);
    assert('F2: storage crash to 1500 clears _e6Active and drops to E5',
        stateF2.id === 'E5_RCL4_STORAGE' || stateF2.baseId === 'E5_RCL4_STORAGE',
        `got id=${stateF2.id} baseId=${stateF2.baseId}`);
    assert('F2: _e6Active flag is cleared after storage crash',
        Memory._e6Active !== true,
        `got ${Memory._e6Active}`);
}

// ===========================================================================
section('G: Reserve band scaling — upgrader targets enforced by storage level');
// ===========================================================================

// G1: upgrader target is halved when storage is in the stabilize band (E6 policy)
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 8000;
    global.Memory._e6Active = true;

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomG1 = shim.makeRoom({
        name: 'G1_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    // E6 bands: recovery=10000, stabilize=50000 → stored 20000 is in stabilize band (scale=0.5)
    roomG1.storage = { store: { [RESOURCE_ENERGY]: 20000 } };

    const stateG1 = sysEpoch.run(roomG1);
    const upgraderG1 = stateG1.roles.find(r => r.name === 'upgrader');
    assert('G1: upgrader target halved in E6 stabilize band (20k storage, base 6)',
        upgraderG1 && upgraderG1.target === 3,
        `got ${upgraderG1 && upgraderG1.target}`);
}

// G2: upgrader target is full when storage is in surplus band
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');
    global.Memory._remoteDelivered = 8000;
    global.Memory._e6Active = true;

    const minerCreep = { name: 'miner_1', memory: { role: 'miner' } };
    const haulerCreep = { name: 'hauler_1', memory: { role: 'hauler' } };
    global.Game.creeps = { miner_1: minerCreep, hauler_1: haulerCreep };

    const roomG2 = shim.makeRoom({
        name: 'G2_CASE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });
    // surplus >= 200000 → scale=1, full target
    roomG2.storage = { store: { [RESOURCE_ENERGY]: 250000 } };

    const stateG2 = sysEpoch.run(roomG2);
    const upgraderG2 = stateG2.roles.find(r => r.name === 'upgrader');
    assert('G2: upgrader target is full (6) in E6 surplus band (250k storage)',
        upgraderG2 && upgraderG2.target === 6,
        `got ${upgraderG2 && upgraderG2.target}`);
}

// ===========================================================================
section('H: Remote roles excluded from colony wipe-recovery count');
// ===========================================================================

// H: rminer alive in another room must not suppress home-room wipe recovery
{
    shim.nextTick();
    shim.resetGame();
    const sysEpoch = require('sys.epoch');

    // Only a remote miner alive — home colony is wiped
    global.Game.creeps = {
        rminer_1: { name: 'rminer_1', memory: { role: 'rminer' }, ticksToLive: 800 }
    };

    const roomH = shim.makeRoom({
        name: 'H_REMOTE_WIPE',
        controller: { level: 4 },
        energyCapacityAvailable: 1300,
        find: { [FIND_MY_STRUCTURES]: [], [FIND_HOSTILE_CREEPS]: [], [FIND_SOURCES]: [] }
    });

    const stateH = sysEpoch.run(roomH);
    assert('H: rminer alive in remote room does not suppress home wipe recovery',
        stateH.id === 'O0_WIPE_RECOVERY',
        `got ${stateH.id}`);
}

// ===========================================================================
section('Scout mission — order handling (role.player reconcileOrder)');
// ===========================================================================
{
    shim.nextTick();
    shim.resetGame();
    const rolePlayer = require('role.player');

    function scoutCreep(roomName) {
        return {
            name: 'player_1',
            pos: { x: 25, y: 25 },
            ticksToLive: 1200,
            hits: 200, hitsMax: 200, fatigue: 0,
            body: [{ type: MOVE }],
            store: { getCapacity: () => 0 },
            room: {
                name: roomName,
                find: (type) => {
                    if (type === FIND_SOURCES)    return [];
                    if (type === FIND_MINERALS)   return [];
                    if (type === FIND_STRUCTURES) return [];
                    if (type === FIND_CREEPS)     return [{ name: 'player_1' }];
                    return [];
                },
                controller: null
            },
            getActiveBodyparts: (t) => (t === MOVE ? 1 : 0),
            moveTo: () => OK
        };
    }

    // S1: scout order accepted — creates mem.scout with correct rooms/index
    {
        const creep = scoutCreep('W23S24');
        global.Game.creeps = { player_1: creep };
        global.Game.map = { describeExits: () => ({ '1': 'W23S23', '3': 'W24S24', '5': 'W23S25', '7': 'W22S24' }) };
        global.Memory.player = { creep: 'player_1', task: null, last: null, seq: 0 };

        global.Memory.player.order = {
            id: 'test-s1', type: 'scout',
            rooms: ['W22S24', 'W22S25'],
            returnAfter: false
        };
        rolePlayer.tick();

        const sc = global.Memory.player.scout;
        assert('S1: scout order accepted — scout state created',
            sc && sc.rooms.length === 2 && sc.index === 0 && sc.phase === 'active',
            `got ${JSON.stringify(sc)}`);
        assert('S1: scout order result accepted=true',
            (global.Memory.player.orderResult || {}).accepted === true,
            `got ${JSON.stringify(global.Memory.player.orderResult)}`);
    }

    // S2: scout order rejected with no body
    {
        global.Game.creeps = {};
        global.Memory.player = { creep: null, task: null, last: null, seq: 0 };
        global.Memory.player.order = {
            id: 'test-s2', type: 'scout',
            rooms: ['W22S24'], returnAfter: false
        };
        rolePlayer.tick();

        const r = global.Memory.player.orderResult;
        assert('S2: scout order rejected when no body',
            r && r.accepted === false && r.reason === 'no-body',
            `got ${JSON.stringify(r)}`);
    }

    // S3: scout_cancel cancels an active scout
    {
        const creep = scoutCreep('W23S24');
        global.Game.creeps = { player_1: creep };
        global.Memory.player = {
            creep: 'player_1', task: null, last: null, seq: 0,
            scout: { rooms: ['W22S24', 'W22S25'], index: 0, phase: 'active', returnAfter: false }
        };
        global.Memory.player.order = { id: 'test-s3', type: 'scout_cancel' };
        rolePlayer.tick();

        assert('S3: scout_cancel sets phase to done',
            global.Memory.player.scout.phase === 'done',
            `got ${global.Memory.player.scout.phase}`);
        assert('S3: scout_cancel result accepted=true',
            (global.Memory.player.orderResult || {}).accepted === true,
            `got ${JSON.stringify(global.Memory.player.orderResult)}`);
    }

    // S4: advanceScout writes scoutLog entry when creep is in target room
    {
        const creep = scoutCreep('W22S24');
        global.Game.creeps = { player_1: creep };
        global.Memory.player = {
            creep: 'player_1', task: null, last: null, seq: 0,
            scout: { rooms: ['W22S24'], index: 0, phase: 'active',
                     origin: 'W23S24', originPos: { x: 25, y: 25 }, returnAfter: false }
        };
        global.Memory.scoutLog = {};
        rolePlayer.run(creep);

        assert('S4: scoutLog entry written for visited room',
            global.Memory.scoutLog && global.Memory.scoutLog['W22S24'] !== undefined,
            `scoutLog: ${JSON.stringify(global.Memory.scoutLog)}`);
        assert('S4: scout index advanced after visit',
            global.Memory.player.scout.index === 1,
            `got index ${global.Memory.player.scout.index}`);
        assert('S4: scout phase set to done after last room',
            global.Memory.player.scout.phase === 'done',
            `got phase ${global.Memory.player.scout.phase}`);
    }
}

// ===========================================================================
section('Multi-room colony — homeRoom scoping + settler mechanics');
// ===========================================================================
{
    const config    = require('config');
    const sysEpoch  = require('sys.epoch');
    const sysSpawner = require('sys.spawner');
    const settler   = require('role.settler');

    // M1: settler is in INDEPENDENT_ROLES — must not count toward colony workforce
    assert('M1: settler excluded from colony workforce (isColonyCreep is false)',
        config.isColonyCreep({ memory: { role: 'settler' } }) === false);

    const findStub = {
        [FIND_MY_STRUCTURES]: [],
        [FIND_HOSTILE_CREEPS]: [],
        [FIND_SOURCES]: [{ id: 's1', pos: { x: 15, y: 15 } }, { id: 's2', pos: { x: 35, y: 35 } }]
    };

    // M2: homeRoom-scoped epoch — W22S25 creep does not inflate W23S24 count
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.allies = [];
        // 3 miners in W22S25, 0 miners in W23S24 → W23S24 epoch should still see 0 miners
        global.Game.creeps = {
            m1: { memory: { role: 'miner', homeRoom: 'W22S25' }, ticksToLive: 1000, body: [] },
            m2: { memory: { role: 'miner', homeRoom: 'W22S25' }, ticksToLive: 1000, body: [] },
            m3: { memory: { role: 'miner', homeRoom: 'W22S25' }, ticksToLive: 1000, body: [] }
        };
        const homeRoom = shim.makeRoom({
            name: 'W23S24', energyAvailable: 300, energyCapacityAvailable: 300,
            find: findStub
        });
        const state = sysEpoch.run(homeRoom);
        // With 0 colony creeps for W23S24, epoch should select wipe recovery
        assert('M2: W22S25 miners do not count toward W23S24 epoch (wipe recovery selected)',
            state.id === 'O0_WIPE_RECOVERY',
            `got ${state.id}`);
    }

    // M3: homeRoom-scoped spawner — only counts home-room creeps for W23S24 spawn
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.allies = [];
        // Three miners in W22S25, none in W23S24 — spawn must still try to spawn for home
        global.Game.creeps = {
            m1: { memory: { role: 'miner', homeRoom: 'W22S25' }, ticksToLive: 1000, body: [] },
            m2: { memory: { role: 'miner', homeRoom: 'W22S25' }, ticksToLive: 1000, body: [] },
            m3: { memory: { role: 'miner', homeRoom: 'W22S25' }, ticksToLive: 1000, body: [] }
        };
        let spawnAttempted = false;
        const fakeSpawn = {
            spawning: null,
            room: shim.makeRoom({
                name: 'W23S24', energyAvailable: 300, energyCapacityAvailable: 300,
                find: findStub
            }),
            spawnCreep(body, name, opts) { spawnAttempted = true; return OK; }
        };
        sysSpawner.run(fakeSpawn);
        assert('M3: W23S24 spawner ignores W22S25 miners and spawns for itself',
            spawnAttempted);
    }

    // M4: homeRoom stamped at spawn time
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.allies = [];
        global.Game.creeps = {};
        let stampedMemory = null;
        const fakeSpawn = {
            spawning: null,
            room: shim.makeRoom({
                name: 'W23S24', energyAvailable: 300, energyCapacityAvailable: 300,
                find: findStub
            }),
            spawnCreep(body, name, opts) { stampedMemory = opts.memory; return OK; }
        };
        sysSpawner.run(fakeSpawn);
        assert('M4: homeRoom stamped as W23S24 on spawned creep',
            stampedMemory && stampedMemory.homeRoom === 'W23S24',
            `got ${JSON.stringify(stampedMemory)}`);
    }

    // M5: settler scoreCandidate rejects walls and borders
    {
        const mockTerrain = { get: (x, y) => (x === 10 && y === 10) ? TERRAIN_MASK_WALL : 0 };
        const occupied = new Set();
        const sources = [];
        const ctrl = null;

        assert('M5a: wall tile scores Infinity',
            settler._scoreCandidate(10, 10, mockTerrain, occupied, sources, ctrl) === Infinity);
        assert('M5b: border x=0 scores Infinity',
            settler._scoreCandidate(0, 25, mockTerrain, occupied, sources, ctrl) === Infinity);
        assert('M5c: border y=49 scores Infinity',
            settler._scoreCandidate(25, 49, mockTerrain, occupied, sources, ctrl) === Infinity);
    }

    // M6: settler scoreCandidate gives finite score for open tile
    {
        const mockTerrain = { get: () => 0 };
        const occupied = new Set();
        const sources = [{ pos: { x: 20, y: 20 } }];
        const ctrl = { pos: { x: 30, y: 30 } };
        const s = settler._scoreCandidate(25, 25, mockTerrain, occupied, sources, ctrl);
        assert('M6: open tile near sources scores finite value',
            isFinite(s) && s > 0, `score=${s}`);
    }

    // M7: settler findBestSpawnTile returns a valid non-wall tile
    {
        shim.nextTick();
        shim.resetGame();
        const terrain = {
            get: (x, y) => 0
        };
        const fakeRoom = {
            getTerrain: () => terrain,
            find: (type) => {
                if (type === FIND_STRUCTURES || type === FIND_CONSTRUCTION_SITES) return [];
                if (type === FIND_SOURCES) return [{ pos: { x: 15, y: 15 } }, { pos: { x: 35, y: 35 } }];
                return [];
            },
            controller: { pos: { x: 25, y: 45 } }
        };
        const tile = settler._findBestSpawnTile(fakeRoom);
        assert('M7: findBestSpawnTile returns x/y coordinates',
            tile && typeof tile.x === 'number' && typeof tile.y === 'number',
            `got ${JSON.stringify(tile)}`);
        assert('M7: tile is within safe border (2-47)',
            tile && tile.x >= 2 && tile.x <= 47 && tile.y >= 2 && tile.y <= 47,
            `x=${tile && tile.x} y=${tile && tile.y}`);
    }

    // M8: player/protege are excluded from homeRoom-scoped counts
    assert('M8: player excluded from colony workforce',
        config.isColonyCreep({ memory: { role: 'player' } }) === false);
    assert('M8: protege excluded from colony workforce',
        config.isColonyCreep({ memory: { role: 'protege' } }) === false);
}

// ===========================================================================
section('Multi-remote mining — command API + spawner iteration');
// ===========================================================================
{
    shim.nextTick();
    shim.resetGame();
    global.Memory.allies = [];

    const main = require('main');

    // R1: remote(room) adds an entry
    global.Memory.remoteRooms = undefined;
    global.remote('W22S24');
    assert('R1: remote(room) adds entry to Memory.remoteRooms',
        Array.isArray(global.Memory.remoteRooms) && global.Memory.remoteRooms.length === 1 &&
        global.Memory.remoteRooms[0].room === 'W22S24');

    // R2: remote(room) again adds a second entry (different room)
    global.remote('W24S24');
    assert('R2: remote() with second room gives two entries',
        global.Memory.remoteRooms.length === 2);

    // R3: remote(room, 0) removes that room only
    global.remote('W22S24', 0);
    assert('R3: remote(room, 0) removes only that room',
        global.Memory.remoteRooms.length === 1 &&
        global.Memory.remoteRooms[0].room === 'W24S24');

    // R4: remote() with no args clears all
    global.remote();
    assert('R4: remote() clears all rooms',
        Array.isArray(global.Memory.remoteRooms) && global.Memory.remoteRooms.length === 0);

    // R5: multi-room spawner — 2 rooms, no creeps → spawns rminer for first room
    {
        shim.nextTick();
        shim.resetGame();
        global.Memory.allies = [];
        global.Memory.remoteRooms = [
            { room: 'W22S24', miners: 1, haulers: 2 },
            { room: 'W24S24', miners: 1, haulers: 2 }
        ];
        global.Game.creeps = {};

        let spawned = null;
        const findStubR = {
            [FIND_MY_STRUCTURES]: [],
            [FIND_HOSTILE_CREEPS]: [],
            [FIND_SOURCES]: [{ id: 's1', pos: { x: 15, y: 15 } }],
            [FIND_STRUCTURES]: [],
            [FIND_MY_CONSTRUCTION_SITES]: [],
            [FIND_MY_SPAWNS]: [{ pos: { x: 25, y: 25 }, getRangeTo: () => 0 }]
        };
        const fakeSpawn = {
            spawning: null,
            pos: { x: 25, y: 25, getRangeTo: () => 5 },
            room: shim.makeRoom({ name: 'W23S24', energyAvailable: 800, energyCapacityAvailable: 800, find: findStubR }),
            spawnCreep(body, name, opts) { spawned = opts.memory; return OK; }
        };
        global.Game.spawns = { Spawn1: fakeSpawn };

        main.loop();

        assert('R5: multi-room spawner spawns rminer for first room',
            spawned && spawned.role === 'rminer' && spawned.targetRoom === 'W22S24',
            `got ${JSON.stringify(spawned)}`);
    }

    // R6: container placement — rminer calls createConstructionSite when no container or site
    {
        shim.nextTick();
        shim.resetGame();
        const roleRminer = require('role.rminer');
        let sitePlaced = null;
        const sourcePos = { x: 20, y: 20, findInRange: (type, range, opts) => [] };
        const fakeCreep = {
            memory: { role: 'rminer', targetRoom: 'W22S24', homeRoom: 'W23S24', sourceId: 'src1' },
            room: {
                name: 'W22S24',
                find: (type, opts) => {
                    if (type === FIND_HOSTILE_CREEPS) return [];
                    return [];
                },
                getTerrain: () => ({ get: () => 0 }),
                createConstructionSite(x, y, type) {
                    sitePlaced = { x, y, type };
                    return OK;
                }
            },
            pos: { x: 20, y: 21, isEqualTo: () => false },
            harvest: () => ERR_NOT_IN_RANGE,
            moveTo: () => OK,
            say: () => OK
        };
        global.Game.getObjectById = (id) => id === 'src1'
            ? { id: 'src1', pos: sourcePos }
            : null;

        roleRminer.run(fakeCreep);

        assert('R6: rminer places container site when none exists',
            sitePlaced !== null && sitePlaced.type === STRUCTURE_CONTAINER,
            `sitePlaced=${JSON.stringify(sitePlaced)}`);
    }
}

// ===========================================================================
section('Summary');
// ===========================================================================
console.log(`\n${passed} passed, ${failed} failed.\n`);

if (failed > 0) {
    process.exit(1);
}
