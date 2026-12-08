# Stage 2b: controls, scores, replay and compare. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The operator controls a running checklist from the page (pause after a row, resume, stop, skip a row, send a note), sees the agent, unattended and reviewed scores, replays a finished run row by row, and compares two runs or a run against the baseline column.

**Architecture:** The page and the runner still share only the run folder (design, Approaches 1). The page appends control requests to `control/requests.jsonl`. The runner reads them on its 2 s poll, applies each ID at most once, and writes the outcome to `control/applied.jsonl`. SKIPPED and helped marks go to `control/marks.jsonl`, never into `results.md`. A paused runner stays alive and keeps its locks, so Resume on the page needs no new process. Scores, replay and compare are read-only views built from the run folder.

**Tech Stack:** Node 24, plain JavaScript modules, `node:test`. The page is the React and shadcn/ui app in `web/ui`, built with `npm ci && npm run build` in `web/ui`; the built `web/app.js` and `web/app.css` are committed with their sources. Claude Code `claude -p --input-format stream-json --resume <id>`; Codex `codex exec resume <SESSION_ID> -`.

**Spec:** `docs/superpowers/specs/2026-12-08-tests-interactive-design.md`: "Run folders" (the `control/` files), "Controls", "Scores", "The page" (Compare, Replay, the Origin rule). Plan 2a, `2026-12-08-stage-2a-runner.md`, split stage 2 and built the runner this plan extends.

**Not in 2b:** operator verdicts (stage 3), so the reviewed score equals the agent score until then; partial runs and GIVEN by reuse (stage 4). The UI follow-ups noted at the redesign merge (browser-only review notes, the draft editor, the effort picker, models typed into the page) wait for their stages, except the controls this plan wires up.

## Global Constraints

- Node 24 or later, `"type": "module"`, no runtime dependencies on the server side. Tests with `npm test`.
- Copy rules for any text the page or the CLI shows: short plain sentences, no em dashes, no emoji.
- `~/cli-run`, `~/cu-test`, `~/cu-runs`, Docker, and ports 8081-8083 and 8444-8446 stay untouched. openldr_ce is read only.
- Never signal a process this tool did not start. A forced stop or skip stops only the agent's own process group, through `startAgent`'s stop.
- The runner never writes into `results.md` while an agent runs. Marks live in `control/marks.jsonl`.
- Every page write needs the request's Origin to be the page's own address, and on Tailscale the operator's own identity (design, "The page"). The page writes only `control/requests.jsonl`.
- Nothing reaches the browser except through the safe view. Note text is the operator's own, but it is still bounded and served as text.
- Real agents during the build: only the smoke checklist in Task 9.
- Commit after each task once Claude and Codex both agree. No Co-Authored-By lines.

## Decisions by the operator

1. **Stop on the page is final, as designed** (operator, 2026-12-08: "as designed cause we now have a pause button so if you want to resume then you pause it"). After confirming, the runner stops the agent, waits for it to end, then writes "Stopped at" into `results.md` (`<row>, stopped by the operator`) and ends with code 4, not resumable. `run.json` keeps `finalStop: { row, at }` from the moment the stop is taken. If a process of the run outlives the agent, the locks stay, the run ends with code 6, and "Stopped at" waits: it is written only once no process of the run can still write `results.md`. `ti resume` on a run with `finalStop` refuses ("the operator stopped this run"); when no process of the run is alive it first writes the waiting "Stopped at" and frees the locks. `ti stop` from 2a stays resumable.

## Rulings in this plan (my calls, revised after Codex's plan review)

- A run paused by the operator keeps its runner alive, waiting on the poll, with its locks. `run.json` keeps `paused: { attempt, section, row, session }`, so Resume and Stop aim at that target while `open` is null. If the runner has died, the page keeps the banner "Use ti resume to go on", and `ti resume` starts a fresh attempt with the resume note, as in 2a.
- Pause and Skip end the agent's process. The part before counts as an interrupted try, and the resumed process is a new attempt with its own ID.
- Pause and a waiting Codex note act at the row boundary through `ti admit`, not only on the poll: the agent asks to start the next row, and admit refuses it with "the operator paused the run" or "a note from the operator is waiting". The 2 s poll alone could miss the boundary. Root, kit and Stopped at refusals keep their priority over both. The runner treats these two refusals as an interruption, not a counted try.
- Every request aims at an exact `{ attempt, row }`, Note and Skip alike, so a stale page cannot act on another row. Pause aims at the row it should stop after.
- A skip is published only if its row is still open when the runner decides. The same skip set feeds the prompt, the rows still to do, and admit, which refuses a skipped row.
- One control is in progress at a time, in file order. The reservation `control: { id, kind, attempt, row }` in `run.json` (written whole, by rename, as `writeRun` does) is the one authoritative record of a transition. It is written before any effect; `taking` in `applied.jsonl` is only the status shown. A request is done only when its latest status is terminal (`applied`, `refused`, `delivered`, `not delivered`, `uncertain`); `taking` and `waiting` are not. Recovery on start: a reservation with no terminal status is finished from the reservation. A skip writes its mark if no mark carries its request ID (`writeMark` writes once), then `applied`. A pause becomes paused. A stop goes on as a final stop. A note becomes `uncertain` and is not sent again. A terminal status whose reservation was not cleared only clears it. A Stop refuses waiting pause and note requests with "the run was stopped".
- Claude's input stays open while the section runs. `send` resolves to `written` or `failed` from the write callback; a note marks the row helped only when written. A write that waits on back-pressure is still queued, not failed. The runner ends the input after a `result` event when no note is waiting. A failed write falls back to the Codex way.
- Codex resumes as `codex exec <the run's flags, -s and -C included> resume <session id> -`, keeping `--json`, the isolation and MCP flags, and the run folder as cwd. If there is no session from the same section, it starts a fresh session with the resume note.

## Review Focus

1. A page left open on an old row sends Skip after the agent moved on. The runner refuses it with the reason "the row is no longer open", and nothing is marked. Test in Task 4.
2. The same request is read again on every poll, or the runner restarts. A request with a terminal status does nothing; one with a reservation is finished from it exactly once. Test in Task 4.
3. A Codex note sent during the last row of the section. No row opens after it, so it shows "not delivered" and marks nothing. Test in Task 4.
4. A note or request body that is huge, not JSON, or carries an unknown kind. The server answers 400 and writes nothing. Test in Task 5.
5. A helped root row. The unattended score stops counting at that row, rows that need a helped row count as BLOCKED, and the agent score is unchanged. Test in Task 2.

---

### Task 1: Control files

**Files:**
- Create: `src/control.mjs`
- Test: `test/control.test.mjs`

**Interfaces:**
- Produces:
  - `KINDS = ['pause', 'resume', 'stop', 'skip', 'note']`, `NOTE_MAX = 2000`.
  - `checkRequest(body) -> { ok: true, request } | { ok: false, reason }`: `body` is `{ kind, attempt, row, text? }`. `attempt` matches `/^[A-Z]{1,2}-[0-9]{1,4}$/`, `row` matches the checklist ID pattern, `text` only for `note`, 1 to `NOTE_MAX` characters after trim.
  - `appendRequest(dir, request, { who, now }) -> id`: adds `id` (`randomUUID()`), `who`, `at` (ISO) and appends one line to `control/requests.jsonl` (folder mode 700, file mode 600, one `appendFileSync` per line).
  - `readControl(dir) -> { requests, applied: Map<id, entry>, marks }`: reads the three files, skips lines that are not JSON objects with a string `id`.
  - `writeApplied(dir, { id, outcome, reason?, row?, at })`, `outcome` one of `taking`, `applied`, `refused`, `waiting`, `delivered`, `not delivered`, `uncertain`. A later line for the same ID wins in `readControl`.
  - `writeMark(dir, { row, attempt, kind, requestId, at }) -> boolean`, `kind` one of `skip`, `helped`. Returns false and writes nothing when a mark with that `requestId` is already there.
  - Every write opens the run folder through the pinned-directory reads 2a uses (`withDir`, O_NOFOLLOW), never by a plain path.
  - `requestStatus(request, applied) -> 'requested' | outcome`.

- [ ] **Step 1: Write the failing tests** `checkRequest refuses unknown kinds, bad rows, notes without text and notes over 2000 characters`; `appendRequest writes one line with a fresh id, mode 600`; `readControl skips broken lines and lets the latest applied line win`; `writeMark writes a request's mark once`; `a control file that is a link is refused`; `requestStatus is requested until applied.jsonl names the id`.
- [ ] **Step 2: Run** `node --test test/control.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `src/control.mjs` as above.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Add the control files"`.

### Task 2: The three scores

**Files:**
- Create: `src/scores.mjs`
- Modify: `src/run-view.mjs` (`buildView` scores, `runSummary` unattended)
- Test: `test/scores.test.mjs`, `test/run-view.test.mjs`

**Interfaces:**
- Consumes: `parseChecklist` rows (`needs`, `root`), `readScores`, `scoreKind`; marks from Task 1.
- Produces: `computeScores({ ids, rows, scores, marks, baseline }) -> { agent, unattended, reviewed, counts, skipped: [ids], helped: [ids], blockedUnattended: [ids], compared, comparedUnattended, comparedBaseline, scored, total }`. `baseline` is the existing per-row baseline lookup with its wording check.
  - Agent: PASS +1, FAIL -1, BUG 0, BLOCKED none; skipped rows are outside the count.
  - Unattended: every helped or skipped row counts as FAIL. A row that needs one of them, directly or through other rows, counts as BLOCKED. A helped or skipped root row ends the unattended count there: later rows in checklist order add nothing.
  - Precedence: a row's own mark wins. A helped or skipped row is a FAIL even when a row it needs was also helped. A skipped row whose verdict lands while the agent is stopping stays skipped in all three scores; the verdict stays in the event history.
  - Reviewed: equals the agent score in 2b (no operator verdicts yet).
  - The baseline comparison uses the unattended score (design, Scores). Its row set `compared` is every row whose checklist wording matches the operator's copy and that has a baseline verdict. Helped and skipped rows in that set keep their penalties, so a skip can never improve the comparison. The unattended and baseline numbers shown side by side both count exactly this set. `scored` (rows the agent actually scored) is shown apart as coverage. `total`: all IDs.

- [ ] **Step 1: Write the failing tests** with a five-row checklist (A1 root, A2, A3 needs A2, A4 needs A3, A5):
  - `no marks: unattended equals agent`;
  - `a helped A2 makes A2 a FAIL and A3 and A4 BLOCKED in the unattended score, agent unchanged`;
  - `a skipped row is outside the agent score and a FAIL in the unattended score`;
  - `a helped root row ends the unattended score there`;
  - `a helped row that needs a helped row is a FAIL, not BLOCKED`;
  - `a skipped row with a late verdict stays skipped`;
  - `the comparison set is the rows with matching wording and a baseline verdict, and both numbers use it`;
  - `skipping a baseline row cannot raise the unattended number compared with the baseline`.
  And in `run-view.test.mjs`: `buildView reads control/marks.jsonl into the unattended score`.
- [ ] **Step 2: Run** `node --test test/scores.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `computeScores`; use it in `buildView` and `runSummary` (marks read through the anchored folder reads 2a uses).
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Count the agent, unattended and reviewed scores"`.

### Task 3: Agent input that stays open, and resumed sessions

**Files:**
- Modify: `src/agent-process.mjs` (`startAgent`), `src/streams/claude.mjs`, `src/streams/codex.mjs`
- Test: `test/agent-process.test.mjs`, `test/streams.test.mjs`, `test/fixtures/fake-agent.mjs`

**Interfaces:**
- Produces:
  - `startAgent({ ..., keepInput = false })`: with `keepInput`, the input is written and stdin stays open. The returned object gains `send(text) -> Promise<'written' | 'failed'>` (resolved from the write callback; `failed` at once once the input is closed) and `endInput()`.
  - `claudeStream.command({ ..., resume })` adds `--resume <id>` when `resume` is set.
  - `codexStream.command({ ..., resume })` builds `exec --json -m <model> -s danger-full-access -c approval_policy="never" -C <cwd> --skip-git-repo-check <isolation> <mcp> resume <id> -`.
  - The fake agent gains `echoInput: true`: it prints each stdin line back as `{"type":"echo","text":...}` and exits when stdin closes.

- [ ] **Step 1: Write the failing tests** `keepInput leaves stdin open until endInput`; `send resolves written once the agent has the line`; `send after endInput resolves failed`; `claude command adds --resume`; `codex resume keeps every run flag before resume, then the session id and -`.
- [ ] **Step 1b: Check the parser** (no model call): `codex <the built args with --help appended>` exits 0 and prints the resume help.
- [ ] **Step 2: Run** the two test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Keep the agent's input open and resume sessions"`.

### Task 4: The runner applies controls

**Files:**
- Modify: `src/runner.mjs`, `src/section.mjs` (the resume and skip notes), `src/admit.mjs` (the row barrier), `src/results.mjs` (`writeStoppedAt`)
- Test: `test/runner.test.mjs`

**Interfaces:**
- Consumes: Tasks 1 and 3.
- Produces:
  - No new exit code: a paused runner waits in state `paused` with `stoppedReason: "paused by the operator"`, `resumable: true` and `paused: { attempt, section, row, session }`, then goes on when Resume is applied.
  - `admit` reads `run.json` `control`, the pending requests and the skip marks. It refuses a row with "the operator paused the run" when a pause aimed at the row before it is waiting, with "a note from the operator is waiting" for a waiting Codex note, and with "the operator skipped <row>" for a skipped row. Root, kit and Stopped at checks come first.
  - `writeStoppedAt(resultsPath, text)` in `src/results.mjs` fills the "Stopped at (if stopped)" cell of the "Where a run is" block, called only after the agent has ended.
  - `sectionPrompt({ ..., skipped, note })` adds two kit-style lines when set: "The operator skipped <row>. Leave it and go on with the next row." and "A note from the operator: <text>".
  - Each poll handles new requests in file order:
    - `stop` (decision 1): `taking`, stop the agent, wait for it, write "Stopped at" (`<row>, stopped by the operator`), finish with code 4, not resumable, `applied`. Waiting pause and note requests become `refused` ("the run was stopped"). Also accepted while paused.
    - `pause`: `waiting`. At the row boundary (admit's refusal, or the poll seeing the END line and score before admit) stop the agent, count the try as interrupted, save `paused`, then `applied`. A pause aimed at a row that already closed with the next row admitted is `refused` ("the row is no longer open").
    - `resume`: only while paused by the operator, aimed at `paused.attempt`. Starts the next attempt with `resume: paused.session` and the resume note; with no session from that section, a fresh session with the resume note.
    - `skip`: only if its row is still open when the runner decides. Writes the skip mark, stops the agent at once, then resumes the session with the skip line. The row counts as done for `unscoredIds` and admit.
    - `note`, Claude: `send` the note as a stream-json user message. `written`: mark the target row `helped`, `delivered`. `failed`: fall back to the Codex way.
    - `note`, Codex: `waiting` until admit refuses the next row; then stop and resume with the note. The row then admitted is marked `helped` and the note is `delivered`. If no row is admitted (the section or the run ended): `not delivered`, no mark.
    - Anything else: `refused` with its reason ("the row is no longer open", "this attempt has ended", "the run is not paused").
  - Crash recovery: on start, a `run.json` `control` left over is finished from its record (pause: paused; skip: the mark is there, resume past it; note: `uncertain`, not sent again; stop: as stop).
  - For Claude, the runner calls `endInput()` after a `result` event when no note is waiting.

- [ ] **Step 1: Write the failing tests** with the fake agent:
  - `a page stop ends the run with Stopped at, code 4, not resumable`;
  - `pause waits for the END line and the score, then pauses and keeps the runner`;
  - `resume after pause starts a new attempt with --resume and the session id`;
  - `skip of the open row marks SKIPPED, stops the agent and resumes without reopening the row`;
  - `skip aimed at a row that is no longer open is refused and marks nothing`;
  - `a request id already applied does nothing on the next poll`;
  - `a Claude note write is accepted by the agent's input and marks the target row helped` (the write callback proves the transport write only; Task 9 checks the agent got it);
  - `a Codex note waits for the row to close and marks the next row that starts`;
  - `a Codex note with no row left to open is not delivered and marks nothing`;
  - `a pause is honoured when the agent asks admit for the next row before the poll sees the score` (fast-next-admit fixture);
  - `a note aimed at another row is refused`;
  - `a page stop with a survivor keeps the locks and waits to write Stopped at`;
  - `ti resume on a final stop refuses, and once no process is alive writes Stopped at and frees the locks`;
  - `ti stop still leaves the run resumable`;
  - `recovering a final stop writes Stopped at under the run's lock before freeing it, and never starts an agent`;
  - `stop while paused refuses the waiting requests and ends the run`;
  - `a reserved skip with no mark yet is finished with exactly one mark`;
  - `a skip whose mark exists but has no terminal status is finished without a second mark`;
  - `a note pending at a crash becomes uncertain and is not sent again`.
- [ ] **Step 2: Run** `node --test test/runner.test.mjs`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Apply pause, resume, stop, skip and notes in the runner"`.

### Task 5: The control endpoint and the view

**Files:**
- Modify: `src/server.mjs`, `src/run-view.mjs`
- Test: `test/server.test.mjs`, `test/run-view.test.mjs`

**Interfaces:**
- Consumes: Task 1 (`checkRequest`, `appendRequest`, `readControl`, `requestStatus`), Task 2.
- Produces:
  - `POST /api/runs/:id/control`, JSON body at most 4 KB. Checks the Origin (as release does), the identity, that the run folder exists, and that its runner is alive (Resume also needs state `paused`). The write happens inside `inRun`, on the anchored folder. The kit run never takes controls. Answers `202 { id }`, or 400, 403, 404 or 409 with `{ error }`.
  - The run view gains `controls: { target: { attempt, row } | null (the open row, or `paused` while paused), requests: [{ id, kind, row, text?, status, reason?, at }], canControl }` and `marks`. Note text is bounded and served as text.

- [ ] **Step 1: Write the failing tests** `a control from another origin is refused with 403 and writes nothing`; `a body over 4 KB, bad JSON or an unknown kind gives 400 and writes nothing`; `a control for a run whose runner is gone gives 409`; `the kit run refuses controls`; `a valid note gives 202 and one line in requests.jsonl`; `the view shows a request as requested, then with its outcome`.
- [ ] **Step 2: Run** the two test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Accept control requests from the page"`.

### Task 6: Controls on the page

**Files:**
- Modify: `web/ui/run.jsx`, `web/ui/shared.jsx`, built `web/app.js`, `web/app.css`
- Test: `test/view.test.mjs` (pure helpers), `web/ui/browser-check.mjs`

**Interfaces:**
- Consumes: Task 5's endpoint and view fields.
- Produces: Pause/Resume and Stop buttons enabled when `controls.canControl`; Stop asks to confirm. Each row's menu has Skip (open row only). The redesigned header and row menus stay; the browser-only "Add note" stays the private review note. A separate action, "Send note to agent", opens a box under the current row. For Claude it says "Marks this row as helped." For Codex it says "Codex gets it before the next row. It marks that row as helped." The request keeps its row and delivery status visible. Kit runs stay read only. Each request shows as requested, then applied, refused (with the reason), waiting, delivered or not delivered. The score card shows agent, unattended and reviewed, and "compares N of M rows" beside the baseline.

- [ ] **Step 1: Write the failing tests** for the pure helpers in `test/view.test.mjs`: `noteHint('codex')` and `noteHint('claude')` give the two hints; `requestLabel` maps each status to its words.
- [ ] **Step 2: Run** `node --test test/view.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement**, then `cd web/ui && npm ci && npm run build`.
- [ ] **Step 4: Run** `npm test`, and the browser check against a fixture run on port 7091. Expected: all pass; screenshots of the controls at desktop and phone width on the artifact page.
- [ ] **Step 5: Commit** `git commit -m "Show the controls and the three scores on the page"`.

### Task 7: Replay

**Files:**
- Modify: `src/run-view.mjs`, `src/server.mjs`, `web/ui/run.jsx`, built assets
- Test: `test/run-view.test.mjs`, `test/server.test.mjs`

**Interfaces:**
- Produces: `rowEvents(dir, row, { from = 0, limit = 500 }) -> { events, next }`: the events of that row from byte offset `from` in `events.jsonl`, cleaned again with the run's pinned secret commands, read with the 2a scan rules (sequential, 8 MB budget per call, over-long lines skipped). `next` is the offset to continue from, or null at the end of the file. `GET /api/runs/:id/rows/:row/events?from=N`. On a run that is not running, opening a row loads its events page by page with "Show more".

- [ ] **Step 1: Write the failing tests** `rowEvents returns only that row's events, cleaned again`; `rowEvents stops at the limit or the 8 MB budget and gives the offset to go on`; `following next reaches a row past the first 8 MB`; `the row events route refuses a bad row id with 400`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**, rebuild the page.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Replay a finished run row by row"`.

### Task 8: Compare

**Files:**
- Create: `src/compare.mjs`
- Modify: `src/server.mjs`, `web/ui/main.jsx` (a Compare page), built assets
- Test: `test/compare.test.mjs`, `test/server.test.mjs`

**Interfaces:**
- Produces: `compareRuns(a, b) -> { a: side, b: side, rows: [{ id, a: { score, via }, b: { score, via } }], covers, total }`, where a side is a run view or the baseline column of run `a`, and `rows` holds only rows whose verdict or Via differs. `covers` counts rows scored on both sides. `GET /api/compare?a=<run id>&b=<run id|baseline>`.

- [ ] **Step 1: Write the failing tests** `two runs list only rows whose verdict or Via differs`; `against the baseline the covers count leaves out rows with no baseline score`; `compare refuses an unknown run id with 404`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**, add the Compare page (two pickers, the scores side by side, the differing rows), rebuild.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Compare two runs or a run and its baseline"`.

### Task 9: Live check and README

**Files:**
- Modify: `README.md`

- [ ] **Step 1:** With `ti serve` running, start `ti run checklists/smoke --agent claude`. From the page: send a note during A1 asking the agent to put NOTE-OK in A1's note (A1 helped, unattended score lower, NOTE-OK in results.md proves receipt), Pause after A1, Resume, then Skip A2 (SKIPPED, A3 runs). Expected: exit 0, marks in `control/marks.jsonl`, no flagged lines in `events.jsonl`, no locks after.
- [ ] **Step 2:** `--agent codex`: send a note during A1 asking for NOTE-OK in A2's note. Expected: A2 starts with the note, is marked helped, and has NOTE-OK. Pause after A2, Resume, A3 finishes. The resumed attempt reports the same session ID.
- [ ] **Step 3:** A third run (codex): Skip A2, then Stop during A3. Expected: "Stopped at" filled, exit 4, not resumable, no survivors, locks freed.
- [ ] **Step 4:** Replay one finished run and compare the Claude and Codex runs.
- [ ] **Step 5:** README: the controls, what each one marks, the three scores, replay and compare.
- [ ] **Step 6: Commit** (after Codex agrees): `git commit -m "Document the controls"`.
