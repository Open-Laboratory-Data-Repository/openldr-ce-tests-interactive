# openldr-ce-tests-interactive: design

Date: 2026-12-08. Status: approved by the operator and agreed by Codex (relay #1197) on 2026-12-08.

## Why

The operator runs the OpenLDR CE computer-use checklist (197 rows) with AI testers. Claude and
Codex each scored 173 on 2026-12-04. A second run, driven by Claude Sonnet 5.5 through the
`openldr` CLI over MCP, started on 2026-12-08 from `~/cli-run`, using the kit in
`openldr_ce/docs/testing/cli-run/`.

Watching that run is hard. The only live view is the progress log (START, WAIT and END lines)
and `cu-watch`. The tester runs as plain `claude -p`, so its own words appear only when a
section ends. In the operator's words, they want "a better way of me monitoring it... Like what
is asked, what it does, the score etc."

They also want more than a monitor. They want to act on a run, give their own verdict when they
disagree with the agent, test one part of a checklist, try a row on the spot when they notice
something with their team, and turn what they find into new checklist rows. Some rows pass one
way (the CLI) and fail another (the screen), and that gap is a source of new rows.

## Goals

1. Watch a run live, on this box or on the operator's phone: the current row, what it asks, its
   "Pass when", what the agent says and does, the time against the row's limit, the running
   score, and each verdict with its note and evidence.
2. Run any checklist in the existing table format with Claude or Codex, one agent process per
   section, keeping the kit's scoring, stop, resume and retry rules.
3. Control a run from the page: pause after a row, skip a row, stop, resume, and send the agent
   a note.
4. Let the operator add their own verdict and a remark to any row, beside the agent's.
5. Run part of a checklist (a section or chosen rows) with the rows it needs.
6. Run one new row on the spot (a quick row).
7. Run the same rows through the CLI and through the browser, and list the rows whose verdicts
   differ.
8. Turn findings into draft rows, and edit checklist files on the page.
9. Replay a finished run, and compare two runs (Claude against Codex, CLI against browser, a run
   against a checklist's baseline column).

## Non-goals

- Any change to the openldr_ce repo, its kit or the run now in `~/cli-run`. Stage 1 only reads.
- Hosting outside this box. The page is on loopback and the operator's Tailscale only. The team
  sees it on the operator's screen or phone.
- More than one operator, user accounts or roles.
- The Claude Agent SDK or Codex SDK. They need API keys instead of the subscription sign-in.
- Fixing what the runs find.

## Anti-goals

- A score that passes as unattended when the operator helped. Every row the operator touched
  during a run carries a mark, and the unattended score counts it as the checklist's rules say.
- A secret the tool could have caught on the page, in an export, or in any file the page serves.
  Cleaning text catches known shapes, not every secret, and screenshots follow the checklist's
  evidence setting (below).
- A page restart that kills a run.
- An agent that reads the operator's own Claude or Codex setup (`~/.claude/CLAUDE.md`, memory,
  hooks, `~/.codex/AGENTS.md`). The 2026-12-08 demo did, and tried to follow the operator's phone
  instructions.
- Breaking comparability with the 173 runs: same rows, order, scores, stop rule and time limits.

## Approaches

The operator chose each of these on 2026-12-08.

1. **How the parts fit.**
   - Chosen: the runner and the page server are separate programs that share one folder per
     run. The runner writes the folder. The page reads it and writes control requests into it.
     A page restart leaves the run going, a finished run is just a folder to replay or compare,
     and stage 1 is the page reading the kit's files through an adapter.
   - Not chosen: one program that runs the agents as its own children. Simpler, but a page
     restart kills a 197-row run.
   - Not chosen: driving the agents through their SDKs. Finer control, but API keys and a
     different cost.
2. **Who starts the agent.** Both, in stages: first a read-only watcher of today's kit run, then
   the tool's own runner with the live stream.
3. **Control.** Full control (pause, skip, stop, resume, note, and the operator's own verdict),
   with a mark on any row the operator touched.
4. **Partial runs.** At the start of each partial run the operator chooses: reuse an install as
   it is, or start clean.
5. **Team view.** The operator's own screen or phone. No links for others.

## Stages

Each stage is usable on its own. They are built in this order.

1. **Watch today's run.** Read `~/cli-run` and show it live, without the agent's words.
2. **Runner.** Start Claude or Codex per section, stream the agent's words and tool calls, and
   carry the controls.
3. **Operator verdicts and remarks.**
4. **Partial runs** with the Needs chain and the reuse or clean switch.
5. **Quick row.**
6. **Same rows, two ways.**
7. **Make and edit checklists.**

Replay and compare come with stage 2, since they read run folders. This design covers all seven.
Stages 5 to 7 get a short addendum to this document before they are planned, once stages 1 to 4
have been used on real runs.

## What is decided

### Checklists

A checklist is a folder in this repo under `checklists/<name>/`:

- `checklist.md`: the table file in today's format. Sections are `## <letter>. <title>`; rows are
  `| ID | Step | Pass when | Needs | ... |`. Extra columns after Needs are baseline columns
  (for OpenLDR, "Claude" and "Codex" from 2026-12-04). A row whose Step holds `**root**` is a
  root row.
- `brief.md`: what the agent reads before it starts. For OpenLDR this is the tester brief and the
  CLI-run brief, copied from openldr_ce with the source commit noted at the top.
- `settings.json`: time limits (default per row, and named exceptions such as E9 and E10 at 90
  minutes), the stop rule (stop when a root row scores FAIL or BUG), the default agent and model
  for each of Claude and Codex, the MCP servers and folders the agent gets, and the prompt
  template for a section.

The OpenLDR checklist is the first one. It is imported from openldr_ce, not linked, so this repo
never writes there. Its settings name Claude on `claude-sonnet-5-5` and Codex on `gpt-6.2-sol`,
the checklist's model rule.

The agent never sees baseline columns in what the runner gives it. The runner strips them, as the
kit's `strip` does, and keeps baseline data in operator-only files the agent's folders do not
hold. The pinned clone of the checkout (below) still has the original checklist with those
columns, since the agent needs the clone's guides, fixtures and git history. So the brief
forbids opening it, as the kit's brief does today, and the runner does not prevent it. The runner
does detect it: any tool call whose arguments name the original checklist or the earlier runs'
files is flagged on the page and in `run.json`.

A row whose Needs names a row that comes after it in the checklist is an error, as is a Needs
entry that names no row, or a loop. The runner refuses the checklist with the reason.

### Run folders

Each run is a folder under `~/tests-interactive/runs/<date>-<time>-<name>/` (the root is a
setting). It holds:

| File | Written by | What it holds |
|------|-----------|---------------|
| `run.json` | runner | checklist, agent, model, scope, reuse or clean, start time, state, the checklist's source commit, the checkout commit, the preflight result |
| `checklist.md`, `brief.md`, `settings.json` | runner | the pinned copy for this run; the agent reads the first two, baseline columns stripped |
| `baseline.json` | runner | the baseline columns, for the page only, outside the agent's folders |
| `results.md` | agent | scores in the kit's results format, one row per checklist ID |
| `progress.log` | agent | START, WAIT, END and RUN-END lines, as the tester brief says |
| `events.jsonl` | runner | the cleaned event stream (below), one event per line |
| `raw/` | runner | only when the run is started with `--keep-raw`: the raw stream, mode 600, never served or exported |
| `review.jsonl` | page | operator verdicts and remarks |
| `control/requests.jsonl` | page | control requests, each with its own ID |
| `control/applied.jsonl` | runner | what the runner did with each request ID, and when |
| `control/marks.jsonl` | runner | SKIPPED and helped marks |
| `evidence/` | agent | screenshots and command output, named after the row |

`results.md` and `progress.log` keep the kit's formats, so the kit's tested rules carry over.

A row is closed, and the runner may act on the boundary after it, only when both hold: the
progress log has the row's END line, and `results.md` has a valid score for that row. An END line
alone is not enough, since the agent may write it before saving the score. Each try at a row is
an attempt with its own number, so a control or a replayed event always names one attempt of one
row.

### Stage 1: the watcher

The page server has an adapter for a kit run. Pointed at `~/cli-run` (a setting), it reads
`results.md`, `claude-cli.log`, `checklist.md` and `runner.txt`, and shows them as a run: the
current row, its Step and Pass when, the time on it, and each score with its Via and note. It
never writes there. The kit's run streams no agent words, so the feed shows progress log lines,
run starts and ends, and verdicts. The section outputs (`section-*.out`) and evidence go through
the same safe view as stage 2 (below); the section outputs are not shown raw. Controls are hidden
for an adapter run.

### Stage 2: the runner

A command line program, `ti run <checklist> --agent claude|codex [--model <id>] [--rows <scope>]
[--reuse <install> | --clean]`. It also has `ti resume <run>` and `ti stop <run>`.

- **One agent process per section**, in checklist order, as `run-all.sh` does. The prompt holds
  the brief, the section's rows (baseline columns stripped), the rows still to do, and the resume
  note when an earlier try stopped inside the section.
- **Claude** runs as `claude -p --input-format stream-json --output-format stream-json
  --verbose`, with `--setting-sources project`, `--strict-mcp-config` and the run folder as its
  working folder, as the kit does. The runner keeps the session ID from the stream.
- **Codex** runs as `codex exec --json`. The runner keeps the session ID for `codex exec resume`.
- **Kit rules kept.** The stop rule on a root row, two tries per section, resume from the first
  unscored row, the section wall-clock limit (rows times their limits), the results file checks
  (gone, broken, duplicate or unknown-score rows), and "Stopped at". `results.mjs` is ported with
  its tests.
- **Isolation.** Neither agent loads the operator's own instructions, memory or hooks. The tester
  gets its own config folders (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` under
  `~/tests-interactive/agent-home/`, mode 700) holding a copy of the operator's sign-in, mode 600
  (operator, 2026-12-08). HOME stays the operator's, so rows such as V7, V8 and U6 act on the real
  places. These folders keep the operator's setup from loading. They are not a sandbox: the agent
  can still read and write the operator's home, as a tester on this box must. Each agent has its
  own protected copy of the sign-in, outside every folder the page serves or exports. `ti probe`
  tests configuration loading: it starts each agent and checks that none of the operator's
  instructions, memory or hooks loaded. The runner refuses to start a run until the probe passes
  for that agent.
- **One run per environment** (my call). A checklist's settings name its environment: the install
  folder, the ports, the browser profiles and the checkout. The runner takes a lock for each of
  these resources, keyed by its real path or port number, so two names for the same folder or
  port cannot slip past. It takes all of them in one step (created only if absent) and holds them
  while a run is active or paused. A lock records the process, the machine's boot ID and the
  time. After a crash or a reboot the runner does not take a stale lock on its own: `ti status`
  shows it, and `ti unlock` frees it after the operator confirms.
- **The kit run.** Before it takes its locks, the runner checks the kit's run in `~/cli-run`: a
  `run-all.sh` or `run-section.sh` process alive, or a progress log line in the last 30 minutes,
  or a results file with unscored rows and no "Stopped at" (which covers the gap between
  sections). If it cannot show the kit run is idle, it refuses. It reads `/proc` for this and
  never signals the kit's processes. The kit cannot see these locks, so the rule is: the kit
  stays stopped while the new runner holds the environment. The runner repeats the check before
  each row; if it finds the kit running, it starts no new row, pauses the run, and reports the
  conflict on the page.
- **Pinned clone.** The agent works in a pinned clone of the checkout, as `~/cli-run/checkout` is
  today, never in the operator's own. `run.json` records its commit.
- **No teardown** (my call). The tool never deletes an install, container, volume or folder. For a
  clean start it lists what is in the way (the install folder, containers, taken ports) and
  refuses. Cleaning up stays with the operator, or with the agent's preflight as today.

### The safe view

One safe view feeds every page, every server-sent event and every export. Nothing reaches the
browser any other way.

The runner turns the agent's stream into `events.jsonl` as it reads it. It keeps no raw stream
unless the run starts with `--keep-raw`. Each event has a time, the section, the open row, and a kind: `say` (agent text),
`tool` (a tool call: server, tool, cleaned arguments), `result` (a cleaned, shortened tool
result), `log` (a progress log line), `verdict` (a score written to `results.md`), `control`
(a request or its outcome) and `system` (start, exit, retry, time-out).

Each agent's stream is mapped field by field. A field the mapping does not know keeps only its
metadata (its name, size and kind), never its value. Raw tool payloads are never passed through
whole. For the fields the mapping does pass, cleaning drops values, never whole events:

- arguments named like password, secret, token or key, and anything typed into a password field;
- arguments and results of commands that print secrets: sign-in, `auth setup-code`,
  `user reset-password`, key and token creation (a list in the checklist's settings);
- any line the kit's secret check (`secretLines` in `results.mjs`) flags.

The dropped value shows as `[hidden]`. The same cleaning applies to agent text, notes in
`results.md`, remarks, and the kit's section outputs.

Cleaning cannot read a screenshot. So evidence follows its own rules, for kit runs and new runs
alike:

- The server serves a file only when its real path is a regular file inside the run's `evidence/`
  folder. Symlinks and paths that lead outside are refused.
- Only images and text are served. Text evidence goes through the cleaning above.
- Evidence opens only when the operator taps it, never inline in the feed, so a screen shown to the
  team shows no screenshot by accident.
- Evidence and raw streams are never part of an export.

How screenshots reach the browser is a choice in each checklist's settings, `evidence`, which a
run can override at start (operator, 2026-12-08: "it should be a choice"):

| Value | What the page does |
|-------|--------------------|
| `open` | Every screenshot opens on tap. |
| `held` | Screenshots from rows that touch secrets (the settings' list: sign-in, setup code, password and key rows) show as held. The operator taps Release, sees a warning, then the picture. Others open on tap. |
| `strict` | No screenshot reaches the browser until the operator approves it from a held card that shows only its name, row and size. |

New checklists start at `held`. The OpenLDR checklist is set to `open`, because its installs are
throwaway builds with test passwords (operator, 2026-12-08). Every approval or release is recorded
in `review.jsonl`. A blurred copy is not part of this design.

### Controls

Every control request has its own ID and names the row and the attempt it is aimed at. The runner
applies an ID once, and refuses a request whose row attempt is no longer the open one, so a page
left open on C3 cannot skip C4, and a replayed request does nothing. The page shows each request
as "requested" until the runner writes it to `applied.jsonl`, then as applied or refused, with the
reason.

| Control | What happens | Marks the row |
|---------|--------------|---------------|
| Pause after row | When the open row is closed (END line and score), the runner stops the agent and keeps its session. | no |
| Resume | The runner resumes the session (`--resume` or `codex exec resume`). | no |
| Stop | Asks to confirm. The runner stops the agent now and writes "Stopped at". | no |
| Skip row | Acts at once: the runner stops the agent and resumes it told to leave the row and go on. The row gets SKIPPED. Rows that need it still run, for information. | yes, as a skip |
| Note | Text to the agent. | yes, helped |

A forced Stop or Skip stops the agent's whole process group, waits for it to end, and records any
child process that outlived it. If one survives, the runner keeps the environment locked, starts
no row, and shows the survivor on the page until it has ended or the operator stops it. If an END
line or a score for that row lands during the stop, the runner records which came first. The next attempt, whether by resume or by the next section,
starts with the kit's resume note: check what the interrupted row may have changed before going
on, even when no row of the section has a score yet.

The runner keeps SKIPPED and helped marks in its own file, `control/marks.jsonl`, so it never
writes into `results.md` while the agent edits it (my call). The agent writes GIVEN (stage 4) in
`results.md`, and the ported results rules accept GIVEN as a known value outside every score.

A note reaches Claude at once through its input stream. Codex `exec` takes no input mid-run, so
for Codex the runner waits for the open row to close (END line and valid score, as for Pause),
stops the process, and resumes the session with the note. The note then helps the next row that
actually opens, so that row is the one marked (my call). If no row opens (the section or the run
ended), the note is never delivered, marks nothing, and shows as "not delivered". A row is marked
helped only when a note was delivered to the agent during it. A note still waiting is not help.
The page says which will happen before the operator sends it.

### Scores

Three numbers, all from the same rows:

- **Agent score:** the scores as the agent wrote them, by the checklist's table (PASS +1,
  FAIL -1, BUG 0, BLOCKED none).
- **Unattended score:** the agent score with every helped row treated as a real FAIL, because the
  checklist says a row that needs the operator is FAIL. The full rules apply (operator,
  2026-12-08): rows that need a helped row, directly or through another row, count as BLOCKED, and
  a helped root row ends the unattended score there. The run itself carries on. This is the
  number that compares with 173. It equals the agent score when nobody helped.
- **Reviewed score:** the agent score with the operator's verdicts in place of the agent's.

A skipped row is an operator action. In the agent score and the reviewed score it is outside the
count. In the unattended score it counts as a helped row (a FAIL with the full rules above), so
skipping a hard row can never raise the number compared with 173. Whatever the agent scored in an
attempt before the skip stays in the row's history.

The page shows these states apart: scored, SKIPPED, BLOCKED, GIVEN, stopped before scoring, and
out of scope. Out-of-scope rows are outside all three scores. A partial run's totals count only
its scope. A run with skips, stops or out-of-scope rows is a partial result: beside every baseline
comparison (for OpenLDR, the Dec 4 column), the page shows exactly how many rows the comparison
covers, for example "compares 152 of 197 rows".

### Stage 3: operator verdicts and remarks

From a row's detail the operator sets their own verdict (PASS, FAIL or BUG) with a required
remark and optional evidence. `review.jsonl` keeps each one with the time and who set it (the
Tailscale identity, or "local"). The agent's verdict and `results.md` never change.

A later verdict does not mark the row as helped; only help during the row does. My call: during
a run, an operator verdict does not change what the runner does. The page shows which rows would
have been BLOCKED under the reviewed verdicts, so the operator can stop the run if they want.

Every remark also lands in a "for later" list, which stage 7 turns into draft rows.

### Stage 4: partial runs

The operator picks a section or rows. Before the run starts, the page shows a scope preview: the
chosen rows, and apart from them the rows they need, resolved through Needs to the end, plus the
root rows, which every row needs whether or not its Needs cell names them. The list has no
duplicates and keeps the checklist's order. A Needs entry that names no row, names a later row,
or makes a loop stops the launch with the reason. The preview's score counts root rows the same
way the run will: as setup, outside the scope's score.

The operator then picks reuse or clean:

- **Reuse** names an install (a folder and its MCP servers in the checklist's settings). For each
  needed row the agent first checks whether its "Pass when" already holds, without doing the
  step. If it holds, the row is GIVEN; if not, the agent does the row.
- **Clean** runs every needed row from a fresh start, as a full run does.

Needed rows show in a separate "setup" group, dimmed, and stay out of the scope's score. A needed
row that scores FAIL or BUG blocks the chosen rows that need it, as the checklist says.

### Stage 5: quick row (outline; addendum before planning)

A form on the page: Step, Pass when, Needs, target install, CLI or browser or either, and agent.
It runs as a one-row run in a scratch checklist, against a reused install. The result can be
saved into a checklist as a new row.

### Stage 6: same rows, two ways (outline; addendum before planning)

The operator picks rows. The tool runs them twice, once told to use only the CLI and once only
the browser, and lists the rows whose verdicts differ. The addendum settles how the second pass
avoids data the first pass made.

### Stage 7: make and edit checklists (outline; addendum before planning)

The "for later" list and quick rows become draft rows (ID, Step, Pass when, Needs) that the
operator edits and saves into a checklist. The page also edits a checklist directly: add, edit
and reorder rows, and edit the brief and settings. It writes files in `checklists/`. Committing
them is the operator's job.

### The page

A Node server on its own port (7090, a setting), on loopback and on the address of `tailscale0`,
like agent-relay. Live updates over server-sent events. On Tailscale, only the operator's own
identity (checked with local `tailscaled`, as agent-relay does) may read any page, open the event
stream, or send controls and verdicts. On both addresses, the server accepts a write only when the
request's Origin is the page's own address, so another site open in the same browser cannot
trigger a control.

Pages:

- **Runs:** every run folder and the kit run, with state and scores.
- **Run:** the live view, as in the mockup (below). Desktop shows the current row and the agent
  feed on the left, the row grid and recent verdicts on the right. A phone shows three real
  tabs: Now, Rows and Results. Run state, the current row and rows scored stay at the top on
  every tab. Results holds the full score breakdown and the baseline.
- **Row detail:** Step, Pass when, Needs, agent verdict, Via, note, evidence, the row's own
  events, the operator verdict form, and the controls aimed at this row.
- **Compare:** two runs, or a run and a baseline column. Scores side by side, and every row whose
  verdict or Via differs.
- **Replay** is the Run page on a finished run, with each row's events under its detail.

Row squares carry spoken labels ("C2, passed") so the grid does not rely on colour. The note box
has a short label, with "marks this row as helped" under it.

Mockup: `docs/superpowers/mockups/live-codex.html`, with `phone-codex.png` and
`desktop-codex.png`. Codex made it from the first mockup (`live.html`) at the operator's request,
and the operator chose it as the base on 2026-12-08. It is clickable: the C2 verdict override,
the partial-run preview in the run menu, and the note, pause, skip and stop requests. Two
differences from the mockup in the real page:

- Step and "Pass when" show the checklist's exact words. The mockup rewords them.
- Each feed line is a short plain-words label ("Filled sign-in form"), written by the runner from
  the tool call. Tapping it shows the cleaned tool call: server, tool and arguments.

### Build

Node 24 and plain JavaScript modules, no build step, no framework, tests with `node:test`. This
matches the kit and agent-relay. Styling follows agent-relay's dark theme.

## Left to the builder

- The exact event mapping from each agent's stream to `events.jsonl`.
- The names of commands and options beyond those above.
- How the page lays out Compare and Runs.
- How the probe asks an agent what it loaded, and what counts as a pass.
- How Codex is kept from loading `~/.codex/AGENTS.md` and the operator's Codex config, as long as
  the probe proves it.

## Risks

- Claude's stream-json input mid-run is the one way a note lands at once. If it proves unreliable
  with MCP tools, Claude notes fall back to the Codex way (stop at the next END line, resume).
- Row boundaries depend on the agent writing END lines. An agent that forgets them delays pause
  and Codex notes until the section ends. The page shows "no END line for this row" after the
  row's limit.
- Cleaning is a list and a heuristic, not a guarantee. Screenshots are not cleaned at all; they are
  served only to the operator, on a tap, and never exported.
