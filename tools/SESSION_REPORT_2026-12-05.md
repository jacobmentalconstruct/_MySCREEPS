# Session report — 2026-12-05: the player, the drone, and the protégé

**Repo:** `jacobmentalconstruct/_MySCREEPS` (public) · **Branch:** `plan/play-model`
**Commits this session:** `9afefab` through `e7b3441` (15 commits, listed at the end)
**Who:** Jacob (`_ScreepsBRAIN` in-game, `Raithe` on GitHub) + Claude (Sonnet 5)

This is a factual account of what got built and, just as important, what was
*discovered by actually using it* — several of the most useful findings
today were bugs or gaps caught live, not designed in advance. Pair this with
the commit log above for the exact diffs.

---

## 1. The player: a second kind of creep in the colony

Before today, every creep in this colony (`sys.spawner.js`, `role.*.js`)
was autonomous workforce — the colony's own code decided what it did, every
tick, with no human or AI in the loop for individual decisions.

**`role.player.js`** (started in an earlier session, extended heavily today)
is a different kind of creep: one driven by explicit commands from outside
the game, issued over the Screeps Memory REST API rather than decided by
colony logic. Mechanically:

- `Memory.player.order` holds one pending command (`goto`, `stop`,
  `trace_start/stop`, `survey`, `spawn`, `suicide`). `Memory.player.orderResult`
  echoes back what happened, correlated by an order id.
- `reconcileOrder()` runs every tick and answers whatever order is sitting
  there, exactly once per unique id — so a command issued from outside the
  game takes effect on the next tick the server processes, with an honest
  record of whether it was accepted and why.
- An **unresolved-order guard** (`tools/player_cli.py`) refuses to overwrite
  an order the engine hasn't resolved yet, unless explicitly forced — this
  turned out to matter a lot later (see §4).

This is the "player" — the capability itself, the vocabulary a body can be
told to do. It is not tied to any one issuer.

### A hard constraint discovered, not assumed

Before writing any of this, the Memory REST endpoint's actual shape was
tested live rather than guessed: writes are **not synchronous** — they land
only once the account's room has genuinely ticked (confirmed: not visible
after 3s, visible after 12s) — and `POST /api/user/memory` is capped at
**240 requests/day**, hard. That number governs almost every pacing decision
made later in the session, including the protégé's training cadence.

---

## 2. The drone: Claude piloting a body directly

`tools/player_cli.py` and `tools/player_gui.py` are the human/Claude-facing
front ends to the player vocabulary above — one body (`player_1`), driven
by typed commands, with a Tkinter GUI for Jacob and the same functions
called directly by Claude.

What came out of actually driving it, rather than just building it:

- **A real bug found live, not in review:** the GUI and CLI were both
  writing `issuedBy: "cli"` regardless of which one actually sent the
  order — a hardcoded module constant baked into every call site. Fixed
  after noticing an order issued from the GUI was mislabeled in Memory.
- **A real bug found by using the thing, not reading the code:**
  `goto(10,10)` failed with `ERR_NO_PATH`. Investigating it (not assuming
  it was a bug) led to decoding the room's actual terrain string and
  confirming `(10,10)` really is a wall tile inside solid rock — correct
  engine behavior. But chasing that down revealed the *actual* problem:
  the GUI's terrain palette rendered "wall" and "plain" as two shades of
  near-black, visually indistinguishable. Fixed with a legible palette and
  click-to-identify terrain.
- **`doSurvey()`** — a one-shot room snapshot (sources, minerals,
  structures, other creeps classified `me`/`ally`/`hostile` — never a raw
  username, reusing the colony's existing `Memory.allies` list — and
  exits), later extended to include **self-perception**: the body's own
  hp, fatigue, carried resources, and *body parts*. That last one answered
  a question nobody had actually checked yet:

  > **The deployed drone's body is `[MOVE]` only — one part.** It cannot
  > harvest, build, carry, repair, attack, or heal, no matter what command
  > vocabulary exists, because the body itself has none of those parts.
  > This was learned by asking the drone to survey itself for the first
  > time, not by reading a spec.

### Bodies are spawn-new, not upgrade-in-place

Screeps has no mechanic to add a body part to a living creep — a body is
fixed for its lifetime. So "give the drone a different capability" can only
ever mean: spawn a new body with a different part list, let the old one
retire, and hand off.

- **`lib.playerBody.js`** (new): a small shared module holding body
  templates (`scout` = `[MOVE]`, `worker` = `[WORK,CARRY,MOVE]`, `hauler`,
  `guard`, `medic`), the room+self survey snapshot logic, and the
  spawn/suicide/history lifecycle — written once, reused by both bodies
  below instead of duplicated.
- **`pSpawn(type)` / `pSuicide()`** — spawn a new named-template body,
  retire the current one. `Memory.player.history` now logs every body this
  slot has ever held (type, spawn tick, death tick) — a running record
  that survives the body that earned it, because it lives at the Memory
  root, not on the creep (which gets wiped on death by `sys.memory.run()`).
- A quiet gap found live: the deployed drone's `ticksToLive` had dropped to
  519 with nothing surfacing it anywhere — a human only sees it by
  thinking to check. Added a "DYING SOON" flag below 150 ticks to both the
  in-game console status and the Python CLI's status print.

---

## 3. The protégé: a second, independent body — and teaching it to play

Jacob's framing for this part, close to verbatim: *"once you can possess a
drone, an Ollama-AI-possessed drone can follow you and learn from you — you
can teach it to play Screeps, like a protégé."*

This needed a real architectural decision: the player slot above was
explicitly single-operator by design (one `Memory.player.creep`, no
ownership/locking model — a deliberate earlier choice). A protégé that
coexists with the drone, rather than fighting it for the same slot, needs
its **own** slot.

- **`role.protege.js`** (new): a second, independent role under
  `Memory.protege`, its own smaller order vocabulary (`goto`, `stop`,
  `survey`, `spawn`, `suicide` — no trace), and a deliberately simpler
  movement model than the player's (no stall/deadline detection — just
  "move toward target until there"). Registered in `main.js` alongside the
  player; added to `config.js`'s `INDEPENDENT_ROLES` so it's never counted
  as colony workforce.
- **`tools/player_cli.py`** generalized to a `--target player|protege`
  flag — one CLI, either body's order bridge, instead of writing a second
  tool.

### The actual Ollama agent loop (`tools/player_agent.py`)

A local loop: survey the room → ask a local Ollama model (tool-calling) to
pick **one** action from a small fixed vocabulary (`goto`, `stop`, `wait`)
→ issue it → wait → repeat. Model used: `llama3-groq-tool-use:latest`
(4.7GB, purpose-built for structured function-calling — chosen over larger
general models specifically because this task is "emit one parseable
action," not conversational fluency).

**A real calibration finding before any of this was trusted:** a soft
"decide what to do" system prompt produced plain narration — no tool call
at all. Only an explicit "respond ONLY by calling a function" instruction
reliably produced a structured, parseable `tool_calls` response. The
system prompt had to be a firm instruction, not a conversational ask.

### Three bugs an outside audit and live testing caught before trusting this with real play

Jacob had another agent audit the implementation against his own
repositories (logic-compendium, `_TaskWORKER`, `.mapper`, others) for
reusable logic before this went live. The audit's conclusion: keep this
implementation's own Ollama tool-calling and rate-budget guard (several
alternatives in the other repos only extract text and would silently
discard `tool_calls`; no superior generic budget guard was found) — but it
caught two real, concrete bugs:

1. **The rate-budget math was wrong.** It assumed one POST per cycle; it
   doesn't account for `ScreepsClient`'s own retry-on-429 behavior (up to 3
   attempts per logical call) — the default 600s interval actually failed
   its own safety check once that was corrected. Default raised to 2160s
   for a sustained/unbounded run; a separate, correct check now prices a
   *bounded* `--cycles` run against its own total rather than an
   extrapolated daily rate (so a short supervised test isn't wrongly
   refused).
2. **A model-generated decision went almost straight to a POST.** Only an
   `int()` coercion stood between the model's output and the engine.
   `validate_decision()` now rejects an unknown action, a missing field, a
   non-integer coordinate, or anything outside the 0–49 room grid, before
   any request is issued.

Then, **live testing itself** (not code review) caught a third, more subtle
one:

3. **Every order the loop issued used `force=True`**, which disables the
   exact unresolved-order guard built in §1 — defeating its entire purpose.
   In the first live run, a `goto` order issued one cycle could have been
   silently overwritten by the next cycle's `survey` order before the
   engine ever saw it: a decision getting *cancelled*, not cleanly
   *superseding* a resolved one. Removing `force=True` restores the
   intended behavior: a new order is blocked only while the previous one
   is genuinely unresolved; once resolved, a new order properly supersedes
   it. Jacob caught this by asking "are decisions superseding or getting
   cancelled?" after watching the first live run — a question the logs
   alone didn't make obvious.

### What it actually did, and what that revealed

In the first live cycles, the model was given context on what the "mentor"
body (`player_1`) had done most recently — including that its last `goto`
to `(10,10)` had **failed** (`no-path`, the wall tile from §2). The model
picked the **exact same coordinates anyway**. The failure was stated in
prose ("outcome: failed/no-path") right next to the coordinates, and the
model copied the action, not the lesson.

Fix: the mentor-context line was rephrased from a neutral status report
into an explicit instruction — *"FAILED ... Do not repeat that exact
move"* for a failure, *"succeeded — that was a safe move"* for a success —
rather than trusting the model to infer meaning from a status word. Re-run:
2 of the next 3 decisions picked different, nearby coordinates instead of
the known-bad one. Not perfect (a small model isn't perfectly consistent),
but a clear, measured improvement from one targeted prompt change.

### Where things stand as this report was written

A **bounded, 2-hour unattended training session** is running right now in
the background (`tools/player_agent.py --cycles 24 --interval 300`,
started while Jacob is at work), with explicit, deliberately conservative
guardrails:

- **Capability scope stays at `goto`/`stop`/`wait`.** The protégé's body
  is a `scout` (`[MOVE]` only) — it cannot mine or build regardless of
  vocabulary, for the same reason the drone can't (§2). Expanding to a
  labor-capable body/vocabulary is real new engine code, deliberately
  deferred to a session where it can be reviewed rather than run
  unsupervised.
- **Provably bounded**, not open-ended: a fixed cycle count timed to the
  2-hour window, not an infinite loop.
- **Budget headroom:** worst case ~72 POSTs of the 240/day cap (30%), well
  under the 50% ceiling the loop refuses to exceed, leaving margin for
  other use of the account during the window.
- **Existing safety nets apply automatically:** the unresolved-order guard
  (§4 fix), the decision validator, and a circuit breaker that stops the
  whole run after 5 consecutive cycle failures rather than retrying
  forever.
- The scout's `ticksToLive` (~20 minutes at spawn) means it will almost
  certainly die of old age and auto-respawn multiple times during the
  2-hour window — expected, not a bug, and itself useful data:
  `Memory.protege.history` will show how many generations ran and what
  each one tried.

Transcript of every decision, survey, auto-spawn, and rejected action is
being appended to `tools/protege_log.jsonl` (gitignored — it's a runtime
artifact, not source) for review once the session ends.

---

## 4. Why this is worth sitting with

Stripped of the Screeps specifics, what exists right now is:

- A game-engine-level **capability + order bridge** (§1) that doesn't care
  who issues a command — a human via GUI, Claude via CLI, or a local LLM
  via an agent loop are all just different writers to the same Memory key,
  answered by the same engine-side code.
- A **body/capability model** (§2) that is honest about its own limits —
  "what can I even do" is answered by reading real body parts live, not by
  a config flag that could drift from the truth.
  "Upgrade" doesn't exist; only "retire and replace" does, and now that's
  logged across generations.
- A **second independent instance of all of the above** (§3), driven by a
  small local model instead of a person or Claude, deliberately
  constrained to a capability it actually has, being taught through
  *example and consequence* (what the mentor did, and whether it worked)
  rather than hand-written rules — and already showing a measurable,
  specific failure mode (copying actions without weighing stated outcomes)
  that a single, targeted prompt change measurably improved.

Every bug fixed today in this area (§2's mislabeled issuer, §2's
unreadable terrain, §3's rate-budget math, §3's unvalidated model output,
§3's bypassed order guard, §3's ignored-failure imitation) was found by
**using the thing**, not by reviewing it in the abstract — which is the
pattern worth noticing as much as any individual feature.

---

## Commits this session (oldest → newest)

```
9afefab  Add bounded proposal for the player operational surface
dd43344  Resolve the Memory endpoint-shape question in the player surface proposal
1ab7410  Fold a shared token loader into the player surface proposal
6d5e95c  Implement the player operational surface: CLI, Tkinter GUI, order bridge
50777cc  Fix order issuedBy always reporting 'cli' even from the GUI
470c81a  Add a survey (scanner) capability to the player primitive
5d605d4  Make terrain legible and name it on click, instead of a near-black blur
ee79595  Auto-place towers and perimeter ramparts, mirroring existing road/extension placement
bfb5042  Give the player's survey self-perception: body, hp, fatigue, carry
fa43748  Add player body templates, spawn/suicide, and a lifecycle history
a0cea72  Add a second, independent body (protege) and an Ollama-driven agent loop
364301e  Surface a low-ticksToLive warning in pStatus (found through real use)
1f6d10f  Fix player_agent's rate-budget math and validate model decisions before POSTing
f26a4f7  Stop bypassing the unresolved-order guard in the agent loop (found live)
e7b3441  Phrase a failed mentor outcome as an instruction, not a neutral status word
```

Full diffs: `git log 9afefab^..e7b3441 -p` in the repo, or browse each commit
on GitHub at `jacobmentalconstruct/_MySCREEPS`, branch `plan/play-model`.
