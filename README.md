# openldr-ce-tests-interactive

A page that shows a checklist run live, and a runner that starts Claude or Codex on a checklist.

The page watches two kinds of run: the OpenLDR CE computer-use run that the openldr_ce kit writes into
`~/cli-run`, and the runs that `ti run` makes. You see the current row and its time limit, the scores,
every row by state, the latest verdicts, the evidence for each row and, for a `ti run`, the agent's
own activity.

This is stage 4 of 7. You start runs from the page, or from the command line, for the whole checklist
or only some rows (see "Starting a run"). While a `ti run` is going, its page can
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
| `ti run <checklist folder> --agent claude\|codex\|local [--model <id>] [--rows <scope>] [--reuse\|--clean] [--keep-raw] [--watch]` | Makes a run folder and runs the checklist, or only some rows, one section at a time. |
| `ti resume <run folder> [--keep-raw] [--watch]` | Goes on with a stopped, paused or failed run that can be resumed. |
| `ti stop <run folder>` | Asks the run's runner to stop. It stops the agent and keeps the run resumable. |
| `ti status` | Lists the runs, whether their runner is alive, how many rows are scored, and the locks. |
| `ti unlock <key>` or `ti unlock --stale` | Frees locks by hand, after you type `yes`. |
| `ti probe claude\|codex\|local [--model <id>] [--checklist <folder>]` | Checks that the agent starts with only the setup it is given. |
| `ti admit <row>` | Used by the agent itself, from inside a run, before it starts a row. |
| `ti finish <row> <score> <via> <note>` | Lets Claude or Codex save the current admitted row and add its END line. Quote multiword scores and notes. Use `''` for Via when a blocked row used no tools. |

`ti` here means `node bin/ti.mjs`.

`--watch` shows the two test browsers as windows on this computer's screen instead of running them headless. It needs DISPLAY or WAYLAND_DISPLAY, so start it from a terminal on the desktop. Watch, but do not click in the windows or close them. The browsers start from this repo's `tools/cu-browser`, not from the release checkout, so it works for any release.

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

### A local model as the tester

`--agent local` runs the checklist with a model on this computer, with no account and no network. The
tester is a program of this repo (`tools/local-agent/`). It asks the model at an address that speaks
the OpenAI chat format, one row per conversation, and runs the tools itself.

The settings are `run.agents.local` in the checklist's `settings.json`:

| Setting | Means |
|---------|-------|
| `model`, `url` | The model's name and the address that serves it. Both are needed. |
| `keyFile` | A file with the key for that address. It is made with a random key when missing. |
| `start`, `modelFile` | The command that starts the model engine, as a list of words, and the model's file. `{{MODEL_FILE}}`, `{{KEY_FILE}}` and `{{STATE}}` are filled in. Leave `start` out when you run the engine yourself. |
| `stage` | `a` gives the model a shell, OpenLDR's command tools and a browser it reads as a list of elements. `b` adds a picture of the page, file upload, the second browser and the desktop app's screen. See "Stage B" below. |
| `mmprojFile` | Stage B: the file that lets the model read pictures. It fills `{{MMPROJ_FILE}}` in `start`. The start is refused when the file is missing. Its size is added to the memory check. |
| `kit` | Stage B: the path of the checklist's screen kit (`vscreen`), for a desktop app. `{{CHECKOUT}}` may be used. With no kit, the model gets no screen tools. |
| `tesseract` | Stage B: the program that reads the words off a picture of the screen. Default `tesseract`, found on the path. |
| `uploadFolders` | Stage B: more folders the model may upload a file from, beside the run's checkout and evidence folder. For test files that may not be copied into the checkout. |
| `rowMinutes` | The least time a row may take. The default is 60, because a small model is slow. |
| `thinkTokens`, `maxSteps` | How much the model may think before each step, and the most steps a row may take. |
| `guides` | Folders of guides the model may read with its `read_guide` tool. |
| `context` | Headings of the checklist whose text goes to the model with every row, such as the part that names the install folder and ports. |
| `preflight` | `true` has the model do the checklist's "Before each run" part first, without a score. |

`ti probe local` starts the engine, checks that the address lists the model, asks the model for one
tool call (add 17 and 25), and stops the engine. A run refuses until that has passed for the model, the
address and the model file as they are now.

`ti run <folder> --agent local` starts the engine under the run's locks and stops it on every way out.
It holds the engine's port as a lock, so two such runs never share an engine. The start refuses when
the port is taken, or when free memory is less than the model file plus 6 GB. The engine is stopped
only by the process ID that `ti` started.

What the program does to help a small model, each a switch under `help`:

- It refuses a give-up in the first 8 steps of a row, once.
- It keeps a short journal of facts between rows (`notes.txt` in the run folder).
- It does not run the same call a third time, and says so when a result comes back the same three times.
- It asks for the proof before it accepts the first PASS of a row.

After each row the program looks at what docker runs. If the row started containers from outside the run's
folders, the row is a FAIL whatever the model scored, and the run stops there. The containers are left for you.

A row the model cannot do with stage A's tools is scored `BLOCKED by stage A (<what is missing>)`.
For each row the program writes `evidence/<row>-steps.md`: every step the model took and what came
back. Read it before you trust a PASS.

#### Stage B

Stage B gives the model what stage A scores `BLOCKED by stage A`:

| Tool | What it does |
|------|--------------|
| `see_page` | A screenshot of the page, sent to the model as a picture. For what the element list cannot show: a colour, a chart, a logo. The file is kept in the run's evidence as `<row>-page-<n>.png`. |
| `upload` | Gives the page files, after the model clicked the page's upload button. Only files in the run's checkout or evidence folder are sent. |
| `"browser": "2"` on a page tool | The second test browser, with its own sign-in. |
| `screen_start`, `screen_run`, `screen_look`, `screen_click_text`, `screen_click_at`, `screen_type`, `screen_key`, `screen_stop` | The desktop app's screen, through the checklist's kit. `screen_look` returns a picture and the words on the screen with the place of each. `screen_click_text` clicks a word from that list. Each click, key and typed text returns the screen after it. |

In stage B the score `NEEDS-STAGE-B` is gone: the model must score PASS, FAIL or BUG.

What stage B needs on this computer:

- A model that reads pictures. For Gemma on `kasi`, set `mmprojFile` and put `--mmproj`, `{{MMPROJ_FILE}}` in `start`.
  A picture goes to the engine as raw RGB with sides in multiples of 48 (`data:image/x-rgb;w=..;h=..;base64,`),
  which is `kasi`'s own form. Another engine may need another form.
- `tesseract` for the word list of the desktop screen: `sudo apt install tesseract-ocr`. Without it
  `screen_look` still returns the picture, and the model must click by position, which a small model does badly.

Only the newest picture stays in the conversation. A page screenshot is 1296 x 720 and costs Gemma about
400 tokens and 8 seconds to read (measured 2026-12-12).

In both stages the model is shown a trimmed page: parts hidden from a reader (`aria-hidden`) are left out,
and with a dialog open only the dialog is shown. The whole page is kept in the row's steps file.

Limits of stage B: `upload` refuses a file outside the run's checkout, its evidence folder and the folders
in `uploadFolders`. The other testers' browser may upload any file you can read; a small model gets less.
The screen tools were tested with a stand-in kit, not yet on a real desktop app. With the real
`tesseract` 5.5 on a drawn page (2026-12-12), dark words on a light page were read with their places;
white words on a blue button and on a red bar were not. For those the model has the picture and
`screen_click_at`.

Limits of stage A: a run of chosen rows (`--rows`) does its setup rows as written, and `--reuse` gives
the model no note about what an earlier run left. An operator's note reaches the model at the next row,
not inside the row that is running.

### Locks

A run that uses a shared environment (folders and ports named in `settings.json`) takes a lock on each
before it starts, all at once. Every run also holds a lock on itself. Locks live in
`~/tests-interactive/locks`. A finished, failed or stopped run frees its locks. A run paused for the
kit run keeps them, so `ti resume` can go on with the same environment.

One run at a time: while any run holds a lock, every other `ti run`, `ti resume` and start from the
page is refused, even when the two would share no folder or port.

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

### Clicks: what the browser itself logged

Each row has a Clicks list: the browser calls made for that row, taken from the browser tool's own
log, not from the agent's notes. `tools/cu-browser` starts the browser with `--save-session`, so each
browser writes `browser/session-<n>/session.md` and `browser-2/session-<n>/session.md` in the run
folder. Each click shows the control's name, the Playwright line that ran, and the URL after it. A
click on a control that is not on the page fails, and a failed call is not logged.

The log has no times. The brief asks the agent to start each row in each browser with a page snapshot
saved as `<row>-start.md`; a row's calls are those after its marker. A row with no click shows
"no click recorded" next to its state. A run from before this change shows "no browser log for this run".

A row can name the buttons it should click in the checklist folder's `settings.json`, as
`"clicks": { "K7": ["Save as dataset"] }`. A name with no matching click shows "not clicked: <name>".
The agent's copy of the settings leaves these names out. After each call the page shows only the URL,
without its query or `#` part, and never the page title. The Playwright line of a call that types or
sends text (typing, filling a form, uploading a file, running code) is not shown. Control names are
shown as the agent or the browser gave them, cleaned like the rest of the page.

### Replay and compare

A finished, stopped or failed run keeps its events. Open a row on its page to see what the agent did
for that row, oldest first, with Show more for long rows.

"Compare runs" on the runs page puts two runs side by side, or a run and its baseline, and lists only
the rows that differ. Between two runs, a row differs when its verdict or its Via differs, and a
skipped row differs from any verdict. Against the baseline, only the matched rows are listed, by the
verdict the unattended score gives them. The page warns when the two runs use different checklists.

## Starting a run

On the page, "Runs" has a "Start a run" link. It opens the Start screen:

- **Checklist, agent and model.** The checklists are the folders under `--checklists`. The model must
  be an ID of letters, digits and `. _ : / -`.
- **Scope.** "Whole checklist" is a full run. "Some rows" shows a chip for each section: tap it to
  take the whole section, or open "Rows of" a section to pick single rows.
- **The preview.** "Your rows" are the ones counted in the score. "Setup", dimmed, are the rows they
  need, through Needs to the end, plus the root rows. They are done first and are not counted. The
  preview is made on the server by the same code the run uses.
- **What blocks a start** shows above the button with its reason: another run going, the kit run
  busy, a missing install for Reuse, an install in the way for Clean, or a port taken by something
  else. Start stays disabled until it is gone.
- **Start run** opens the new run's page as soon as the run has passed its checks. The run carries
  on if the server stops. The checks and the checkout clone may take up to 5 minutes; after the
  clone, the run has 20 seconds to take its locks. A start stopped after its run folder was made
  leaves that folder failed, with why. One stopped during the clone can leave a half-made folder
  under the runs folder, with no `run.json`; delete it by hand.

### Reuse or Clean

- **Reuse the install** (only with some rows) keeps `~/cu-test` as it is. For each setup row the agent
  first checks its "Pass when" without doing the step. If it holds, the row is GIVEN, with a note of
  what was checked. If not, the agent does the row and scores it. Before the first row the agent
  records the version each install reports. It signs in as a full run's later sections do, with the
  sign-ins the install keeps. No password is asked for or stored.
- **Clean** starts from no install, as a full run always has. When something is in the way, the page
  lists what it would remove: the containers and named volumes of the compose projects under the
  checklist's `containersFrom` folders (`docker compose down -v`, each volume listed by name), and the
  paths its `environment.absent` names. Nothing else is ever removed.
- "Remove and start clean" asks you to confirm once more. It first checks the agent and model the
  run will use, so nothing is removed for a start that would be refused. Then it removes the list you
  saw, one item at a time. If the list as a whole changed since you saw it, nothing is removed and the
  page shows the new list. Each item is also checked again right before it goes: if that item changed, or something
  starts to block removal, the removal stops there. Items already removed stay removed, and the rest
  are left alone.
- Never removed: the desktop app, or any path in `environment.manual`. It needs `sudo`, so while it is
  there the page names it and Clean stays blocked until you remove it yourself. A folder that removal
  would need to change but you cannot, such as one a container left owned by root, or the folder
  that holds the install, is named the same way, and nothing is removed until you fix it with `sudo`.
  Removal also waits while the kit run, any `ti run`, or any lock is going, and while a process works
  inside a listed folder. Only your own processes can be seen: one run by another user, or by root,
  inside the install is not found. The open files of Docker Desktop's file sharing (`/opt/docker-desktop/bin/virtiofsd`)
  are not counted, since it keeps them open until Docker Desktop restarts and removal works anyway.
  Instead, a running container outside the removal whose bind mount is inside the install, or holds it,
  blocks it. This holds only when docker connects to that Docker Desktop's own socket. When the bind
  mounts cannot be listed, or docker connects elsewhere, the file sharing's open files count as usual. It is not offered while a lock port is taken by something other than the
  install's own containers, because removing the install would not free it.
- Each removal step is written to `removals.jsonl` in `--state`, with its time and exit code. A last
  "done" line lists what still stands in the way afterwards, and the server log says whether the
  removal was done, finished with something left, or stopped. What is left is also shown on the page.
  If anything is left, the run does not start.

### From the command line

```bash
node bin/ti.mjs run checklists/openldr-ce --agent claude --rows C1,C4 --reuse
```

`--rows` takes section letters and row IDs, comma separated: `C`, `C1,C4`, `B,C2`. Without it, the
whole checklist. `--reuse` and `--clean` are as above; without either, a run is Clean. `--clean` on
the command line never removes anything: it refuses when something is in the way. The run folder
records the scope, the setup rows and the choice, so `ti resume` keeps them.

When one of its checks refuses the start, `ti run` prints why and exits with 1. The page shows that
text. Most refusals make nothing. Two come after the run folder is made, so they leave it marked
failed in the runs list: locks another run holds, and an install or kit run that changed while the
run was being set up.

A partial run's page shows its scope, groups the setup rows apart, and greys the rows outside it.
Its scores count only your rows ("of 5 rows"), and a baseline comparison says how many rows it
covers.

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
| `--checklists` | `checklists` | The checklists the Start screen offers. |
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
- A request that names another host is refused, so another web site cannot reach the page. That
  includes the computer's MagicDNS name (`name.tailnet.ts.net`): use the Tailscale IP address. The
  refusal says which address to open.
- A control, a release or a verdict is taken only from the page's own address, so another web site
  open in the same browser cannot send one.

## Evidence

The kit saves screenshots and text files for each row in `~/cli-run/evidence`. The page lists them as
"Screenshot 1", "Text evidence 1" and so on, never by file name. A file opens only when you tap it.

Nothing tells the page when the agent has finished writing a file. So a file is listed only once it
has not changed for 2 seconds, and a file that grows while it is opened says "This file is still
being written". Both are guesses: an agent that pauses for more than 2 seconds in the middle of a
file can still show a partial file. Open it again later to see the rest. A file dated at least 2
seconds ahead of this computer's clock is listed at once, since a write sets its time to now. This is
a guess too: a clock change during a write can make an unfinished file look old or far ahead.
A link in the evidence folder is never listed.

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

Stages 5 to 7 come later: a quick single row, the same rows done two ways, and making checklists. See the design:
[docs/superpowers/specs/2026-12-08-tests-interactive-design.md](docs/superpowers/specs/2026-12-08-tests-interactive-design.md).
