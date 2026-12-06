"""tools/room_discovery.py -- a deterministic diff between the shared room
atlas (Memory.roomAtlas, built by lib.playerBody.recordRoomSighting as
either body physically passes through a room) and what has already been
reported, so a genuinely new room sighting produces one readable log line
instead of the atlas just being a JSON blob nobody reads.

No generative summarization: every word in the summary comes straight
from the atlas entry's own fields.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def load_seen(path: str) -> set[str]:
    p = Path(path)
    if not p.exists():
        return set()
    try:
        return set(json.loads(p.read_text(encoding="utf-8")))
    except (OSError, json.JSONDecodeError):
        return set()


def save_seen(path: str, seen: set[str]) -> None:
    try:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text(json.dumps(sorted(seen)), encoding="utf-8")
    except OSError:
        pass


def describe_room(name: str, entry: dict[str, Any]) -> str:
    sources = len(entry.get("sources") or [])
    mineral_type = (entry.get("mineral") or {}).get("mineralType")
    controller = entry.get("controller")

    if controller is None:
        owner = "no controller"
    elif controller.get("my"):
        owner = "controller ours"
    elif controller.get("reservedBy"):
        owner = f"controller reserved by {controller['reservedBy']}"
    elif controller.get("level"):
        owner = "controller owned by another player"
    else:
        owner = "controller unowned"

    bits = [f"{sources} source(s)"]
    if mineral_type:
        bits.append(f"{mineral_type} mineral")
    bits.append(owner)

    hostiles = entry.get("hostileCreepCount") or 0
    if hostiles:
        bits.append(f"{hostiles} hostile creep(s) seen")

    foreign_structures = entry.get("foreignStructureCount") or 0
    if foreign_structures:
        bits.append(f"{foreign_structures} foreign structure(s)")

    return f"discovered {name}: " + ", ".join(bits)


def find_new_rooms(atlas: dict[str, Any], seen: set[str]) -> list[tuple[str, dict[str, Any]]]:
    return [(name, entry) for name, entry in atlas.items() if name not in seen]
