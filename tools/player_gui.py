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
from pathlib import Path
from tkinter import ttk

sys.path.insert(0, str(Path(__file__).parent))

import player_cli
import screeps_entities
from screeps_api import ScreepsAuthError, ScreepsRateLimitError

# Local-only window state (size/position), never committed -- same pattern
# as tools/room_discovery.py's seen-rooms file: best-effort, never raises.
WINDOW_STATE_PATH = Path(__file__).parent / "player_gui_window_state.json"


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

TILE_PX = 10
GRID = 50
CANVAS_PX = TILE_PX * GRID

# Mini-map thumbnails: a downsampled 10x10 grid of samples (nearest-tile,
# not averaged -- an overview doesn't need to be exact) drawn at 5px per
# sample, so each thumbnail is 50x50px. Full-resolution 2500-rectangle
# thumbnails would be both visually pointless at this size and measurably
# slower to draw nine of.
MINI_SAMPLE = 10
MINI_CELL_PX = 5
MINI_PX = MINI_SAMPLE * MINI_CELL_PX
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
        self.pending_dest: tuple[int, int] | None = None
        self.last_status: dict = {}
        self.last_survey: dict = {}

        root.title(f"Player Surface — {room}")
        self._apply_theme(root)

        # Only the root's single cell needs a weight here -- main itself
        # carries the real layout weights below, so its own growth is what
        # lets every panel inside it actually resize with the window.
        root.columnconfigure(0, weight=1)
        root.rowconfigure(0, weight=1)

        main = ttk.Frame(root, padding=8)
        main.grid(row=0, column=0, sticky="nsew")
        # Column 0 (canvas) is a fixed-size room view and does not stretch.
        # Column 1 (controls/panels) absorbs any extra width. Among its rows,
        # only the feedback log (row 3) absorbs extra height -- the room
        # selector, buttons and status panel stay their natural size.
        main.columnconfigure(0, weight=0)
        main.columnconfigure(1, weight=1)
        main.columnconfigure(2, weight=0)
        main.rowconfigure(0, weight=0)
        main.rowconfigure(1, weight=0)
        main.rowconfigure(2, weight=0)
        main.rowconfigure(3, weight=1)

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
        canvas_frame.rowconfigure(1, weight=0)

        ttk.Button(canvas_frame, text="▲", width=3,
                   command=lambda: self._on_nav("north")).grid(row=0, column=1)
        ttk.Button(canvas_frame, text="◀", width=3,
                   command=lambda: self._on_nav("west")).grid(row=1, column=0)
        ttk.Button(canvas_frame, text="▶", width=3,
                   command=lambda: self._on_nav("east")).grid(row=1, column=2)
        ttk.Button(canvas_frame, text="▼", width=3,
                   command=lambda: self._on_nav("south")).grid(row=2, column=1)

        self.canvas = tk.Canvas(canvas_frame, width=CANVAS_PX, height=CANVAS_PX,
                                 background=UI_BG, highlightthickness=1,
                                 highlightbackground=UI_BORDER)
        self.canvas.grid(row=1, column=1)
        self.canvas.bind("<Button-1>", self._on_canvas_click)

        # --- Room selector ------------------------------------------------
        top = ttk.Frame(main)
        top.grid(row=0, column=1, sticky="ew")
        ttk.Label(top, text="Room:").pack(side="left")
        self.room_var = tk.StringVar(value=room)
        ttk.Entry(top, textvariable=self.room_var, width=10).pack(side="left", padx=4)
        ttk.Button(top, text="Load room", command=self._load_room).pack(side="left")

        # --- Buttons ------------------------------------------------------
        btns = ttk.Frame(main)
        btns.grid(row=1, column=1, sticky="ew", pady=4)
        ttk.Button(btns, text="Goto selected", command=self._on_goto).pack(fill="x")
        ttk.Button(btns, text="Stop", command=self._on_stop).pack(fill="x", pady=2)
        ttk.Button(btns, text="Survey room", command=self._on_survey).pack(fill="x")
        ttk.Button(btns, text="Refresh", command=self._on_refresh).pack(fill="x", pady=2)
        self.trace_btn = ttk.Button(btns, text="Start trace", command=self._on_trace_toggle)
        self.trace_btn.pack(fill="x", pady=2)
        self.ignore_creeps_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(btns, text="Ignore creeps when pathing",
                         variable=self.ignore_creeps_var).pack(fill="x")

        # --- Status panel ---------------------------------------------
        status_frame = ttk.LabelFrame(main, text="Status")
        status_frame.grid(row=2, column=1, sticky="ew", pady=4)
        self.status_text = tk.Text(status_frame, width=36, height=10, state="disabled",
                                    background=UI_PANEL_BG, foreground=UI_TEXT,
                                    insertbackground=UI_TEXT,
                                    relief="flat", highlightthickness=1,
                                    highlightbackground=UI_BORDER)
        self.status_text.pack(fill="both")

        # --- Feedback / command log --------------------------------------
        log_frame = ttk.LabelFrame(main, text="Feedback")
        log_frame.grid(row=3, column=1, sticky="nsew")
        log_frame.columnconfigure(0, weight=1)
        log_frame.rowconfigure(0, weight=1)
        self.log_text = tk.Text(log_frame, width=36, height=14, state="disabled",
                                 background=UI_PANEL_BG, foreground=UI_TEXT,
                                 insertbackground=UI_TEXT,
                                 relief="flat", highlightthickness=1,
                                 highlightbackground=UI_BORDER)
        self.log_text.pack(fill="both", expand=True)

        # --- Nearby rooms (mini-map) --------------------------------------
        # A 3x3 of small terrain thumbnails: the loaded room plus its full
        # neighborhood (screeps_entities.nearby_rooms), tinted by whatever
        # Memory.roomAtlas already knows about a room -- a room nobody has
        # physically visited just shows plain terrain, no guessing. Entirely
        # GET-backed (room-terrain + a memory read), same budget category as
        # everything else on this surface; see tools/CONTROL_SURFACE_PLAN.md
        # Tranche P3.
        mini_frame = ttk.LabelFrame(main, text="Nearby rooms")
        mini_frame.grid(row=0, column=2, rowspan=6, padx=(8, 0), sticky="n")
        for i, label in enumerate(MINI_LABELS):
            r, c = divmod(i, 3)
            mini_canvas = tk.Canvas(mini_frame, width=MINI_PX, height=MINI_PX,
                                     background=UI_BG, highlightthickness=1,
                                     highlightbackground=UI_BORDER)
            mini_canvas.grid(row=r, column=c, padx=1, pady=1)
            mini_canvas.bind("<Button-1>", lambda _e, lbl=label: self._on_mini_click(lbl))
            self.mini_canvases[label] = mini_canvas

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
        if self.pending_dest:
            self._draw_dot(self.pending_dest[0], self.pending_dest[1], PENDING_COLOR, "marker")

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

    def _load_room(self) -> None:
        room = self.room_var.get().strip() or self.room
        self.room = room
        if room in self.terrain_cache:
            self._draw_grid()
            self._refresh_minimap()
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

        self._run_async(fetch, done)

    def _on_mini_click(self, label: str) -> None:
        if label == "c":
            return
        room = screeps_entities.nearby_rooms(self.room).get(label)
        if not room:
            return
        self.room_var.set(room)
        self._load_room()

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

        canvas.create_text(MINI_PX // 2, MINI_PX - 6, text=room,
                            fill=UI_TEXT, font=("TkDefaultFont", 6))

    # --- Canvas interaction --------------------------------------------------

    def _on_canvas_click(self, event: tk.Event) -> None:
        x = max(1, min(48, event.x // TILE_PX))
        y = max(1, min(48, event.y // TILE_PX))
        self.pending_dest = (x, y)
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
        x, y = self.pending_dest
        ignore_creeps = self.ignore_creeps_var.get()
        room = self.room  # the room currently loaded/shown on the canvas,
        # not necessarily the room the body is standing in right now --
        # without passing this, the engine reads (x,y) as local to wherever
        # the body already is, silently misinterpreting a cross-room click.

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
            self._render_status()
            self._redraw_markers()
            self.trace_btn.configure(
                text="Stop trace" if result.get("_traceActive") else "Start trace")

        self._run_async(fn, done)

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
    parser.add_argument("room", nargs="?", default="W23S24")
    parser.add_argument("--shard", default="shard1")
    args = parser.parse_args()

    root = tk.Tk()
    PlayerGUI(root, args.room, args.shard)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
