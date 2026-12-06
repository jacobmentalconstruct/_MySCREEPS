"""Entity mapping — Screeps API responses to neutral-snapshot-v1 records.

Pure functions: no network calls, no I/O, independently testable.

Mapping:
  Room "W23S24"
    -> Company  id="sector:W2S2"   name="Sector W2S2"
    -> Asset    id="room:W23S24"   parent="sector:W2S2"  type="Room"
                fields: owner, rcl, level, terrain_walls, terrain_swamps,
                        terrain_plains, has_mineral, mineral_type, status, shard

Privacy rule: if a room owner is in the allies list, the owner field is stored
as "(ally)". The actual ally username never appears in the snapshot.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any


# ── Sector derivation ─────────────────────────────────────────────────────────

_ROOM_RE = re.compile(r"^([WE])(\d+)([NS])(\d+)$", re.IGNORECASE)


def sector_coords(room_name: str) -> tuple[int, int, str, str]:
    """Return (sector_x, sector_y, ew, ns) for a room name.

    "W23S24" -> (2, 2, "W", "S")  — tens digit of each coordinate.
    """
    m = _ROOM_RE.match(room_name)
    if not m:
        raise ValueError(f"Invalid room name: {room_name!r}")
    ew, x, ns, y = m.group(1).upper(), int(m.group(2)), m.group(3).upper(), int(m.group(4))
    return x // 10, y // 10, ew, ns


def sector_id(room_name: str) -> str:
    """'W23S24' -> 'sector:W2S2'"""
    sx, sy, ew, ns = sector_coords(room_name)
    return f"sector:{ew}{sx}{ns}{sy}"


def sector_name(room_name: str) -> str:
    """'W23S24' -> 'Sector W2S2'"""
    sx, sy, ew, ns = sector_coords(room_name)
    return f"Sector {ew}{sx}{ns}{sy}"


# ── Adjacency ──────────────────────────────────────────────────────────────────

_DIRECTION_DELTA = {"north": 1, "south": -1, "east": 1, "west": -1}


def neighbor_room_name(room_name: str, direction: str) -> str:
    """The room immediately adjacent to room_name in one compass direction.

    Pure arithmetic, no I/O and no assumption that the neighbor is actually
    reachable (a sealed novice/respawn border still has a real room name on
    the other side) -- it only names which room is spatially next door.

    Room names encode a signed axis with no zero gap: east of W0 is E0, not
    "W-1" -- W0 and E0 are the two rooms immediately on either side of the
    meridian, at the same distance (0) from it. The same holds for N/S
    across the equator. Mapped to a continuous integer (W(n) -> -n-1, E(n)
    -> n, S(n) -> -n-1, N(n) -> n) a plain +/-1 step and an inverse mapping
    handles the sign flip without any special-cased boundary check.
    """
    if direction not in _DIRECTION_DELTA:
        raise ValueError(f"Unknown direction: {direction!r} (want north/south/east/west)")

    m = _ROOM_RE.match(room_name)
    if not m:
        raise ValueError(f"Invalid room name: {room_name!r}")
    ew, x, ns, y = m.group(1).upper(), int(m.group(2)), m.group(3).upper(), int(m.group(4))

    cx = x if ew == "E" else -x - 1
    cy = y if ns == "N" else -y - 1

    if direction in ("east", "west"):
        cx += _DIRECTION_DELTA[direction]
    else:
        cy += _DIRECTION_DELTA[direction]

    new_ew, new_x = ("E", cx) if cx >= 0 else ("W", -cx - 1)
    new_ns, new_y = ("N", cy) if cy >= 0 else ("S", -cy - 1)
    return f"{new_ew}{new_x}{new_ns}{new_y}"


def nearby_rooms(center: str) -> dict[str, str]:
    """The center room and its full 3x3 neighborhood, keyed by compass
    label ('c' for center, 'n'/'s'/'e'/'w' for the cardinal neighbors,
    'ne'/'nw'/'se'/'sw' for the diagonals). A diagonal is just two
    neighbor_room_name calls composed -- north-then-east and
    east-then-north always agree, since each axis is independent.
    """
    north = neighbor_room_name(center, "north")
    south = neighbor_room_name(center, "south")
    return {
        "c": center,
        "n": north,
        "s": south,
        "e": neighbor_room_name(center, "east"),
        "w": neighbor_room_name(center, "west"),
        "ne": neighbor_room_name(north, "east"),
        "nw": neighbor_room_name(north, "west"),
        "se": neighbor_room_name(south, "east"),
        "sw": neighbor_room_name(south, "west"),
    }


# ── Terrain analysis ──────────────────────────────────────────────────────────

def analyse_terrain(encoded: str) -> dict[str, int]:
    """Count wall/swamp/plain tiles in a 50x50 encoded terrain string.

    encoded: 2500-char string where '0'=plain, '1'=wall, '2'=swamp.
    Returns {"terrain_walls": n, "terrain_swamps": n, "terrain_plains": n}.
    """
    if not encoded or len(encoded) != 2500:
        return {"terrain_walls": 0, "terrain_swamps": 0, "terrain_plains": 0}
    walls = encoded.count("1")
    swamps = encoded.count("2")
    plains = 2500 - walls - swamps
    return {"terrain_walls": walls, "terrain_swamps": swamps, "terrain_plains": plains}


# ── Records construction ──────────────────────────────────────────────────────

def make_sector_record(room_name: str, shard: str) -> dict[str, Any]:
    """Build a neutral-snapshot-v1 Company record for the sector containing room_name."""
    sx, sy, ew, ns = sector_coords(room_name)
    sid = sector_id(room_name)
    return {
        "type": "Company",
        "id": sid,
        "name": sector_name(room_name),
        "fields": {
            "shard": shard,
            "sector_ew": ew,
            "sector_ns": ns,
            "sector_x": sx,
            "sector_y": sy,
        },
    }


def make_room_record(
    room_name: str,
    terrain_data: dict,
    stats_data: dict,
    allies: list[str],
    shard: str,
) -> dict[str, Any]:
    """Build a neutral-snapshot-v1 Asset record for one room.

    terrain_data: response from get_room_terrain(room)
    stats_data:   response from get_map_stats([room]) — keyed by room name
    allies:       list of ally usernames for privacy scrubbing
    """
    # Terrain
    encoded_str = ""
    terrain_resp = terrain_data.get("terrain", [])
    if isinstance(terrain_resp, list) and terrain_resp:
        encoded_str = terrain_resp[0].get("terrain", "")
    elif isinstance(terrain_resp, str):
        encoded_str = terrain_resp
    terrain_counts = analyse_terrain(encoded_str)

    # Map stats for this room
    room_stats = stats_data.get("stats", {}).get(room_name, {})

    # Owner — scrub ally names
    raw_owner = ""
    own = room_stats.get("own")
    if isinstance(own, dict):
        raw_owner = own.get("username", "")
    elif isinstance(own, str):
        raw_owner = own

    if raw_owner and raw_owner in allies:
        owner = "(ally)"
    elif raw_owner:
        owner = raw_owner
    else:
        owner = ""

    # RCL and level
    rcl_data = room_stats.get("rcl")
    rcl = rcl_data if isinstance(rcl_data, int) else 0

    level_data = room_stats.get("level")
    level = level_data if isinstance(level_data, int) else 0

    # Mineral detection (not in map-stats; placeholder for T2 enrichment)
    has_mineral = False
    mineral_type = ""

    fields: dict[str, Any] = {
        "shard": shard,
        "owner": owner,
        "rcl": rcl,
        "level": level,
        **terrain_counts,
        "has_mineral": has_mineral,
        "mineral_type": mineral_type,
        "status": "normal",
    }

    return {
        "type": "Room",
        "id": f"room:{room_name}",
        "name": room_name,
        "parent": sector_id(room_name),
        "fields": fields,
    }


def room_to_records(
    room_name: str,
    terrain_data: dict,
    stats_data: dict,
    allies: list[str],
    shard: str,
) -> list[dict]:
    """Return [sector_company_record, room_asset_record] for one room."""
    return [
        make_sector_record(room_name, shard),
        make_room_record(room_name, terrain_data, stats_data, allies, shard),
    ]


# ── Snapshot envelope ─────────────────────────────────────────────────────────

def build_snapshot(records: list[dict], shard: str, center_room: str = "") -> dict:
    """Wrap records in a neutral-snapshot-v1 envelope.

    Records may contain duplicate sector companies (one per room_to_records call).
    This function deduplicates by id before building the envelope.
    """
    seen: set[str] = set()
    deduped: list[dict] = []
    for rec in records:
        rid = rec.get("id", "")
        if rid in seen:
            continue
        seen.add(rid)
        deduped.append(rec)

    companies = [r for r in deduped if r.get("type") == "Company"]
    assets = [r for r in deduped if r.get("type") != "Company"]

    scope = f"shard={shard}"
    if center_room:
        scope += f" center={center_room}"

    return {
        "format": "neutral-snapshot-v1",
        "records": deduped,
        "meta": {
            "captured_at": datetime.now(timezone.utc).isoformat(),
            "shard": shard,
            "center_room": center_room,
            "scope": scope,
            "company_count": len(companies),
            "asset_count": len(assets),
        },
    }
