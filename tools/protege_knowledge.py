"""tools/protege_knowledge.py -- a small, deterministic, persistent memory of
the protege's own goto outcomes, derived from role.protege.js's engine-
reported task results (Memory.protege.last), not generated or summarized by
a model.

Experiment (per the user's spec): find out whether giving the protege
retained, evidence-grounded knowledge of its own past attempts materially
changes its behavior -- specifically, whether it stops repeating a
destination the engine has already told it is unreachable. This module is
deliberately small: one dict, one update function, one formatter. No
embeddings, no RAG, no generalized memory framework.

Terrain vs. temporary-obstruction distinction (required by the spec): a
single ERR_NO_PATH is already a strong, engine-level finding -- the
pathfinder itself searched and found zero route, not "took one step and
gave up." That is relayed as-is, not re-interpreted. A stall ("blocked") or
a "deadline" timeout is weaker evidence -- it can mean a wall, but it can
just as easily mean another creep was briefly standing in the way, or
pathing was slow this one time. Those are only surfaced as a caution after
repeating at least twice, and are phrased as uncertain, never as "avoid."
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

# Reasons that describe why a task ENDED, not whether its destination is
# reachable -- they carry no spatial evidence either way and are excluded
# from the per-destination tally.
NON_SPATIAL_REASONS = {"cancelled", "superseded", "body-lost", "capability"}

# A stall/timeout is ambiguous on its own; require it to repeat before it's
# worth mentioning at all, so one transient traffic jam doesn't get flagged.
UNCERTAIN_REPEAT_THRESHOLD = 2


def load_knowledge(path: str) -> dict[str, Any]:
    p = Path(path)
    if not p.exists():
        return {"lastProcessedId": None, "destinations": {}}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"lastProcessedId": None, "destinations": {}}


def save_knowledge(path: str, knowledge: dict[str, Any]) -> None:
    try:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text(json.dumps(knowledge, indent=2), encoding="utf-8")
    except OSError:
        pass


def update_knowledge(knowledge: dict[str, Any], last: dict[str, Any] | None) -> dict[str, Any]:
    """Folds one engine-reported task outcome into the knowledge record.
    Idempotent: `last`'s task id is compared against lastProcessedId, so
    reading the same still-current outcome on several consecutive cycles
    (normal -- mem.last doesn't change until the next task finishes) never
    double-counts it.
    """
    if not last or last.get("type") != "goto":
        return knowledge

    task_id = last.get("id")
    if task_id and task_id == knowledge.get("lastProcessedId"):
        return knowledge

    reason = last.get("reason")
    if reason not in NON_SPATIAL_REASONS:
        key = f"{last.get('x')},{last.get('y')}"
        destinations = knowledge.setdefault("destinations", {})
        dest = destinations.setdefault(key, {
            "x": last.get("x"), "y": last.get("y"),
            "attempts": 0, "arrivals": 0,
            "no_path": 0, "blocked": 0, "deadline": 0, "other": 0,
        })
        dest["attempts"] += 1
        if last.get("state") == "complete" and reason == "arrived":
            dest["arrivals"] += 1
        elif reason == "no-path":
            dest["no_path"] += 1
        elif reason == "blocked":
            dest["blocked"] += 1
        elif reason == "deadline":
            dest["deadline"] += 1
        else:
            dest["other"] += 1
        dest["lastReason"] = reason
        dest["lastSeenTick"] = last.get("endedAt")

    if task_id:
        knowledge["lastProcessedId"] = task_id
    return knowledge


def format_knowledge(knowledge: dict[str, Any], max_items: int = 5) -> str:
    destinations = knowledge.get("destinations", {})
    if not destinations:
        return "No retained knowledge yet -- this is a new experience log."

    impassable = []
    uncertain = []
    reachable = []
    for key, d in destinations.items():
        if d.get("no_path", 0) >= 1:
            impassable.append((key, d))
        elif d.get("blocked", 0) >= UNCERTAIN_REPEAT_THRESHOLD or d.get("deadline", 0) >= UNCERTAIN_REPEAT_THRESHOLD:
            uncertain.append((key, d))
        elif d.get("arrivals", 0) >= 1:
            reachable.append((key, d))

    lines = []
    if impassable:
        impassable.sort(key=lambda kv: -kv[1]["attempts"])
        coords = ", ".join(f"({k})" for k, _ in impassable[:max_items])
        lines.append(
            f"- The pathfinder found NO route to: {coords}. Treat these as impassable -- do not pick them again."
        )
    if uncertain:
        uncertain.sort(key=lambda kv: -kv[1]["attempts"])
        coords = ", ".join(f"({k})" for k, _ in uncertain[:max_items])
        lines.append(
            f"- Repeatedly slow or stuck reaching: {coords}. This may be temporary (another creep in the way, "
            f"slow pathing) rather than impassable -- treat with caution, not as a hard rule."
        )
    if reachable:
        reachable.sort(key=lambda kv: -kv[1]["arrivals"])
        coords = ", ".join(f"({k})" for k, _ in reachable[:max_items])
        lines.append(f"- Confirmed reachable before: {coords}.")

    return "\n".join(lines) if lines else "No retained knowledge yet -- this is a new experience log."
