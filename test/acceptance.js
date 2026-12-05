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
        room: { name: 'W23S24' }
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
            room: { name: 'W23S24' },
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
            room: { name: 'W23S24' },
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
section('Summary');
// ===========================================================================
console.log(`\n${passed} passed, ${failed} failed.\n`);

if (failed > 0) {
    process.exit(1);
}
