"""tools/test_screeps_entities.py -- deterministic coverage for
screeps_entities.py's neighbor_room_name(). Pure function, no network.

Run: python tools/test_screeps_entities.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import screeps_entities as se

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


# -- Ordinary cases, away from any zero boundary -----------------------------

check("neighbor: east increases the E number",
      se.neighbor_room_name("E23S24", "east") == "E24S24")
check("neighbor: west increases the W number",
      se.neighbor_room_name("W23S24", "west") == "W24S24")
check("neighbor: north increases the N number",
      se.neighbor_room_name("W23N24", "north") == "W23N25")
check("neighbor: south increases the S number",
      se.neighbor_room_name("W23S24", "south") == "W23S25")

# -- The real quirk: no zero gap, W0/E0 and S0/N0 sit side by side ----------

check("neighbor: east of W0 is E0, not W-1",
      se.neighbor_room_name("W0S24", "east") == "E0S24")
check("neighbor: west of E0 is W0",
      se.neighbor_room_name("E0S24", "west") == "W0S24")
check("neighbor: west of W0 moves further from the meridian (W1)",
      se.neighbor_room_name("W0S24", "west") == "W1S24")
check("neighbor: north of S0 is N0, not S-1",
      se.neighbor_room_name("W23S0", "north") == "W23N0")
check("neighbor: south of N0 is S0",
      se.neighbor_room_name("W23N0", "south") == "W23S0")
check("neighbor: south of S0 moves further from the equator (S1)",
      se.neighbor_room_name("W23S0", "south") == "W23S1")

# -- A round trip in both directions returns to the start --------------------

start = "W23S24"
check("neighbor: east then west returns to the start",
      se.neighbor_room_name(se.neighbor_room_name(start, "east"), "west") == start)
check("neighbor: north then south returns to the start",
      se.neighbor_room_name(se.neighbor_room_name(start, "north"), "south") == start)

# -- Invalid input is rejected, not silently misparsed ------------------------

try:
    se.neighbor_room_name("not-a-room", "north")
    check("neighbor: an invalid room name raises", False, "no exception raised")
except ValueError:
    check("neighbor: an invalid room name raises", True)

try:
    se.neighbor_room_name("W23S24", "up")
    check("neighbor: an invalid direction raises", False, "no exception raised")
except ValueError:
    check("neighbor: an invalid direction raises", True)

print(f"\n{passed} passed, {failed} failed.\n")
if failed > 0:
    sys.exit(1)
