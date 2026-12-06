"""tools/player_gui.py — standalone Tkinter surface for the player
operational primitive (tools/PLAYER_SURFACE_PROPOSAL.md).

Plain script, stdlib only (tkinter). Calls the exact same functions as
tools/player_cli.py — one implementation, two front ends. Not a service or
daemon: run it, use it, close it.

Usage:
    python tools/player_gui.py [room] [--shard shard1]
"""
from __future__ import annotations

import argparse
import json
import queue
import sys
import threading
import time
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import ttk

sys.path.insert(0, str(Path(__file__).parent))

import player_cli
import screeps_entities
from screeps_api import ScreepsAuthError, ScreepsRateLimitError

# Local-only window state (size/position), never committed -- same pattern
# as tools/room_discovery.py's seen-rooms file: best-effort, never raises.
WINDOW_STATE_PATH = Path(__file__).parent / "player_gui_window_state.json"
# Local-only persistent settings (home room, watch rooms) -- never committed.
SETTINGS_PATH = Path(__file__).parent / "player_gui_settings.json"
# Local-only data cache (last survey, etc.) so data survives a GUI restart.
DATA_CACHE_PATH = Path(__file__).parent / "player_gui_data_cache.json"


def _load_window_geometry() -> str | None:
    try:
        data = json.loads(WINDOW_STATE_PATH.read_text(encoding="utf-8"))
        geometry = data.get("geometry")
        return geometry if isinstance(geometry, str) else None
    except (OSError, json.JSONDecodeError):
        return None


def _save_window_geometry(geometry: str) -> None:
    try:
        WINDOW_STATE_PATH.write_text(json.dumps({"geometry": geometry}), encoding="utf-8")
    except OSError:
        pass


def _load_gui_settings() -> dict:
    try:
        return json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _save_gui_settings(data: dict) -> None:
    try:
        SETTINGS_PATH.write_text(json.dumps(data, indent=2), encoding="utf-8")
    except OSError:
        pass


def _load_data_cache() -> dict:
    try:
        return json.loads(DATA_CACHE_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _save_data_cache(data: dict) -> None:
    try:
        DATA_CACHE_PATH.write_text(json.dumps(data, indent=2), encoding="utf-8")
    except OSError:
        pass

TILE_PX = 10
GRID = 50
CANVAS_PX = TILE_PX * GRID

# Fixed reference room for the "Home" jump button -- matches the default
# room this GUI already opens with (main()'s argparse default) and the
# room dashboard.html's own static Status section named.
HOME_ROOM = "W23S24"

# Mini-map thumbnails: it's the *whole 3x3 grid*, not each individual
# thumbnail, that should read at roughly the same overall size as the
# main room canvas below it (operator's explicit correction after the
# first scale-up attempt sized each thumbnail that big instead). Each
# thumbnail is one third of CANVAS_PX, so three of them plus the main
# canvas line up. MINI_CELL_PX is a float -- Tkinter canvas coordinates
# don't need to be integers -- derived from a 25x25 downsample (nearest-
# tile, not averaged; an overview doesn't need to be exact) for sharper
# terrain detail than the much coarser sampling used before either
# scale-up. The grid is placed with no padding between cells (see the
# mini_canvas.grid call below) so this math isn't off by the old 1px/side
# gaps.
MINI_SAMPLE = 25
MINI_PX = CANVAS_PX // 3
MINI_CELL_PX = MINI_PX / MINI_SAMPLE
MINI_LABELS = ("nw", "n", "ne", "w", "c", "e", "sw", "s", "se")
MINI_OWNER_COLORS = {True: "#66ff99", False: "#ff5566", None: "#5a6068"}

TERRAIN_COLORS = {"0": "#20232a", "1": "#787c86", "2": "#5a4a2a", "3": "#787c86"}
TERRAIN_NAMES = {"0": "plain", "1": "wall", "2": "swamp", "3": "wall"}
PLAYER_COLOR = "#00e0ff"
DEST_COLOR = "#ffaa00"
PENDING_COLOR = "#ff4477"

SOURCE_COLOR = "#ffe066"
MINERAL_COLOR = "#b388ff"
STRUCTURE_MINE_COLOR = "#66ff99"
STRUCTURE_OTHER_COLOR = "#888888"
CREEP_COLORS = {"me": "#55ff55", "ally": "#00ffcc", "hostile": "#ff3333"}

# UI chrome only -- matched to the Screeps client's own dark-grey panel
# theme (window < panel < border, lightest to darkest-to-lightest), not an
# arbitrary palette. Does not touch the terrain/marker colors above, which
# are semantic data-visualization colors, not theme chrome.
UI_BG = "#15171a"        # outermost window background
UI_PANEL_BG = "#23262b"  # frames, label frames, text panels
UI_BORDER = "#3a3f46"    # borders, button face, entry field
UI_TEXT = "#c8ccd1"
UI_ACCENT = "#f0ad4e"    # Screeps' own amber, used sparingly (titles, hover)

# --- P4: dashboard.html content, ported to native Tkinter -------------------
# Static operator-reference content (tools/CONTROL_SURFACE_PLAN.md, Tranche
# P4) -- matches dashboard.html verbatim, not live data. dashboard.html is
# retired once this ships; this is the only copy of this reference text from
# here on. Audio Bank config lives in a separate settings popup instead (see
# below), since it's an app preference, not colony data -- that was P4's
# open question 2.

STATUS_STATS = [
    ("Room", "W23S24"), ("Status", "Respawn Area (37d)"),
    ("Target", "RCL 3 + Tower"), ("Threat", "Jumpp (nearby)"),
    ("Allies", "via Memory.allies"), ("Epoch", "E1_BOOTSTRAP"),
]

RESPAWN_BOOST_TEXT = (
    "Respawn Boost Mode -- 37-day respawn protection (W23S24). Suppresses "
    "helpers & repairers, adds +2 upgraders to turbocharge RCL progression.\n"
    "Memory.respawnBoost = true   to enable\n"
    "delete Memory.respawnBoost   to disable\n"
    "Auto-planner places extensions, source containers, controller "
    "container, and roads automatically."
)

THREAT_TEXT = (
    "Nearby threat: Jumpp -- T3-boosted wreckers, tower-drain, CLAIM creeps. "
    "Protected during respawn period. Safe Mode triggers on CLAIM detection "
    "or critical structure damage. Never overwrite room signs."
)

EPOCH_ROWS = [
    ("E1_RCL2_BOOTSTRAP", "Always (default). Direct harvest, build extensions first.", "ACTIVE"),
    ("E2_RCL2_SCALED", "RCL 2 + 550 cap. Bigger bodies, ramparts 50k.", "550 cap"),
    ("E3_RCL3_FORTIFY", "RCL 3. Tower first, ramparts 150k.", "RCL 3"),
    ("E4_RCL3_ACTIVE", "RCL 3 + tower. Full defense, ramparts 300k.", "Tower"),
]
EPOCH_OVERLAYS_TEXT = (
    "Overlays: O0_WIPE_RECOVERY (0 creeps) | Soft recovery (miner/hauler "
    "death) | O1_SIEGE_ALERT (armed hostiles) | Downgrade critical "
    "(<4000 ticks) | RESPAWN_BOOST (+2 upgraders, no helpers/repairers)"
)

SPAWN_PRIORITY_HEADER = ("#", "Role", "Target", "Body (300 cap)", "Purpose")
SPAWN_PRIORITY_ROWS = [
    ("1", "miner", "2", "WORK WORK MOVE", "Stationary drop-mining"),
    ("2", "hauler", "2", "CARRY CARRY CARRY MOVE MOVE", "Energy logistics"),
    ("3", "upgrader", "1", "WORK WORK CARRY MOVE", "Controller progress"),
    ("4", "helper", "1", "WORK CARRY MOVE MOVE", "Ally life-support (via Memory.allyRoom)"),
    ("5", "builder", "2", "WORK CARRY CARRY MOVE MOVE", "Extensions, containers"),
    ("6", "repairer", "1", "WORK CARRY CARRY MOVE MOVE", "Decay maintenance"),
]
SPAWN_PRIORITY_NOTE = (
    "9 creeps total at E1. Helper bumped to #4 for ally emergency. Pioneer "
    "(WORK CARRY MOVE) spawns on total wipe when energy < fallback cost."
)

ALLIES_TEXT = (
    "Ally 1 -- W23S22 (2 rooms north) -- Dedicated helper, auto-targeted by need.\n"
    "Ally 2 -- W21S23 (2 west, 1 north) -- Dedicated helper, auto-targeted by need.\n\n"
    "Setup:\n"
    "  Memory.allies = ['name1', 'name2']   -- whitelist (names kept off GitHub)\n"
    "  Memory.allyRooms = ['W23S22', 'W21S23']   -- helper auto-targets neediest room\n"
    "  Memory.allyRoom = 'W23S22'   -- manual override (delete to return to auto)\n\n"
    "Auto-targeting: Helpers score each ally room by threats, CLAIM parts, "
    "spawn damage, and low energy. One helper spawns per ally room. Intel "
    "recorded to Memory.allyIntel on each visit.\n\n"
    "Helper capability: harvest sources, fill spawn/extensions/towers, "
    "repair ramparts/walls, ranged attack, heal. Cannot build sites or "
    "upgrade controller (engine limit)."
)

CONSOLE_COMMANDS = [
    ("Toggle Audio On/Off", "sfx()"),
    ("Set Volume (default 0.05)", "vol(0.05)"),
    ("Enable Respawn Boost", "Memory.respawnBoost = true"),
    ("Disable Respawn Boost", "delete Memory.respawnBoost"),
    ("Show Game State", "intel()"),
    ("Show Epoch Status", "epochStatus()"),
    ("List All Commands", "help()"),
    ("Disable Helpers", "Memory.helpAlly = false"),
    ("Enable Helpers", "delete Memory.helpAlly"),
    ("Set Allies", "Memory.allies = ['ally1', 'ally2']"),
    ("Set Ally Rooms", "Memory.allyRooms = ['W23S22', 'W21S23']"),
]

# --- P4: Audio Bank settings data ------------------------------------------
# Same values dashboard.html's own DEFAULT_SOUNDS/NOTES/MAX_VOICES/DETUNE
# held -- this GUI has no Web Audio engine, so the settings popup only
# edits/exports the same audio.bank.js config shape, never plays sound.
DEFAULT_SOUNDS = {
    "harvest": {"gain": 0.30, "pitchJitter": 0.06, "wave": "sine"},
    "build":   {"gain": 0.32, "pitchJitter": 0.04, "wave": "sine"},
    "upgrade": {"gain": 0.40, "pitchJitter": 0.02, "wave": "sine"},
    "spawn":   {"gain": 0.50, "pitchJitter": 0.00, "wave": "sine"},
    "alert":   {"gain": 0.45, "pitchJitter": 0.00, "wave": "sawtooth"},
}
AUDIO_NOTES = {
    "harvest": "[[220.00, 293.66, 0.090]]",
    "build": "[[329.63, 392.00, 0.055], [493.88, 523.25, 0.080]]",
    "upgrade": "[[440.00, 440.00, 0.070], [523.25, 523.25, 0.070], "
               "[659.25, 659.25, 0.080], [783.99, 800.00, 0.180]]",
    "spawn": "[[261.63, 261.63, 0.090], [392.00, 392.00, 0.100], [523.25, 532.00, 0.220]]",
    "alert": "[[174.61, 123.47, 0.160], [164.81, 110.00, 0.200]]",
}
AUDIO_MAX_VOICES = {"harvest": 2, "build": 2, "upgrade": 1, "spawn": 1, "alert": 1}
AUDIO_DETUNE = {"harvest": 0.20, "build": 0.18, "upgrade": 0.00, "spawn": 0.00, "alert": 0.00}


def build_audio_bank_export(master_vol: float, filter_cutoff: int, sounds: dict) -> str:
    """The same audio.bank.js module text dashboard.html's own
    exportAudioBank() produced. Pure string formatting -- no Tk, so it's
    testable directly (tools/test_player_gui_audio.py).

    sounds: {key: {"gain": float, "pitchJitter": float, "wave": str}, ...}
    """
    lines = [
        "module.exports = {",
        f"    masterVolume: {master_vol},",
        f"    filterCutoff: {filter_cutoff},",
        "    staggerMs: 80,",
        "",
        "    sounds: {",
    ]
    keys = list(sounds.keys())
    for i, key in enumerate(keys):
        s = sounds[key]
        lines.append(f"        {key}: {{")
        lines.append("            enabled: true,")
        lines.append(f"            notes: {AUDIO_NOTES[key]},")
        lines.append(f"            wave: '{s['wave']}',")
        lines.append(f"            gain: {s['gain']:.2f},")
        lines.append(f"            pitchJitter: {s['pitchJitter']:.2f},")
        lines.append(f"            maxVoices: {AUDIO_MAX_VOICES[key]},")
        lines.append(f"            instanceDetune: {AUDIO_DETUNE[key]:.2f}")
        lines.append("        }" + ("," if i < len(keys) - 1 else ""))
    lines.append("    }")
    lines.append("};")
    return "\n".join(lines)


class PlayerGUI:
    def __init__(self, root: tk.Tk, room: str, shard: str):
        self.root = root
        self.shard = shard
        self.room = room
        self.client = player_cli.make_client(shard)

        self.work_queue: queue.Queue = queue.Queue()
        self.terrain_cache: dict[str, str] = {}
        self.atlas_cache: dict = {}
        self.mini_canvases: dict[str, tk.Canvas] = {}
        # (room, x, y) -- tagged with the room it was clicked in, not just
        # the bare (x, y), so switching rooms doesn't leave a stale pin
        # drawn on a room it was never set for (see _redraw_markers).
        self.pending_dest: tuple[str, int, int] | None = None
        self.last_status: dict = {}
        self.last_survey: dict = {}
        self.scout_rooms: list[str] = []  # ordered selection for the scout mission

        # Persistent GUI settings -- home room and user-labelled watch targets.
        _settings = _load_gui_settings()
        self.home_room: str = _settings.get("homeRoom", HOME_ROOM)
        self.watch_rooms: list[dict] = _settings.get("watchRooms", [])

        # Restore cached survey from last session so Room Contents shows
        # something immediately before the first Refresh completes.
        _cache = _load_data_cache()
        if _cache.get("lastSurvey"):
            self.last_survey = _cache["lastSurvey"]

        root.title(f"Player Surface — {room}")
        self._apply_theme(root)

        # Only the root's single cell needs a weight here -- main itself
        # carries the real layout weights below, so its own growth is what
        # lets every panel inside it actually resize with the window.
        root.columnconfigure(0, weight=1)
        root.rowconfigure(0, weight=1)

        main = ttk.Frame(root, padding=8)
        main.grid(row=0, column=0, sticky="nsew")
        # Column 0 (mini-map + canvas, stacked) is a fixed-size room view and
        # does not stretch. Column 1 (controls/panels) is the actual right
        # column now that the mini-map moved out of its own column -- it
        # absorbs any extra width and, among its rows, only the feedback log
        # (row 3) absorbs extra height, so it reads as a tall, thin strip
        # alongside the taller window the stacked mini-map produces.
        main.columnconfigure(0, weight=0)
        main.columnconfigure(1, weight=1)
        main.rowconfigure(0, weight=0)
        main.rowconfigure(1, weight=0)
        main.rowconfigure(2, weight=0)
        main.rowconfigure(3, weight=0)
        main.rowconfigure(4, weight=0)
        main.rowconfigure(5, weight=1)

        # --- Canvas, ringed by room-to-room navigation arrows ------------
        # A 3x3 grid around the canvas, same idea as the Screeps client's
        # own per-edge room controls: N/S/E/W buttons, corners empty. The
        # neighbor room name is pure arithmetic (screeps_entities
        # .neighbor_room_name) -- no API call spent just to decide what's
        # next door. There is no pre-emptive "does that room exist" check;
        # a bad target fails the same way a mistyped room name already
        # does, via _load_room's existing error log (see
        # tools/CONTROL_SURFACE_PLAN.md, Tranche P2's recorded deviation
        # from its own G4 as originally written).
        canvas_frame = ttk.Frame(main)
        canvas_frame.grid(row=0, column=0, rowspan=6, padx=(0, 8), sticky="n")
        canvas_frame.columnconfigure(1, weight=0)
        canvas_frame.rowconfigure(2, weight=0)

        # --- Nearby rooms (mini-map), stacked above the room canvas --------
        # Sits on top rather than in its own side column: a taller window
        # reads the 3x3 overview more easily than a wide one did, and it
        # frees the controls column (below) to be the tall, thin strip it's
        # now suited to. A 3x3 of small terrain thumbnails: the loaded room
        # plus its full neighborhood (screeps_entities.nearby_rooms), tinted
        # by whatever Memory.roomAtlas already knows about a room -- a room
        # nobody has physically visited just shows plain terrain, no
        # guessing. Entirely GET-backed (room-terrain + a memory read), same
        # budget category as everything else on this surface; see
        # tools/CONTROL_SURFACE_PLAN.md Tranche P3.
        mini_frame = ttk.LabelFrame(canvas_frame, text="Nearby rooms")
        mini_frame.grid(row=0, column=0, columnspan=3, pady=(0, 8))
        for i, label in enumerate(MINI_LABELS):
            r, c = divmod(i, 3)
            mini_canvas = tk.Canvas(mini_frame, width=MINI_PX, height=MINI_PX,
                                     background=UI_BG, highlightthickness=1,
                                     highlightbackground=UI_BORDER)
            mini_canvas.grid(row=r, column=c)
            mini_canvas.bind("<Button-1>", lambda _e, lbl=label: self._on_mini_click(lbl))
            mini_canvas.bind("<Double-Button-1>", lambda _e, lbl=label: self._on_mini_dbl(lbl))
            mini_canvas.bind("<Shift-Button-1>", lambda _e, lbl=label: self._on_mini_shift_click(lbl))
            self.mini_canvases[label] = mini_canvas

        ttk.Button(canvas_frame, text="▲", width=3,
                   command=lambda: self._on_nav("north")).grid(row=1, column=1)
        ttk.Button(canvas_frame, text="◀", width=3,
                   command=lambda: self._on_nav("west")).grid(row=2, column=0)
        ttk.Button(canvas_frame, text="▶", width=3,
                   command=lambda: self._on_nav("east")).grid(row=2, column=2)
        ttk.Button(canvas_frame, text="▼", width=3,
                   command=lambda: self._on_nav("south")).grid(row=3, column=1)

        self.canvas = tk.Canvas(canvas_frame, width=CANVAS_PX, height=CANVAS_PX,
                                 background=UI_BG, highlightthickness=1,
                                 highlightbackground=UI_BORDER)
        self.canvas.grid(row=2, column=1)
        self.canvas.bind("<Button-1>", self._on_canvas_click)

        # --- Room contents (text readout) ---------------------------------
        # A plain label/value listing of whatever this surface already
        # knows about the loaded room -- terrain composition, atlas data
        # (owner/RCL/hostiles, if this room has ever been surveyed), and
        # the last survey's own counts. Entirely built from data already
        # cached (self.terrain_cache/self.atlas_cache/self.last_survey) --
        # no new fetch of any kind, let alone a POST. Refreshed by
        # _render_room_info, called wherever any of those three already
        # update: _load_room, _load_atlas, _on_refresh.
        room_info_frame = ttk.LabelFrame(canvas_frame, text="Room contents")
        room_info_frame.grid(row=4, column=0, columnspan=3, pady=(8, 0), sticky="ew")
        self.room_info_text = tk.Text(room_info_frame, width=50, height=10, state="disabled",
                                       background=UI_PANEL_BG, foreground=UI_TEXT,
                                       insertbackground=UI_TEXT, relief="flat",
                                       highlightthickness=1, highlightbackground=UI_BORDER)
        self.room_info_text.pack(fill="both", expand=True)

        # --- Room selector ------------------------------------------------
        top = ttk.Frame(main)
        top.grid(row=0, column=1, sticky="ew")
        ttk.Label(top, text="Room:").pack(side="left")
        self.room_var = tk.StringVar(value=room)
        ttk.Entry(top, textvariable=self.room_var, width=10).pack(side="left", padx=4)
        ttk.Button(top, text="Load room", command=self._load_room).pack(side="left")
        ttk.Button(top, text="⚙", width=3, command=self._open_settings).pack(side="right")

        # --- Room Operations (act on the selected / current room) ----------
        room_ops = ttk.LabelFrame(main, text="Room Operations")
        room_ops.grid(row=1, column=1, sticky="ew", pady=(4, 2), padx=2)
        ttk.Button(room_ops, text="Survey room",        command=self._on_survey).pack(fill="x", pady=1, padx=4)
        ttk.Button(room_ops, text="Room scan (player)", command=self._on_room_scan).pack(fill="x", pady=1, padx=4)
        ttk.Button(room_ops, text="Telemetry snapshot", command=self._on_telemetry).pack(fill="x", pady=1, padx=4)
        ttk.Button(room_ops, text="Refresh",            command=self._on_refresh).pack(fill="x", pady=(1, 4), padx=4)

        # --- Colony Ops (Screeps game-level controls / view navigation) ---
        colony_ops = ttk.LabelFrame(main, text="Colony Ops")
        colony_ops.grid(row=2, column=1, sticky="ew", pady=2, padx=2)
        ttk.Button(colony_ops, text="Dashboard", command=self._open_dashboard).pack(fill="x", pady=(4, 2), padx=4)
        # Jump-to: loads the room view without issuing a movement order.
        # Row 1 (self.jump_frame) = Home / Player / Protégé (always present).
        # Row 2 (self.watch_btn_frame) = user-labelled watch targets from settings.
        # Both are rebuilt by _rebuild_jump_buttons() whenever settings change.
        self.jump_frame = ttk.Frame(colony_ops)
        self.jump_frame.pack(fill="x", pady=(1, 0), padx=4)
        self.watch_btn_frame = ttk.Frame(colony_ops)
        self.watch_btn_frame.pack(fill="x", pady=(0, 4), padx=4)
        self._rebuild_jump_buttons()

        # Scout mission: Shift+click mini-map cells to build ordered room list,
        # then hit "Scout selected" to send the mission order.
        ttk.Separator(colony_ops, orient="horizontal").pack(fill="x", padx=4, pady=(4, 0))
        self.scout_label = ttk.Label(colony_ops, text="Scout rooms: none selected",
                                      foreground=UI_ACCENT)
        self.scout_label.pack(fill="x", padx=4, pady=(2, 0))
        scout_btn_row = ttk.Frame(colony_ops)
        scout_btn_row.pack(fill="x", padx=4, pady=(2, 0))
        ttk.Button(scout_btn_row, text="Scout selected",
                   command=self._on_scout_start).pack(side="left", fill="x", expand=True)
        ttk.Button(scout_btn_row, text="Cancel scout",
                   command=self._on_scout_cancel).pack(side="left", fill="x", expand=True, padx=(4, 0))
        self.return_after_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(colony_ops, text="Return to origin after scouting",
                         variable=self.return_after_var).pack(fill="x", padx=4, pady=(0, 4))

        # --- Player Control (what the player body does) -------------------
        player_ctrl = ttk.LabelFrame(main, text="Player Control")
        player_ctrl.grid(row=3, column=1, sticky="ew", pady=(2, 4), padx=2)
        ttk.Button(player_ctrl, text="Goto selected", command=self._on_goto).pack(fill="x", pady=(4, 1), padx=4)
        ttk.Button(player_ctrl, text="Stop",          command=self._on_stop).pack(fill="x", pady=1, padx=4)
        self.ignore_creeps_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(player_ctrl, text="Ignore creeps when pathing",
                         variable=self.ignore_creeps_var).pack(fill="x", padx=4)
        self.trace_btn = ttk.Button(player_ctrl, text="Start trace", command=self._on_trace_toggle)
        self.trace_btn.pack(fill="x", pady=1, padx=4)
        # Spawn: only meaningful when the body is gone — Screeps bodies are
        # fixed for their lifetime; the engine rejects a redundant spawn.
        spawn_frame = ttk.Frame(player_ctrl)
        spawn_frame.pack(fill="x", pady=(1, 4), padx=4)
        ttk.Label(spawn_frame, text="Spawn:").pack(side="left")
        ttk.Button(spawn_frame, text="Player",  command=lambda: self._on_spawn("player")).pack(
            side="left", fill="x", expand=True, padx=(4, 0))
        ttk.Button(spawn_frame, text="Protégé", command=lambda: self._on_spawn("protege")).pack(
            side="left", fill="x", expand=True, padx=(4, 0))

        # --- Status panel ---------------------------------------------
        status_frame = ttk.LabelFrame(main, text="Status")
        status_frame.grid(row=4, column=1, sticky="ew", pady=4)
        self.status_text = tk.Text(status_frame, width=36, height=10, state="disabled",
                                    background=UI_PANEL_BG, foreground=UI_TEXT,
                                    insertbackground=UI_TEXT,
                                    relief="flat", highlightthickness=1,
                                    highlightbackground=UI_BORDER)
        self.status_text.pack(fill="both")

        # --- Feedback / command log --------------------------------------
        log_frame = ttk.LabelFrame(main, text="Feedback")
        log_frame.grid(row=5, column=1, sticky="nsew")
        log_frame.columnconfigure(0, weight=1)
        log_frame.rowconfigure(0, weight=1)
        self.log_text = tk.Text(log_frame, width=36, height=14, state="disabled",
                                 background=UI_PANEL_BG, foreground=UI_TEXT,
                                 insertbackground=UI_TEXT,
                                 relief="flat", highlightthickness=1,
                                 highlightbackground=UI_BORDER)
        self.log_text.pack(fill="both", expand=True)

        self._draw_grid()
        self._load_room()
        self._load_atlas()
        self._on_refresh()
        self.root.after(200, self._poll_work_queue)

        # Restore the window's last size/position, if any was saved. Applied
        # last, after every widget has already claimed its natural size --
        # otherwise the geometry manager's own sizing would win and this
        # would have no visible effect.
        saved_geometry = _load_window_geometry()
        if saved_geometry:
            root.geometry(saved_geometry)
        root.protocol("WM_DELETE_WINDOW", self._on_close)

    def _on_close(self) -> None:
        _save_window_geometry(self.root.geometry())
        self.root.destroy()

    # --- P4: Dashboard popup (dashboard.html's content, ported) --------------

    def _open_dashboard(self) -> None:
        win = tk.Toplevel(self.root)
        win.title("Colony Reference")
        win.configure(background=UI_BG)

        outer = ttk.Frame(win, padding=8)
        outer.pack(fill="both", expand=True)

        stats = ttk.LabelFrame(outer, text="Status")
        stats.pack(fill="x", pady=(0, 6))
        for i, (label, value) in enumerate(STATUS_STATS):
            r, c = divmod(i, 3)
            cell = ttk.Frame(stats)
            cell.grid(row=r, column=c, padx=8, pady=4, sticky="w")
            ttk.Label(cell, text=label, foreground=UI_ACCENT).pack(anchor="w")
            ttk.Label(cell, text=value).pack(anchor="w")

        self._dashboard_text_block(outer, "Respawn Boost", RESPAWN_BOOST_TEXT)
        self._dashboard_text_block(outer, "Threat", THREAT_TEXT)

        epoch_frame = ttk.LabelFrame(outer, text="Epoch Progression")
        epoch_frame.pack(fill="x", pady=6)
        for eid, trigger, badge in EPOCH_ROWS:
            row = ttk.Frame(epoch_frame)
            row.pack(fill="x", padx=4, pady=2)
            ttk.Label(row, text=eid, foreground=UI_ACCENT, width=20).pack(side="left")
            ttk.Label(row, text=trigger, wraplength=320).pack(side="left", fill="x", expand=True)
            ttk.Label(row, text=badge, foreground=UI_ACCENT).pack(side="right")
        ttk.Label(epoch_frame, text=EPOCH_OVERLAYS_TEXT, wraplength=460).pack(
            fill="x", padx=4, pady=(4, 6))

        spawn_frame = ttk.LabelFrame(outer, text="Spawn Priority (E1)")
        spawn_frame.pack(fill="x", pady=6)
        for c, heading in enumerate(SPAWN_PRIORITY_HEADER):
            ttk.Label(spawn_frame, text=heading, foreground=UI_ACCENT).grid(
                row=0, column=c, padx=4, sticky="w")
        for r, row_vals in enumerate(SPAWN_PRIORITY_ROWS, start=1):
            for c, val in enumerate(row_vals):
                ttk.Label(spawn_frame, text=val).grid(row=r, column=c, padx=4, sticky="w")
        ttk.Label(spawn_frame, text=SPAWN_PRIORITY_NOTE, wraplength=460).grid(
            row=len(SPAWN_PRIORITY_ROWS) + 1, column=0, columnspan=len(SPAWN_PRIORITY_HEADER),
            sticky="w", padx=4, pady=(4, 6))

        self._dashboard_text_block(outer, "Allies", ALLIES_TEXT, height=11)

        cmd_frame = ttk.LabelFrame(outer, text="Console Commands")
        cmd_frame.pack(fill="x", pady=6)
        ttk.Label(cmd_frame, text="Click a command to copy it to clipboard. "
                  "Paste into the Screeps console.").pack(anchor="w", padx=4, pady=(2, 6))
        grid = ttk.Frame(cmd_frame)
        grid.pack(fill="x", padx=4, pady=(0, 6))
        for i, (label, cmd) in enumerate(CONSOLE_COMMANDS):
            r, c = divmod(i, 2)
            ttk.Button(grid, text=label, width=32,
                       command=lambda cmd=cmd: self._copy_to_clipboard(cmd)).grid(
                row=r, column=c, padx=2, pady=2, sticky="ew")

    def _dashboard_text_block(self, parent: ttk.Frame, title: str, text: str,
                               height: int = 5) -> None:
        frame = ttk.LabelFrame(parent, text=title)
        frame.pack(fill="x", pady=6)
        box = tk.Text(frame, height=height, wrap="word", background=UI_PANEL_BG,
                       foreground=UI_TEXT, insertbackground=UI_TEXT, relief="flat",
                       highlightthickness=1, highlightbackground=UI_BORDER)
        box.insert("1.0", text)
        box.configure(state="disabled")
        box.pack(fill="x", padx=4, pady=4)

    def _copy_to_clipboard(self, text: str) -> None:
        self.root.clipboard_clear()
        self.root.clipboard_append(text)
        self._log(f"Copied to clipboard: {text}")

    # --- P4: Settings popup (gear icon) ---------------------------------------
    # First settings popup -- Audio Bank's config lives here as a display/app
    # preference, not colony data (CONTROL_SURFACE_PLAN.md, Tranche P4's
    # open-question-2 resolution). This GUI has no Web Audio engine; the
    # popup only edits/exports the same config shape audio.bank.js already
    # holds, exactly like dashboard.html's own export did -- it never plays
    # sound. Any future app-level preference gets a new section in this same
    # popup rather than a new window.

    def _open_settings(self) -> None:
        win = tk.Toplevel(self.root)
        win.title("Settings")
        win.configure(background=UI_BG)
        win.geometry("740x520")

        pane = ttk.Frame(win, padding=8)
        pane.pack(fill="both", expand=True)
        pane.columnconfigure(1, weight=1)
        pane.rowconfigure(0, weight=1)

        # Left nav sidebar
        nav = ttk.Frame(pane, width=110)
        nav.grid(row=0, column=0, sticky="ns", padx=(0, 8))
        nav.pack_propagate(False)

        # Right content area
        content = ttk.Frame(pane)
        content.grid(row=0, column=1, sticky="nsew")
        content.columnconfigure(0, weight=1)
        content.rowconfigure(0, weight=1)

        panels: dict[str, ttk.Frame] = {}

        general_panel = ttk.Frame(content)
        panels["General"] = general_panel
        self._build_general_panel(general_panel)

        audio_panel = ttk.Frame(content)
        panels["Audio"] = audio_panel
        self._build_audio_panel(audio_panel)

        def show(name: str) -> None:
            for p in panels.values():
                p.grid_remove()
            panels[name].grid(row=0, column=0, sticky="nsew")

        for tab_name in ("General", "Audio"):
            ttk.Button(nav, text=tab_name,
                       command=lambda n=tab_name: show(n)).pack(fill="x", pady=2, padx=2)

        show("General")

    def _build_general_panel(self, frame: ttk.Frame) -> None:
        # Home Room section
        home_sec = ttk.LabelFrame(frame, text="Home Room")
        home_sec.pack(fill="x", pady=(0, 8), padx=4)

        home_row = ttk.Frame(home_sec)
        home_row.pack(fill="x", padx=4, pady=6)
        ttk.Label(home_row, text="Room:").pack(side="left")
        home_var = tk.StringVar(value=self.home_room)
        ttk.Entry(home_row, textvariable=home_var, width=10).pack(side="left", padx=4)

        def apply_home() -> None:
            new_room = home_var.get().strip().upper()
            if not new_room:
                return
            self.home_room = new_room
            _save_gui_settings({"homeRoom": self.home_room, "watchRooms": self.watch_rooms})
            self._log(f"Home room set to {self.home_room}")

        ttk.Button(home_row, text="Set as Home", command=apply_home).pack(side="left")
        ttk.Label(home_sec, text="Used by the Home jump button and as the default startup room.",
                  foreground=UI_BORDER).pack(anchor="w", padx=4, pady=(0, 4))

        # Watch Rooms section
        watch_sec = ttk.LabelFrame(frame, text="Watch Rooms  (shown as Jump-to targets)")
        watch_sec.pack(fill="both", expand=True, pady=(0, 4), padx=4)
        watch_sec.columnconfigure(0, weight=1)
        watch_sec.rowconfigure(0, weight=1)

        list_frame = ttk.Frame(watch_sec)
        list_frame.grid(row=0, column=0, sticky="nsew", padx=4, pady=4)
        list_frame.columnconfigure(0, weight=1)
        list_frame.rowconfigure(0, weight=1)

        listbox = tk.Listbox(list_frame, height=6, background=UI_PANEL_BG, foreground=UI_TEXT,
                             selectbackground=UI_BORDER, relief="flat",
                             highlightthickness=1, highlightbackground=UI_BORDER)
        scrollbar = ttk.Scrollbar(list_frame, orient="vertical", command=listbox.yview)
        listbox.configure(yscrollcommand=scrollbar.set)
        scrollbar.grid(row=0, column=1, sticky="ns")
        listbox.grid(row=0, column=0, sticky="nsew")

        def refresh_list() -> None:
            listbox.delete(0, "end")
            for entry in self.watch_rooms:
                listbox.insert("end", f"{entry['label']}  ({entry['room']})")

        refresh_list()

        # Add row
        add_row = ttk.Frame(watch_sec)
        add_row.grid(row=1, column=0, sticky="ew", padx=4, pady=(0, 2))
        ttk.Label(add_row, text="Room:").pack(side="left")
        add_room_var = tk.StringVar()
        ttk.Entry(add_row, textvariable=add_room_var, width=9).pack(side="left", padx=(2, 6))
        ttk.Label(add_row, text="Label:").pack(side="left")
        add_label_var = tk.StringVar()
        ttk.Entry(add_row, textvariable=add_label_var, width=16).pack(side="left", padx=(2, 6))

        def add_watch() -> None:
            room = add_room_var.get().strip().upper()
            label = add_label_var.get().strip()
            if not room or not label:
                return
            if any(e["room"] == room for e in self.watch_rooms):
                self._log(f"Watch rooms: {room} is already in the list.")
                return
            self.watch_rooms.append({"room": room, "label": label})
            _save_gui_settings({"homeRoom": self.home_room, "watchRooms": self.watch_rooms})
            self._rebuild_jump_buttons()
            refresh_list()
            add_room_var.set("")
            add_label_var.set("")
            self._log(f"Watch rooms: added {room} ({label})")

        ttk.Button(add_row, text="Add", command=add_watch).pack(side="left")

        # Remove row
        def remove_selected() -> None:
            sel = listbox.curselection()
            if not sel:
                return
            idx = sel[0]
            removed = self.watch_rooms.pop(idx)
            _save_gui_settings({"homeRoom": self.home_room, "watchRooms": self.watch_rooms})
            self._rebuild_jump_buttons()
            refresh_list()
            self._log(f"Watch rooms: removed {removed['room']} ({removed['label']})")

        ttk.Button(watch_sec, text="Remove selected",
                   command=remove_selected).grid(row=2, column=0, sticky="e", padx=4, pady=(0, 4))

    def _build_audio_panel(self, frame: ttk.Frame) -> None:
        master_vol = tk.DoubleVar(value=0.05)
        filter_cutoff = tk.IntVar(value=1100)
        gain_vars = {k: tk.DoubleVar(value=v["gain"]) for k, v in DEFAULT_SOUNDS.items()}
        jitter_vars = {k: tk.DoubleVar(value=v["pitchJitter"]) for k, v in DEFAULT_SOUNDS.items()}

        audio_frame = ttk.LabelFrame(frame, text="Audio Bank")
        audio_frame.pack(fill="both", expand=True, padx=4, pady=4)

        master_row = ttk.Frame(audio_frame)
        master_row.pack(fill="x", padx=4, pady=4)
        ttk.Label(master_row, text="Master Volume", width=14).pack(side="left")
        ttk.Scale(master_row, from_=0, to=0.2, variable=master_vol,
                  orient="horizontal").pack(side="left", fill="x", expand=True, padx=6)

        filter_row = ttk.Frame(audio_frame)
        filter_row.pack(fill="x", padx=4, pady=4)
        ttk.Label(filter_row, text="Filter Cutoff", width=14).pack(side="left")
        ttk.Scale(filter_row, from_=400, to=4000, variable=filter_cutoff,
                  orient="horizontal").pack(side="left", fill="x", expand=True, padx=6)

        for key, patch in DEFAULT_SOUNDS.items():
            card = ttk.LabelFrame(audio_frame, text=key)
            card.pack(fill="x", padx=4, pady=4)
            gain_row = ttk.Frame(card)
            gain_row.pack(fill="x", padx=4, pady=2)
            ttk.Label(gain_row, text="Gain", width=8).pack(side="left")
            ttk.Scale(gain_row, from_=0, to=1, variable=gain_vars[key],
                      orient="horizontal").pack(side="left", fill="x", expand=True, padx=6)
            jitter_row = ttk.Frame(card)
            jitter_row.pack(fill="x", padx=4, pady=2)
            ttk.Label(jitter_row, text="Jitter", width=8).pack(side="left")
            ttk.Scale(jitter_row, from_=0, to=0.3, variable=jitter_vars[key],
                      orient="horizontal").pack(side="left", fill="x", expand=True, padx=6)
            ttk.Label(card, text=f"Wave: {patch['wave']}").pack(anchor="w", padx=4, pady=(0, 4))

        export_box = tk.Text(frame, height=10, wrap="none", background=UI_PANEL_BG,
                              foreground=UI_TEXT, insertbackground=UI_TEXT, relief="flat",
                              highlightthickness=1, highlightbackground=UI_BORDER)
        export_box.pack(fill="both", expand=True, padx=4, pady=(4, 2))

        def do_export() -> None:
            sounds = {k: {"gain": gain_vars[k].get(), "pitchJitter": jitter_vars[k].get(),
                          "wave": DEFAULT_SOUNDS[k]["wave"]} for k in DEFAULT_SOUNDS}
            text = build_audio_bank_export(master_vol.get(), int(filter_cutoff.get()), sounds)
            export_box.delete("1.0", "end")
            export_box.insert("1.0", text)

        def do_reset() -> None:
            master_vol.set(0.05)
            filter_cutoff.set(1100)
            for k, v in DEFAULT_SOUNDS.items():
                gain_vars[k].set(v["gain"])
                jitter_vars[k].set(v["pitchJitter"])
            export_box.delete("1.0", "end")

        btn_row = ttk.Frame(frame)
        btn_row.pack(fill="x", padx=4, pady=(0, 4))
        ttk.Button(btn_row, text="Export audio.bank.js", command=do_export).pack(side="left", padx=2)
        ttk.Button(btn_row, text="Reset defaults", command=do_reset).pack(side="left", padx=2)

    # --- Theme ---------------------------------------------------------------
    # ttk widgets ignore plain tk color options (no bg=/fg= on a ttk.Button),
    # so matching them to the Screeps dark-grey palette goes through
    # ttk.Style instead. The "clam" theme is used specifically because it is
    # one of the few built-in ttk themes that actually honors custom colors
    # on Windows -- the native "vista"/"winnative" themes largely ignore
    # ttk.Style color overrides and would silently stay the OS default.
    def _apply_theme(self, root: tk.Tk) -> None:
        root.configure(background=UI_BG)
        style = ttk.Style(root)
        style.theme_use("clam")

        style.configure(".", background=UI_PANEL_BG, foreground=UI_TEXT,
                         fieldbackground=UI_BORDER)
        style.configure("TFrame", background=UI_PANEL_BG)
        style.configure("TLabel", background=UI_PANEL_BG, foreground=UI_TEXT)
        style.configure("TLabelframe", background=UI_PANEL_BG, bordercolor=UI_BORDER)
        style.configure("TLabelframe.Label", background=UI_PANEL_BG, foreground=UI_ACCENT)
        style.configure("TButton", background=UI_BORDER, foreground=UI_TEXT,
                         bordercolor=UI_BORDER)
        style.map("TButton", background=[("active", UI_ACCENT)],
                  foreground=[("active", UI_BG)])
        style.configure("TCheckbutton", background=UI_PANEL_BG, foreground=UI_TEXT)
        style.configure("TEntry", fieldbackground=UI_BORDER, foreground=UI_TEXT,
                         bordercolor=UI_BORDER)

    # --- Logging -----------------------------------------------------------

    def _log(self, msg: str) -> None:
        ts = time.strftime("%H:%M:%S")
        self.log_text.configure(state="normal")
        self.log_text.insert("end", f"[{ts}] {msg}\n")
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    # --- Background work ----------------------------------------------------
    # Every network call runs off the Tk main thread so a slow request never
    # freezes the window. Results are handed back through a thread-safe queue
    # and applied on the main thread by _poll_work_queue (Tk is not
    # thread-safe to touch directly from a worker thread).

    def _run_async(self, fn, on_done) -> None:
        def worker():
            try:
                result = fn()
                self.work_queue.put((on_done, result, None))
            except (player_cli.UnresolvedOrderError, ScreepsAuthError,
                     ScreepsRateLimitError) as exc:
                self.work_queue.put((on_done, None, str(exc)))
            except Exception as exc:  # last resort: surface it, never crash the GUI
                self.work_queue.put((on_done, None, f"unexpected error: {exc}"))

        threading.Thread(target=worker, daemon=True).start()

    def _poll_work_queue(self) -> None:
        try:
            while True:
                on_done, result, error = self.work_queue.get_nowait()
                on_done(result, error)
        except queue.Empty:
            pass
        self.root.after(200, self._poll_work_queue)

    # --- Terrain / canvas ----------------------------------------------------

    def _draw_grid(self) -> None:
        self.canvas.delete("terrain")
        terrain = self.terrain_cache.get(self.room, "")
        for i in range(GRID * GRID):
            x, y = i % GRID, i // GRID
            code = terrain[i] if i < len(terrain) else "0"
            color = TERRAIN_COLORS.get(code, "#2b2b2b")
            self.canvas.create_rectangle(
                x * TILE_PX, y * TILE_PX, (x + 1) * TILE_PX, (y + 1) * TILE_PX,
                fill=color, outline="", tags="terrain")
        self._redraw_markers()

    def _redraw_markers(self) -> None:
        self.canvas.delete("marker")

        # Survey layer drawn first, underneath the position/destination dots,
        # and only when it matches the room currently shown — a survey of a
        # different room is stale for this canvas, not wrong, so it is kept
        # (see _render_status) but not drawn over the wrong map.
        if self.last_survey.get("room") == self.room:
            for src in self.last_survey.get("sources", []):
                self._draw_dot(src["x"], src["y"], SOURCE_COLOR, "marker", r=4)
            for min_ in self.last_survey.get("minerals", []):
                self._draw_dot(min_["x"], min_["y"], MINERAL_COLOR, "marker", r=4)
            for st in self.last_survey.get("structures", []):
                color = STRUCTURE_MINE_COLOR if st.get("my") else STRUCTURE_OTHER_COLOR
                self._draw_square(st["x"], st["y"], color, "marker")
            for c in self.last_survey.get("creeps", []):
                color = CREEP_COLORS.get(c.get("relation"), STRUCTURE_OTHER_COLOR)
                self._draw_dot(c["x"], c["y"], color, "marker", r=3)

        pos = self.last_status.get("lastObservedPos")
        if pos and pos.get("x") is not None and pos.get("room") == self.room:
            self._draw_dot(pos["x"], pos["y"], PLAYER_COLOR, "marker")
        task = self.last_status.get("task")
        if task:
            self._draw_dot(task["x"], task["y"], DEST_COLOR, "marker")
        if self.pending_dest and self.pending_dest[0] == self.room:
            self._draw_dot(self.pending_dest[1], self.pending_dest[2], PENDING_COLOR, "marker")

    def _draw_dot(self, x: int, y: int, color: str, tag: str, r: int = TILE_PX // 2) -> None:
        cx, cy = x * TILE_PX + TILE_PX // 2, y * TILE_PX + TILE_PX // 2
        self.canvas.create_oval(cx - r, cy - r, cx + r, cy + r, fill=color, outline="", tags=tag)

    def _draw_square(self, x: int, y: int, color: str, tag: str) -> None:
        self.canvas.create_rectangle(
            x * TILE_PX + 1, y * TILE_PX + 1, (x + 1) * TILE_PX - 1, (y + 1) * TILE_PX - 1,
            fill=color, outline="", tags=tag)

    def _on_nav(self, direction: str) -> None:
        try:
            neighbor = screeps_entities.neighbor_room_name(self.room, direction)
        except ValueError as exc:
            self._log(f"can't navigate {direction}: {exc}")
            return
        self.room_var.set(neighbor)
        self._load_room()

    def _rebuild_jump_buttons(self) -> None:
        for w in self.jump_frame.winfo_children():
            w.destroy()
        ttk.Label(self.jump_frame, text="Jump to:").pack(side="left")
        ttk.Button(self.jump_frame, text="Home",
                   command=self._on_jump_home).pack(side="left", fill="x", expand=True, padx=(4, 0))
        ttk.Button(self.jump_frame, text="Player",
                   command=lambda: self._on_jump_to("player")).pack(side="left", fill="x", expand=True, padx=(4, 0))
        ttk.Button(self.jump_frame, text="Protégé",
                   command=lambda: self._on_jump_to("protege")).pack(side="left", fill="x", expand=True, padx=(4, 0))

        for w in self.watch_btn_frame.winfo_children():
            w.destroy()
        for entry in self.watch_rooms:
            room = entry["room"]
            lbl = entry["label"]
            ttk.Button(self.watch_btn_frame, text=lbl,
                       command=lambda r=room: self._on_jump_to_room(r)).pack(
                side="left", fill="x", expand=True, padx=(0, 2))

    def _on_jump_to_room(self, room: str) -> None:
        self.room_var.set(room)
        self._load_room()
        self._log(f"Focused on watch target: {room}")

    def _on_jump_home(self) -> None:
        self.room_var.set(self.home_room)
        self._load_room()

    def _on_jump_to(self, target: str) -> None:
        def fn():
            return player_cli.status(client=self.client, target=target)

        def done(result, error):
            if error:
                self._log(f"{target} status lookup failed: {error}")
                return
            pos = result.get("lastObservedPos")
            if not pos or pos.get("room") is None:
                self._log(f"No known position for {target} yet (no trace sample).")
                return
            self.room_var.set(pos["room"])
            self._load_room()
            self._log(f"Focused on {target}'s last known room: {pos['room']} "
                      f"(at ({pos.get('x')},{pos.get('y')}), tick {pos.get('tick')})")

        self._run_async(fn, done)

    def _on_spawn(self, target: str) -> None:
        def fn():
            return player_cli.spawn("worker", client=self.client, issued_by="gui", target=target)

        def done(result, error):
            if error:
                self._log(f"spawn {target} refused: {error}")
                return
            self._log(f"Order sent: {result['order']['id']} spawn worker for {target}")

        self._run_async(fn, done)

    def _load_room(self) -> None:
        room = self.room_var.get().strip() or self.room
        self.room = room
        if room in self.terrain_cache:
            self._draw_grid()
            self._refresh_minimap()
            self._render_room_info()
            return

        def fetch():
            return player_cli.terrain(room, client=self.client)

        def done(result, error):
            if error:
                self._log(f"terrain load failed: {error}")
                return
            self.terrain_cache[room] = result
            self._draw_grid()
            self._refresh_minimap()
            self._render_room_info()
            self._log(f"terrain loaded for {room}")

        self._run_async(fetch, done)

    # --- Nearby rooms (mini-map) ----------------------------------------------

    def _load_atlas(self) -> None:
        def fetch():
            return player_cli.atlas_data(client=self.client)

        def done(result, error):
            if error:
                self._log(f"atlas load failed: {error}")
                return
            self.atlas_cache = result or {}
            self._refresh_minimap()
            self._render_room_info()

        self._run_async(fetch, done)

    def _on_mini_click(self, label: str) -> None:
        if label == "c":
            return
        room = screeps_entities.nearby_rooms(self.room).get(label)
        if not room:
            return
        self.room_var.set(room)
        self._load_room()

    def _on_mini_shift_click(self, label: str) -> None:
        room = screeps_entities.nearby_rooms(self.room).get(label) if label != "c" else self.room
        if not room:
            return
        if room in self.scout_rooms:
            self.scout_rooms.remove(room)
            self._log(f"Scout: removed {room} ({len(self.scout_rooms)} selected)")
        else:
            self.scout_rooms.append(room)
            self._log(f"Scout: added {room} #{len(self.scout_rooms)}")
        self._update_scout_label()
        # Redraw this cell so the yellow border updates immediately.
        if label in self.mini_canvases and room in self.terrain_cache:
            self._draw_mini(label, room)

    def _update_scout_label(self) -> None:
        if self.scout_rooms:
            self.scout_label.configure(
                text=f"Scout rooms ({len(self.scout_rooms)}): {' → '.join(self.scout_rooms)}")
        else:
            self.scout_label.configure(text="Scout rooms: none selected")

    def _on_mini_dbl(self, label: str) -> None:
        room = screeps_entities.nearby_rooms(self.room).get(label) if label != "c" else self.room
        if not room:
            return
        url = f"https://screeps.com/a/#!/room/{self.shard}/{room}"
        webbrowser.open(url)
        self._log(f"Opened {room} in browser ({self.shard})")

    def _refresh_minimap(self) -> None:
        try:
            grid = screeps_entities.nearby_rooms(self.room)
        except ValueError:
            return
        for label, room in grid.items():
            if room in self.terrain_cache:
                self._draw_mini(label, room)
                continue

            def fetch(room=room):
                return player_cli.terrain(room, client=self.client)

            def done(result, error, label=label, room=room):
                if error:
                    return  # a neighbor's terrain failing to load is not worth logging
                self.terrain_cache[room] = result
                self._draw_mini(label, room)

            self._run_async(fetch, done)

    def _draw_mini(self, label: str, room: str) -> None:
        canvas = self.mini_canvases.get(label)
        if canvas is None:
            return
        canvas.delete("all")

        terrain = self.terrain_cache.get(room, "")
        for sy in range(MINI_SAMPLE):
            for sx in range(MINI_SAMPLE):
                tx, ty = sx * GRID // MINI_SAMPLE, sy * GRID // MINI_SAMPLE
                idx = ty * GRID + tx
                code = terrain[idx] if idx < len(terrain) else "0"
                color = TERRAIN_COLORS.get(code, "#2b2b2b")
                canvas.create_rectangle(
                    sx * MINI_CELL_PX, sy * MINI_CELL_PX,
                    (sx + 1) * MINI_CELL_PX, (sy + 1) * MINI_CELL_PX,
                    fill=color, outline="")

        atlas_entry = self.atlas_cache.get(room)
        if atlas_entry:
            controller = atlas_entry.get("controller")
            owner = controller.get("my") if controller is not None else None
            border = MINI_OWNER_COLORS.get(owner, MINI_OWNER_COLORS[None])
            canvas.create_rectangle(1, 1, MINI_PX - 1, MINI_PX - 1, outline=border, width=2)
            if atlas_entry.get("hostileCreepCount"):
                canvas.create_oval(MINI_PX - 10, 2, MINI_PX - 2, 10,
                                    fill=CREEP_COLORS["hostile"], outline="")

        # Yellow border: room is in the scout selection list (number shows order).
        if room in self.scout_rooms:
            idx = self.scout_rooms.index(room)
            inset = 5 if label == "c" else 2
            canvas.create_rectangle(inset, inset, MINI_PX - inset, MINI_PX - inset,
                                    outline="#ffdd00", width=2)
            canvas.create_text(6, 6, text=str(idx + 1), fill="#ffdd00",
                               font=("TkDefaultFont", 7), anchor="nw")

        # Green border: this is the room currently loaded in the main canvas.
        if label == "c":
            canvas.create_rectangle(2, 2, MINI_PX - 2, MINI_PX - 2,
                                    outline="#44ff88", width=2)

        canvas.create_text(MINI_PX // 2, MINI_PX - 6, text=room,
                            fill=UI_TEXT, font=("TkDefaultFont", 6))

    # --- Canvas interaction --------------------------------------------------

    def _on_canvas_click(self, event: tk.Event) -> None:
        x = max(1, min(48, event.x // TILE_PX))
        y = max(1, min(48, event.y // TILE_PX))
        self.pending_dest = (self.room, x, y)
        self._redraw_markers()

        terrain = self.terrain_cache.get(self.room, "")
        code = terrain[y * 50 + x] if len(terrain) == 2500 else "0"
        kind = TERRAIN_NAMES.get(code, "unknown")
        if kind == "wall":
            self._log(f"Destination selected: ({x},{y}) — WALL, moveTo will return "
                      "ERR_NO_PATH if sent. Pick another tile.")
        else:
            self._log(f"Destination selected: ({x},{y}) — {kind} — click Goto to send")

    # --- Actions ---------------------------------------------------------

    def _on_goto(self) -> None:
        if not self.pending_dest:
            self._log("No destination selected — click the canvas first.")
            return
        room, x, y = self.pending_dest  # the room the pin was actually
        # clicked in, not necessarily the room currently shown on the
        # canvas (the operator may have navigated since clicking) or the
        # room the body is standing in -- without passing this, the engine
        # reads (x,y) as local to wherever the body already is, silently
        # misinterpreting a cross-room destination.
        ignore_creeps = self.ignore_creeps_var.get()

        def fn():
            return player_cli.goto(x, y, ignore_creeps, client=self.client, issued_by="gui", room=room)

        def done(result, error):
            if error:
                self._log(f"goto ({x},{y}) refused: {error}")
                return
            self._log(f"Order sent: {result['order']['id']} goto ({x},{y}) in {room}")

        self._run_async(fn, done)

    def _on_stop(self) -> None:
        def fn():
            return player_cli.stop(client=self.client, issued_by="gui")

        def done(result, error):
            if error:
                self._log(f"stop refused: {error}")
                return
            self._log(f"Order sent: {result['order']['id']} stop")

        self._run_async(fn, done)

    def _on_survey(self) -> None:
        def fn():
            return player_cli.survey(client=self.client, issued_by="gui")

        def done(result, error):
            if error:
                self._log(f"survey refused: {error}")
                return
            self._log(f"Order sent: {result['order']['id']} survey — "
                      "hit Refresh once it's resolved to see it drawn")

        self._run_async(fn, done)

    def _on_trace_toggle(self) -> None:
        trace = self.last_status.get("_traceActive", False)
        action = player_cli.trace_stop if trace else player_cli.trace_start

        def fn():
            return action(client=self.client, issued_by="gui")

        def done(result, error):
            if error:
                self._log(f"trace command refused: {error}")
                return
            self._log(f"Order sent: {result['order']['id']} {result['order']['type']}")

        self._run_async(fn, done)

    def _on_refresh(self) -> None:
        def fn():
            status = player_cli.status(client=self.client)
            trace = player_cli.trace(client=self.client)
            status["_traceActive"] = bool(trace.get("active"))
            status["_traceSummary"] = (
                f"{len(trace.get('samples', []))} samples retained"
                if trace.get("active") or trace.get("samples") else "no session"
            )
            status["_survey"] = player_cli.survey_data(client=self.client)
            return status

        def done(result, error):
            if error:
                self._log(f"refresh failed: {error}")
                return
            self.last_status = result
            if result.get("_survey"):
                self.last_survey = result["_survey"]
                _save_data_cache({"lastSurvey": self.last_survey})
            self._render_status()
            self._render_room_info()
            self._redraw_markers()
            self.trace_btn.configure(
                text="Stop trace" if result.get("_traceActive") else "Start trace")

        self._run_async(fn, done)

    def _on_telemetry(self) -> None:
        self._log("Requesting telemetry snapshot...")

        def fn():
            self.client.post_user_memory("_telemetryRequest", True)
            time.sleep(4)
            data = self.client.get_user_memory("telemetry")
            return data

        def done(result, error):
            if error:
                self._log(f"telemetry failed: {error}")
                return
            if not result or not isinstance(result, dict):
                self._log("No telemetry data yet (game may not have ticked).")
                return
            self._show_telemetry_popup(result)
            self._log(f"Telemetry captured at tick {result.get('tick', '?')}")

        self._run_async(fn, done)

    def _show_telemetry_popup(self, data: dict) -> None:
        win = tk.Toplevel(self.root)
        win.title(f"Telemetry — tick {data.get('tick', '?')}")
        win.configure(bg=UI_BG)
        win.geometry("620x700")

        text = tk.Text(win, wrap="word", background=UI_PANEL_BG, foreground=UI_TEXT,
                       insertbackground=UI_TEXT, relief="flat", highlightthickness=1,
                       highlightbackground=UI_BORDER, font=("Consolas", 9))
        scroll = ttk.Scrollbar(win, orient="vertical", command=text.yview)
        text.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        text.pack(fill="both", expand=True)

        lines = []
        lines.append(f"=== TELEMETRY SNAPSHOT (tick {data.get('tick', '?')}) ===")
        lines.append(f"Code rev: {data.get('codeRev', 'unknown')}")

        h = data.get("home")
        if h:
            lines.append(f"\n--- W22S24 Controller ---")
            pct = h['progress'] / h['progressTotal'] * 100 if h.get('progressTotal') else 0
            lines.append(f"RCL: {h['rcl']}  progress: {h['progress']}/{h['progressTotal']} ({pct:.1f}%)")
            lines.append(f"ticksToDowngrade: {h.get('ticksToDowngrade', '?')}")

        r25 = data.get("w22s25")
        lines.append(f"\n--- W22S25 Controller ---")
        if r25:
            lines.append(f"owner: {r25.get('owner', 'none')}  RCL: {r25.get('rcl')}  ticksToDowngrade: {r25.get('ticksToDowngrade')}")
        else:
            lines.append("(no visibility)")

        lines.append(f"\n--- Epoch & Ops ---")
        lines.append(f"epoch: {data.get('epoch')} (base: {data.get('epochBase')})")
        ops = data.get("ops", {})
        lines.append(f"maintainRoom: {ops.get('maintainRoom', 'OFF')}")
        lines.append(f"remoteRoom: {ops.get('remoteRoom', 'OFF')}  miners: {ops.get('remoteMiners', '-')}  haulers: {ops.get('remoteHaulers', '-')}")
        lines.append(f"raidTarget: {ops.get('raidTarget', 'OFF')}  claimerTarget: {ops.get('claimerTarget', 'OFF')}")

        lines.append(f"\n--- Creeps by role ---")
        creeps = data.get("creeps", {})
        for role in sorted(creeps.keys()):
            clist = creeps[role]
            ttls = [str(c.get("ttl", "?")) for c in clist]
            lines.append(f"  {role}: {len(clist)}  TTLs=[{','.join(ttls)}]")

        lines.append(f"\n--- Home economy ---")
        lines.append(f"energy: {data.get('energy', '?')}/{data.get('energyCap', '?')}")
        st = data.get("storage", {})
        if st.get("exists"):
            lines.append(f"storage: YES energy={st.get('energy', 0)}")
        elif st.get("building"):
            lines.append("storage: UNDER CONSTRUCTION")
        else:
            lines.append("storage: NONE")
        lines.append(f"ctrl-container: {data.get('ctrlContainer', 'none')}")

        ramp = data.get("ramparts", {})
        lines.append(f"ramparts: {ramp.get('built', 0)} built, {ramp.get('sites', 0)} sites, lowest={ramp.get('lowestHits', '-')}")

        towers = data.get("towers", [])
        lines.append(f"towers: {', '.join('e=' + str(t.get('energy', 0)) for t in towers) or 'none'}")

        sp = data.get("spawn", {})
        if sp:
            lines.append(f"\n--- Spawn ---")
            lines.append(f"{sp.get('name', '?')}: {sp.get('busyPct', 0)}% busy over {sp.get('windowTicks', 0)} ticks (since t={sp.get('windowStart', '?')})  {'SPAWNING ' + sp.get('spawning', '') if sp.get('spawning') else 'IDLE'}")

        lines.append(f"\n--- Remote ---")
        for src in data.get("remoteSources", []):
            ce = src.get("containerEnergy")
            lines.append(f"  source {src['id']}: {'container e=' + str(ce) if ce is not None else 'no container'}")
        lines.append(f"cumulative energy delivered home: {data.get('remoteDelivered', 0)}")

        text.insert("1.0", "\n".join(lines))
        text.configure(state="disabled")

        btn_frame = ttk.Frame(win)
        btn_frame.pack(fill="x", pady=4, padx=4)
        ttk.Button(btn_frame, text="Copy to clipboard", command=lambda: (
            self.root.clipboard_clear(),
            self.root.clipboard_append(text.get("1.0", "end")),
            self._log("Telemetry copied to clipboard.")
        )).pack(side="left")
        ttk.Button(btn_frame, text="Close", command=win.destroy).pack(side="right")

    def _on_room_scan(self) -> None:
        self._log("Requesting room scan from player...")

        def fn():
            player_cli.scan(client=self.client, issued_by="gui", force=True)
            time.sleep(4)
            data = self.client.get_user_memory("player.lastScan")
            return data

        def done(result, error):
            if error:
                self._log(f"Room scan failed: {error}")
                return
            if not result or not isinstance(result, dict):
                self._log("No scan data yet (player may not have ticked).")
                return
            scan_text = result.get("text", "(no text)")
            self._show_scan_popup(scan_text, result.get("room", "?"), result.get("tick", "?"))
            self._log(f"Room scan captured: {result.get('room', '?')} @ tick {result.get('tick', '?')}")

        self._run_async(fn, done)

    def _on_scout_start(self) -> None:
        if not self.scout_rooms:
            self._log("Scout: no rooms selected — Shift+click mini-map cells to pick rooms.")
            return
        rooms = list(self.scout_rooms)
        return_after = self.return_after_var.get()

        def fn():
            return player_cli.scout(rooms, return_after, client=self.client, issued_by="gui")

        def done(result, error):
            if error:
                self._log(f"Scout refused: {error}")
                return
            self._log(f"Scout started: {result['order']['id']} — {len(rooms)} room(s): {' → '.join(rooms)}")

        self._run_async(fn, done)

    def _on_scout_cancel(self) -> None:
        def fn():
            return player_cli.scout_cancel(client=self.client, issued_by="gui")

        def done(result, error):
            if error:
                self._log(f"Scout cancel refused: {error}")
                return
            self._log(f"Scout cancelled: {result['order']['id']}")

        self._run_async(fn, done)

    def _show_scan_popup(self, scan_text: str, room: str, tick) -> None:
        win = tk.Toplevel(self.root)
        win.title(f"Room Scan — {room} @ tick {tick}")
        win.configure(bg=UI_BG)
        win.geometry("620x500")

        text = tk.Text(win, wrap="word", background=UI_PANEL_BG, foreground=UI_TEXT,
                       insertbackground=UI_TEXT, relief="flat", highlightthickness=1,
                       highlightbackground=UI_BORDER, font=("Consolas", 9))
        scroll = ttk.Scrollbar(win, orient="vertical", command=text.yview)
        text.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        text.pack(fill="both", expand=True)

        text.insert("1.0", scan_text)
        text.configure(state="disabled")

        btn_frame = ttk.Frame(win)
        btn_frame.pack(fill="x", pady=4, padx=4)
        ttk.Button(btn_frame, text="Copy to clipboard", command=lambda: (
            self.root.clipboard_clear(),
            self.root.clipboard_append(text.get("1.0", "end")),
            self._log("Room scan copied to clipboard.")
        )).pack(side="left")
        ttk.Button(btn_frame, text="Close", command=win.destroy).pack(side="right")

    # --- Room contents rendering ---------------------------------------------
    # A basic label/value readout of whatever this surface already knows
    # about the loaded room -- no new fetch, GET or POST, of any kind.
    # Deliberately plain: a first pass meant to show the data that's
    # already here, not a final design for this panel.

    def _render_room_info(self) -> None:
        lines = [f"Room: {self.room}", ""]

        terrain = self.terrain_cache.get(self.room, "")
        if terrain:
            counts = screeps_entities.analyse_terrain(terrain)
            lines.append(f"Terrain: {counts['terrain_plains']} plain, "
                          f"{counts['terrain_swamps']} swamp, "
                          f"{counts['terrain_walls']} wall  (2500 tiles total)")
        else:
            lines.append("Terrain: not loaded yet")

        atlas_entry = self.atlas_cache.get(self.room)
        if atlas_entry:
            controller = atlas_entry.get("controller")
            if controller is not None:
                owner = "mine" if controller.get("my") else (controller.get("owner") or "unowned")
                lines.append(f"Controller: {owner}, RCL {controller.get('level', 0)}")
            else:
                lines.append("Controller: none")
            lines.append(f"Hostile creeps last seen: {atlas_entry.get('hostileCreepCount', 0)}")
            discovered = atlas_entry.get("discoveredAt")
            if discovered is not None:
                lines.append(f"First discovered: tick {discovered}")
        else:
            lines.append("Atlas: no recorded data for this room yet")

        lines.append("")
        survey = self.last_survey
        if survey.get("room") == self.room:
            lines.append(f"Survey (tick {survey.get('tick')}):")
            lines.append(f"  Sources: {len(survey.get('sources', []))}")
            lines.append(f"  Minerals: {len(survey.get('minerals', []))}")
            lines.append(f"  Structures: {len(survey.get('structures', []))}")
            lines.append(f"  Other creeps: {len(survey.get('creeps', []))}")
        else:
            lines.append("Survey: none for this room — click Survey room")

        self.room_info_text.configure(state="normal")
        self.room_info_text.delete("1.0", "end")
        self.room_info_text.insert("1.0", "\n".join(lines))
        self.room_info_text.configure(state="disabled")

    # --- Status rendering ---------------------------------------------------

    def _render_status(self) -> None:
        m = self.last_status
        age = time.strftime("%H:%M:%S")
        lines = [f"Refreshed at {age} (read on demand, not live-streamed)", ""]

        pos = m.get("lastObservedPos")
        if pos and pos.get("x") is not None:
            lines.append(f"Last observed: ({pos['x']},{pos['y']}) in {pos['room']}, "
                          f"tick {pos['tick']}")
        else:
            lines.append("Last observed position: unknown — no trace sample yet")

        task = m.get("task")
        if task:
            lines.append(f"Task: {task['type']} -> ({task['x']},{task['y']})  "
                          f"state: {task['state']}")
        else:
            lines.append("Task: none active")

        last = m.get("last")
        if last:
            lines.append(f"Last outcome: {last['state']}/{last['reason']}")

        order = m.get("order")
        result = m.get("orderResult")
        if order:
            if result and result.get("id") == order.get("id"):
                lines.append(f"Last order: {order['type']} — resolved")
            else:
                lines.append(f"Last order: {order['type']} — awaiting next tick")

        lines.append(f"Trace: {m.get('_traceSummary', 'no session')}")

        survey = self.last_survey
        if survey:
            staleness = "" if survey.get("room") == self.room else \
                f" (for {survey.get('room')}, not the room shown)"
            lines.append(f"Survey: {survey.get('room')} @ tick {survey.get('tick')}{staleness}")
            lines.append(f"  {len(survey.get('sources', []))} source(s), "
                          f"{len(survey.get('minerals', []))} mineral(s), "
                          f"{len(survey.get('structures', []))} structure(s), "
                          f"{len(survey.get('creeps', []))} other creep(s)")
        else:
            lines.append("Survey: none yet — click Survey room")

        self.status_text.configure(state="normal")
        self.status_text.delete("1.0", "end")
        self.status_text.insert("1.0", "\n".join(lines))
        self.status_text.configure(state="disabled")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    _startup_settings = _load_gui_settings()
    parser.add_argument("room", nargs="?", default=_startup_settings.get("homeRoom", HOME_ROOM))
    parser.add_argument("--shard", default="shard1")
    args = parser.parse_args()

    root = tk.Tk()
    PlayerGUI(root, args.room, args.shard)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
