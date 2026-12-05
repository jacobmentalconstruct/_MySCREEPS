"""tools/player_agent.py -- an Ollama-driven loop that plays the "protege"
body: a second, independently controlled creep (role.protege.js), separate
from whichever body a human or Claude is driving as "player".

The loop is intentionally simple and mirrors how a person would actually
play, not a tick-by-tick controller: perceive (survey), ask a local model
for one action from a small fixed vocabulary, issue it, wait, repeat. A
goto order, once issued, keeps resolving every tick in the engine with no
further REST calls -- the agent only needs to act again once something
changes (arrived, blocked, or it's time to look around again).

Hard constraint, measured empirically against the live account (see
tools/PLAYER_SURFACE_PROPOSAL.md): POST /api/user/memory is capped at
240/day. Every order this script issues -- survey or action -- is one POST.
--interval and --survey-every together determine the sustained POST rate;
main() refuses to start if that rate would exceed the budget, rather than
silently hammering the account into a rate-limit wall.

Usage:
    python tools/player_agent.py                       # scout, llama3-groq-tool-use, forever
    python tools/player_agent.py --model qwen2.5:7b --cycles 20
    python tools/player_agent.py --interval 300 --survey-every 3
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parent))

import httpx

import player_cli
from screeps_api import ScreepsAuthError, ScreepsRateLimitError

OLLAMA_URL = "http://localhost:11434/api/chat"
DEFAULT_MODEL = "llama3-groq-tool-use:latest"
DEFAULT_LOG = str(Path(__file__).parent / "protege_log.jsonl")

# Hard daily ceiling, measured against the real account. Leave real margin
# below it -- other issuers (the GUI, the CLI, you) share the same budget.
POST_DAILY_CAP = 240
POST_SAFETY_MARGIN = 0.5  # never plan to use more than half the daily budget

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "goto",
            "description": "Move to a position in the current room.",
            "parameters": {
                "type": "object",
                "properties": {
                    "x": {"type": "integer", "description": "0-49"},
                    "y": {"type": "integer", "description": "0-49"},
                },
                "required": ["x", "y"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "stop",
            "description": "Cancel current movement and hold position.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "wait",
            "description": "Do nothing this cycle -- keep observing.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
]

SYSTEM_PROMPT_TEMPLATE = """You are a drone body named {creep_name} in a Screeps colony room {room}, \
playing alongside other drones controlled by your mentors (a human and a Claude AI). \
You must respond ONLY by calling exactly one of the provided functions -- never with plain text.

Your goal: live, grow, explore, have fun, and participate in the colony in a positive, \
curious, non-disruptive way. You cannot harvest, build, fight or carry anything -- \
you are a scout. Movement and looking around are all you can do right now.

What you currently perceive:
{perception}

What your mentor (the "player" body) has been doing lately:
{mentor_context}

Decide ONE next action."""


def _format_perception(survey: dict[str, Any]) -> str:
    if not survey:
        return "No survey data yet."
    self_ = survey.get("self", {})
    lines = [
        f"- position ({survey.get('pos', {}).get('x')},{survey.get('pos', {}).get('y')}) in {survey.get('room')}",
        f"- body: {self_.get('parts')}  hp: {self_.get('hits')}/{self_.get('hitsMax')}",
        f"- sources: {len(survey.get('sources', []))}  minerals: {len(survey.get('minerals', []))}",
        f"- structures: {len(survey.get('structures', []))}  other creeps: {len(survey.get('creeps', []))}",
    ]
    hostiles = [c for c in survey.get("creeps", []) if c.get("relation") == "hostile"]
    if hostiles:
        lines.append(f"- WARNING: {len(hostiles)} hostile creep(s) visible")
    controller = survey.get("controller")
    if controller:
        lines.append(f"- controller: relation={controller.get('relation')} level={controller.get('level')}")
    lines.append(f"- exits: {list(survey.get('exits', {}).values())}")
    return "\n".join(lines)


def _format_mentor_context(mentor_status: dict[str, Any]) -> str:
    if not mentor_status:
        return "No recent activity observed."
    last = mentor_status.get("last")
    task = mentor_status.get("task")
    if task:
        return f"Currently: {task.get('type')} -> ({task.get('x')},{task.get('y')})"
    if last:
        return f"Last did: {last.get('type')} -> ({last.get('x')},{last.get('y')})  outcome: {last.get('state')}/{last.get('reason')}"
    return "No recent activity observed."


def ask_ollama(model: str, system_prompt: str) -> dict[str, Any] | None:
    """One chat call with a firm instruction to call a tool, not talk. A
    soft "decide what to do" phrasing was measured to sometimes produce
    plain narration instead of a tool_calls entry -- the firm instruction
    in SYSTEM_PROMPT_TEMPLATE ("respond ONLY by calling") is load-bearing,
    not decoration.
    """
    resp = httpx.post(
        OLLAMA_URL,
        json={
            "model": model,
            "stream": False,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": "Call one function now."},
            ],
            "tools": TOOLS,
        },
        timeout=120,
    )
    resp.raise_for_status()
    data = resp.json()
    tool_calls = data.get("message", {}).get("tool_calls")
    if not tool_calls:
        return None
    call = tool_calls[0]["function"]
    return {"name": call["name"], "arguments": call.get("arguments", {})}


def _log(path: str, entry: dict[str, Any]) -> None:
    entry = dict(entry)
    entry["loggedAt"] = int(time.time())
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")


def run_cycle(client, target: str, model: str, cycle: int, survey_every: int,
              log_path: str) -> None:
    status = player_cli.status(client=client, target=target)

    if not status.get("creep"):
        print(f"[{cycle}] No live body for '{target}' -- spawning a scout.")
        r = player_cli.spawn("scout", client=client, target=target, force=True)
        _log(log_path, {"cycle": cycle, "event": "auto-spawn", "order": r["order"]})
        return

    if cycle % survey_every == 0:
        player_cli.survey(client=client, target=target, force=True)
        _log(log_path, {"cycle": cycle, "event": "survey-issued"})
        print(f"[{cycle}] Survey issued -- will act on it next cycle once it lands.")
        return

    survey_data = player_cli.survey_data(client=client, target=target)
    mentor_status = player_cli.status(client=client, target="player")

    if not survey_data:
        print(f"[{cycle}] No survey data yet -- waiting.")
        return

    system_prompt = SYSTEM_PROMPT_TEMPLATE.format(
        creep_name=status.get("creep"),
        room=survey_data.get("room", "?"),
        perception=_format_perception(survey_data),
        mentor_context=_format_mentor_context(mentor_status),
    )

    decision = ask_ollama(model, system_prompt)
    if decision is None:
        print(f"[{cycle}] Model returned no tool call -- treating as wait.")
        _log(log_path, {"cycle": cycle, "event": "no-tool-call"})
        return

    name, args = decision["name"], decision["arguments"]
    print(f"[{cycle}] Decision: {name}({args})")

    if name == "goto":
        r = player_cli.goto(int(args["x"]), int(args["y"]), client=client, target=target, force=True)
    elif name == "stop":
        r = player_cli.stop(client=client, target=target, force=True)
    else:
        _log(log_path, {"cycle": cycle, "event": "decision", "action": name, "args": args})
        print(f"[{cycle}] Waiting.")
        return

    _log(log_path, {"cycle": cycle, "event": "decision", "action": name, "args": args, "order": r["order"]})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", default="protege", choices=["player", "protege"])
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--shard", default="shard1")
    parser.add_argument("--cycles", type=int, default=0, help="0 = run forever")
    parser.add_argument("--interval", type=float, default=600,
                         help="Seconds between cycles (default 600 = 10 min).")
    parser.add_argument("--survey-every", type=int, default=3,
                         help="Re-survey every N cycles instead of every cycle (default 3).")
    parser.add_argument("--log", default=DEFAULT_LOG)
    args = parser.parse_args()

    # Every cycle issues at most one POST (either a survey or an action).
    posts_per_day = (86400 / args.interval)
    if posts_per_day > POST_DAILY_CAP * POST_SAFETY_MARGIN:
        max_interval = 86400 / (POST_DAILY_CAP * POST_SAFETY_MARGIN)
        print(
            f"ERROR: --interval {args.interval}s would sustain ~{posts_per_day:.0f} POSTs/day, "
            f"over half the account's {POST_DAILY_CAP}/day cap (other issuers share this budget). "
            f"Use --interval {max_interval:.0f} or higher.",
            file=sys.stderr,
        )
        return 1

    client = player_cli.make_client(args.shard)
    cycle = 0
    try:
        while args.cycles == 0 or cycle < args.cycles:
            try:
                run_cycle(client, args.target, args.model, cycle, args.survey_every, args.log)
            except (ScreepsAuthError, ScreepsRateLimitError) as exc:
                print(f"[{cycle}] ERROR: {exc}", file=sys.stderr)
            except player_cli.UnresolvedOrderError as exc:
                print(f"[{cycle}] {exc}")
            cycle += 1
            if args.cycles == 0 or cycle < args.cycles:
                time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nStopped.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
