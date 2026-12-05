# Proposal — Player Operational Surface

Status: **proposal, not authorized**. Written in response to the planner's
"Proposed Increment — Player Operational Surface," which asked for inspection
plus a bounded implementation proposal, not implementation. The three
preflight corrections it required are closed (commit `ca775c6` on
`plan/play-model`, pushed): same-tick task identity, honest session closure
after body loss, and the H3 test cache-trap fix. 47/47 deterministic
assertions pass. The endpoint-shape question this proposal originally
flagged as open (§3) has since been resolved by a live probe against the
production account.

## 1. What this is

A way for the user — and, over Memory, a "local builder" agent — to drive
`role.player`'s existing `pGoto`/`pStop`/`pStatus`/`pTrace*` primitive without
typing console commands by hand: a Python CLI backed by a small REST bridge,
plus an optional Tkinter GUI over the same CLI functions. No new game logic.
`role.player.js` is the only thing that touches the live engine; this surface
only submits orders to `Memory.player.order` and reads back what the bot
already reports.

## 2. Hard constraint: the write budget

Confirmed from Screeps' documented rate limits (token-authenticated requests
only):

| Endpoint | Limit |
|---|---|
| `GET /api/user/memory` | 1440/day |
| `POST /api/user/memory` | **240/day** |
| `GET /api/user/memory-segment` | 360/hour |
| `POST /api/user/memory-segment` | 60/hour |
| All endpoints, global | 120/min |

240 writes/day is roughly one every 6 minutes if spent evenly. A
polling-loop design — GUI writes an order, then polls Memory every tick or
every few seconds to watch it resolve — burns through that budget in
minutes and is **ruled out**. The design below treats a write as a scarce,
deliberate action (one write per issued order, one per cancel), and leans on
**reads**, not writes, for status: six times the daily budget, and the bot
is already writing its own state to Memory every tick for free (no API call
needed to see it — see §5).

## 3. Endpoint shape — empirically confirmed

Resolved by running `probe_memory_write.py` live against the production
account (token sourced from `tools/capture_config.bat`, 2 writes + 5 reads
spent; cleaned up after itself, confirmed cleared).

- **POST body**: `{shard, path, value}`. `value` is sent as the plain JS
  value (a bare string in the probe), not pre-stringified — mirrors
  `get_user_memory`'s existing param style in `screeps_api.py`.
- **POST response**: `{"ok":1,"result":{"ok":1,"n":1},"ops":[{"expression":
  "Memory['_probe_test']= \"...\"", ...}], ...}`. The write is not applied
  to live `Memory` synchronously — the server queues it as a console-style
  expression (the `ops[].expression` field is literally
  `Memory[path] = value`), the same mechanism the console's eval box uses.
- **GET response shape**: `{"ok":1,"data":"gz:<base64 of gzip of
  JSON.stringify(value)>"}`. Needs base64-decode then gzip-decompress then
  JSON-parse — not a plain JSON value as the undocumented-shape risk had
  assumed. Absent/unset path returns `{"ok":1}` with no `data` key at all.
- **Write visibility is tick-bound, not request-bound**: a write queued at
  T is only visible to a GET once the account's room has actually ticked
  since T — confirmed not yet visible after a 3s wait, visible after a
  12s wait. There is no fixed delay to code against; it depends on the
  room's live tick cadence. **This doesn't break the design in §5.1** —
  `role.player.tick()` already runs every tick regardless, so a queued
  order lands exactly when it would be consumed anyway. It does mean the
  CLI/GUI must never treat "order not yet reflected in a GET right after
  issuing it" as an error; §5.4 covers how that's surfaced honestly.
- Clearing a key: `value: null` works (confirmed — GET returned no `data`
  for the path afterward).
- Size ceiling: not probed (would need a deliberately oversized write to
  find the edge, and nothing in this design approaches any plausible
  limit — a task/trace record is a few hundred bytes).

## 4. Survey of the offered component library

Checked `TkinterAppShell`, `TkinterThemeManager`, `TkinterWidgetTree`, and
`JobQueue` from the logic-compendium catalog.

- `TkinterAppShell` is real and online, but it's an MCP-tool-driven service:
  you `create()` a window, then `attach_surface(name, module, factory,
  config)` to import a Python module and mount a factory-built widget into
  its main container, then `launch()` blocks on the main loop — all invoked
  as MCP tool calls, not as a `pip`-installed library a standalone script
  imports. Using it would mean the GUI's window lives inside whatever
  process hosts that MCP server, not as a script you run directly, and I
  don't know that process's relationship to this project (same machine?
  always running? can it reach the live Screeps API and this repo's
  `tools/`?).
- `TkinterThemeManager` / `TkinterWidgetTree` are genuinely useful utilities
  (theme tokens, widget-tree introspection for debugging a `.py` file's
  layout) but solve problems this small GUI doesn't have yet — no multi-file
  layout to introspect, no existing theme system to match.
- `JobQueue` is shaped for LLM chat-completion jobs (`messages`, `model`,
  `options`) rather than a generic rate-limited work queue — it doesn't fit
  pacing Memory-API writes, and a 240/day budget is trivially tracked with a
  one-line counter, not a queueing service.

Recommendation: **don't reuse these for this deliverable.** Per your own
standing preference — reduce complexity only when it's free — taking on a
dependency on infrastructure whose hosting and lifetime I can't confirm is
not free. A standalone Tkinter script using only the Python standard
library (`tkinter`, already bundled with Python, zero install) is simpler,
runs anywhere, and has no integration contract to get wrong. If you'd
rather host the GUI inside that shell for a reason I'm not seeing (e.g. it's
meant to be your long-running control-room process), say so and I'll revise
this section — it's a real option, just not the default.

## 5. Proposed design

### 5.1 Order protocol (Memory shape — confirmed against the live endpoint, §3)

```
Memory.player.order = {
  id: "<uuid>",            // set by the issuer (CLI/GUI), not the bot
  type: "goto" | "stop",
  x, y,                    // goto only
  ignoreCreeps: bool,      // goto only, optional
  issuedBy: "cli" | "gui" | "builder",
  issuedAt: <epoch ms>     // wall-clock, for staleness display only
}
Memory.player.orderResult = {
  id: "<uuid>",            // echoes the order id this answers
  accepted: bool,
  reason: "" | "capability" | "invalid-target" | "superseded" | ...,
  resolvedAt: <tick>
}
```

`role.player.js` gains a small reconciliation step in `tick()`: if
`Memory.player.order` is present and its `id` hasn't been seen (track last
handled id in `Memory.player`), call the existing `pGoto`/`pStop` logic
directly (not through the console globals) and write `orderResult`, then
leave the order in place (idempotent — a bridge that retries a write it's
unsure landed won't double-submit). This is the only change to game code
this proposal requires, and it's additive: existing console commands
(`pGoto`, `pStop`, ...) keep working unchanged.

**Why an id, not just overwriting the order**: this is what gives duplicate-
submission protection and exclusive-ownership visibility for free — if the
CLI issues order `A` and the GUI issues order `B` a moment later without
seeing `A`'s result yet, `orderResult` makes it unambiguous which one the
bot actually acted on, and the bridge can show the other issuer "superseded
by <other id>" rather than silently losing an order.

### 5.2 Why reads carry the real-time burden, not writes

`role.player.js` already maintains `Memory.player` (`task`, `last`, `trace`)
every tick at zero extra API cost — it's in-memory on the live engine. One
`GET /api/user/memory` returns the entire current state: active task,
last outcome, and (if a trace is running) recent sample history. The CLI's
"status" and "refresh" operations are reads; only "goto" and "stop" are
writes. At 1440 reads/day a user polling once every 60 seconds all day
still has headroom to spare, while writes stay rare and deliberate.

### 5.3 Reused and new code

- Reused as-is: `tools/screeps_api.py`'s `_get`/`_post`/`_headers`/`_pace`/
  `_rate_limit_wait` machinery, and `get_user_memory(path)`.
- New: `post_user_memory(path, value)` on `ScreepsClient`, body shape
  confirmed in §3 (`{shard, path, value}`); `get_user_memory` gains the
  base64+gzip decode step §3 found (it currently returns the raw `data`
  string, which callers would otherwise have to decode themselves).
- New: `tools/token_source.py` — a shared loader, `load_token()`, that
  replaces `token_from_env()` as the one place every Python tool gets its
  token from. Checks `SCREEPS_TOKEN` in the environment first; if unset,
  falls back to parsing it out of `tools/capture_config.bat` (already the
  real, gitignored, never-committed source — confirmed in this
  conversation). This fixes the friction that prompted the question: today
  `capture.bat` works from any shell because it sources its own config,
  but anything going through `screeps_api.py`'s `token_from_env()` needs
  `SCREEPS_TOKEN` hand-set in that shell first. One canonical source,
  no second copy of the secret, nothing to keep in sync. `screeps_capture.py`
  and the new `player_cli.py` both switch to `load_token()`; `capture.bat`
  itself is untouched, since its own sourcing already works.
- New: `tools/player_cli.py` — a thin module exposing plain functions
  (`goto(x, y, ignore_creeps=False)`, `stop()`, `status()`,
  `trace_start(capacity=None)`, `trace()`, `trace_stop()`), each a single
  REST round-trip, each generating its own order `id`. A `__main__` block
  exposes these as CLI subcommands. The GUI imports and calls the same
  functions — one implementation, two front ends, so the CLI alone is a
  complete, independently useful deliverable even before the GUI exists.
- New: `tools/player_gui.py` — standalone `tkinter` script. Room canvas
  (fixed 50x50 grid, click-to-set-target, converts pixel click to room
  coordinate), Goto/Stop/Refresh/Trace-start/Trace-stop buttons, a status
  panel (current task, last outcome, trace summary), and a scrolling
  command log (every order issued and its eventual result, with
  wall-clock timestamps). Network calls run on a background thread so a
  slow request never freezes the window; results are marshalled back to
  the Tk main thread via `after()`.

### 5.4 Observation honesty in the GUI

Every value shown carries an explicit age/source label — "current" (this
tick's data, just read) vs. "last known, Ns ago" (bridge hasn't refreshed
since) — never presented as live when it isn't. This mirrors the task
honesty principle the rest of this project already follows: a stale status
panel that looks live is worse than one that visibly says it's stale.

A specific case this governs, confirmed in §3: right after issuing a
`goto`/`stop`, a "refresh" read may legitimately still show the order as
unresolved, because the write hasn't been processed by the account's next
tick yet — not an error, not a dropped order. The command log shows the
order as "sent, awaiting next tick" rather than failed, until a later read
sees `orderResult` catch up.

## 6. Out of scope (explicit)

- No new task types beyond `goto`/`stop` — this surface drives the existing
  primitive, it doesn't grow it.
- No automatic reconnection/retry loop that writes repeatedly on failure
  without a human or builder deciding to retry (budget-unsafe by design).
- No persistence of order history beyond what `Memory.player` already
  keeps — the GUI's command log is local/in-memory, not a new Memory table.
- No authentication/account-management UI — `SCREEPS_TOKEN` stays an
  environment variable set outside this tool, exactly as `screeps_api.py`
  already requires.
- The GUI is a plain script you run (`python tools/player_gui.py`), not a
  service, daemon, or anything hosted elsewhere.

## 7. Stop conditions

- S-P1 (resolved — see §3): the live probe confirmed the POST/GET shapes
  and the tick-bound write-visibility behavior §5.1/§5.4 are written
  against. No contradiction found; nothing to revise.
- S-P2: total round-trip budget (240 writes/day) proves too tight even for
  deliberate use once built → add a confirmation step or local "are you
  sure" batching before spending a write, not a silent queue.
- S-P3: `role.player.js`'s order-reconciliation step is found to interact
  badly with the console-driven path (`pGoto`/`pStop` called directly while
  an order is also pending) → the console path takes precedence; an order
  arriving while a console-issued task is active is treated as a supersede,
  same as two console calls would be.

## 8. What I need from you to proceed

1. Confirm or correct §4's recommendation to skip the logic-compendium
   Tkinter services for this deliverable.
2. Authorize §5 for implementation, or redirect anything in the design.
