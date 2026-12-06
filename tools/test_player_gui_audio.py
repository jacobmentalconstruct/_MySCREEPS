"""tools/test_player_gui_audio.py -- deterministic coverage for
player_gui.build_audio_bank_export(). Pure function, no Tk, no network.

Run: python tools/test_player_gui_audio.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import player_gui as pg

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


default_sounds = {
    k: {"gain": v["gain"], "pitchJitter": v["pitchJitter"], "wave": v["wave"]}
    for k, v in pg.DEFAULT_SOUNDS.items()
}

out = pg.build_audio_bank_export(0.05, 1100, default_sounds)

check("export: starts with module.exports", out.startswith("module.exports = {"))
check("export: carries the given master volume", "masterVolume: 0.05," in out)
check("export: carries the given filter cutoff", "filterCutoff: 1100," in out)
check("export: fixed staggerMs, same as dashboard.html's own export",
      "staggerMs: 80," in out)
check("export: every default sound key appears",
      all(f"{key}: {{" in out for key in pg.DEFAULT_SOUNDS),
      f"keys missing from:\n{out}")
check("export: harvest's notes match audio.bank.js's own table",
      f"notes: {pg.AUDIO_NOTES['harvest']}," in out)
check("export: alert's wave is sawtooth (the one non-sine default)",
      "wave: 'sawtooth'," in out)
check("export: gain is formatted to two decimal places",
      "gain: 0.30," in out, f"got:\n{out}")
check("export: last sound entry has no trailing comma",
      out.rstrip().endswith("};"))

# -- Changed values flow through, not just the defaults ----------------------

changed = {
    "harvest": {"gain": 0.75, "pitchJitter": 0.12, "wave": "sine"},
}
out_changed = pg.build_audio_bank_export(0.1, 2000, changed)
check("export: a changed gain/jitter value is reflected, not the default",
      "gain: 0.75," in out_changed and "pitchJitter: 0.12," in out_changed)
check("export: a single-sound export has no trailing comma after its one entry",
      out_changed.count("harvest: {") == 1 and "}\n    }" in out_changed)

# -- The one-way split from audio.bank.js's own values holds -----------------

check("export: maxVoices/instanceDetune come from the module tables, "
      "not the caller-supplied sounds dict",
      f"maxVoices: {pg.AUDIO_MAX_VOICES['harvest']}," in out and
      f"instanceDetune: {pg.AUDIO_DETUNE['harvest']:.2f}" in out)

print(f"\n{passed} passed, {failed} failed.\n")
if failed > 0:
    sys.exit(1)
