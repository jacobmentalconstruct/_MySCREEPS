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

# -- nearby_rooms: the full 3x3 neighborhood ---------------------------------

grid = se.nearby_rooms("W23S24")
check("nearby_rooms: has exactly the 9 expected compass labels",
      set(grid.keys()) == {"c", "n", "s", "e", "w", "ne", "nw", "se", "sw"},
      f"got {sorted(grid.keys())}")
check("nearby_rooms: center is the room itself", grid["c"] == "W23S24")
check("nearby_rooms: the 9 rooms are all distinct",
      len(set(grid.values())) == 9, f"got {grid}")
check("nearby_rooms: diagonal composition is order-independent (NE)",
      grid["ne"] == se.neighbor_room_name(se.neighbor_room_name("W23S24", "east"), "north"))
check("nearby_rooms: cardinal entries match neighbor_room_name directly",
      grid["n"] == se.neighbor_room_name("W23S24", "north") and
      grid["s"] == se.neighbor_room_name("W23S24", "south") and
      grid["e"] == se.neighbor_room_name("W23S24", "east") and
      grid["w"] == se.neighbor_room_name("W23S24", "west"))

# Across the real zero-boundary quirk, too -- not just the ordinary case.
grid_boundary = se.nearby_rooms("W0S0")
check("nearby_rooms: the zero-boundary neighborhood still has 9 distinct rooms",
      len(set(grid_boundary.values())) == 9, f"got {grid_boundary}")
check("nearby_rooms: W0S0's east neighbor is E0S0",
      grid_boundary["e"] == "E0S0")
check("nearby_rooms: W0S0's north neighbor is W0N0",
      grid_boundary["n"] == "W0N0")

print(f"\n{passed} passed, {failed} failed.\n")
if failed > 0:
    sys.exit(1)
