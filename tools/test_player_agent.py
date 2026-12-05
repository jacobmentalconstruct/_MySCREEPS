"""tools/test_player_agent.py -- deterministic coverage for player_agent.py's
pure logic (decision validation, budget math). No Screeps API calls, no
Ollama calls, no network at all.

Run: python tools/test_player_agent.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import player_agent as pa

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


# -- validate_decision ------------------------------------------------------

ok, _ = pa.validate_decision("goto", {"x": 10, "y": 10})
check("validate_decision: a valid goto in-bounds is accepted", ok)

ok, reason = pa.validate_decision("goto", {"x": 50, "y": 10})
check("validate_decision: x past the room edge is rejected", not ok and "bounds" in reason, reason)

ok, reason = pa.validate_decision("goto", {"x": -1, "y": 10})
check("validate_decision: a negative coordinate is rejected", not ok and "bounds" in reason, reason)

ok, reason = pa.validate_decision("goto", {"x": 10})
check("validate_decision: a missing required field is rejected", not ok and "missing" in reason, reason)

ok, reason = pa.validate_decision("goto", {"x": "not-a-number", "y": 10})
check("validate_decision: a non-numeric coordinate is rejected", not ok and "integer" in reason, reason)

ok, _ = pa.validate_decision("stop", {})
check("validate_decision: stop with no args is accepted", ok)

ok, _ = pa.validate_decision("wait", {})
check("validate_decision: wait with no args is accepted", ok)

ok, reason = pa.validate_decision("attack", {"x": 1, "y": 1})
check("validate_decision: an action outside the known vocabulary is rejected",
      not ok and "unknown action" in reason, reason)

ok, reason = pa.validate_decision("goto", "not-a-dict")
check("validate_decision: non-object arguments are rejected", not ok, reason)

ok, _ = pa.validate_decision("goto", {"x": 0, "y": 49})
check("validate_decision: the room's actual edge coordinates are in-bounds", ok)


# -- budget math (mirrors main()'s check without needing a live client) ----

def posts_per_day(interval: float) -> float:
    return (86400 / interval) * pa.WORST_CASE_POSTS_PER_CYCLE


budget = pa.POST_DAILY_CAP * pa.POST_SAFETY_MARGIN

check("budget: the shipped default interval passes its own worst-case check",
      posts_per_day(2160) <= budget, f"got {posts_per_day(2160)} vs budget {budget}")

check("budget: the previous (buggy) 600s default would have failed this check",
      posts_per_day(600) > budget, f"got {posts_per_day(600)} vs budget {budget}")

check("budget: a much longer interval has clear headroom",
      posts_per_day(3600) < budget)


print(f"\n{passed} passed, {failed} failed.\n")
if failed > 0:
    sys.exit(1)
