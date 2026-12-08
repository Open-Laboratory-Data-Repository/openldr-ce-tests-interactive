# openldr-ce-tests-interactive

A page that shows a checklist run live, and a runner that starts Claude or Codex on a checklist.

The page watches two kinds of run: the OpenLDR CE computer-use run that the openldr_ce kit writes into
`~/cli-run`, and the runs that `ti run` makes. You see the current row and its time limit, the scores,
every row by state, the latest verdicts, the evidence for each row and, for a `ti run`, the agent's
own activity.

This is stage 3 of 7. You start runs from the command line. While a `ti run` is going, its page can
pause, resume, skip a row, send the agent a note, or stop it (see "Controls on the page"). On any run,
the kit run too, you can give a row your own verdict with a remark and pictures (see "Your verdicts").
The kit folder stays read only.

## Needs

Node 24 or later. No packages to install.

## Test

```bash
npm test
```

## Commands

| Command | What it does |
|---------|--------------|
| `ti serve` | Serves the page. See "The page" below. |
| `ti run <checklist folder> --agent claude\|codex [--model <id>] [--keep-raw]` | Makes a run folder and runs the checklist, one section at a time. |
| `ti resume <run folder> [--keep-raw]` | Goes on with a stopped, paused or failed run that can be resumed. |
| `ti stop <run folder>` | Asks the run's runner to stop. It stops the agent and keeps the run resumable. |
| `ti status` | Lists the runs, whether their runner is alive, how many rows are scored, and the locks. |
| `ti unlock <key>` or `ti unlock --stale` | Frees locks by hand, after you type `yes`. |
| `ti probe claude\|codex [--model <id>] [--checklist <folder>]` | Checks that the agent starts with only the setup it is given. |
| `ti admit <row>` | Used by the agent itself, from inside a run, before it starts a row. |

`ti` here means `node bin/ti.mjs`.

Exit codes of `ti run` and `ti resume`: 0 finished, 1 failed (a section unfinished after two tries,
or broken results), 2 stopped by you, 3 a root row failed, 4 the tester filled "Stopped at", 5 paused
because the kit run is going, 6 a process outlived the agent (the locks stay held; see below).

## Running a checklist

```bash
node bin/ti.mjs probe claude --checklist checklists/smoke
node bin/ti.mjs run checklists/smoke --agent claude
```

The probe uses the run settings of the checklist it is given, and `ti probe` uses
`checklists/openldr-ce` by default. So probe with the checklist you are about to run.

`checklists/smoke` is a three-row checklist that stays inside its run folder. Use it to check the
runner. `checklists/openldr-ce` is the full OpenLDR CE checklist.

Before it starts anything, `ti run` refuses when the agent's probe has not passed for that model, when
the kit run is going (for a checklist that uses the shared environment), or when the environment is
not ready. These refusals make no run folder and take no lock.

Each section runs as one agent session. A section that stops before its rows are scored is tried once
more, with a note to check what the first try changed. A try that you stopped, or that the kit run
interrupted, does not count as one of the two.

### The run folder

Each run gets its own folder in `~/tests-interactive/runs`, named by date, time, checklist and agent.
It holds everything the run reads and writes:

| File | What it is |
|------|------------|
| `run.json` | The run's state, its model, the runner's process, and each section's tries. |
| `checklist.md`, `settings.json`, `brief.md`, `section-prompt.md` | The checklist as it was when the run started. The agent's copy has no earlier verdicts. |
| `results.md`, `progress.log`, `evidence/` | What the agent writes, as in the kit. |
| `events.jsonl` | The agent's activity, cleaned before it is written. The page reads this. |
| `runner.txt` | The runner's own notes. |
| `raw/` | Only with `--keep-raw`: the agent's output, line by line. A line the secret check flags, or one too long to check, is replaced with a marker. The check looks for token-shaped values, so it can miss one it does not recognise. Claude's IDs look like tokens to the check, so most Claude lines become markers. Private to you. Never served. |

The full checklist, with the earlier verdicts, goes to `~/tests-interactive/operator/<run>`, which the
agent is never pointed at. Your own verdicts on the run are kept there too (see "Your verdicts").

### Agent homes and the probe

Each agent runs with its own config folder in `~/tests-interactive/agent-home/<agent>`. It starts out
with only a copy of your sign-in, so none of your own instructions, memory, hooks, plugins or MCP
servers load into a run. The agent then writes its own state there as it runs. The folder is private
to you, and the sign-in copy is never written into a run folder or shown on the page.

The agent may refresh its copy of the sign-in by itself. Before each run, your own sign-in file
replaces the copy only when yours is newer. If the agent says it is signed out, sign in again with
that agent as usual; the next run copies the fresh sign-in.

`ti probe` starts the agent once in that home and checks that it sees only the setup the checklist
gives it. A run refuses until the probe passes for the agent and the model it will use. Each agent
home keeps one probe result: probing a different model with `--model` replaces the earlier pass, so
probe the default again afterwards.

### Locks

A run that uses a shared environment (folders and ports named in `settings.json`) takes a lock on each
before it starts, all at once. Every run also holds a lock on itself. Locks live in
`~/tests-interactive/locks`. A finished, failed or stopped run frees its locks. A run paused for the
kit run keeps them, so `ti resume` can go on with the same environment.

A lock never ends by itself. If a runner dies, its locks stay held and `ti status` shows them as stale.
`ti resume` on that run takes them back. `ti unlock --stale` frees them by hand. Both refuse while any
process of the run is still alive: the runner, the agent, or anything the agent started.

The lock files are changed under a small mutex file, `.mutex`, in the locks folder. If a `ti` command
is killed while it holds it, the others wait and then refuse. Stop every `ti` command, then delete
`~/tests-interactive/locks/.mutex` by hand.

### Stopping a run

`ti stop <run folder>` sends the runner a stop. The runner stops the agent's whole process group:
first a polite signal, then a hard one after a short wait. The run is saved as stopped and resumable.
Ctrl-C on `ti run` or `ti resume` does the same, and so does closing the terminal.

`ti resume` and `ti stop` take a folder under the runs root. A link to it is fine: the run keeps
one name, so it never holds two sets of locks.

The check that a process group is still the run's and the signal sent to it are two separate Linux
calls. A process could in principle end and its number be reused between them. The runner checks the
process's start time to keep this small, but it cannot rule it out.

If a process outlives the agent, the run stops with code 6 and keeps its locks. `ti status` shows the
run's state and its locks. The processes themselves, each with its PID and start time, are listed under
`survivors` in the run's `run.json`. End them yourself, then use `ti resume`.

### Controls on the page

A `ti run` that is still going can be steered from its page. The Pause and Stop buttons sit beside the
scores. The current row's "..." menu holds Show row, Send note to agent and Skip row. The buttons show
only while the run is running or paused. Each one writes a request to `control/requests.jsonl` in the
run folder. The runner acts on it and writes each step to `control/applied.jsonl`. "Requests to the
agent" on the page lists them with their state: being applied, waiting for the row to end, applied,
delivered, refused (with the reason), not delivered, uncertain, or not taken (sent as the run ended).

| Control | What happens | Mark in `control/marks.jsonl` |
|---------|--------------|-------------------------------|
| Pause after the row | The agent finishes the current row, then stops. The run is saved as paused. | none |
| Resume | The run goes on, in the same agent session when its ID was captured. | none |
| Send note to agent | Claude gets the note at once, in the current row. Codex gets it when the next row starts. | `helped` on the row that got it |
| Skip row | The agent leaves the row unscored and goes on with the next row. | `skip` on that row |
| Stop | The agent stops now. "Stopped at" is written in the results and `ti run` exits with 4. If a process outlives the agent, it exits with 6 and keeps the locks until the stop can finish (see Stopping a run). | none |

A page Stop is final: the run cannot be resumed. Use Pause to stop and come back later. While a run
is paused, only Resume and Stop act; a note or a skip is refused until you resume. A verdict the agent
writes for a row after it was skipped is kept as history and not counted.

### The three scores

- Agent: what the agent scored. PASS is +1, FAIL is -1, BUG and BLOCKED are 0. A skipped row is left out.
- Unattended: what the agent would have scored alone. A helped or skipped row counts as FAIL. A row that
  needs one, directly or through other rows, counts as BLOCKED, unless the agent failed it. A helped or
  skipped root row ends the count: later rows add nothing, and the page says where it stopped.
- Reviewed: the agent score with your verdicts in place of the agent's (see "Your verdicts").

The baseline line compares the unattended score with the checklist's baseline column. Both numbers
count the same rows: those whose wording matches the baseline and that have a baseline verdict, among
the rows the agent scored or you marked.

### Your verdicts

Open a row's menu (the three dots) and choose "Your verdict". Pick PASS, FAIL or BUG and write a remark;
the remark is required. You can add up to 3 pictures, PNG, JPEG or WebP, up to 10 MB each. The server
checks each picture's first bytes, not only its name. A picture opens only when you tap it.

"Change verdict" starts from your current remark and pictures and saves a new verdict; the newest
counts. A picture leaves it only when you remove it. "Withdraw verdict" takes yours back, with a remark.
The row then scores as if you had never judged it: by the agent's verdict, which another of your
verdicts can still block, and a skipped row stays outside the count. Every earlier verdict stays in the
row's history.

Your verdict never changes `results.md`, the agent score, the unattended score or what a running run
does, and it never marks a row as helped. It changes only the Reviewed score:

- It counts on any row, also one the agent never scored or that you skipped.
- Where you turn a row into FAIL that the agent had not failed, the rows that need it, directly or
  through other rows, are affected unless you gave them a verdict too. An agent PASS, BUG or GIVEN on
  such a row counts as BLOCKED, and the page marks it "Blocked by your verdict". An agent FAIL stays
  FAIL. A skipped or unscored row stays outside the count.

The "For later" list on the run page holds every remark, newest first. A remark whose row is still in
the checklist has a button to open that row; one whose row is gone says "Not in this checklist".
A later stage turns these into draft checklist rows.

Where they are kept: in their own folders, apart from the files the runner gives the agent. The agent
runs as the same user as you, so this keeps them out of its way, not out of its reach.

- A `ti run`: `review.jsonl` and the pictures in `review/`, in `~/tests-interactive/operator/<run>`.
- The kit run: in the state folder, `reviews/kit-<id>/`, one folder per kit run, named from its model and
  start time. A new kit run starts with no verdicts, and a form opened on the old run cannot save onto
  the new one: the page asks you to open the row again.

Each verdict records who set it: "local" on this computer, or your Tailscale name.

### Replay and compare

A finished, stopped or failed run keeps its events. Open a row on its page to see what the agent did
for that row, oldest first, with Show more for long rows.

"Compare runs" on the runs page puts two runs side by side, or a run and its baseline, and lists only
the rows that differ. Between two runs, a row differs when its verdict or its Via differs, and a
skipped row differs from any verdict. Against the baseline, only the matched rows are listed, by the
verdict the unattended score gives them. The page warns when the two runs use different checklists.

## The page

```bash
node bin/ti.mjs serve
```

Then open http://127.0.0.1:7090/ on this computer.

Options, with their defaults:

| Option | Default | What it is |
|--------|---------|------------|
| `--port` | `7090` | The port for both addresses. |
| `--kit` | `~/cli-run` | The kit's run folder. Read only. |
| `--checklist` | `checklists/openldr-ce` | The checklist folder: `checklist.md` and `settings.json`. |
| `--state` | `~/tests-interactive/state` | Where this tool keeps its own records (evidence releases). Made at start, private to you. Must be outside `--kit`. |
| `--evidence` | from `settings.json` | `open`, `held` or `strict`. See below. |
| `--runs` | `~/tests-interactive/runs` | The run folders of `ti run`. |
| `--operator` | `~/tests-interactive/operator` | The full checklists of those runs. |

The page opens on the kit run. "All runs" lists the kit run first, then each run folder, newest first.
A run folder's page adds the agent's activity: what it said, each tool it called, and how each call
ended. Tap a tool line to see its cleaned arguments and result. Fields the runner would not show, and
results of calls it could not show whole, stay hidden.

## Who can open it

- On this computer: http://127.0.0.1:7090/ or http://localhost:7090/.
- From your phone: the computer's Tailscale address, `http://<tailscale ip -4>:7090/`. Only devices
  of the same Tailscale person get an answer. Everyone else gets 403.
- A request that names another host is refused, so another web site cannot reach the page.
- A control, a release or a verdict is taken only from the page's own address, so another web site
  open in the same browser cannot send one.

## Evidence

The kit saves screenshots and text files for each row in `~/cli-run/evidence`. The page lists them as
"Screenshot 1", "Text evidence 1" and so on, never by file name. A file opens only when you tap it.

Text is cleaned before it is shown: passwords, tokens and keys it recognises are hidden. The cleaning
is a best guess, not a guarantee, so a secret in an unusual form can still show.

| Mode | What happens |
|------|--------------|
| `open` | Any file opens when you tap it. |
| `held` | Files of the rows named in `heldRows` are held. Each one needs a Release on the page first. |
| `strict` | Every file needs an Approve first. |

A release is for one file, at its exact version, in this run. If the file changes, or a new run
starts, it is held again. Each release is written to `releases.jsonl` in `--state`, with who released
it and when. It is never written to the kit folder.

The OpenLDR CE checklist sets `open`, because its run uses a throwaway test install. Use `held` or
`strict` when the screens may show real secrets.

## The kit folder is read only

The tool never writes to `--kit`. It refuses a `--state` folder that is `--kit` or inside it, by any
name or link, before making anything. It reads `results.md`, the progress log, the section output
files and `evidence/`. To tell whether the run is still going, it looks for the kit's runner process
working in that folder.

## Later stages

Stages 4 to 7 come later: partial runs, a quick single row, the same rows done two ways, and making
checklists. See the design:
[docs/superpowers/specs/2026-12-08-tests-interactive-design.md](docs/superpowers/specs/2026-12-08-tests-interactive-design.md).
