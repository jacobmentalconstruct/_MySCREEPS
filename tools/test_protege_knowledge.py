"""tools/test_protege_knowledge.py -- deterministic coverage for
protege_knowledge.py's pure update/format logic, plus a load/save
round-trip. No Screeps API calls, no Ollama calls, no network at all.

Run: python tools/test_protege_knowledge.py
"""
from __future__ import annotations

import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import protege_knowledge as pk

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


def fresh():
    return {"lastProcessedId": None, "destinations": {}}


# -- update_knowledge: spatial evidence is tallied correctly ---------------

k = fresh()
pk.update_knowledge(k, {"id": "t1", "type": "goto", "x": 10, "y": 10, "state": "failed", "reason": "no-path", "endedAt": 5})
check("update: a no-path outcome increments no_path and attempts",
      k["destinations"]["10,10"]["no_path"] == 1 and k["destinations"]["10,10"]["attempts"] == 1)

k = fresh()
pk.update_knowledge(k, {"id": "t2", "type": "goto", "x": 5, "y": 5, "state": "complete", "reason": "arrived", "endedAt": 5})
check("update: an arrived outcome increments arrivals, not a failure bucket",
      k["destinations"]["5,5"]["arrivals"] == 1 and k["destinations"]["5,5"]["no_path"] == 0)

k = fresh()
pk.update_knowledge(k, {"id": "t3", "type": "goto", "x": 1, "y": 1, "state": "failed", "reason": "blocked", "endedAt": 5})
check("update: a blocked outcome increments blocked, not no_path",
      k["destinations"]["1,1"]["blocked"] == 1 and k["destinations"]["1,1"]["no_path"] == 0)


# -- update_knowledge: non-spatial reasons carry no evidence about the
# destination itself (found live: a stop/supersede/body-loss says nothing
# about whether the tile itself is reachable) ------------------------------

for reason in ("cancelled", "superseded", "body-lost", "capability"):
    k = fresh()
    pk.update_knowledge(k, {"id": f"t-{reason}", "type": "goto", "x": 2, "y": 2, "state": "failed", "reason": reason, "endedAt": 1})
    check(f"update: a '{reason}' outcome is not treated as spatial evidence",
          "2,2" not in k["destinations"], k["destinations"])


# -- update_knowledge: idempotent on task id (mem.last doesn't change until
# the next task finishes -- reading the same outcome every cycle must not
# double-count it) ----------------------------------------------------------

k = fresh()
last = {"id": "t-dup", "type": "goto", "x": 10, "y": 10, "state": "failed", "reason": "no-path", "endedAt": 5}
pk.update_knowledge(k, last)
pk.update_knowledge(k, last)
pk.update_knowledge(k, last)
check("update: re-processing the same task id is a no-op, not a triple-count",
      k["destinations"]["10,10"]["attempts"] == 1, k["destinations"])

k = fresh()
pk.update_knowledge(k, None)
pk.update_knowledge(k, {})
pk.update_knowledge(k, {"type": "survey"})
check("update: no outcome / wrong type / non-goto type are all safely ignored",
      k["destinations"] == {})


# -- format_knowledge: terrain vs. temporary-obstruction distinction -------

check("format: an empty record reads as new, not as 'nothing works'",
      "No retained knowledge" in pk.format_knowledge(fresh()))

k = fresh()
pk.update_knowledge(k, {"id": "a", "type": "goto", "x": 10, "y": 10, "state": "failed", "reason": "no-path", "endedAt": 1})
text = pk.format_knowledge(k)
check("format: a single no-path is enough to flag a destination as impassable",
      "(10,10)" in text and "impassable" in text.lower() and "do not pick them again" in text, text)

k = fresh()
pk.update_knowledge(k, {"id": "b1", "type": "goto", "x": 3, "y": 3, "state": "failed", "reason": "blocked", "endedAt": 1})
text = pk.format_knowledge(k)
check("format: a SINGLE stall is not yet flagged -- one stall could be transient",
      "(3,3)" not in text, text)

k = fresh()
pk.update_knowledge(k, {"id": "b1", "type": "goto", "x": 3, "y": 3, "state": "failed", "reason": "blocked", "endedAt": 1})
pk.update_knowledge(k, {"id": "b2", "type": "goto", "x": 3, "y": 3, "state": "failed", "reason": "blocked", "endedAt": 2})
text = pk.format_knowledge(k)
check("format: a REPEATED stall is flagged, but as caution, never as 'avoid'",
      "(3,3)" in text and "may be temporary" in text and "avoid" not in text.lower(), text)

k = fresh()
pk.update_knowledge(k, {"id": "c", "type": "goto", "x": 7, "y": 7, "state": "complete", "reason": "arrived", "endedAt": 1})
text = pk.format_knowledge(k)
check("format: a confirmed arrival is listed as reachable",
      "(7,7)" in text and "reachable" in text.lower(), text)


# -- load/save round-trip ----------------------------------------------------

with tempfile.TemporaryDirectory() as tmp:
    path = str(Path(tmp) / "knowledge.json")
    check("load: a missing file returns the empty default shape, not an error",
          pk.load_knowledge(path) == fresh())

    k = fresh()
    pk.update_knowledge(k, {"id": "d", "type": "goto", "x": 9, "y": 9, "state": "failed", "reason": "no-path", "endedAt": 1})
    pk.save_knowledge(path, k)
    reloaded = pk.load_knowledge(path)
    check("save/load: a round trip preserves the tallied record",
          reloaded["destinations"]["9,9"]["no_path"] == 1 and reloaded["lastProcessedId"] == "d")


print(f"\n{passed} passed, {failed} failed.\n")
if failed > 0:
    sys.exit(1)
