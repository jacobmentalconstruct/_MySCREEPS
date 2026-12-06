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
    python tools/player_agent.py --interval 2160 --survey-every 3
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
import protege_knowledge
import room_discovery
from screeps_api import ScreepsAuthError, ScreepsRateLimitError

OLLAMA_URL = "http://localhost:11434/api/chat"
DEFAULT_MODEL = "llama3-groq-tool-use:latest"
DEFAULT_LOG = str(Path(__file__).parent / "protege_log.jsonl")
DEFAULT_KNOWLEDGE = str(Path(__file__).parent / "protege_knowledge.json")
DEFAULT_DISCOVERY_SEEN = str(Path(__file__).parent / "room_atlas_seen.json")

# Hard daily ceiling, measured against the real account. Leave real margin
# below it -- other issuers (the GUI, the CLI, you) share the same budget.
POST_DAILY_CAP = 240
POST_SAFETY_MARGIN = 0.5  # never plan to use more than half the daily budget

# ScreepsClient retries a failed POST up to this many times (screeps_api.py's
# default `retries`) before giving up -- a 429 or transport error can turn
# one logical order into several real requests against the account's quota.
# The startup check below prices every cycle at this worst case, not at 1.
WORST_CASE_POSTS_PER_CYCLE = 3

# Bounded reconnection: stop the loop after this many consecutive cycle
# failures rather than retrying forever and silently burning the POST
# budget on a persistent outage.
MAX_CONSECUTIVE_FAILURES = 5

# Coordinates outside the room grid, or a malformed decision, are rejected
# before any POST is issued -- a model-generated action is untrusted input.
ROOM_MIN, ROOM_MAX = 0, 49
KNOWN_ACTIONS = {"goto", "stop", "wait", "follow"}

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
            "description": "Cancel current movement and hold position (also cancels following).",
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
    {
        "type": "function",
        "function": {
            "name": "follow",
            "description": "Continuously move toward your mentor's current position, tick after "
                            "tick, until you stop() or choose a different action. Use this when you "
                            "want to stay close to your mentor rather than explore on your own.",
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

What you've learned from your own past attempts:
{knowledge}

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
    """Found live: stating a failed outcome in prose ("outcome: failed/
    no-path") was not enough -- the model copied the mentor's exact failed
    coordinates anyway, imitating the action rather than the lesson. A
    failure is now phrased as an explicit instruction not to repeat it,
    and a success is phrased as something safe to follow, rather than
    leaving the model to weigh a neutral-sounding status word itself.
    """
    if not mentor_status:
        return "No recent activity observed."
    last = mentor_status.get("last")
    task = mentor_status.get("task")
    if task:
        return f"Currently: {task.get('type')} -> ({task.get('x')},{task.get('y')})"
    if last:
        where = f"({last.get('x')},{last.get('y')})"
        if last.get("state") == "failed":
            return (
                f"The mentor's last {last.get('type')} to {where} FAILED "
                f"({last.get('reason')}). Do not repeat that exact move -- pick something different."
            )
        return f"The mentor's last {last.get('type')} to {where} succeeded. That was a safe move."
    return "No recent activity observed."


def ask_ollama(model: str, system_prompt: str) -> dict[str, Any] | None:
    """One chat call with a firm instruction to call a tool, not talk. A
    soft "decide what to do" phrasing was measured to sometimes produce
    plain narration instead of a tool_calls entry -- the firm instruction
    in SYSTEM_PROMPT_TEMPLATE ("respond ONLY by calling") is load-bearing,
    not decoration. Connection/decode failures are swallowed to None (same
    as "no tool call") rather than crashing the cycle -- Ollama being down
    or slow for one cycle is not a reason to stop the whole loop.
    """
    try:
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
    except (httpx.HTTPError, ValueError) as exc:
        print(f"Ollama call failed: {exc}", file=sys.stderr)
        return None

    tool_calls = data.get("message", {}).get("tool_calls")
    if not tool_calls:
        return None
    call = tool_calls[0]["function"]
    return {"name": call["name"], "arguments": call.get("arguments", {})}


def validate_decision(name: Any, args: Any) -> tuple[bool, str]:
    """A model-generated decision is untrusted input: reject anything
    malformed here, before it can reach a POST, rather than trusting the
    model to only ever emit well-formed calls.
    """
    if name not in KNOWN_ACTIONS:
        return False, f"unknown action {name!r}"
    if not isinstance(args, dict):
        return False, f"arguments must be an object, got {type(args).__name__}"

    if name == "goto":
        for key in ("x", "y"):
            if key not in args:
                return False, f"goto missing required field '{key}'"
            try:
                value = int(args[key])
            except (TypeError, ValueError):
                return False, f"goto.{key} must be an integer, got {args[key]!r}"
            if not (ROOM_MIN <= value <= ROOM_MAX):
                return False, f"goto.{key}={value} out of room bounds [{ROOM_MIN},{ROOM_MAX}]"

    return True, ""


def _log(path: str, entry: dict[str, Any]) -> None:
    entry = dict(entry)
    entry["loggedAt"] = int(time.time())
    try:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")
    except OSError as exc:
        print(f"Warning: could not write to log {path}: {exc}", file=sys.stderr)


def run_cycle(client, target: str, model: str, cycle: int, survey_every: int,
              log_path: str, knowledge_path: str | None, discovery_seen_path: str) -> None:
    status = player_cli.status(client=client, target=target)

    # Deterministic knowledge update: folds the engine's own last-reported
    # goto outcome into the persistent record, every cycle, regardless of
    # which branch below runs -- mem.last doesn't change until the next
    # task finishes, and update_knowledge is idempotent on its task id, so
    # reading it repeatedly is harmless. knowledge_path=None disables the
    # experiment (a clean baseline run for comparison).
    knowledge_text = "Retained knowledge disabled for this run."
    if knowledge_path is not None:
        knowledge = protege_knowledge.load_knowledge(knowledge_path)
        protege_knowledge.update_knowledge(knowledge, status.get("last"))
        protege_knowledge.save_knowledge(knowledge_path, knowledge)
        knowledge_text = protege_knowledge.format_knowledge(knowledge)

    # Room-atlas discovery: a plain GET (free -- not subject to the POST
    # budget), diffed against what's already been reported, so a genuinely
    # new room sighting gets exactly one readable log line instead of the
    # atlas silently growing in the background.
    atlas = player_cli.atlas_data(client=client)
    seen_rooms = room_discovery.load_seen(discovery_seen_path)
    new_rooms = room_discovery.find_new_rooms(atlas, seen_rooms)
    for room_name, entry in new_rooms:
        summary = room_discovery.describe_room(room_name, entry)
        print(f"[{cycle}] {summary}")
        _log(log_path, {"cycle": cycle, "event": "discovery", "room": room_name, "summary": summary})
        seen_rooms.add(room_name)
    if new_rooms:
        room_discovery.save_seen(discovery_seen_path, seen_rooms)

    if not status.get("creep"):
        print(f"[{cycle}] No live body for '{target}' -- spawning a scout.")
        r = player_cli.spawn("scout", client=client, target=target)
        _log(log_path, {"cycle": cycle, "event": "auto-spawn", "order": r["order"]})
        return

    if cycle % survey_every == 0:
        player_cli.survey(client=client, target=target)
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
        knowledge=knowledge_text,
        mentor_context=_format_mentor_context(mentor_status),
    )

    # Logged on every cycle that actually built a prompt, so a before/after
    # comparison of --knowledge on vs. off can read context size straight
    # from the log rather than recomputing it after the fact.
    prompt_chars = len(system_prompt)

    decision = ask_ollama(model, system_prompt)
    if decision is None:
        print(f"[{cycle}] Model returned no tool call -- treating as wait.")
        _log(log_path, {"cycle": cycle, "event": "no-tool-call", "promptChars": prompt_chars})
        return

    name, args = decision["name"], decision["arguments"]
    print(f"[{cycle}] Decision: {name}({args})")

    ok, reason = validate_decision(name, args)
    if not ok:
        print(f"[{cycle}] Rejected malformed decision: {reason}")
        _log(log_path, {"cycle": cycle, "event": "rejected-decision", "action": name, "args": args,
                         "reason": reason, "promptChars": prompt_chars})
        return

    if name == "goto":
        r = player_cli.goto(int(args["x"]), int(args["y"]), client=client, target=target)
    elif name == "stop":
        r = player_cli.stop(client=client, target=target)
    elif name == "follow":
        r = player_cli.follow(client=client, target=target)
    else:
        _log(log_path, {"cycle": cycle, "event": "decision", "action": name, "args": args, "promptChars": prompt_chars})
        print(f"[{cycle}] Waiting.")
        return

    _log(log_path, {"cycle": cycle, "event": "decision", "action": name, "args": args,
                     "order": r["order"], "promptChars": prompt_chars})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", default="protege", choices=["player", "protege"])
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--shard", default="shard1")
    parser.add_argument("--cycles", type=int, default=0, help="0 = run forever")
    parser.add_argument("--interval", type=float, default=2160,
                         help="Seconds between cycles (default 2160 = 36 min; "
                              "priced against the worst case of every cycle "
                              "exhausting its POST retries, not just 1 POST).")
    parser.add_argument("--survey-every", type=int, default=3,
                         help="Re-survey every N cycles instead of every cycle (default 3).")
    parser.add_argument("--log", default=DEFAULT_LOG)
    parser.add_argument("--knowledge", default=DEFAULT_KNOWLEDGE,
                         help="Path to the persistent goto-outcome knowledge record.")
    parser.add_argument("--no-knowledge", action="store_true",
                         help="Disable the knowledge experiment entirely -- a clean baseline run "
                              "for comparison against a run with --knowledge enabled.")
    parser.add_argument("--discovery-seen", default=DEFAULT_DISCOVERY_SEEN,
                         help="Path to the set of room names already reported as discovered.")
    args = parser.parse_args()
    knowledge_path = None if args.no_knowledge else args.knowledge

    # Priced at the worst case -- every cycle's order exhausting its POST
    # retries (ScreepsClient's default retries=3) -- not at the optimistic
    # case of exactly one POST per cycle. A persistent 429/transport issue
    # could otherwise burn through the daily quota far faster than a naive
    # per-cycle estimate would suggest.
    budget = POST_DAILY_CAP * POST_SAFETY_MARGIN
    if args.cycles > 0:
        # A bounded run's total worst-case POSTs is capped by --cycles
        # itself, regardless of --interval -- projecting it to a full day
        # (as the open-ended case below does) would wrongly refuse a short,
        # safe test run just because its interval happens to be small.
        total_posts = args.cycles * WORST_CASE_POSTS_PER_CYCLE
        if total_posts > budget:
            print(
                f"ERROR: --cycles {args.cycles} could issue up to ~{total_posts:.0f} POSTs "
                f"in the worst case ({WORST_CASE_POSTS_PER_CYCLE} retries/cycle), "
                f"over half the account's {POST_DAILY_CAP}/day cap. Use fewer --cycles.",
                file=sys.stderr,
            )
            return 1
    else:
        posts_per_day = (86400 / args.interval) * WORST_CASE_POSTS_PER_CYCLE
        if posts_per_day > budget:
            max_interval = 86400 * WORST_CASE_POSTS_PER_CYCLE / budget
            print(
                f"ERROR: --interval {args.interval}s could sustain up to ~{posts_per_day:.0f} POSTs/day "
                f"in the worst case ({WORST_CASE_POSTS_PER_CYCLE} retries/cycle), "
                f"over half the account's {POST_DAILY_CAP}/day cap (other issuers share this budget). "
                f"Use --interval {max_interval:.0f} or higher.",
                file=sys.stderr,
            )
            return 1

    client = player_cli.make_client(args.shard)
    cycle = 0
    consecutive_failures = 0
    try:
        while args.cycles == 0 or cycle < args.cycles:
            try:
                run_cycle(client, args.target, args.model, cycle, args.survey_every, args.log,
                          knowledge_path, args.discovery_seen)
                consecutive_failures = 0
            except (ScreepsAuthError, ScreepsRateLimitError) as exc:
                print(f"[{cycle}] ERROR: {exc}", file=sys.stderr)
                consecutive_failures += 1
            except player_cli.UnresolvedOrderError as exc:
                print(f"[{cycle}] {exc}")
                consecutive_failures = 0  # not a failure, just a skipped cycle

            if consecutive_failures >= MAX_CONSECUTIVE_FAILURES:
                print(
                    f"Stopping after {consecutive_failures} consecutive failures -- "
                    f"a persistent issue, not a transient one.",
                    file=sys.stderr,
                )
                return 1

            cycle += 1
            if args.cycles == 0 or cycle < args.cycles:
                time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nStopped.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
