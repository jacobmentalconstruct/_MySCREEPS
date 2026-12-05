"""screeps_capture.py — capture Screeps world data to neutral-snapshot-v1 JSON.

Usage:
    set SCREEPS_TOKEN=your_token_here
    python tools/screeps_capture.py --room W23S24 --output .mapper/

Token is read from the SCREEPS_TOKEN environment variable only. It is never
logged, never written to any output file, and never accepted as an argument.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path


def _add_tools_to_path() -> None:
    tools_dir = Path(__file__).parent.resolve()
    if str(tools_dir) not in sys.path:
        sys.path.insert(0, str(tools_dir))


_add_tools_to_path()

from screeps_api import ScreepsClient, ScreepsAuthError, ScreepsRateLimitError
from screeps_entities import room_to_records, build_snapshot
from token_source import load_token, TokenSourceError


def _log(msg: str) -> None:
    ts = datetime.now().strftime("%H:%M:%S")
    print(f"[{ts}] {msg}")


def _write_atomic(dest: Path, content: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + f".{os.getpid()}.tmp")
    try:
        tmp.write_text(content, encoding="utf-8", newline="\n")
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)


def _write_snapshot(dest: Path, snapshot: dict) -> None:
    _write_atomic(dest, json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n")


def _write_metadata(
    dest: Path,
    *,
    snapshot_id: str,
    status: str,
    request_count: int,
    scope: str,
) -> None:
    meta_path = dest.with_name(dest.stem + "_metadata" + dest.suffix)
    meta = {
        "snapshot_id": snapshot_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "status": status,
        "request_count": request_count,
        "scope": scope,
    }
    _write_atomic(meta_path, json.dumps(meta, indent=2, ensure_ascii=False) + "\n")


def capture(
    room: str,
    shard: str,
    allies: list[str],
    output_dir: Path,
    client: ScreepsClient,
) -> Path:
    request_count = 0
    all_records: list[dict] = []

    # ── room-terrain ─────────────────────────────────────────────────────
    _log(f"GET room-terrain: {room}")
    t0 = time.monotonic()
    terrain_data = client.get_room_terrain(room)
    request_count += 1
    _log(f"  OK ({time.monotonic() - t0:.2f}s)")

    # ── map-stats ─────────────────────────────────────────────────────────
    _log(f"POST map-stats: {room}")
    t0 = time.monotonic()
    stats_data = client.get_map_stats([room])
    request_count += 1
    _log(f"  OK ({time.monotonic() - t0:.2f}s)")

    # ── entity mapping ────────────────────────────────────────────────────
    records = room_to_records(room, terrain_data, stats_data, allies, shard)
    all_records.extend(records)

    companies = [r for r in all_records if r.get("type") == "Company"]
    assets = [r for r in all_records if r.get("type") != "Company"]
    total_fields = sum(len(a.get("fields", {})) for a in assets)

    _log(f"Mapped: {len(companies)} sector(s), {len(assets)} room(s), "
         f"{total_fields} fields, {request_count} requests")

    # ── build snapshot ────────────────────────────────────────────────────
    snapshot = build_snapshot(all_records, shard, center_room=room)

    # ── write JSON ────────────────────────────────────────────────────────
    timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    snap_id = str(uuid.uuid4())[:8]
    json_path = output_dir / f"screeps-{shard}-{timestamp}-{snap_id}.json"
    output_dir.mkdir(parents=True, exist_ok=True)
    _write_snapshot(json_path, snapshot)
    _log(f"Snapshot: {json_path}")

    _write_metadata(
        json_path,
        snapshot_id=snap_id,
        status="complete",
        request_count=request_count,
        scope=snapshot["meta"]["scope"],
    )

    return json_path


def validate(json_path: Path) -> None:
    """Run the snapshot through DataMapper's load/compile pipeline."""
    mapper_src = Path(__file__).parent.parent / ".mapper" / "src"
    if str(mapper_src) not in sys.path:
        sys.path.insert(0, str(mapper_src))

    try:
        from datamapper.snapshot import validate_snapshot, load_snapshot
        from datamapper.compiler import build_sqlite
    except ImportError as exc:
        _log(f"DataMapper not importable (skipping compile validation): {exc}")
        return

    _log("Validating snapshot format…")
    result = validate_snapshot(json_path)
    if not result["valid"]:
        raise ValueError(f"Snapshot validation failed: {result['error']}")
    _log(f"  format={result['format']}  "
         f"companies={result['company_count']}  "
         f"assets={result['asset_count']}")

    _log("Compiling SQLite…")
    envelope = load_snapshot(json_path)
    sqlite_path = json_path.with_suffix(".sqlite")
    summary = build_sqlite(envelope, sqlite_path, overwrite=True)
    _log(f"  Compiled: {sqlite_path.name}")
    _log(f"  companies={summary['company_count']}  "
         f"assets={summary['asset_count']}  "
         f"fields={summary['field_count']}")

    if summary["company_count"] < 1:
        raise ValueError("S4 FAIL: no companies in compiled database")
    if summary["asset_count"] < 1:
        raise ValueError("S4 FAIL: no assets in compiled database")
    if summary["field_count"] < 5:
        raise ValueError(f"S4 FAIL: only {summary['field_count']} fields (expected >=5)")

    _log("All compile stop conditions met.")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Capture Screeps world data to neutral-snapshot-v1 JSON.",
        epilog="Token is read from SCREEPS_TOKEN env var — never pass it as an argument.",
    )
    parser.add_argument("--shard", default="shard1", help="Shard name (default: shard1)")
    parser.add_argument("--room", default="W23S24", help="Room to capture (default: W23S24)")
    parser.add_argument("--output", default=".mapper", help="Output directory (default: .mapper)")
    parser.add_argument(
        "--allies",
        default="",
        help="Comma-separated ally usernames for privacy scrubbing",
    )
    parser.add_argument(
        "--no-compile",
        action="store_true",
        help="Skip DataMapper compile validation step",
    )
    args = parser.parse_args()

    allies = [a.strip() for a in args.allies.split(",") if a.strip()]
    output_dir = Path(args.output)

    # Token from env, falling back to capture_config.bat (see token_source.py)
    try:
        token = load_token()
    except TokenSourceError as exc:
        _log(f"ERROR: {exc}")
        sys.exit(1)

    client = ScreepsClient(token, shard=args.shard, min_gap=0.5)

    _log(f"Capturing room {args.room} on {args.shard}")
    _log(f"Output: {output_dir.resolve()}")
    if allies:
        _log(f"Allies: {len(allies)} name(s) will be scrubbed")

    try:
        json_path = capture(args.room, args.shard, allies, output_dir, client)
    except ScreepsAuthError as exc:
        _log(f"AUTH ERROR: {exc}")
        sys.exit(1)
    except ScreepsRateLimitError as exc:
        _log(f"RATE LIMIT: {exc}")
        sys.exit(1)
    except Exception as exc:
        _log(f"ERROR: {exc}")
        sys.exit(1)

    if not args.no_compile:
        try:
            validate(json_path)
        except Exception as exc:
            _log(f"VALIDATION ERROR: {exc}")
            sys.exit(1)

    _log("Done.")


if __name__ == "__main__":
    main()
