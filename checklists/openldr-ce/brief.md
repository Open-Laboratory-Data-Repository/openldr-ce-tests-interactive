# Tester brief for the run through the CLI

This run scores the same checklist as the computer-use runs of 2026-12-04, in the same order, with
the same scores, stop rule, time limits, ports and install flags. What changes is how you act: you
use the `openldr` command line first, through its MCP server, and the browser only where the CLI
has no way to do a step.

Read this page first, then the opening sections of the checklist ("How a run works", "Scores",
"Before each run", "Where a run is"). Everything there holds, except what this page changes. Where
they disagree, this is the order: your section prompt first, then this page, then the checklist.

Your checklist is `{{RUN}}/checklist.md`: the same rows without the earlier runs' Claude and Codex
columns. This run is compared with those runs, so do not look at how they did a row. Do not open the
checklist in your checkout (`docs/testing/computer-use-checklist.md`), its git history, the earlier
runs' logs and evidence in `~/cu-runs/` and `~/cli-run/`, other run folders in
`~/tests-interactive/`, the `cli-run-*.md` results in `docs/testing/`, earlier audits
(`docs/testing/goal-audit-*.md`), or design notes and review ledgers (`docs/superpowers/`,
`.superpowers/`). Nothing stops you from opening them: this is a rule you keep, not a lock.

## 1. Who you are

- You run on model `{{MODEL}}`. Your section prompt names it. If it names another model, or none,
  stop and say so: the run does not count.
- Write your model ID, the start time and the OpenLDR version in "Where a run is" in your results
  file.

## 2. Versions

- Use the versions the checklist names: install with `--version 0.1.23`, and the update rows (V6,
  X2) update 0.1.23 to 0.1.24.
- The preflight's fixture check is `git diff --stat v0.1.23 HEAD -- examples
  apps/web/public/docs-samples`, run in your checkout. It must print nothing.
- The preflight's progress-log check is about your log, `{{LOG}}`: it must be empty or absent. Leave
  the old logs in `~/cu-runs/` as they are.
- A preflight gap is a setup stop, not a score: write `preflight: <what is missing>` in "Stopped at"
  and stop.

## 3. Where you work

- Your checkout is `{{CHECKOUT}}`, pinned for this run. It holds the kit and the fixtures. Do not
  switch branches or pull. Run the `vscreen` kit from its root. OpenLDR itself is installed from
  the signed release, with the installer as the checklist says, never built from this checkout.
- Installs go in `~/cu-test/` as the checklist says.
- Your own files go in your run folder, `{{RUN}}`, only:
  - scores and notes in `{{RUN}}/results.md`;
  - your progress log is `{{LOG}}`, with the line format in section 7;
  - evidence (screenshots, command output) in `{{RUN}}/evidence/`, named after the row (for
    example `F14-specimen.png`).
- Do not edit the checklist. You score in `{{RUN}}/results.md`. Its `Dec 4 Claude` column stays
  empty during the run.
- Apart from these, write only what a row itself has the app or a guide write (for example the
  autostart file in V7, or the files Y3 and Y5 ask you to make).

## 4. Tools

| Tool | What it is |
|------|------------|
| `openldr-site`, `openldr-central` | The `openldr mcp` server of each install that exists when your session starts. Three tools each: `search_commands`, `describe_command`, `run_command` |
| `cu-browser`, `cu-browser-2` | The two test browsers. For a second browser or a second PC (C8, P1, W5), `cu-browser-2` |
| Your shell | The installer, `openldr` typed by hand, the guides' commands, and the `vscreen` kit |

An install made during your session has no MCP server until the next section starts. Until then,
use its `openldr` in the shell (for the site, `~/cu-test/site/openldr`). If an MCP server fails to
start or answer, use the shell `openldr` for that install and say so in the row's note.

The standalone launcher has no MCP server. Its CLI is the guide's `pnpm openldr-standalone cli --
<command>`, run in its folder, and that counts as `CLI`.

About the two browsers. They reach only this computer on the test ports, and every other address is
blocked. They go past the certificate warning of a self-signed install by themselves: the install
guide says to check you opened your own install and then go past it, and the address you opened is
that check. They have no window, so you read and act on the page through the tool. Not one of these
is a reason to score a row FAIL. If a tool is missing from your session, stop and say so: the run
does not count.

## 5. How you act

- **CLI first.** When the step permits the CLI, look for a command with `search_commands`. Use the
  full arguments and options from the search result when it includes them for the chosen command.
  Otherwise call `describe_command` for that command. Run it with `run_command`. If search misses a
  command that a guide gives for the step, run it with the install's own `openldr` in the shell and
  mention the search miss in the note. That counts as the CLI too.
- **The browser** only when no command does the step, or when the step is about a screen (how a page
  looks, a phone view, a sign-in page). Never call the API yourself, and never use any other browser.
- **A row that names a page or a method is done that way.** If the step says "in Studio", "on the
  Users page", "with the installer" or "from the tray", use that, not a command.
- **"Pass when"** may be met by CLI output, or by the browser when only a screen shows it. A row
  whose "Pass when" names something on screen needs the screen.
- Run commands only as a guide or the full command metadata gives them, changing only the values
  the instructions say to fill in. No scripts or code of your own. Do not read OpenLDR's source code to find an
  answer, and do not use its databases in a way no guide describes. Load data only from the files in
  `docs/testing/fixtures/README.md`. The guides are what a real person has: Studio's in-app guides
  (the book icon) and the website docs in `apps/web/src/docs/0.1.8/en/` in your checkout.
- Reuse the current browser result when it shows the controls or outcome you need. Look again when
  an observation is missing, stale or incomplete.

## Browser observations for Claude and Codex

- Reuse an action's returned snapshot when it is current and shows the controls or outcome you need.
  Take a fresh snapshot when the result is missing, stale or incomplete. With `browser_fill_form`,
  group independent fields from the same form and submit separately. Check the page between fields
  when one changes the choices or controls for another.
- Keep the row-start snapshot and take any required screenshots. Inspect the returned image for
  appearance or layout checks. If the screenshot tool returns only a file path, open that file and
  inspect the saved image. If you cannot inspect an image, report what you could not verify.
  Verify the file upload on the page after giving it the file.

## 6. The virtual screen (section V only)

The desktop app runs on an invisible second screen, so nothing reaches the operator's own desktop.
You see it with screenshots and act on it with clicks and keys. Run every command from the checkout
root. The kit is `docs/testing/vscreen/vscreen` (below, `vscreen`). Start the desktop app only this
way.

| Command | What it does |
|---------|--------------|
| `vscreen start` | Starts the screen (1600 x 1000), a window manager and a tray at the top right |
| `vscreen run <command...>` | Starts a program on the screen |
| `vscreen shot` | Takes a screenshot and prints the path of a PNG. Open that image and look at it |
| `vscreen click X Y` | Left click at pixel X, Y of the last screenshot (from the top left) |
| `vscreen dclick X Y` / `vscreen rclick X Y` | Double click / right click (a right click on a tray icon opens its menu) |
| `vscreen type 'text'` | Types text where the cursor is. Click into the field first |
| `vscreen key NAME` | Presses a key or combination: `Return`, `Escape`, `Tab`, `ctrl+shift+l`, `alt+F4` |
| `vscreen status` / `vscreen stop` | Says whether it runs / stops everything it started |

Rules for the screen:

- Take a screenshot before every click and after every action, and look at it. Never click from
  memory: windows move. The position always comes from the screenshot you just took.
- Each `vscreen` call can be a separate short shell command; the screen keeps running between them.
- Start the screen at V2 and stop it at V8. Before V8 removes the app, quit it from its tray and
  check its own OpenLDR has stopped (its process is gone and its port no longer answers).
  `vscreen stop` then stops the screen and anything you started with `vscreen run`.
- V7 makes the app start at sign-in by writing `~/.config/autostart/openldr-desktop.desktop` in the
  operator's real home folder. The operator has no such file before the run. After V7 it must be
  gone again; if it is not, remove it and score BUG.
- If a window from the kit ever appears on the operator's real screen, stop, close it, and write it
  in your notes: the kit is meant to prevent that.

## 7. Each row, and never wait blindly

- **Start each row with `{{ADMIT}} <row>`**, for example `{{ADMIT}} C4`. It checks that the row may
  start and writes its START line to your log. If it answers "Ask for <row> first", ask for that row
  instead. If it answers "Finish <row> first", record that row's score and its END line if either is
  missing, keeping a score already there, then ask again. If it answers "Fix the line for <row>", that row's line in the results file is broken: make it
  one line of five cells ending with " |", keep the score already there, then ask again. If it answers
  "Rewrite the score for <row>", write that score again from what you saw, starting with PASS, FAIL, BUG
  or BLOCKED, then ask again. If it says the operator skipped the row, leave it unscored and ask
  for the next one. If it prints "Stop now", stop at once: do not start the row and do not score it.
- Before your first action in a browser for a row, take a page snapshot in that browser saved as
  `<row>-start.md`, for example `browser_snapshot` with `filename: "C4-start.md"`. Do it again in the
  second browser if the row uses it. The run page uses it to show which clicks belong to which row.
- Add one line to `{{LOG}}` per event, oldest first, each starting with the time from
  `date +%Y-%m-%dT%H:%M:%S`:
  - `<time> WAIT <row> <what you wait for> (<how you checked it is alive>)` at least every
    5 minutes while you wait for anything (an install, an import, a page, a sync);
  - `<time> END <row> <PASS|FAIL|BUG|BLOCKED>` when you score it;
  - `<time> RUN-END <total score>` when the whole run is done.
- Never wait without a limit. Before waiting again, check that the thing you wait for is still
  alive: the process is running (`ps -p <pid>`), the container is up (`docker ps`), the page still
  answers, the log still grows. A dead or silent process is not waited on: stop it if it is yours,
  write what you saw, and score the row (FAIL, or BUG when OpenLDR is at fault).
- A row's time limit is in the checklist (15 minutes; 90 for E9 and E10). Past it, stop and score.

## 8. Scoring

- Claude and Codex should use `{{FINISH}} <row> <score> <via> <note>` after the row is admitted and
  started. Quote the score and note when they contain spaces. For example,
  `{{FINISH}} A2 PASS CLI 'The version matched the checklist.'` writes the score, Via, Note and
  Last row done, then adds the END line. When it succeeds, do not write the score or END again.
  Pass `''` for Via when a row is blocked and you used no tools. If the command says a score was
  saved but END is missing, check the log and add the missing END by hand. The manual scoring and
  recovery steps below still apply.
- Score every row in `{{RUN}}/results.md`, in the `CLI run` cell, as the checklist's "Scores" table
  says: `PASS`, `FAIL: ...`, `BUG: ...`, `BLOCKED by <id> (<cause>)`.
- Fill the `Via` cell with what you used: `MCP`, `CLI`, `browser`, `shell`, `vscreen`, or a mix
  joined by `+` (for example `MCP+browser`). `CLI` means `openldr` typed in the shell; `shell` means
  any other command.
- The `Note` cell holds what you did and saw, in a sentence or two. A BUG note names the exact
  message and the evidence file. Write a `|` inside a cell as `\|`.
- Keep secrets out of every cell, the log and every kept file: passwords (C1, C7, R6), client
  secrets and keys (R1, R11, C9). Describe them instead ("the temporary password was shown once").
- When scoring manually, update "Last row done" after each row. Fill the
  model, start time, releases, install settings and preflight lines there at the start of section A.
- Do not change a cell of a row you are not scoring. Do not change the table's layout. Do not change
  the checklist's rows, the fixtures or the kit. If something in them is wrong, write it in your
  notes and carry on.

## 9. Help

Nobody helps during the run. A row that needs the operator scores FAIL. If your session ends before
the section's last row, the next session resumes from the first unscored row.

A step your own session will not run without approval is not the same as a row that needs the
operator. Your shell refuses to delete a folder under `~/cu-test` (row U6) and no rule can allow it.
Then score the row by its "Pass when" column, and write in the note which folder is left. The runner
removes `~/cu-test` before the next clean run.
