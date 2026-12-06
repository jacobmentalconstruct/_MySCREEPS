"""tools/test_room_discovery.py -- deterministic coverage for
room_discovery.py's diff/describe logic, plus a load/save round-trip.
No Screeps API calls, no network at all.

Run: python tools/test_room_discovery.py
"""
from __future__ import annotations

import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import room_discovery as rd

passed = 0
failed = 0


def check(name: str, condition: bool, detail: str = "") -> None:
    global passed, failed
    if condition:
        passed += 1
        print(f"PASS  {name}")
    else:
        failed += 1
        print(f"FAIL  {name}  {detail}")


# -- find_new_rooms ----------------------------------------------------------

atlas = {"W1N1": {}, "W2N1": {}, "W3N1": {}}
new = rd.find_new_rooms(atlas, {"W1N1"})
check("find_new_rooms: only rooms not already in 'seen' are returned",
      sorted(n for n, _ in new) == ["W2N1", "W3N1"])

check("find_new_rooms: an empty atlas yields nothing new",
      rd.find_new_rooms({}, set()) == [])

check("find_new_rooms: everything already seen yields nothing new",
      rd.find_new_rooms(atlas, {"W1N1", "W2N1", "W3N1"}) == [])


# -- describe_room: every word comes from the entry's own fields -----------

text = rd.describe_room("W1N1", {
    "sources": [{"id": "a"}, {"id": "b"}],
    "mineral": {"mineralType": "O"},
    "controller": {"my": True},
    "hostileCreepCount": 0,
    "foreignStructureCount": 0,
})
check("describe_room: source count and mineral type are reported",
      "2 source(s)" in text and "O mineral" in text, text)
check("describe_room: our own controller reads as ours, not foreign",
      "controller ours" in text, text)
check("describe_room: zero hostiles/foreign structures are not mentioned at all",
      "hostile" not in text and "foreign" not in text, text)

text = rd.describe_room("W2N1", {
    "sources": [], "mineral": None, "controller": None,
    "hostileCreepCount": 3, "foreignStructureCount": 1,
})
check("describe_room: no controller at all is distinguished from an unowned one",
      "no controller" in text, text)
check("describe_room: nonzero hostiles and foreign structures are both called out",
      "3 hostile creep(s) seen" in text and "1 foreign structure(s)" in text, text)

text = rd.describe_room("W3N1", {
    "sources": [], "mineral": None,
    "controller": {"my": False, "reservedBy": "someone", "level": 0},
    "hostileCreepCount": 0, "foreignStructureCount": 0,
})
check("describe_room: a reservation is reported by who holds it",
      "controller reserved by someone" in text, text)

text = rd.describe_room("W4N1", {
    "sources": [], "mineral": None,
    "controller": {"my": False, "reservedBy": None, "level": 3},
    "hostileCreepCount": 0, "foreignStructureCount": 0,
})
check("describe_room: an owned-by-another, unreserved controller is distinguished from unowned",
      "owned by another player" in text, text)

text = rd.describe_room("W5N1", {
    "sources": [], "mineral": None,
    "controller": {"my": False, "reservedBy": None, "level": 0},
    "hostileCreepCount": 0, "foreignStructureCount": 0,
})
check("describe_room: a controller with no owner and no reservation reads as unowned",
      "controller unowned" in text, text)


# -- load/save round-trip ----------------------------------------------------

with tempfile.TemporaryDirectory() as tmp:
    path = str(Path(tmp) / "seen.json")
    check("load_seen: a missing file returns an empty set, not an error",
          rd.load_seen(path) == set())

    rd.save_seen(path, {"W1N1", "W2N1"})
    reloaded = rd.load_seen(path)
    check("save_seen/load_seen: a round trip preserves the set",
          reloaded == {"W1N1", "W2N1"})


print(f"\n{passed} passed, {failed} failed.\n")
if failed > 0:
    sys.exit(1)
