# Local Tester, Stage A: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ti run <checklist> --agent local` runs a checklist with a model served at an OpenAI-style address, using a shell, OpenLDR's MCP tools and one test browser.

**Architecture:** A new program, `tools/local-agent/`, is started by the runner once per section, like `claude -p` and `codex exec`. It talks to the model one row at a time, runs the tools itself, and writes scores, the progress log and evidence. It prints its steps as lines shaped like Codex's JSON stream, so the page reads them with the existing `mapCodex`.

**Tech Stack:** Node 24, ES modules, `node:test`, no packages. The model is reached with `fetch`. MCP servers are reached over stdio with newline-delimited JSON-RPC.

**Spec:** `docs/superpowers/specs/2026-12-12-local-tester-design.md`. Read it first. Stage B (pictures, upload, the second browser, the virtual screen) is out of this plan.

## Global Constraints

- Node 24, no packages, in `src/`, `tools/` and `test/` alike.
- No hints for any row. No text the program sends the model may name a page, a command or a value of a checklist row. The only row text is the row's own Step and "Pass when".
- The program never starts a second model engine and never stops a process by name. It stops only by the process ID it started.
- The engine process gets no `TI_RUN` in its environment and runs in its own process group.
- No `Co-Authored-By` lines in commits. Commit after each task. Work on a branch `local-tester-a`, in a worktree.
- Tests need no model and no Docker. They use the fake model server and the fake MCP server of Tasks 2 and 3.
- Never touch `~/cu-test`, the ports in a checklist's lock list, or a running run's folder from a test.
- Writing for people (README, messages the page shows, notes in `results.md`): short sentences, plain words, no em dashes.

## Review Focus

1. The model's address stops answering in the middle of a row. Expected: the program exits non-zero without scoring the row, so `ti` tries the section again. A dead engine is not the model's FAIL.
2. The model answers with text and no tool call, or with arguments that are not JSON. Expected: it is told to use a tool, the step counts, and the row goes on.
3. A note or score from the model holds `|` or a newline. Expected: the `results.md` table stays whole (`problems(md, ids)` returns nothing).
4. A tool returns a very large result (a 2 MB page, a long install log). Expected: the model gets a cut copy, and the full text goes to the evidence file.
5. An MCP server exits while the row runs. Expected: the tool call returns an error text to the model, the server is started again once, and the row goes on.

Each line has its test in the task named beside it below (Tasks 2, 6, 4, 5, 3).

## File Structure

| File | Responsibility |
|------|----------------|
| `tools/local-agent/shell-guard.mjs` | Decides whether one shell command may run |
| `tools/local-agent/model.mjs` | One chat request to the model; parses the tool call |
| `tools/local-agent/mcp.mjs` | A stdio MCP client: start, list tools, call, close |
| `tools/local-agent/book.mjs` | Writes `results.md`, the progress log, evidence and "Where a run is" |
| `tools/local-agent/journal.mjs` | The notes file kept between rows |
| `tools/local-agent/tools.mjs` | The tool list for a stage, and running one tool call |
| `tools/local-agent/row.mjs` | One row's conversation, with the five kinds of help |
| `tools/local-agent/emit.mjs` | Prints a step as a Codex-shaped JSON line |
| `tools/local-agent/main.mjs` | The entry: one section, row by row |
| `src/streams/local.mjs` | The command line the runner starts |
| `src/engine.mjs` | Starts and stops the model engine for a run |
| `src/probe-local.mjs` | The probe for `local` |
| `test/fixtures/fake-model.mjs`, `test/fixtures/fake-mcp.mjs` | Test doubles |
| Modified: `src/runner.mjs`, `src/events.mjs`, `src/agent-home.mjs`, `src/section.mjs`, `src/commands.mjs`, `src/run-view.mjs`, `src/results.mjs`, `bin/ti.mjs`, `checklists/smoke/settings.json`, `checklists/openldr-ce/settings.json`, `README.md` | Teach `ti` the third tester |

---

### Task 1: The shell guard

**Files:**
- Create: `tools/local-agent/shell-guard.mjs`
- Test: `test/local-shell-guard.test.mjs`

**Interfaces:**
- Produces: `allowed(command: string, { folders: string[] }): { ok: true } | { ok: false, why: string }`. `folders` are absolute paths the run owns.

- [ ] **Step 1: Write the failing tests**

```js
const f = { folders: ['/home/u/cu-test', '/home/u/runs/r1'] };
assert.equal(allowed('docker --version', f).ok, true);
assert.equal(allowed('rm -rf /home/u/cu-test/site', f).ok, true);
assert.equal(allowed('cd /home/u/cu-test/site && docker compose down -v', f).ok, true);
assert.equal(allowed('sudo ls', f).ok, false);
assert.equal(allowed('rm -rf /home/u/Documents', f).ok, false);
assert.equal(allowed('rm -rf ~', f).ok, false);
assert.equal(allowed('ls; rm notes.txt', f).ok, false);            // a relative path is outside
assert.equal(allowed('echo hi | xargs rm', f).ok, false);
assert.equal(allowed('bash -c "sudo ls"', f).ok, false);
assert.equal(allowed('echo $(pkill node)', f).ok, false);
assert.equal(allowed('pkill -f node', f).ok, false);
assert.equal(allowed('kill 1234', f).ok, true);                     // by process ID
assert.equal(allowed('docker rm -f openldr-cloudbeaver', f).ok, false);
assert.equal(allowed('docker compose -p other down', f).ok, false);
assert.equal(allowed('git push', f).ok, false);
assert.match(allowed('sudo ls', f).why, /sudo/);
```

- [ ] **Step 2: Run `node --test test/local-shell-guard.test.mjs`.** Expected: FAIL, module not found.

- [ ] **Step 3: Implement `allowed`.** Split the command at `;`, `&&`, `||`, `|` and newlines outside quotes, and test each part. Rules, from the spec: refuse `sudo`, `pkill`, `killall`, `shutdown`, `reboot`, `mkfs`, `dd`, `git push|reset|clean`, `eval`, `xargs` with a denied word, and `bash -c`, `sh -c`, `$(...)` or backticks whose inner text fails the same check. `rm`, `mv` and `chmod -R` pass only when every path argument is absolute or starts with `~/`, and resolves inside one of `folders`. `docker rm|stop|kill|volume|network|system` are refused. `docker compose ... down|rm|stop` passes only when the same part or an earlier `cd` part names a folder inside `folders`, and no `-p` flag is given. `~` expands to the home folder.

- [ ] **Step 4: Run the test.** Expected: PASS.

- [ ] **Step 5: Commit** (`Local tester: the shell guard`).

---

### Task 2: The model client and the fake model

**Files:**
- Create: `tools/local-agent/model.mjs`, `test/fixtures/fake-model.mjs`
- Test: `test/local-model.test.mjs`

**Interfaces:**
- Produces: `ask({ url, key, model, messages, tools, thinkTokens, timeoutMs = 900000 }): Promise<{ call: { id, name, args } | null, badArgs: boolean, text: string, promptTokens: number, outTokens: number, ms: number }>`. Throws `ModelDown` (exported class) when the address refuses, times out, or answers 5xx, after 3 tries 20 s apart.
- Produces (fixture): `fakeModel(script): Promise<{ url, close(), requests: object[], headers: object[] }>`. `script` is an array of replies used in order: `{ call: { name, args } }`, `{ text }`, `{ rawArgs: 'not json' }`, `{ status: 503 }` or `{ hang: true }`. It serves `POST /v1/chat/completions` and `GET /v1/models` on a free port of 127.0.0.1.

- [ ] **Step 1: Write the failing tests**

```js
test('a tool call comes back parsed', async () => {
  const m = await fakeModel([{ call: { name: 'shell', args: { command: 'ls' } } }]);
  const r = await ask({ url: m.url, key: 'k', model: 'x', messages: [{ role: 'user', content: 'hi' }], tools: [], thinkTokens: 600 });
  assert.deepEqual(r.call.name, 'shell'); assert.deepEqual(r.call.args, { command: 'ls' });
  const sent = m.requests[0];
  assert.equal(sent.temperature, 0);
  assert.deepEqual(sent.chat_template_kwargs, { enable_thinking: true });
  assert.equal(sent.reasoning_budget_tokens, 600);
  assert.equal(sent.max_tokens, 1300);
  assert.equal(m.headers[0].authorization, 'Bearer k');
});
test('text without a call', async () => { /* { text: 'hello' } -> call null, text 'hello' */ });
test('arguments that are not JSON', async () => { /* { rawArgs: 'not json' } -> call.args {}, badArgs true */ });
test('a dead address throws ModelDown after three tries', async () => { /* three { status: 503 }; pass a tries delay of 0 through an option retryMs */ });
test('thinkTokens 0 sends no thinking fields', async () => {});
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement both files.** `ask` takes an extra option `retryMs = 20000` for the tests. Only the first tool call of a reply is used.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** (`Local tester: the model client`).

---

### Task 3: The MCP client and the fake MCP server

**Files:**
- Create: `tools/local-agent/mcp.mjs`, `test/fixtures/fake-mcp.mjs`
- Test: `test/local-mcp.test.mjs`

**Interfaces:**
- Produces: `startMcp({ command, args = [], env = {} }): Promise<Mcp>` with `Mcp.tools(): Promise<{ name, description, inputSchema }[]>`, `Mcp.call(name, args, { timeoutMs = 600000 }): Promise<{ text: string, error: boolean }>`, `Mcp.close(): Promise<void>`. `call` joins the text parts of the result. When the server has exited, `call` starts it again once and repeats the call; if that fails too it returns `{ text: 'the tool's server stopped: <reason>', error: true }`. It never throws for a server fault.
- Produces (fixture): `test/fixtures/fake-mcp.mjs`, a script run with `node`. It answers `initialize`, `tools/list` (two tools: `echo`, `die`) and `tools/call`. `echo` returns its `text` argument. `die` exits the process.

- [ ] **Step 1: Write the failing tests:** tools are listed; `echo` returns the text; after `die`, the next `echo` still answers (restarted once); a command that does not exist gives `error: true` and no throw; `close` ends the child (its PID is gone).
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.** Protocol version `2024-11-05`, one JSON object per line, as the pilot's `Browser` class in `~/kasi-checklist-probe/harness.py` does.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** (`Local tester: the MCP client`).

---

### Task 4: Bookkeeping

**Files:**
- Create: `tools/local-agent/book.mjs`
- Modify: `src/results.mjs` (add two exports)
- Test: `test/local-book.test.mjs`, `test/results.test.mjs`

**Interfaces:**
- Produces in `src/results.mjs`: `setRowScore(md: string, id: string, { score, via, note }): string` and `setWhere(md: string, key: string, value: string): string`. Both escape `|` and turn newlines into spaces, with the escaping `src/table.mjs` reads back.
- Produces in `book.mjs`: `createBook({ runDir, now = () => new Date() })` returning `{ start(row), wait(row, what), end(row, score, { via, note }), runEnd(total), where(key, value), stoppedAt(text), evidence(row, name, text): string, scored(): Map<string, { score }>, }`. `end` writes the row to `results.md` and then the END line. Progress lines use `localStamp` from `src/preflight.mjs` and the format `src/progress.mjs` parses. `evidence` writes `evidence/<row>-<name>` in the run folder and returns the file name.

- [ ] **Step 1: Write the failing tests**

```js
test('a note with a pipe and a newline keeps the table whole', () => {
  const md = buildResults(checklist);                 // the smoke checklist fixture
  const out = setRowScore(md, 'A1', { score: 'BUG: saw a|b', via: 'shell', note: 'line one\nline two' });
  assert.deepEqual(problems(out, ids), []);
  assert.equal(readScores(out).get('A1').score, 'BUG: saw a|b');
  assert.equal(readScores(out).get('A1').note, 'line one line two');
});
test('setWhere fills one key and leaves the others', () => {});
test('end writes the score before the END line, and parseProgress reads PASS', () => {});
test('start then wait then end are three lines in order', () => {});
test('evidence writes evidence/A1-steps.md and returns its name', () => {});
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Writes to `results.md` go through a temporary file and a rename.
- [ ] **Step 4: Run `node --test test/local-book.test.mjs test/results.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** (`Local tester: scores, log and evidence`).

---

### Task 5: The journal and the tools

**Files:**
- Create: `tools/local-agent/journal.mjs`, `tools/local-agent/tools.mjs`
- Test: `test/local-tools.test.mjs`

**Interfaces:**
- Consumes: `allowed` (Task 1), `Mcp` (Task 3).
- Produces: `createJournal(file)` returning `{ add(line: string), text(max = 40): string }`. `text` returns the last `max` lines, or `(none yet)`.
- Produces: `toolDefs({ stage, servers }): object[]`, OpenAI function definitions. `servers` is `{ [name]: Mcp }`.
- Produces: `runTool(call: { name, args }, ctx): Promise<{ text: string, full: string, error: boolean, refused: boolean, via: string, server: string | null, tool: string, toolArgs: object }>`. `ctx` is `{ servers, folders, guides: string[], journal, shellSecs = 900, cap = 30000, cwd }`. `text` is what the model gets, cut to `cap` characters with a line that says how much was cut. `full` is the whole result. `via` is one of `shell`, `CLI`, `MCP`, `browser`, `` (empty for `remember`, `read_guide`).

Stage A tools, with the names the model sees:

| Name | Arguments | What `runTool` does |
|------|-----------|---------------------|
| `shell` | `command` | Checks `allowed`. Runs `bash -lc` in `cwd` with a time limit. Returns the output's first 1,200 and last 2,200 characters and the exit code. `via` is `CLI` when the command's first word ends in `openldr`, else `shell`. |
| `openldr_search`, `openldr_describe`, `openldr_run` | the server tool's own, plus `install` (a server name such as `openldr-site`, needed only when two exist) | Calls `search_commands`, `describe_command`, `run_command` on that server. Offered only when a server whose name starts with `openldr-` is in `servers`. |
| `open_page` `url`; `click` `ref`; `type_text` `ref`, `text`, `submit`; `press_key` `key`; `select` `ref`, `values`; `look` | | Calls `browser_navigate`, `browser_click`, `browser_type`, `browser_press_key`, `browser_select_option` on the `cu-browser` server with the argument `target` for the ref, then `browser_snapshot`, and returns the page address, title and element list. Offered only when `cu-browser` is in `servers`. |
| `read_guide` | `name` (optional), `find` (optional) | No name: the file names in `guides`. A name: that file. With `find`: only the paragraphs that hold the word, with their headings. |
| `remember` | `fact` | `journal.add`. |
| `finish` | `score` (`PASS`, `FAIL`, `BUG`, `NEEDS-STAGE-B`), `note` | Not run by `runTool`: the row loop handles it. |

After a `type_text`, `runTool` adds `typed "<text>" into <the element's line from the last page>` to the journal.

- [ ] **Step 1: Write the failing tests:** a refused `shell` command has `refused: true` and runs nothing; a shell output of 100,000 characters comes back under 3,600 with `full` whole (Review Focus 4); `openldr_run` reaches the fake MCP's tool; `open_page` against the fake MCP returns the element list and `via: 'browser'`; `type_text` writes the journal line with the field's label; `read_guide` with `find` returns only matching paragraphs; `toolDefs` leaves out the browser tools when `servers` has no `cu-browser`.
- [ ] **Step 2: Run them.** Expected: FAIL. Extend `test/fixtures/fake-mcp.mjs` with the tool names this task calls.
- [ ] **Step 3: Implement both files.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** (`Local tester: the journal and the stage A tools`).

---

### Task 6: One row

**Files:**
- Create: `tools/local-agent/row.mjs`, `tools/local-agent/emit.mjs`
- Test: `test/local-row.test.mjs`

**Interfaces:**
- Consumes: `ask`, `ModelDown` (Task 2), `toolDefs`, `runTool` (Task 5).
- Produces in `emit.mjs`: `emitter(write = (s) => process.stdout.write(s))` returning `{ started(sessionId), said(text), tool(result), turn() }`. Lines are Codex's shapes, which `mapCodex` in `src/events.mjs` already reads: `{type:'thread.started',thread_id}`; `{type:'item.completed',item:{id,type:'agent_message',text}}`; for a shell tool `{type:'item.completed',item:{id,type:'command_execution',command,aggregated_output,exit_code,status}}`; for every other tool `{type:'item.completed',item:{id,type:'mcp_tool_call',server,tool,arguments,result:{content:[{type:'text',text}]},error,status}}`; `{type:'turn.completed',usage:{}}`. Tools without a server use the server name `local`. `aggregated_output` and result text are cut to 4,000 characters.
- Produces in `row.mjs`: `runRow({ id, step, passWhen, rules, sectionNote, model, ctx, help, limits, emit, now }): Promise<{ score: string, note: string, via: string, steps: object[], counts: { steps, refused, repeats, pushed, proofAsked } }>`.
  - `model`: `{ url, key, model, thinkTokens }`. `help`: `{ noEarlyGiveUp, repeatStop, proof }`, booleans. `limits`: `{ minutes, steps }`.
  - `score` is one of `PASS`, `FAIL: <why>`, `BUG: <why>`, `NEEDS-STAGE-B: <what>`. A FAIL or BUG takes its text from the model's note.
  - `via` joins the distinct non-empty `via` values of the row's tools with `, `.
  - Throws `ModelDown` through; scores nothing in that case.

Behaviour, each with a test:

1. Messages are the system text (`rules`), then one user message with the row ID, Step, "Pass when", the section note when given, and `journal.text()`.
2. Before each request, every tool result but the newest is cut to 350 characters plus `[older result removed to save room]`.
3. A reply with no tool call, or with `badArgs`, gets the user message `Use a tool. If the row is done, call finish.` and counts as a step. (Review Focus 2)
4. **No early give-up** (`help.noEarlyGiveUp`): a `finish` with FAIL or BUG within the first 8 steps is refused once with: `Not accepted yet: you gave up after very few tries. Read the guide for this step, then try again another way. You may score FAIL or BUG only after that.`
5. **Repeat stop** (`help.repeatStop`): the same name and arguments a third time in a row is not run. A call whose result text equalled the previous two results of the same tool name is treated the same. The model gets: `Not run: this did not change anything three times. It does not work. Think about why and do something different, or read your notes.`
6. **Proof** (`help.proof`): the first `finish` with PASS is refused with `Before PASS: the row passes when: <passWhen>. Say which result you saw that shows each part holds. Then call finish again with the score you now think is right.` The second `finish` stands, whatever its score.
7. `NEEDS-STAGE-B` is accepted at once and is exempt from 4 and 6.
8. At `limits.steps` the row ends `FAIL: ran out of steps`. Past `limits.minutes` it ends `FAIL: ran out of time`.
9. Every tool result is passed to `emit.tool`, every model text to `emit.said`.

- [ ] **Step 1: Write one failing test per behaviour above**, driving `runRow` with `fakeModel` scripts and a `ctx` whose shell runs `echo`. For 4: script `[finish FAIL, shell, finish FAIL]` gives `counts.pushed === 1` and score `FAIL: ...`. For 5: three identical `shell` calls, then `finish`; the third is not run (`counts.repeats === 1`). For 6: `[finish PASS, finish BUG]` gives a BUG. For 3: `[{text:'I think'}, {rawArgs:'x'}, finish PASS, finish PASS]` gives PASS and `counts.steps === 4`. One more: a `ModelDown` from `ask` rejects `runRow`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement both files.**
- [ ] **Step 4: Run them, and check the emitted lines against `mapCodex`:** `mapLine('codex', line)` returns no event of kind `unknown` for any line the row printed.
- [ ] **Step 5: Commit** (`Local tester: one row, with its help`).

---

### Task 7: One section

**Files:**
- Create: `tools/local-agent/main.mjs`, `tools/local-agent/rules.md`
- Test: `test/local-main.test.mjs`

**Interfaces:**
- Consumes: everything above; `readRun` (`src/run-folder.mjs`), `parseChecklist` (`src/checklist.mjs`), `admit` (`src/admit.mjs`), `mcpConfig` output as written by the runner.
- Produces: the program `node tools/local-agent/main.mjs`. Environment: `TI_RUN` (the run folder), `TI_ATTEMPT`, `TI_LOCAL` (the path of a JSON file the runner writes, Task 8). stdin: the section prompt. Exit codes: 0 every row of the section scored or blocked; 1 a fault of the program; 3 the model's address is down (`ModelDown`); the runner's own code for a root stop is reached through `results.md`, not through this exit code.
- `TI_LOCAL` file: `{ url, keyFile, model, stage, thinkTokens, rowMinutes, maxSteps, help: { noEarlyGiveUp, repeatStop, proof }, mcpServers: { [name]: { command, args, env } }, folders: string[], guides: string[], rootIds: string[], rows: string[], sectionNote: string, preflight: boolean }`.

What `main` does, in order:

1. Reads `TI_LOCAL`, `run.json`, the run's `checklist.md` and `results.md`. Prints `thread.started` with an ID `local-<attempt>-<random>`.
2. Starts each MCP server in `mcpServers`. A server that fails to start is left out and named in a printed message.
3. When `preflight` is true and "Where a run is" has no "Preflight" value: runs one unscored conversation, through `runRow`, with the ID `preflight`, the Step `Do the checks under "Before each run" in the checklist, with the shell.` and the "Pass when" `Each check is done and you say what you found.` Its help is all off. Its note goes to `book.where('Preflight', note)`. A FAIL or BUG there writes `Stopped at` as `preflight: <note>` and exits 0.
4. For each row in `rows` without a score:
   - If a row in its Needs list is scored FAIL, BUG or BLOCKED: writes `BLOCKED by <the first such row, or the row that one names> (<its cause>)`, with START and END lines, and goes on. No model call.
   - Calls `admit`. A refusal ends the program with exit 1 and the refusal's text.
   - `book.start`, then `runRow`. While a tool call runs longer than 5 minutes, `book.wait` every 5 minutes.
   - Writes `evidence/<row>-steps.md` (every step: the tool, its arguments, the full result) and, at the row's first browser result, `evidence/<row>-start.md` (the element list).
   - `NEEDS-STAGE-B: x` is written as `BLOCKED by stage A (x)`. Everything else as scored.
   - `book.end`, `book.where('Last row done', id)`, a journal line `Row <id> ended <score>: <note>`.
   - A root row (in `rootIds`) that ends FAIL, BUG or BLOCKED: `book.stoppedAt('<id> <score>')`, exit 0.
5. On `ModelDown`: prints a message, leaves the row unscored (its START line stays without an END), exits 3. (Review Focus 1)
6. Closes the MCP servers on every way out.

`rules.md` is the system text: the tester's rules in under 300 words, with `{{CHECKOUT}}` and `{{GUIDES}}` filled by `main`. It says: test like a person; one tool call at a time; commands only as a guide gives them; find the guides with `read_guide`; never ask for help, never use `sudo`; use `remember` for anything a later row needs; `finish` with PASS only when every part of "Pass when" holds, FAIL when you could not do it, BUG when the product did something wrong and say what you saw. It names no page and no command. A checklist folder may hold its own `local-rules.md`, used in its place.

- [ ] **Step 1: Write the failing tests**, each starting `main.mjs` as a child process on a temporary run folder made with `createRunFolder` from the smoke checklist, with `fakeModel`:
  - three rows scored PASS: `results.md` has three scores, the log has three START and END pairs, three `-steps.md` files exist, exit 0;
  - a second start skips scored rows (the fake model gets no request for them);
  - a row whose needed row is FAIL is written BLOCKED with no model request;
  - `NEEDS-STAGE-B: a picture` is written `BLOCKED by stage A (a picture)`;
  - a root FAIL fills "Stopped at" and stops before the next row;
  - a model that answers 503 gives exit 3 and no score for the open row;
  - with `preflight: true`, the note lands in "Where a run is" before the first row starts.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** (`Local tester: a section, row by row`).

---

### Task 8: Teach `ti` the third tester

**Files:**
- Create: `src/streams/local.mjs`
- Modify: `bin/ti.mjs:73,96` (accept `local`), `src/runner.mjs:323-347,554` (command, minutes, map), `src/events.mjs:68-75,200-213` (`sessionIdOf`, `mapLine`), `src/agent-home.mjs:9-75`, `src/section.mjs:78`, `src/commands.mjs:172,219,310` and `src/start.mjs:203` (the `deps.probeOk` calls), `src/run-view.mjs:417`
- Test: `test/streams.test.mjs`, `test/events.test.mjs`, `test/agent-home.test.mjs`, `test/section.test.mjs`, `test/runner.test.mjs`, `test/run-view.test.mjs`

**Interfaces:**
- Produces: `command({ node = process.execPath, cwd }): { bin, args, cwd }` in `src/streams/local.mjs`; `args` is the absolute path of `tools/local-agent/main.mjs`.
- Produces: `localSettings({ run, agent: a, cfg, values, todo, settings, sectionNote, firstSection }): object`, exported from `src/streams/local.mjs`: the `TI_LOCAL` object of Task 7. `folders` is the run folder plus the lock list's folders, expanded. `guides` comes from `run.agents.local.guides` (paths with `{{CHECKOUT}}`). `rootIds` are the checklist's root rows. `preflight` is true for the run's first section when `run.agents.local.preflight` is true. Defaults: `stage 'a'`, `thinkTokens 600`, `rowMinutes 60`, `maxSteps 80`, all help on.
- Changes: `sectionMinutes(timeLimits, todo, rowMinutes = null)`: with `rowMinutes`, each row counts `max(its own limit, rowMinutes)`.
- Changes: `agentEnv('local', ...)` returns the plain variables, plus `TI_RUN`, `TI_ATTEMPT` and `TI_LOCAL`, and no config-folder variable. `prepareHome('local')` returns `{ dir: null, env: {} }` and makes no folder.
- Changes: `sessionIdOf('local', obj)` and `mapLine('local', line)` behave as for `codex`.
- Changes: `agentOf` in `run-view.mjs:417` (not exported; test it through the run list) knows `local`. `noteHint` in `web/view.mjs:53` already gives `Marks this row as helped.` for any tester but Codex, which is right for `local`, so it stays.

In `runner.mjs`, for `agent === 'local'`: write `local-<L>.json` in the run folder with `localSettings(...)`, pass its path as `TI_LOCAL`, start `command()`, give the section prompt as input, use `mapCodex`, compute the limit with `rowMinutes`, and add 10 minutes a section for the preflight when it runs. A `local` attempt is never resumed by session: `resume` is not passed. An exit code 3 from the program is recorded as the reason `the model stopped answering` and counts as a failed try.

- [ ] **Step 1: Write the failing tests:** the command line; `localSettings` defaults and filled values; `sectionMinutes(limits, ['A1','E9'], 60)` is 150 with a default of 15 and E9 at 90; `agentEnv('local')` holds no `CLAUDE_CONFIG_DIR` or `CODEX_HOME` and refuses unknown names as before; `mapLine('local', ...)` equals `mapLine('codex', ...)` for a recorded line; in `runner.test.mjs`, a run with `agent: 'local'` and a spawn double scores a section and saves `local-A.json`; a double that exits 3 leaves the section for a second try.
- [ ] **Step 2: Run `npm test`.** Expected: the new tests FAIL, the old ones pass.
- [ ] **Step 3: Implement.** The four `deps.probeOk` calls stay as they are in this task: give `local` a probe double in the tests. Task 9 puts the real probe behind them.
- [ ] **Step 4: Run `npm test`.** Expected: PASS, all of it.
- [ ] **Step 5: Commit** (`ti: a third tester named local`).

---

### Task 9: The probe and the engine

**Files:**
- Create: `src/probe-local.mjs`, `src/engine.mjs`
- Modify: `src/commands.mjs` (`cmdProbe`, `probeStatus` at line 66 which is the `probeOk` of the four call sites, `cmdRun`, `cmdResume`, `lockKeys`), `src/runner.mjs` (start before the first section, stop on every way out)
- Test: `test/probe-local.test.mjs`, `test/engine.test.mjs`, `test/commands.test.mjs`

**Interfaces:**
- Consumes: `ask` (Task 2), `portTaken` (`src/preflight.mjs`), `ownerNow`, `ownerAlive` (`src/owner.mjs`).
- Produces: `probeLocal(a, { now }): Promise<{ pass: boolean, reasons: string[], fingerprint: string }>`. `a` is `run.agents.local`. It passes when `GET <origin>/v1/models` lists `a.model` and one `ask` with a single tool `add(a: number, b: number)` and the question `Use the add tool to add 17 and 25.` returns a call named `add` with `a` and `b` equal to 17 and 25 in either order. The fingerprint is a SHA-256 of `model`, `url`, and the size and modified time of `modelFile` when given. The passed fingerprint is saved in `<state>/probe-local.json`.
- Produces: `probeLocalOk(a, stateDir): string | null`, the text of what stops a run, or null.
- Produces: `startEngine(a, { availableKb, spawn, portTaken, waitMs = 120000 }): Promise<{ pid, owner }>` and `stopEngine(handle): Promise<void>`. `startEngine` throws with a plain message when: the port of `a.url` is taken; `a.modelFile`'s size plus 6 GB is more than the available memory (`MemAvailable` in `/proc/meminfo`); the address does not answer `GET /v1/models` within `waitMs`. The child is started detached, in its own process group, with the plain environment only (no `TI_RUN`). `stopEngine` sends SIGTERM to that PID only when `ownerAlive(handle.owner)` says it is still the same process, then SIGKILL after 10 s.
- Changes: `lockKeys(run, agent)` adds `port:<the port of run.agents.local.url>` when `agent === 'local'`.
- A probe needs a running engine. With a `start` command in the settings, `ti probe local` and `ti run` start the engine themselves and `ti probe` stops it after.

- [ ] **Step 1: Write the failing tests:** the probe passes against `fakeModel` with the right call, and fails with a reason for a wrong sum, for a missing model name and for a dead address; a changed `modelFile` time makes `probeLocalOk` return a text; `startEngine` with a child double: refuses a taken port, refuses on low memory (`availableKb` given), passes no `TI_RUN`; `stopEngine` does not signal a PID whose start time changed; `lockKeys(run, 'local')` holds the port.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement, and wire the runner:** the engine starts after the locks are taken and before the first section, and stops when the run finishes, fails, stops or pauses. The handle is saved in `run.json` as `engine: { pid, owner }`, so `ti resume` in a new process can stop a leftover engine before it starts one. `runWorkers` in `src/agent-process.mjs` needs no change, since the engine carries no `TI_RUN`; add a test that says so.
- [ ] **Step 4: Run `npm test`.** Expected: PASS.
- [ ] **Step 5: Commit** (`ti: the probe and the engine for local`).

---

### Task 10: Settings, the README, and a real run

**Files:**
- Modify: `checklists/smoke/settings.json`, `checklists/openldr-ce/settings.json`, `README.md`
- Test: `test/checklist-folder.test.mjs`

- [ ] **Step 1: Add the `local` tester to both settings files.** Under `run.agents`:

```json
"local": {
  "model": "gemma-4-e4b-q8",
  "url": "http://127.0.0.1:18431/v1/chat/completions",
  "keyFile": "~/.config/ti/local-model.key",
  "modelFile": "~/Projects/Repositories/custom-mobile-project/devices/samsung-c2s/data/models/gemma-4-E4B-it-Q8_0.gguf",
  "start": ["~/Projects/Repositories/custom-mobile-project/server/app/kasi", "serve",
    "-m", "{{MODEL_FILE}}",
    "--ctx", "32768", "--host", "127.0.0.1", "--port", "18431",
    "--api-key-file", "{{KEY_FILE}}", "--alias", "gemma-4-e4b-q8",
    "--state-dir", "{{STATE}}/local-engine", "-t", "16"],
  "stage": "a",
  "rowMinutes": 60,
  "thinkTokens": 600
}
```

Both paths were checked on 2026-12-12. Check them again with `ls` before the real run. For `openldr-ce` add `"preflight": true` and `"guides"` as the docs folders the run's `brief.md` names, with `{{CHECKOUT}}` in place of the checkout path. The smoke checklist gets `"guides": []`. `startEngine` makes the key file with a random key when it is missing, mode 600. The loader's test checks both folders still load and that `local` has a `url`.

- [ ] **Step 2: Write the README section "A local model as the tester":** what `local` is, the settings above in a table, the five kinds of help and their switches, what stage A leaves BLOCKED, the 60-minute row limit, that the shell guard is not a security boundary, and how to read a row's `-steps.md`. Add `local` to the commands table.

- [ ] **Step 3: Run `npm test`.** Expected: PASS.

- [ ] **Step 4: The real smoke run.** Check first: `free -h` shows 16 GB available, no other engine runs (`pgrep -x kasi`), and `node bin/ti.mjs status` shows no run holding port 18431. Then:

```bash
node bin/ti.mjs probe local --checklist checklists/smoke
node bin/ti.mjs run checklists/smoke --agent local
```

Expected: `pass`; then exit 0, three scored rows in the run's `results.md`, three `-steps.md` files, and no `kasi` process left after it (`pgrep -x kasi` prints nothing). Read the three `-steps.md` files and say whether each PASS is true.

- [ ] **Step 5: Commit** (`Local tester: settings and the README`).

The OpenLDR checklist run itself is not a step of this plan. It needs the operator's go-ahead, since it takes the `~/cu-test` locks for a day or more.

## What this plan does not prove

- That a PASS from the model is true. The tests prove the harness, with a fake model.
- That the page shows a `local` run well on a phone. The events reuse Codex's shapes, and nobody has looked at a real `local` run on the page yet. Task 10's smoke run is the first look.
- Anything about stage B.
