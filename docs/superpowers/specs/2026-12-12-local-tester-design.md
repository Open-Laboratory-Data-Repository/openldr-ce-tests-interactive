# A local-model tester for `ti`

Date: 2026-12-12. Approved in outline by the operator the same day.

## Why

The operator wants to know whether a small offline model can run the OpenLDR CE checklist. The model is
Pocketlab's: Gemma 4 E4B, 8-bit, on the kasi engine, on this PC. Speed does not matter for now. Being
capable does. The operator's words: "It doesn't matter how slow it would be, if its capable (for now)".

A pilot on 2026-12-12 gave the facts this design rests on. Its driver and transcripts are in
`~/kasi-checklist-probe/`.

- The model makes clean tool calls. No call was unreadable in 192 steps.
- A step takes 15.6 s at the median, with thinking on.
- It passed 7 of 8 easy rows, after three harness fixes (below).
- It fails in four ways: it gives up after one failed command, it forgets what it typed one row earlier,
  it repeats a failing call until time runs out, and it scores PASS without checking every part of
  "Pass when".
- It reads text in a screenshot well (7 of 7 menu items) and places clicks badly (the right item in 1 of 3).
- The pilot's scratch site in `~/cu-test` collided with a real `ti` run. A local run must hold `ti`'s locks.

## Goals

1. A third tester in `ti`, named `local`, beside `claude` and `codex`. `ti run <checklist> --agent local`
   runs it, and the page shows it like the others.
2. It works with any model served at an OpenAI-style chat address with tool calls. kasi is the first.
   A stronger model later needs settings only, no code.
3. Stage A: the shell, OpenLDR's MCP server and one test browser read as an element list. Stage B:
   screenshots, file upload, the second browser and the virtual screen. One program, with stage B adding
   tools.
4. The score measures the model. The harness may help with memory and with loops. It may not tell the
   model how to do a row.

## Not goals

- No change to kasi, Pocketlab or OpenLDR.
- No hints, recipes or worked steps for any row.
- No speed work. A run may take days.
- Not a replacement for the Claude and Codex columns. A `local` run is a third column.

## What would make this a failure

- A score that my help produced. If a row passes only because the harness named the page or the command,
  the column says nothing about the model.
- A `local` run that touches a Claude or Codex run's install, as the pilot did.
- A PASS nobody can check. Every scored row needs its steps on record.

## Approaches considered

1. **A third tester inside `ti`** (chosen). `ti` already has the locks, the clean-up, sections, resume
   after a power cut, the progress log and the live page. A tester there is one command and one stream
   reader. The cost is fitting `ti`'s contract: a prompt on stdin, JSON lines on stdout, scores written to
   `results.md`.
2. **A standalone script**, grown from the pilot driver. Fast to start. It would need its own locks,
   resume and clean-up, and it would show on no page. The pilot's collision is what this path costs.
3. **Pocketlab's own agent as the tester.** Its MCP client speaks HTTP only, offers 8 tools at most, cuts
   a result at 3,000 characters and stops at 60 steps a turn. Each limit needs an engine change. Rejected:
   the scope is "no change to kasi".

The operator picked 1 on 2026-12-12.

## How it works

### The program

`tools/local-agent/` in this repo, Node 24, no packages (the repo's rule). `ti` starts it once per
section, as it starts `claude -p` or `codex exec`. It reads the section prompt on stdin. It writes one
JSON object per line on stdout. It exits 0 when every row of the section has a score.

It runs one conversation per row, not per section. A small model loses the thread in a long context, and
the pilot's rows each fitted in 7,000 tokens this way.

For each row it sends the model: the tester's rules (a short form of the run's `brief.md`), the row's
Step and "Pass when", and the notes kept so far. The model answers with one tool call at a time until it
calls `finish` with PASS, FAIL or BUG and a note.

The program, not the model, does all the bookkeeping the brief asks of a tester. The model is never
asked to edit a file to keep score. The program does these:

- `ti admit <row>` before a row; START, END and RUN-END lines in the progress log; a WAIT line every
  5 minutes while one tool call runs.
- The row's score and note in `results.md`, and its `Via` cell from the tools the row used.
- "Where a run is": the model ID, the start time, "Last row done", and "Stopped at" on a root failure.
- Evidence: each row's steps as `evidence/<row>-steps.md`, and `evidence/<row>-start.md`, the page's
  element list when the row first uses the browser (the click log reads it).

The preflight stays the model's work. It is real tester work. The program runs it as a first, unscored
conversation with the shell tool, and writes the model's closing note into "Where a run is". A preflight
gap ends the run as the brief says.

The program learns its rows from the run folder, not from the prompt's wording: `TI_RUN` names the
folder, `run.json` `open.rows` lists the rows, and `results.md` says which already have a score. The
prompt on stdin is used only for its section note, which is given to the model at the first row. There is
no session to resume. After a kill the next attempt skips scored rows and starts the first unscored row
again from its beginning, with the run's resume note and the journal. The journal is a file in the run
folder. `sessionIdOf` gets a made-up ID per attempt.

### Tools the model gets

Stage A:

| Tool | What it does |
|------|--------------|
| `shell` | One command, as the tester's own shell. Output cut to its head and tail. |
| `openldr_search`, `openldr_describe`, `openldr_run` | The three tools of the install's `openldr mcp` server, per install (site, central), as the run's MCP settings name them. |
| `read_guide` | Lists the guides, or returns one guide or the part of it that matches a word. The guides are the ones the brief names. |
| `open_page`, `click`, `type_text`, `press_key`, `select`, `look` | The run's `cu-browser`, through its MCP server. Each returns the page as an element list. |
| `remember` | Keeps a fact for later rows. |
| `finish` | Scores the row. |

The browser is in stage A because the root rows need it: A3 opens Studio and A4 creates the administrator
there, and no CLI command does either. A stage with no browser stops at A3. The run's brief already says
CLI first, and the browser where a row names a page or no command does the step. The reviewer found this
on 2026-12-12; the operator's outline had stage A without a browser.

Stage B adds:

| Tool | What it does |
|------|--------------|
| `upload`, and a `browser` argument on the page tools | File upload, and the second browser (`cu-browser-2`). |
| `see_page` | A screenshot of the page, given to the model as a picture, for what the element list cannot show (a theme, a chart, a logo). |
| `screen_look`, `screen_click_text`, `screen_click_at`, `screen_type`, `screen_key` | The `vscreen` kit. `screen_look` returns the picture and a list of the words on it with their positions, read by `tesseract`. `screen_click_text` clicks a word from that list. This is how the weak click placement is handled without naming any target for the model. |

A stage is chosen by a setting, `run.agents.local.stage`: `a` or `b`. In stage A a row that needs a
picture, an upload, the second browser or the virtual screen gets no score. The model may end such a row
with `finish` and the score `NEEDS-STAGE-B`. The program writes that as `BLOCKED by stage A (<what it
needs>)`, which carries no points under the checklist's own score table. The proof question and the
give-up refusal do not apply to it. Before each row the program reads the row's Needs list in the
checklist. If a needed row is FAIL, BUG or BLOCKED, the program writes `BLOCKED by <first such row>`
itself and does not start the row, as the checklist's stop rule says. A root row that ends
`NEEDS-STAGE-B` stops the run like a root FAIL.

### Help the harness may give

Only help that names no page, command or value of any row:

1. **No early give-up.** A FAIL or BUG in the first 8 steps is refused once, with: read the guide for this
   step and try another way.
2. **A journal.** The program records what the model typed into which field, and each row's score and
   note. It shows the last entries at the start of every row. This is what a person's memory does.
3. **A repeat stop.** The same call a third time in a row is not run. So is a call whose result was the
   same three times. The model is told it does not work and to do something else.
4. **Thinking on**, with a budget, for every step.
5. **A proof question before PASS.** A `finish` with PASS is refused once, with the row's "Pass when" and
   the question: which result you saw shows each part holds. The model answers and calls `finish` again.
   Its second call stands. This is aimed at the false PASS.

Each of these can be switched off in the settings, so a run can show what each one is worth.

### The record

Every step goes to stdout as a JSON line: the tool, its arguments, the first part of its result, the
model's time and token counts. `src/streams/local.mjs` gives the command line, and a `mapLocal` in
`src/events.mjs` turns those lines into the page's events, as `mapClaude` and `mapCodex` do. Passwords
typed by the model are masked by the existing `secretCommands` handling where it applies; the journal
file stays in the run folder and is not shown on the page.

### The model engine

The program does not start the engine by default. A setting names the address and the key file:

```json
"local": {
  "model": "gemma-4-e4b-q8",
  "url": "http://127.0.0.1:18431/v1/chat/completions",
  "keyFile": "~/.config/ti/local-model.key",
  "start": ["<kasi>", "serve", "-m", "...", "--ctx", "32768", "--port", "18431", "..."],
  "stage": "a",
  "rowMinutes": 60,
  "thinkTokens": 600
}
```

When `start` is given, the runner process (`ti run` or `ti resume`) starts the engine before the first
section and stops it, by its process ID, when the run ends, stops or pauses. A resume starts it again.
The engine gets no `TI_RUN` in its environment and its own process group, so the check for processes
that outlive a tester does not count it. Its port joins the run's locks. Before the start the runner
checks that the port is free and that the PC has the size of the model file (a `modelFile` setting) plus
6 GB of memory available. It never starts a second engine.

`ti probe local` passes when the address answers, lists the named model, and returns one correct tool
call to a fixed question. The canary and isolation checks of the other testers do not apply: the program
is ours and reads no personal configuration. A passed probe goes stale when the model, the address or
the model file changes. `local` gets no prepared home. Its environment is the runner's, plus `TI_RUN`,
`TI_ATTEMPT` and the settings it needs, the key file's path among them.

On the page, `local` is a third known tester: `agentOf` in `src/run-view.mjs` and the column defaults in
`src/results.mjs` learn the name. The checklist in openldr_ce gets no Local column; a `local` run's
scores live in its run folder.

### Limits and the shell

- A row gets `rowMinutes` (60 by default) in place of the checklist's 15. E9 and E10 keep 90 or get
  `rowMinutes`, whichever is longer. The operator chose the longer limit on 2026-12-12. The runner kills
  a tester at the section's summed row limits today, so for `local` it sums `rowMinutes` instead. The
  program itself ends a single row at its limit with `FAIL: ran out of time`.
- A row also ends after 80 steps, scored `FAIL: ran out of steps`.
- The shell runs as the operator's user, as Claude's and Codex's do. The program refuses commands that
  match a deny list (`sudo`, `rm` outside the run's own folders, `kill` by name, Docker commands that
  stop or remove containers outside the run's compose projects, `git push`). A refused command is told
  to the model and counted in the record.
- "The run's own folders" are the run folder and the folders in the run's lock list (`~/cu-test` and the
  others). "The run's compose projects" are those whose folder is under `~/cu-test`. The check splits a
  command at `;`, `&&`, `||` and `|` and tests each part. It refuses `bash -c`, `sh -c`, `eval`, `xargs`
  and command substitution when the inner text holds a denied word. It guards against accidents. It is
  not a security boundary, and the design says so on the page of a `local` run.
- `thinkTokens` is sent as `reasoning_budget_tokens`, and `max_tokens` is 700 plus that.

## Decisions the operator made

- A third tester inside `ti`, built in two stages (A, then B).
- Speed does not matter; a 60-minute row limit.
- A stronger local model is a later question.

## Calls I made (open to the operator)

- One conversation per row.
- The program keeps score and the log; the model only calls `finish`.
- The five kinds of help above, each with a switch.
- The browser as an element list is in stage A; `NEEDS-STAGE-B` is written as BLOCKED.
- The program does the tester's bookkeeping; the model does the preflight.
- No session resume: an unfinished row starts again.
- The probe's pass rule, and no prepared home for `local`.
- Words and positions from `tesseract` for the virtual screen.
- The deny list for the shell, rather than a sandbox. A sandbox that still lets the installer use Docker
  is a project of its own.
- The engine is started by `ti` only when the settings give a `start` command.

## Left to the builder

- The exact JSON lines and their mapping to page events.
- How the stage B tools reach the two browsers (the MCP servers the run already configures).
- Test doubles: a fake model server and a fake MCP server, so `npm test` needs no engine.
- Where the short form of the brief lives, and how it is kept in step with `brief.md`.

## How we will know it works

- `npm test` passes with the fake model: a section of the smoke checklist runs to scores, a refused early
  FAIL, a repeat stop, a proof question, a resume after a kill.
- `ti run checklists/smoke --agent local` with the real model scores its three rows.
- Stage A on the OpenLDR checklist: the run holds the locks and section A reaches a score for every row,
  A3 to A5 through the browser.
- What this cannot show: whether a PASS is true. Each run's rows are read against the record by a person
  or by Claude before the column is quoted.
