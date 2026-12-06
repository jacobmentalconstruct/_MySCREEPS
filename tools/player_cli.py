"""tools/player_cli.py — CLI and shared functions for the player operational
surface (tools/PLAYER_SURFACE_PROPOSAL.md).

Drives role.player's existing pGoto/pStop/pSurvey/pTraceStart/pTraceStop
primitive over Memory, from outside the Screeps console. No new game
capability: the order vocabulary here (goto, stop, survey, trace_start,
trace_stop) is exactly what role.player.js's reconcileOrder() already
answers.

Every function here is a single REST round-trip and is also what
tools/player_gui.py calls directly — one implementation, two front ends.

Usage:
    python tools/player_cli.py status
    python tools/player_cli.py goto 20 20
    python tools/player_cli.py goto 20 20 --ignore-creeps
    python tools/player_cli.py stop
    python tools/player_cli.py --target protege follow
    python tools/player_cli.py survey
    python tools/player_cli.py survey-data
    python tools/player_cli.py atlas
    python tools/player_cli.py trace-start --capacity 50
    python tools/player_cli.py trace
    python tools/player_cli.py trace-stop
    python tools/player_cli.py terrain W23S24
    python tools/player_cli.py spawn worker
    python tools/player_cli.py suicide
"""
from __future__ import annotations

import argparse
import sys
import time
import uuid
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parent))

from screeps_api import ScreepsClient, ScreepsAuthError, ScreepsRateLimitError
from token_source import load_token, TokenSourceError

ISSUED_BY = "cli"


class UnresolvedOrderError(Exception):
    """A previous order has not yet been reconciled by the engine."""


def make_client(shard: str = "shard1") -> ScreepsClient:
    try:
        token = load_token()
    except TokenSourceError as exc:
        raise SystemExit(f"ERROR: {exc}")
    return ScreepsClient(token, shard=shard)


def _new_order_id(issued_by: str) -> str:
    return f"{issued_by}-{uuid.uuid4().hex[:10]}"


def _check_order_slot(client: ScreepsClient, force: bool, target: str) -> dict[str, Any]:
    """Reads current state for `target` ("player" or "protege" — each has
    its own Memory key and order bridge) and refuses to overwrite an order
    the engine has not yet reconciled, unless force=True. This is the guard
    against ordinary command submission silently losing an in-flight order
    — the engine side is already idempotent per order id (see
    role.player.js's / role.protege.js's reconcileOrder), but a second
    write before the first is even seen would still erase it from Memory
    with no trace.
    """
    mem = client.get_user_memory(target) or {}
    order = mem.get("order")
    result = mem.get("orderResult")
    if order and (not result or result.get("id") != order.get("id")):
        if not force:
            raise UnresolvedOrderError(
                f"Order {order.get('id')} ({order.get('type')}) is still awaiting "
                f"the next tick. Pass force=True to overwrite it anyway."
            )
    return mem


def _issue_order(client: ScreepsClient, order: dict[str, Any], force: bool, target: str) -> dict[str, Any]:
    _check_order_slot(client, force, target)
    client.post_user_memory(f"{target}.order", order)
    return {"written": True, "order": order}


def goto(x: int, y: int, ignore_creeps: bool = False, force: bool = False,
         shard: str = "shard1", client: ScreepsClient | None = None,
         issued_by: str = ISSUED_BY, target: str = "player",
         room: str | None = None) -> dict[str, Any]:
    """room is the room x,y are local coordinates in. Omit it only when the
    body is already known to be in the target room -- left out, the engine
    defaults to the body's CURRENT room, which silently misinterprets (x,y)
    as local coordinates there instead of in whatever room was intended
    (e.g. a room loaded and clicked in the GUI).
    """
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "goto",
        "x": x,
        "y": y,
        "ignoreCreeps": bool(ignore_creeps),
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    if room:
        order["room"] = room
    return _issue_order(client, order, force, target)


def stop(force: bool = False, shard: str = "shard1",
          client: ScreepsClient | None = None, issued_by: str = ISSUED_BY,
          target: str = "player") -> dict[str, Any]:
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "stop",
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, target)


def follow(force: bool = False, shard: str = "shard1", client: ScreepsClient | None = None,
           issued_by: str = ISSUED_BY, target: str = "protege") -> dict[str, Any]:
    """Only meaningful for 'protege' (role.protege.js is the only role that
    answers a follow order) -- continuously tracks Memory.player's live
    creep position every tick, no further orders needed, until stop() or a
    new goto/follow replaces it.
    """
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "follow",
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, target)


def trace_start(capacity: int | None = None, force: bool = False, shard: str = "shard1",
                 client: ScreepsClient | None = None, issued_by: str = ISSUED_BY) -> dict[str, Any]:
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "trace_start",
        "capacity": capacity,
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, "player")


def trace_stop(force: bool = False, shard: str = "shard1",
                client: ScreepsClient | None = None, issued_by: str = ISSUED_BY) -> dict[str, Any]:
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "trace_stop",
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, "player")


def spawn(player_type: str, force: bool = False, shard: str = "shard1",
          client: ScreepsClient | None = None, issued_by: str = ISSUED_BY,
          target: str = "player") -> dict[str, Any]:
    """Spawns a new body from a named template (scout/worker/hauler/
    guard/medic — see BODY_TEMPLATES in lib.playerBody.js) under `target`'s
    role, and retires nothing: a body is fixed for its lifetime in Screeps,
    so this is always spawn-new, never an in-place upgrade of the current
    one.
    """
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "spawn",
        "playerType": player_type,
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, target)


def suicide(force: bool = False, shard: str = "shard1", client: ScreepsClient | None = None,
            issued_by: str = ISSUED_BY, target: str = "player") -> dict[str, Any]:
    """Retires the current body for `target`. The next body of its role to
    call run() claims the now-empty slot automatically.
    """
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "suicide",
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, target)


def survey(force: bool = False, shard: str = "shard1", client: ScreepsClient | None = None,
           issued_by: str = ISSUED_BY, target: str = "player") -> dict[str, Any]:
    """Issues a survey order — a write, same unresolved-order guard as any
    other order. The resulting snapshot is read back with survey_data(),
    not returned here, since the write only lands on the account's next
    tick (§3 of tools/PLAYER_SURFACE_PROPOSAL.md).
    """
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "survey",
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, target)


def scan(force: bool = False, shard: str = "shard1", client: ScreepsClient | None = None,
         issued_by: str = ISSUED_BY, target: str = "player") -> dict[str, Any]:
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "scan",
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, target)


def scout(rooms: list[str], return_after: bool = False, force: bool = False,
          shard: str = "shard1", client: ScreepsClient | None = None,
          issued_by: str = ISSUED_BY) -> dict[str, Any]:
    """Issues a scout mission: the player visits each room in order, surveys
    it on arrival, persists the snapshot to Memory.scoutLog[room], then moves
    to the next. returnAfter=True adds a final leg back to the origin position.
    """
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "scout",
        "rooms": rooms,
        "returnAfter": return_after,
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, "player")


def scout_cancel(force: bool = False, shard: str = "shard1",
                 client: ScreepsClient | None = None,
                 issued_by: str = ISSUED_BY) -> dict[str, Any]:
    client = client or make_client(shard)
    order = {
        "id": _new_order_id(issued_by),
        "type": "scout_cancel",
        "issuedBy": issued_by,
        "issuedAt": int(time.time() * 1000),
    }
    return _issue_order(client, order, force, "player")


def scout_log(shard: str = "shard1", client: ScreepsClient | None = None) -> dict[str, Any]:
    """Read-only: returns the entire Memory.scoutLog dict keyed by room name."""
    client = client or make_client(shard)
    return client.get_user_memory("scoutLog") or {}


def survey_data(shard: str = "shard1", client: ScreepsClient | None = None,
                 target: str = "player") -> dict[str, Any]:
    """Read-only: one GET of just the most recent survey snapshot."""
    client = client or make_client(shard)
    return client.get_user_memory(f"{target}.survey") or {}


def atlas_data(shard: str = "shard1", client: ScreepsClient | None = None) -> dict[str, Any]:
    """Read-only: one GET of the shared room atlas (Memory.roomAtlas),
    built by either body's presence (lib.playerBody.recordRoomSighting) --
    not target-scoped, since both player and protege write into the same
    shared map.
    """
    client = client or make_client(shard)
    return client.get_user_memory("roomAtlas") or {}


def status(shard: str = "shard1", client: ScreepsClient | None = None,
            target: str = "player") -> dict[str, Any]:
    """Read-only: one GET, no order involved. Returns Memory[target] (task,
    last, order, orderResult) plus lastObservedPos, derived from the most
    recent trace sample if any trace has ever run — so a caller (the GUI's
    canvas) can show the player's last known position even while idle and
    with no trace currently active, instead of only while one happens to be
    running. trace itself is not returned here (it can be large and callers
    may not need the full history every refresh) — use trace() for that.
    """
    client = client or make_client(shard)
    mem = client.get_user_memory(target) or {}
    trace_data = mem.pop("trace", None)
    if trace_data and trace_data.get("samples"):
        last_sample = trace_data["samples"][-1]
        pos = last_sample.get("pos") or {}
        mem["lastObservedPos"] = {
            "x": pos.get("x"),
            "y": pos.get("y"),
            "room": last_sample.get("room"),
            "tick": last_sample.get("tick"),
        }
    return mem


def trace(shard: str = "shard1", client: ScreepsClient | None = None) -> dict[str, Any]:
    """Read-only: one GET of just the trace sub-tree."""
    client = client or make_client(shard)
    return client.get_user_memory("player.trace") or {"active": False}


def terrain(room: str, shard: str = "shard1",
            client: ScreepsClient | None = None) -> str:
    """Read-only: the room's encoded terrain string (one char per tile,
    row-major 50x50 — '0' plain, '1' wall, '2' swamp, '3' wall+swamp),
    for the GUI canvas. Mirrors the parsing screeps_entities.py already
    uses for capture.
    """
    client = client or make_client(shard)
    data = client.get_room_terrain(room)
    terrain_resp = data.get("terrain", [])
    if isinstance(terrain_resp, list) and terrain_resp:
        return terrain_resp[0].get("terrain", "")
    if isinstance(terrain_resp, str):
        return terrain_resp
    return ""


TTL_WARNING = 150  # mirrors role.player.js's TTL_WARNING — found through real
                    # use: a body quietly aged out with nothing surfacing it.


def _print_status(mem: dict[str, Any]) -> None:
    if not mem:
        print("No state in Memory yet for this target.")
        return
    task = mem.get("task")
    last = mem.get("last")
    order = mem.get("order")
    result = mem.get("orderResult")
    ttl = (mem.get("survey") or {}).get("self", {}).get("ticksToLive")
    ttl_note = "  ** DYING SOON — spawn a replacement **" if ttl is not None and ttl < TTL_WARNING else ""
    print(f"Body: {mem.get('creep') or '(none)'}" + (f"  TTL: {ttl}{ttl_note}" if ttl is not None else ""))
    pos = mem.get("lastObservedPos")
    if pos:
        print(f"Last observed position: ({pos.get('x')},{pos.get('y')}) in "
              f"{pos.get('room')}, tick {pos.get('tick')}")
    if task:
        print(f"Task: {task.get('id')} {task.get('type')} -> "
              f"({task.get('x')},{task.get('y')})  state: {task.get('state')}")
    elif (mem.get("follow") or {}).get("active"):
        print("Task: following the player")
    else:
        print("Task: none active")
    if last:
        print(f"Last outcome: {last.get('type')} -> ({last.get('x')},{last.get('y')})  "
              f"{last.get('state')}/{last.get('reason')}  ended tick {last.get('endedAt')}")
    if order:
        if result and result.get("id") == order.get("id"):
            print(f"Order: {order.get('id')} {order.get('type')}  "
                  f"resolved: {result.get('message')}")
        else:
            print(f"Order: {order.get('id')} {order.get('type')}  awaiting next tick")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shard", default="shard1")
    parser.add_argument("--force", action="store_true",
                         help="Overwrite an unresolved order instead of refusing.")
    parser.add_argument("--target", default="player", choices=["player", "protege"],
                         help="Which body's order bridge to drive (default: player).")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status")
    sub.add_parser("trace")

    p_goto = sub.add_parser("goto")
    p_goto.add_argument("x", type=int)
    p_goto.add_argument("y", type=int)
    p_goto.add_argument("--ignore-creeps", action="store_true")
    p_goto.add_argument("--room", default=None,
                         help="Room x,y are local to, if different from the body's current room.")

    sub.add_parser("stop")
    sub.add_parser("follow")

    p_trace_start = sub.add_parser("trace-start")
    p_trace_start.add_argument("--capacity", type=int, default=None)

    sub.add_parser("trace-stop")

    p_terrain = sub.add_parser("terrain")
    p_terrain.add_argument("room")

    sub.add_parser("survey")
    sub.add_parser("survey-data")
    sub.add_parser("atlas")

    p_spawn = sub.add_parser("spawn")
    p_spawn.add_argument("player_type", choices=["scout", "worker", "hauler", "guard", "medic"])

    sub.add_parser("suicide")

    args = parser.parse_args()

    try:
        client = make_client(args.shard)
        if args.command == "status":
            _print_status(status(client=client, target=args.target))
        elif args.command == "trace":
            print(trace(client=client))
        elif args.command == "goto":
            r = goto(args.x, args.y, args.ignore_creeps, args.force, client=client, target=args.target, room=args.room)
            room_note = f" in {args.room}" if args.room else ""
            print(f"Order sent: {r['order']['id']} goto ({args.x},{args.y}){room_note}")
        elif args.command == "stop":
            r = stop(args.force, client=client, target=args.target)
            print(f"Order sent: {r['order']['id']} stop")
        elif args.command == "follow":
            r = follow(args.force, client=client, target=args.target)
            print(f"Order sent: {r['order']['id']} follow")
        elif args.command == "trace-start":
            r = trace_start(args.capacity, args.force, client=client)
            print(f"Order sent: {r['order']['id']} trace_start")
        elif args.command == "trace-stop":
            r = trace_stop(args.force, client=client)
            print(f"Order sent: {r['order']['id']} trace_stop")
        elif args.command == "terrain":
            print(terrain(args.room, client=client))
        elif args.command == "survey":
            r = survey(args.force, client=client, target=args.target)
            print(f"Order sent: {r['order']['id']} survey")
        elif args.command == "survey-data":
            print(survey_data(client=client, target=args.target))
        elif args.command == "atlas":
            data = atlas_data(client=client)
            if not data:
                print("No rooms recorded yet.")
            for room_name, entry in data.items():
                mineral = (entry.get("mineral") or {}).get("mineralType", "none")
                controller = entry.get("controller") or {}
                owner = "ours" if controller.get("my") else (
                    f"reserved:{controller['reservedBy']}" if controller.get("reservedBy") else "unowned/foreign")
                print(f"{room_name}: sources={len(entry.get('sources', []))} mineral={mineral} "
                      f"controller={owner} hostiles={entry.get('hostileCreepCount', 0)} "
                      f"foreignStructures={entry.get('foreignStructureCount', 0)} "
                      f"lastSeen={entry.get('lastSeen')} discoveredAt={entry.get('discoveredAt')}")
        elif args.command == "spawn":
            r = spawn(args.player_type, args.force, client=client, target=args.target)
            print(f"Order sent: {r['order']['id']} spawn {args.player_type}")
        elif args.command == "suicide":
            r = suicide(args.force, client=client, target=args.target)
            print(f"Order sent: {r['order']['id']} suicide")
    except (UnresolvedOrderError, ScreepsAuthError, ScreepsRateLimitError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
