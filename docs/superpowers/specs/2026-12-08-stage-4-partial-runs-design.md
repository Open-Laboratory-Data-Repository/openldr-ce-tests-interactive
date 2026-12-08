# Stage 4: partial runs, started from the page

Parent design: `docs/superpowers/specs/2026-12-08-tests-interactive-design.md`, "Stage 4: partial
runs". This document adds what the operator decided on 2026-12-08 and the calls made for them.
Stage 3 (operator verdicts) is merged on main at 5010c77.

## Why

The operator follows and steers runs from a phone, over Tailscale, while everything runs on the Linux
PC. Today a run can only be started by typing `ti run` on the PC, and only for the whole checklist
(197 rows for OpenLDR, many hours). To check a few rows, or a fix to one section, the operator wants
to pick those rows on the page, see what they pull in, and start the run there.

## Goals

- A Start screen on the page: agent, model, scope (whole checklist, sections, or single rows), a
  scope preview, reuse or clean, and a Start button.
- The scope preview of the parent design: the chosen rows, and apart from them the setup rows they
  need, through Needs to the end, plus the root rows.
- Reuse: keep the install in `~/cu-test` as it is. For each setup row the agent first checks its
  "Pass when"; if it holds, the row is GIVEN.
- Clean: start from no install. If one is there, the page lists what it would remove and removes it
  only after the operator confirms.
- The same scope and switch on the command line: `ti run <checklist> --agent ... --rows <scope>
  --reuse|--clean`.

## Non-goals

- A quick single row typed on the page (stage 5).
- Two runs at once. One run at a time stays the rule, as today.
- Removing the desktop app. It needs `sudo`; the page says so and leaves it to the operator.
- Choosing which install to reuse. `~/cu-test` is the only install place the OpenLDR checklist knows.

## Anti-goals

- The page removes something the operator did not see in the list they confirmed.
- Removal or a start while the kit run in `~/cli-run`, or another run, is going.
- A partial run's number compared with a whole run's baseline as if it covered the same rows.
- Any change to the kit, `~/cli-run`, or `openldr_ce`.

## Approaches

How the Start button starts the agent:

1. **The server starts `ti run` as its own process (picked).** The same command the operator would
   type, detached from the server, with the same locks and checks. A server restart leaves the run
   going, and the page finds it again through the run folder, as it does now. It reuses the runner
   that stages 2a and 2b tested.
2. The runner inside the server process. One process to manage, but stopping or updating the server
   stops the run, and the runner's locks and owner records were built for their own process.
3. The page only builds the command and the operator pastes it into a terminal. Smallest, but it
   still needs a terminal, which is what the operator wants to avoid.

The operator approved approach 1 with the rest of this design.

## The Start screen

Reached from "Runs" on the page, with a "Start a run" button.

```
Start a run
Checklist   [OpenLDR CE ▾]
Agent       [Claude ▾]  Model [claude-sonnet-5-5]
Scope       ( ) Whole checklist  (•) Some rows
            [A] [B] [C] ... section chips; tap a section to pick it, or open it to pick rows
Install     (•) Reuse ~/cu-test   ( ) Clean
--- Preview ---
Your rows (5): C1 C2 C3 C4 C5            counted in the score
Setup (8, dimmed): A1 A2 A3 A4 A5 B1 B2 B4   not counted
Reuse: each setup row is checked first; it is GIVEN if its "Pass when" holds.
[Start run]
```

- Checklists are the folders the server already knows (`checklists/`). Agent and model default to the
  checklist's settings.
- Scope by section chips, and by single rows inside an opened section. "Whole checklist" is the same
  as today's full run.
- The preview is computed on the server from the checklist, every time the scope changes, by the
  same code the run uses. Setup rows: every row the chosen rows need, through Needs to the end,
  plus every root row; no duplicates, checklist order. A chosen row that is also needed by another
  chosen row stays a chosen row.
- A Needs entry that names no row, names a later row, or makes a loop stops the preview with the
  reason, and Start is disabled. (The checklist reader already refuses these for the whole file, so
  in practice this shows only for a broken checklist.)
- What blocks a start is shown above the button with its reason, and Start is disabled: a run already
  going, the kit run busy, an install missing for Reuse, an install present for Clean (with the
  removal offer, below), or a port in the run's lock taken by something else.
- Start returns at once with the new run's ID, and the page opens that run. The run then shows its
  first events as today.

## Reuse and clean

- **Reuse** needs `~/cu-test` to exist. The "absent" checks of the environment are skipped; the port
  and folder locks are kept. The prompt for each section tells the agent which rows are setup rows,
  and that for each it must first check "Pass when" without doing the step: if it holds, write
  GIVEN with a note of what it checked; if not, do the row as written and score it.
- **Clean** needs every "absent" path gone and no container from `~/cu-test`, as a full run does
  today. Setup rows are done as written.
- **Signing in under Reuse (operator's choice).** The agent uses the sign-ins the install keeps, as
  the later sections of a full run do: the CLI login in `~/.config/openldr` and the browser's own
  session. No password is asked for, passed or stored. A row the agent cannot sign in for is FAIL
  with "needs the operator", by the existing rule.
- **Reuse needs some rows (my call).** Reuse with "Whole checklist" is not offered: with no setup
  rows it would only skip the absent checks, and A2 would install over an existing install while the
  score looked comparable with the baseline.
- **Ports under Reuse (my call).** A port of the run's lock that answers is the reused install's own
  when a container under `containersFrom` publishes it; that does not block. Any other answering port
  blocks, as today.
- **The section A preflight (my call).** Clean runs it as today (A1 to A5 are setup rows, done as
  written). Reuse skips it; instead, before the first row, the agent records in "Where a run is" the
  version each install in `~/cu-test` reports, so every score says what it was checked against.

### Removing the install for Clean

When Clean is chosen and the environment is not clean, the page shows the list, built on the server
from what is there now:

```
To start clean, these will be removed:
- Containers and volumes of the compose projects in ~/cu-test/site and ~/cu-test/central
  (docker compose down -v, as the install guide's "Remove OpenLDR from this server" says)
- Folders: ~/cu-test, ~/.local/share/openldr, ~/.config/OpenLDR Desktop, ...
Not removed: the desktop app (needs sudo). Remove it yourself, then check again.
[Remove and start clean]   [Cancel]
```

- Only what the checklist's `environment.absent` names, and the compose projects found under its
  `containersFrom` folders, are ever removed. Nothing else.
- The list carries a token (a hash of what it shows). The confirm sends it back; the server builds
  the list again and refuses with 409 if it differs, so what is removed is what was shown.
- Refused while the kit run is busy, while any `ti run` is going, or while any lock is held.
- Each step is written to the server log and to a removal record in the state folder: what ran, its
  exit code, what is left. If anything is left, the run does not start and the page shows what is
  left.
- A desktop app that is installed is not removed. A new checklist setting, `environment.manual`,
  names what blocks Clean but is never removed (for OpenLDR, the app's install path from the web
  guide, filled in during planning). The page names what it found, and Clean stays blocked until it
  is gone (my call: no setting names the app today).
- Removal refuses while a process still uses what it would remove: a process whose working folder
  or open files are under a listed folder, or a live virtual screen holding `/tmp/.X99-lock` (its
  PID alive). The page names the process (my call).

## Scores and the page during the run

- Rows outside the scope and outside setup are "out of scope": greyed, outside all three scores, as
  the parent design says.
- Setup rows show in a "Setup" group, dimmed, outside the scope's score. A setup row that scores FAIL
  or BUG blocks the chosen rows that need it, through the existing Needs rules (BLOCKED, and for a
  root row the stop rule).
- GIVEN is already a known value outside every score.
- The score line reads "of 5 rows" for a scope of 5. Every baseline comparison says how many rows
  it covers, as today ("compares 5 of 197 rows").
- Compare between a partial run and another run works on the rows both scored, as today.

## The command line

`ti run <checklist> --agent claude|codex [--model <id>] [--rows <scope>] [--reuse | --clean]`

- `--rows` takes section letters and row IDs, comma separated: `C`, `C1,C4`, `B,C2`. Without it, the
  whole checklist.
- `--reuse` and `--clean` as above. Without either, `--clean`, as today. `--clean` on the command line
  never removes anything; it refuses as today. Removal is only offered on the page, with confirm.
- The run folder records the scope, the setup rows and the switch, so `ti resume` keeps them, and the
  page shows them.

## Who can start

Starting a run and removing an install are writes, so they follow the stage 2b rules: only from the
page's own address (origin check), only from this computer or the same Tailscale person, and the
run records who started it ("local" or the Tailscale name).

## Constraints

- Node 24, ES modules, no new dependencies. The page stays React and shadcn in `web/ui`.
- One run at a time, the existing locks, the kit-busy check, and the agent homes as today.
- The sign-in copies in the agent homes never appear in anything served, logged or recorded.
- Docker is used only through `docker compose down -v` in the listed project folders and the existing
  read-only container listing.

## Left to the builder

- Where the Start screen sits in the menu and how the chips look, within the existing page style.
- How the scope is passed to the section prompt (a list in the existing template is enough).
- How the detached `ti run` is started (spawn with `detached`, stdio to a log in the run folder).
- How the server finds the new run's ID (the run folder it creates).
