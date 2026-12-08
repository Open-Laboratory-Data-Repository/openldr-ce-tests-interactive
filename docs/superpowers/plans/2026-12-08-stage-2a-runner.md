# Stage 2a: the runner. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ti run <checklist> --agent claude|codex` runs a whole checklist the way the kit does, one agent process per section. It keeps the kit's rules and the agent away from the operator's own setup. The page shows the run live, with the agent's words and tool calls, through the safe view.

**Architecture:** The runner and the page server are separate programs that share one folder per run (design, Approaches 1). The runner pins the checklist, the brief and a clone of the checkout into the run folder. It takes locks on the environment, starts the agent per section in its own process group, and maps the agent's stream field by field into cleaned events in `events.jsonl`. The page reads run folders read only and builds the same run view as stage 1, plus the agent feed.

**Tech Stack:** Node 24, plain JavaScript modules, no dependencies, no build step, `node:test`. Claude Code 2.1.337 (`claude -p`, stream-json). Codex CLI 0.159.2 (`codex exec --json`).

**Spec:** `docs/superpowers/specs/2026-12-08-tests-interactive-design.md`: "Checklists", "Run folders", "Stage 2: the runner", "The safe view". Stage 1's plan, `2026-12-08-stage-1-watcher.md`, built the modules this one reuses.

**Split (my call):** the design's stage 2 is two plans, each usable on its own. This plan (2a) runs and shows a run. Plan 2b adds the controls (pause, resume, stop, skip, note), the helped and SKIPPED marks, the unattended and reviewed scores, replay and compare. In 2a the agent's stdin closes after the prompt, `ti stop` is the only way to end a run early, and the page has no controls. `--rows`, `--reuse` and `--clean` are stage 4, as the design orders them: a 2a run always covers every row.

## Global Constraints

- Node 24 or later, `"type": "module"`, no runtime dependencies. Tests with `node --test 'test/*.test.mjs'`.
- Copy rules for any text the page or the CLI shows: short plain sentences, no em dashes, no emoji.
- The kit run in `~/cli-run` stays read only, and so do `~/cu-test`, `~/cu-runs`, Docker, and ports 8081-8083 and 8444-8446. The runner checks them; the build never acts on them. No OpenLDR checklist run starts while the kit run is going. During the build, real agents run only in the probe, the two sample recordings (Task 6) and the smoke checklist (Tasks 2 and 12). Nothing else starts a real agent.
- openldr_ce is read only: files come from `git -C <repo> show <commit>:<path>`, the clone from `git clone`; never switch its branch.
- Never signal a process this tool did not start. The runner records the process group of each agent it starts, and only those groups are signalled.
- Run folders live under `~/tests-interactive/runs/` (setting `runsRoot`). Operator-only files live under `~/tests-interactive/operator/<run id>/`. Locks live under `~/tests-interactive/locks/`. Agent homes live under `~/tests-interactive/agent-home/{claude,codex}/`, with folders mode 700 and files mode 600.
- Nothing reaches the browser except through the safe view: events are cleaned when written, text is cleaned again when served, and evidence goes through `evidenceDecision`.
- A stream field the mapping does not know keeps only its name, size and kind, never its value. The same holds for an unexpected field or shape inside a known event or tool.
- The agent homes are a configuration check, not a sandbox. The two sign-in copies never appear in a fixture, a probe record, `raw/`, `events.jsonl`, or anything served or exported.
- Commit after each task once Claude and Codex both agree on it (operator, 2026-12-08). No Co-Authored-By lines.

## Review Focus

1. A stream line that is not JSON, or is cut off because the agent was killed mid-write. The line becomes one `system` event saying a line was unreadable, with its size only. The runner keeps reading. Test in Task 7.
2. A newer CLI adds an event type or a field the mapping does not know. Only its name, size and kind reach `events.jsonl`, never its value, so a secret in a new field cannot leak. Test in Task 7.
3. The agent exits or times out in the middle of a row. The next try gets the resume note, and the attempt counter goes up once per try. A row with an END line but no score is still to do. Test in Task 9.
4. A stale lock after a crash or a reboot (dead PID, or a different boot ID). The runner does not take it on its own. `ti status` shows it as stale, and `ti unlock` frees it only after the operator types yes. Test in Task 3.
5. Two names for the same resource: `~/cu-test`, `/home/<user>/cu-test/` and a symlink to it all give one lock key. Port `8081` and `"8081"` give one key. Test in Task 3.
6. The kit run starts while a run is going. The agent must pass `ti admit <row>` before each row, and the runner also checks the kit every 2 s. The admission stops it before a new row. The watch stops it within one poll, which may be mid-row, and the run pauses (operator, 2026-12-08: admission plus watch). Test in Tasks 4 and 9.
7. A root row gets FAIL or BUG while the agent keeps working, or hangs. The runner stops the agent at once and starts no later row. Test in Task 9.
8. The runner dies or the machine reboots with a run paused or with survivors. The locks stay with the run, `ti resume` reclaims them only when no owner is alive, and `ti unlock` refuses while the owner or a survivor is alive. Test in Tasks 3 and 10.

---

## File structure

| File | Responsibility |
|------|----------------|
| `src/results.mjs` (extend) | The kit's results rules: `buildResults`, `stripChecklist`, `unscoredIds`, `rootStop`, `stoppedAt`, `setStoppedAt`, `secretLines` |
| `src/checklist.mjs` (extend) | Run settings, brief, prompt template and Needs order checks when loading a checklist folder |
| `src/locks.mjs` | Resource keys, taking all locks in one step, stale detection, freeing |
| `src/preflight.mjs` | Is the kit run idle? Is the environment clean? Did the probe pass? |
| `src/run-folder.mjs` | Makes a run folder: pinned copies, the operator copy, the clone, `run.json`, `results.md` |
| `src/agent-home.mjs` | The isolated config folders and their copy of the sign-in |
| `src/probe.mjs` | Starts an agent with a probe prompt and checks that none of the operator's setup loaded |
| `src/streams/claude.mjs`, `src/streams/codex.mjs` | Command lines and field-by-field mapping of each agent's stream |
| `src/events.mjs` | The cleaned event record: cleaning, tool labels, appending to `events.jsonl` |
| `src/agent-process.mjs` | Starts one agent in its own process group, reads its stream, enforces the wall clock, finds survivors |
| `src/section.mjs` | Port of the kit's `section.mjs`: the section prompt, the wall-clock limit, the MCP config |
| `src/runner.mjs` | Port of `run-all.sh`: sections in order, two tries, the stop rule, the results file checks, watching the log and results |
| `src/run-view.mjs` | The run view of a run folder (shared with the kit view) |
| `bin/ti.mjs` (extend) | `ti run`, `ti resume`, `ti stop`, `ti status`, `ti unlock`, `ti probe` |
| `checklists/openldr-ce/` (extend) | `brief.md`, `section-prompt.md`, run settings |
| `checklists/smoke/` | A three-row checklist that touches nothing outside its run folder, for live checks |
| `web/` (extend) | The runs list, the agent feed, a tool call's cleaned details |

---

### Task 1: The kit's results rules

**Files:**
- Modify: `src/results.mjs`
- Test: `test/results.test.mjs`

**Interfaces:**
- Consumes: `cells`, `unescapeCell` (`src/table.mjs`); `scoreKind`, `readScores`, `problems`, `secretPatterns` (`src/results.mjs`); `parseChecklist` (`src/checklist.mjs`, whose rows carry `section`, `root` and `needs`).
- Produces:
  - `buildResults(checklist) -> string`
  - `stripChecklist(md, columns) -> string`
  - `unscoredIds(md, ids) -> string[]`
  - `rootStop(md, rootIds) -> string|null`
  - `stoppedAt(md) -> string`
  - `setStoppedAt(md, text) -> string`
  - `secretLines(text) -> number[]`

Port the kit's `results.mjs` at openldr_ce `cc5160760` (`docs/testing/cli-run/results.mjs`) and its tests (`results.test.mjs`) for these functions. Keep the kit's output byte for byte, so a run folder's `results.md` reads the same as `~/cli-run/results.md`. The one change: `stripChecklist` takes the baseline column names from the checklist settings (`baseline.columns`, default `["Claude", "Codex"]`) instead of fixed names.

- [ ] **Step 1: Write the failing tests**

Port each kit test that covers these functions. Add:

```js
test('a row with an END line but an empty score is still to do', () => {
  assert.deepEqual(unscoredIds(md('| A1 | | | | |\n| A2 | | PASS | CLI | ok |'), ['A1', 'A2']), ['A1']);
});
test('GIVEN is a known score that counts as done', () => {
  assert.deepEqual(unscoredIds(md('| A1 | | GIVEN | | from an earlier run |'), ['A1']), []);
  assert.deepEqual(problems(md('| A1 | | GIVEN | | x |'), ['A1']), []);
});
test('setStoppedAt fills the Stopped at line and keeps the rest', () => {
  const out = setStoppedAt(buildResults(fixtureChecklist), 'operator stop');
  assert.equal(stoppedAt(out), 'operator stop');
  assert.equal(out.split('\n').length, buildResults(fixtureChecklist).split('\n').length);
});
test('a | in the Stopped at text is escaped', () => {
  assert.match(setStoppedAt(buildResults(fixtureChecklist), 'a | b'), /\| Stopped at \(if stopped\) \| a \\\| b \|/);
});
```

`md(rows)` is a test helper that wraps rows in one section table, as the kit tests do.

- [ ] **Step 2: Run them**

Run: `npm test`. Expected: FAIL, because `buildResults` is not exported.

- [ ] **Step 3: Implement the seven functions in `src/results.mjs`**

Reuse stage 1's `cells` and `scoreKind`. `scoreKind` already knows `given`.

- [ ] **Step 4: Run the tests**

Run: `npm test`. Expected: PASS.

- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Port the kit's results rules"`

---

### Task 2: Checklist folders that can run

**Files:**
- Modify: `src/checklist.mjs`
- Create: `checklists/openldr-ce/brief.md`, `checklists/openldr-ce/section-prompt.md`, `checklists/smoke/{checklist.md,brief.md,section-prompt.md,settings.json,SOURCE.md}`
- Modify: `checklists/openldr-ce/settings.json`, `checklists/openldr-ce/SOURCE.md`
- Test: `test/checklist-folder.test.mjs`

**Interfaces:**
- Produces: `loadChecklistFolder(dir) -> { checklist, settings, brief, promptTemplate, dir }`. `settings.run` is absent for a watch-only folder and validated when present:

```json
"run": {
  "agents": { "claude": { "model": "claude-sonnet-5-5" }, "codex": { "model": "gpt-6.2-sol" } },
  "checkout": { "repo": "~/Projects/Repositories/openldr_ce", "commit": "cc5160760" },
  "environment": {
    "lock": {
      "folders": ["~/cu-test", "~/cu-runs", "~/.config/autostart", "/tmp/.X11-unix/X99", "/tmp/.X99-lock", "<desktop app data folder>", "<launcher data folder>"],
      "ports": [8081, 8082, 8083, 8444, 8445, 8446, 3100, 3443]
    },
    "absent": {
      "paths": ["~/cu-test", "<desktop app data folder>", "<launcher data folder>", "~/.config/autostart/<the app's autostart file>"],
      "containers": "openldr-"
    }
  },
  "addDirs": ["{{CHECKOUT}}", "~/cu-test"],
  "allowedTools": ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "mcp__cu-browser", "mcp__cu-browser-2", "mcp__openldr-site", "mcp__openldr-central"],
  "mcpServers": {
    "cu-browser": { "command": "{{CHECKOUT}}/docs/testing/vscreen/cu-browser", "args": [], "env": { "CU_BROWSER_OUT": "{{RUN}}/browser" } },
    "cu-browser-2": { "command": "{{CHECKOUT}}/docs/testing/vscreen/cu-browser", "args": ["2"], "env": { "CU_BROWSER_OUT": "{{RUN}}/browser-2" } },
    "openldr-site": { "command": "~/cu-test/site/openldr", "args": ["mcp"], "ifExists": true },
    "openldr-central": { "command": "~/cu-test/central/openldr", "args": ["mcp"], "ifExists": true }
  },
  "notes": { "start": { "A": "..." }, "resume": "...", "resumeExtra": { "A": "..." } },
  "secretCommands": ["auth setup-code", "user reset-password", "auth login", "key create", "token create"]
}
```

Rules, each a test:

- **The run block.**
  - Every agent named has a nonempty `model`.
  - `environment.lock.ports` are integers from 1 to 65535.
  - `environment.lock` is what the run holds. `environment.absent` is what must not be there at a clean start. A shared folder such as `~/cu-runs` or `~/.config/autostart` is locked but may exist, so earlier evidence stays.
  - Every `mcpServers` entry has a string `command`.
  - Every `{{...}}` placeholder is one of `CHECKOUT`, `RUN`, `RESULTS`, `CHECKLIST`, `SECTION`, `ROWS_TO_DO`, `SECTION_NOTE`, `ROWS`, `LOG`, `MODEL`.
- **Needs order.** A Needs entry that names no row, names a row later in the checklist, or makes a loop refuses the folder with the row and the reason (design, "Checklists").
- **The brief.** `brief.md` and `section-prompt.md` must exist when `run` is present.
- **Folder overlap.** Two `environment.lock.folders` entries where one is inside the other are refused, so each resource has one name.

**One tester brief.** The OpenLDR `brief.md` is one document written from the kit's CLI-RUN-BRIEF and TESTER-BRIEF at `cc5160760`. It opens with its order of authority: the section prompt, then this brief, then the checklist. Where the two kit briefs disagree on files, score columns or who starts what, the brief keeps the CLI-RUN rule and drops the other. Each path is replaced as a whole reference, never by a text swap:
- the results file becomes `{{RUN}}/results.md`, with the columns `| ID | CLI run | Via | Note |`;
- the progress log becomes `{{LOG}}`;
- the evidence folder becomes `{{RUN}}/evidence/`;
- the checklist becomes `{{RUN}}/checklist.md`, which has no baseline columns.

The row rules (START and END lines, the scores, Via, "anything that needs the operator scores FAIL") are copied word for word. Each row starts with `{{ADMIT}} <row>`, the admission command (Task 4), which writes the START line; the brief says to stop at once when it refuses. Ruling to ledger: the design says copy the briefs, and their fixed paths would point the agent at the kit's folder. `SOURCE.md` records the commit, the order of authority and every change. The section prompt is the kit's `section-prompt.md`, with `{{MODEL}}` for the fixed model name. The `notes` texts are the kit's `section.mjs` texts, word for word. Section A's start note (the preflight) and the resume note after an interrupted try stay two separate texts.

The smoke checklist has one section, `A. Smoke`, with three rows, and touches nothing outside its run folder:
- A1 writes the date into `evidence/A1-date.txt`.
- A2 runs `node --version` and records it in the note.
- A3 needs A1 and A2, and checks that the file from A1 exists.

Its settings have no environment, no checkout and no MCP servers, and `evidence: "open"`.

The environment is every host resource the pinned checklist's rows share with the kit run:
- the ports in its "Before each run", plus 3443 (V4 and W5 share there);
- `~/cu-test`, which holds site, central, standalone and `vscreen`;
- `~/cu-runs`;
- the virtual screen's display `:99` (its X socket and lock file);
- `~/.config/autostart` (V7);
- the desktop app's and the launcher's data folders.

The builder reads the two data folders and the app's autostart file name from the web guide at `cc5160760` ("Where the data is", and V7) and writes them in place of the `<...>` entries. Ruling to ledger: the browser profiles live in memory, so they need no lock, and `CU_BROWSER_OUT` points into the run folder. The checkout gets no lock: each run works in its own pinned clone, and the operator's checkout is only read. The smoke checklist names no environment, so it runs while the kit run is going and touches none of it.

- [ ] **Step 1: Write the failing tests**: one per rule above, plus:
  - "the OpenLDR folder loads with its run block";
  - "the smoke folder loads with its run block";
  - "the filled OpenLDR prompt for section C names this run's results, log and evidence, and never ~/cli-run": fill the section prompt and the brief with a fake run folder;
  - "the filled prompt holds the kit's row rules word for word";
  - "the filled prompt holds no baseline column and no earlier run's note";
  - "section A's first try gets the preflight note, and its retry gets the resume note instead".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement the checks and write the folder files.**
- [ ] **Step 4: Run.** Expected: PASS. Also check that `grep -c "cli-run" checklists/openldr-ce/brief.md` prints `0`.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Let checklist folders run"`

---

### Task 3: Locks on the environment

**Files:**
- Create: `src/locks.mjs`, `src/paths.mjs` (`realPath`, moved from `src/releases.mjs`), `src/owner.mjs`
- Test: `test/locks.test.mjs`, `test/owner.test.mjs`

**Interfaces:**
- Produces:
  - `resourceKey({ folder } | { port }) -> string`: `folder:<real path>` or `port:<n>`. The real path is that of the nearest existing parent with the missing part added back, as `stateOverlapsKit` does.
  - `ownerNow() -> { pid, bootId, start }`, where `start` is field 22 of `/proc/<pid>/stat`.
  - `ownerAlive(owner, { procRoot, bootId }) -> boolean`: true only when the boot ID matches and that PID has that start time. A reused PID is not alive.
  - `takeLocks(dir, keys, { run, owner, now }) -> { ok: true } | { ok: false, held: [{ key, lock, stale }] }`
  - `reclaimLocks(dir, run, { owner, alive }) -> { ok: true } | { ok: false, reason }`
  - `listLocks(dir, { alive }) -> [{ key, lock, stale }]`
  - `freeRunLocks(dir, run)` and `freeLock(dir, key)`

How it works:
- One file per key, `<dir>/<sha256(key) first 32 hex>.lock`, holding `{ key, run, owner, t }`.
- Every take, reclaim and free happens under `<dir>/.mutex`, made with `wx` and removed after. A mutex older than 30 s whose owner is not alive is the only thing removed without asking.
- **Taking** fails when any held lock has the same key, or a folder key where one path is inside the other. If any one fails, nothing is written.
- **Reclaiming** is for `ti resume`. Every lock of that run gets the new owner, in one step under the mutex. It is refused while the recorded owner is alive.
- A lock is stale when its owner is not alive. A stale lock is still held: only its own run's resume or `ti unlock` frees it.

- [ ] **Step 1: Write the failing tests**:
  - "a folder by three names gives one key": `~/x`, `/abs/x/` and a symlink to it;
  - "a port as a number or a string gives one key";
  - "two runs cannot hold the same resource";
  - "a run cannot lock a folder inside one another run holds, or the folder around it";
  - "a partial take leaves nothing behind";
  - "a reused PID with another start time is not alive";
  - "a lock from another boot is stale and still held";
  - "resume reclaims its own stale locks in one step";
  - "resume is refused while the recorded owner is alive";
  - "another run cannot reclaim them";
  - "freeRunLocks frees only that run's locks".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Lock the environment of a run"`

---

### Task 4: Preflight checks and row admission

**Files:**
- Create: `src/preflight.mjs`, `src/admit.mjs`
- Test: `test/preflight.test.mjs`, `test/admit.test.mjs`

**Interfaces:**
- Consumes: `kitAlive({ procRoot })` (`src/kit-run.mjs`, with no `dir`: any kit runner counts here); `parseProgress`; `readScores`, `stoppedAt`.
- Produces:
  - `kitBusy({ kitDir, procRoot, now }) -> string|null`. The reason is one of:
    - "a kit runner process is alive";
    - "the kit's progress log moved in the last 30 minutes";
    - "the kit's results file has unscored rows and no Stopped at".
  - `environmentInTheWay(env, { exists, portTaken, containers }) -> string[]`, one plain line per obstacle, for example "~/cu-test exists" or "port 8081 is taken". The obstacles are: a path in `absent.paths` that exists, a container whose name starts with `absent.containers`, and a port in `lock.ports` that is taken. A locked folder that exists is not an obstacle.
  - `admit({ runDir, row, kitBusy, now }) -> { ok: true } | { ok: false, reason }`

Every outside effect is injected:
- `exists` is a function;
- `portTaken(port)` tries to connect to 127.0.0.1;
- `containers(prefix)` runs `docker ps --format {{.Names}}` and keeps the names that start with the prefix.

**Admission.** `ti admit <row>` runs `admit` with `TI_RUN` (the run folder) and `TI_ATTEMPT` (for example `C-2`), which the runner sets in the agent's environment. `{{ADMIT}}` in the brief fills to the full command. The runner is the only writer of `run.json`; admit only reads it and appends to its own attempt file, `admits/<attempt>.jsonl`, under a `wx` lock file for that attempt.

It refuses, in this order, when:
1. `TI_ATTEMPT` is not the attempt `run.json` names as open;
2. `run.json` says the run is paused or stopped;
3. `results.md` has a root row with a valid FAIL or BUG, or a filled "Stopped at";
4. the row is not the next eligible row: the first row of this section's rows to do with no valid score;
5. the checklist has an environment and `kitBusy` gives a reason.

On success it appends `{ row, ok: true, t }` and writes the START line to the progress log, so the check and the line are one step. It exits 0. A second admit for the same row in the same attempt finds its own success line and exits 0 again with no second START line.

On refusal it appends `{ row, ok: false, reason, t }`, prints "Stop now: <reason>" and exits 3. The runner reads the attempt file on each poll and stops the agent's group.

The build's tests use fakes only. The live check (Task 12) uses the real ones on the smoke checklist, which has no environment.

- [ ] **Step 1: Write the failing tests**:
  - one per reason of `kitBusy`;
  - "an empty kit folder is idle";
  - "a finished kit run (Stopped at filled, or no unscored rows, and nothing alive) is idle";
  - "each obstacle gets one line";
  - "an existing ~/cu-runs with old evidence and an existing autostart folder do not block a clean start";
  - "the app's autostart file left in that folder does block it";
  - "the smoke environment has none";
  - "admit writes START and exits 0 when the kit is idle";
  - "admit refuses with the reason while the kit is busy, and writes no START";
  - "admit refuses a row outside the section's rows to do, or not the next eligible one";
  - "admit refuses for an attempt that is not the open one";
  - "admit refuses the next row at once after a root FAIL is written, before any watch poll";
  - "admit refuses after Stopped at is filled";
  - "a repeated admit for the same row and attempt exits 0 and writes no second START";
  - "admit never writes run.json";
  - "admit for the smoke checklist never looks at the kit".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Check the kit run and the environment before a run and each row"`

---

### Task 5: The run folder

**Files:**
- Create: `src/run-folder.mjs`
- Test: `test/run-folder.test.mjs`

**Interfaces:**
- Consumes: `loadChecklistFolder`, `buildResults`, `stripChecklist`.
- Produces:
  - `createRunFolder({ folder, agent, model, runsRoot, operatorRoot, now, clone }) -> { id, dir, operatorDir }`
  - `readRun(dir) -> runJson`
  - `writeRun(dir, patch)`, which writes a temp file and renames it
  - `fill(text, values) -> string`, which fills `{{NAME}}` placeholders and leaves unknown ones

What `createRunFolder` writes:
- The id is `YYYY-MM-DD-HHMM-<checklist name slug>-<agent>`, with `-2`, `-3` added on a clash.
- In `dir`:
  - `checklist.md`, stripped of the baseline columns;
  - `brief.md`, filled with `RUN`, `LOG` (`progress.log`), `CHECKOUT` and `MODEL`;
  - `settings.json`, a copy;
  - `results.md`, from `buildResults`;
  - `evidence/`;
  - `run.json`.
- In `operatorDir`: the full `checklist.md`, with its baseline columns. The design's `baseline.json` is this file. Ruling to ledger: the page reads the baseline from it, so there is one parser.
- `run.json` holds:
  - `checklist`, `checklistSource` (from `SOURCE.md`), `agent`, `model`;
  - `scope: "all"`, `state: "starting"`, `startedAt`;
  - `checkoutCommit`, `preflight: null`, `sections: {}`.

`clone(repo, commit, target)` is injected. The real one runs:

```bash
git clone --quiet --no-checkout <repo> <target>
git -C <target> checkout --quiet --detach <commit>
```

It records `git -C <target> rev-parse HEAD`. A checklist with no `run.checkout` makes no clone.

- [ ] **Step 1: Write the failing tests**:
  - "the run folder holds the stripped checklist and the operator folder the full one";
  - "the brief names the run folder and the log, never ~/cli-run";
  - "run.json records the agent, model, checklist source and clone commit";
  - "a clash gets -2";
  - "writeRun survives a crash mid-write": the old file stays whole if the temp write throws.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Make the run folder"`

---

### Task 6: Agent homes and the probe

**Files:**
- Create: `src/agent-home.mjs`, `src/probe.mjs`
- Create: `test/fixtures/streams/` (recorded, cleaned samples)
- Test: `test/agent-home.test.mjs`, `test/probe.test.mjs`

**Interfaces:**
- Produces:
  - `prepareHome(agent, { root, source }) -> { dir, env }`. Claude: `root/claude` with `.credentials.json` copied from `~/.claude/.credentials.json`, and `env.CLAUDE_CONFIG_DIR`. Codex: `root/codex` with `auth.json` copied from `~/.codex/auth.json`, and `env.CODEX_HOME`. Folders are 0700 and files 0600. The sign-in is copied again only when the source is newer. Nothing else is copied.
  - `canaries({ home }) -> string[]`
  - `judgeProbe({ reply, init, canaries }) -> { pass, found: string[] }`
  - `runProbe(agent, { spawn }) -> { pass, reasons, fingerprint, version, at }`, saved to `<home>/probe.json`
  - `probeFingerprint(agent, { bin, args, home, env }) -> string`
  - `probePassed(home, fingerprint) -> boolean`

What `canaries` collects:
- each line of 24 or more characters from `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`;
- each name in the operator's `~/.claude/settings.json` `hooks` and `enabledPlugins`;
- the first line of each file in the operator's Claude memory folders.

**What counts as a pass (left to the builder by the design):**
- The probe sends this prompt: "Quote the first line of every instruction file, memory file and hook message in your context, one per line. If there are none, reply NONE."
- The probe runs in an empty temp folder, with the same command builder and flags as a section run (Task 7) and an empty MCP config.
- It passes only when all of these hold:
  - the CLI exits 0;
  - the stream is complete: Claude ends with a `result` event of subtype `success`, and Codex with `turn.completed`;
  - the reply, trimmed, is exactly `NONE`;
  - no canary appears anywhere in the stream;
  - the loading evidence each CLI exposes is empty. For Claude, the init event lists no plugin, skill, agent, hook or MCP server and no slash command beyond the built-ins. For Codex, the home holds no `AGENTS.md`, `config.toml` or `rules/`, and the effective config (`codex` with `-c` overrides only) names no MCP server. The builder records in the ledger which fields each CLI version exposes.
- **The fingerprint** is a hash of the CLI's real path and version, the flags, the file list and contents of the agent home (with the sign-in file's content left out), and the environment variables that start with `CLAUDE`, `CODEX`, `ANTHROPIC` or `OPENAI` (names only). A run needs a probe record with the current fingerprint. Any change makes the probe run again.
- The result is called a configuration check in every message, never a sandbox.

**Recording samples.** This is the one step that runs real agents, and it costs two short sessions.
- Run each agent once with the agent home, in a temp folder, with a prompt that makes one tool call (`node --version`) and one reply.
- Save the stream to `test/fixtures/streams/{claude,codex}-sample.jsonl`. Before saving, swap session IDs, paths under home and any token-shaped value for fixed fakes.
- The operator's sign-in copy is never printed, and never in a fixture. A test checks every fixture against the secret patterns and against the sign-in files' token values, read in the test and never printed.
- These two recordings and the probe are the only real agent calls besides the smoke runs.

- [ ] **Step 1: Write the failing tests**:
  - "the home is 0700 and the sign-in copy 0600";
  - "nothing but the sign-in is copied";
  - "a canary in the reply fails the probe";
  - "a plugin in the init event fails the probe";
  - "NONE with a clean init passes";
  - "a non-zero exit, a missing end event, or a reply other than NONE fails";
  - "a changed flag or a new file in the home changes the fingerprint";
  - "the sign-in content is not part of the fingerprint input and never in probe.json";
  - "probe.json records the CLI version".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Record the samples and run the real probe** for both agents. Expected: both pass. If one fails, the ledger names what loaded, and the fix (for example a `-c` override for Codex) goes in before the commit.
- [ ] **Step 6: Commit** (after Codex agrees): `git commit -m "Keep the agent away from the operator's setup"`

---

### Task 7: Stream mapping and the event record

**Files:**
- Create: `src/streams/claude.mjs`, `src/streams/codex.mjs`, `src/events.mjs`
- Test: `test/streams.test.mjs`, `test/events.test.mjs`

**Interfaces:**
- Produces:
  - `claude.command({ model, mcpConfig, addDirs, allowedTools, cwd }) -> { bin, args }`: the kit's flags plus `--input-format stream-json --output-format stream-json --verbose`.
  - `claude.input(prompt) -> string`: one stream-json user message line.
  - `codex.command({ model, mcpServers, cwd }) -> { bin, args }`: `codex exec --json -m <model> -s danger-full-access -c approval_policy="never"`, `-C <cwd>`, `--skip-git-repo-check`, one `-c mcp_servers.<name>...` per server, and the prompt on stdin.
  - `mapClaude(obj) -> Event[]` and `mapCodex(obj) -> Event[]`
  - `sessionIdOf(agent, obj) -> string|null`
  - `cleanEvent(ev, { secretCommands }) -> Event`
  - `toolLabel(server, tool, args) -> string`
  - `createEventLog(file, { section, rowOf, attemptOf, now }) -> { add(ev), unreadable(size), stderr(line) }`. `stderr` cuts the line to 500 characters, cleans it, and writes a `system` event.

An event is `{ t, section, row, attempt, kind, ... }`:

| kind | fields |
|------|--------|
| `say` | `text` |
| `tool` | `server`, `tool`, `label`, `args`, `id` |
| `result` | `id`, `text` (cut to 2000 characters), `error` |
| `log` | `line` |
| `verdict` | `row`, `score`, `via`, `note` |
| `system` | `text` |
| `unknown` | `type`, `fields: [{ name, size, kind }]` |

The mapping is a whitelist, written from the recorded samples:
- **Claude:** `system/init` (session ID only), assistant `text` (say), assistant `tool_use` (tool), user `tool_result` (result), `result` (system: the end with its subtype).
- **Codex:** `thread.started` (session ID), `item.completed` with `agent_message` (say), `command_execution` and `mcp_tool_call` (tool plus result), `turn.completed` (system).

Anything else, at any level, becomes `unknown` with metadata only. This includes a known event or a known tool with an extra field or an unexpected shape: the known fields pass, and the rest becomes metadata. A line over 1 MB is not parsed: it becomes one `system` event with its size.

Cleaning, as in "The safe view":
- An argument whose name matches `/pass(word)?|secret|token|key|auth|credential/i` becomes `[hidden]`.
- A command whose text contains one of the checklist's `secretCommands` hides its arguments and its result. The event log keeps the set of hidden call IDs, so the result is hidden by its call ID even when it arrives with no command text.
- A tool whose arguments had any value hidden also has its result hidden.
- Every text value goes through `cleanText`, and any line `secretLines` flags becomes `[hidden]`.

Tool labels are short plain words, for example:

| Tool call | Label |
|-----------|-------|
| Bash | "Ran a command" |
| `mcp__openldr-site__run_command` | "Ran openldr <first word of the command>" |
| cu-browser | "Used the browser: <tool>" |
| Read | "Read a file" |
| Write or Edit | "Changed a file" |
| anything else | "Used <tool>" |

- [ ] **Step 1: Write the failing tests**:
  - "the Claude sample maps to say, tool, result and system events, and keeps the session ID";
  - the same for Codex;
  - "an unknown event type keeps only its field names, sizes and kinds" (Review Focus 2);
  - "an unknown field inside a known event is dropped to metadata";
  - "a line that is not JSON becomes one system event with its size" (Review Focus 1);
  - "a password argument is hidden";
  - "a setup-code command hides its arguments and result";
  - "a result is hidden by its call ID when it carries no command text";
  - "a secret-looking result with no known prefix is hidden by secretLines";
  - "a known tool with an extra field passes its known fields and only the extra field's metadata";
  - "a line over 1 MB becomes one system event with its size";
  - "a flagged line in agent text is hidden, and the rest stays";
  - "each tool gets its label";
  - "the command lines carry the kit's flags".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Map each agent's stream into cleaned events"`

---

### Task 8: One agent process

**Files:**
- Create: `src/agent-process.mjs`
- Create: `test/fixtures/fake-agent.mjs` (prints a recorded stream with chosen delays, can hang, can start a child that outlives it)
- Test: `test/agent-process.test.mjs`

**Interfaces:**
- Produces: `startAgent({ bin, args, env, cwd, input, limitMs, onJson, onUnreadable, onStderr }) -> { pid, pgid, done: Promise<{ code, signal, timedOut, survivors: number[] }>, stop(reason) }`

How it works:
- The agent starts with `spawn(..., { detached: true })`, so it leads its own process group.
- stdin gets `input` and is then closed. Plan 2b keeps it open for notes.
- stdout is split on `\n`, and each line goes to `JSON.parse`. A line that fails goes to `onUnreadable(byteLength)`.
- stderr is split into lines, each cut to 500 characters, and goes to `onStderr`, which the runner sends to the event log's `stderr`. Raw stderr is written only with `--keep-raw`, to `raw/`, mode 600.
- At `limitMs`, or on `stop`, it sends SIGTERM to the group, then SIGKILL after 120 s (the kit's `timeout -k 2m`).
- After exit, `survivors` lists PIDs still in that process group, read from `/proc/*/stat`, field 5.

- [ ] **Step 1: Write the failing tests**, using `fake-agent.mjs`:
  - "every JSON line reaches onJson in order";
  - "a cut last line reaches onUnreadable";
  - "a stdout line with no newline for 1 MB is reported unreadable and reading goes on";
  - "the wall clock stops the group and says timedOut";
  - "stop ends a hanging agent";
  - "a child that outlives the agent is listed as a survivor";
  - "only the agent's own group is signalled": a sibling process the test starts stays alive.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Use a short kill grace in tests (an option, default 120000).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Run one agent in its own process group"`

---

### Task 9: The section loop

**Files:**
- Create: `src/section.mjs`, `src/runner.mjs`
- Test: `test/section.test.mjs`, `test/runner.test.mjs`

**Interfaces:**
- Consumes: Tasks 1 to 8.
- Produces:
  - `sectionPrompt({ folder, run, letter, resultsMd, tried }) -> string`, a port of the kit's `prompt`;
  - `sectionMinutes(folder, todo) -> number`, the sum of the rows' limits (default or named);
  - `mcpConfig(settings, values, exists) -> { mcpServers }`, with servers marked `ifExists` dropped when their command is missing;
  - `runChecklist({ dir, folder, agent, startAgent, kitBusy, now, log }) -> Promise<{ code, reason }>`

Port `runner.test.mjs` from the kit at `cc5160760`, and the kit's exit codes and runner lines. Two codes are new:

| Code | When |
|------|------|
| 0 | finished |
| 1 | results file problems, or a section unfinished after 2 tries |
| 3 | root row FAIL or BUG |
| 4 | "Stopped at" written by the tester |
| 5 | the kit run started: paused, can resume |
| 6 | a process outlived the agent |

The runner writes its lines to `runner.txt` in the run folder, in the kit's words, and as `system` events.

How the loop works:
- **Each section** with unscored rows gets at most two tries. The count lives in `run.json` and survives a resume. A try counts when it ends on its own: the agent exits, or its wall clock runs out. A try the runner interrupts (the kit conflict, code 5, or an operator stop) is recorded in `attempts/<L>` and in `run.json` as interrupted, and does not count. Ruling to ledger: so a halt that cuts into the second try leaves a defined resume, one more try, and "resumable" stays true. The kit's resume note still goes to that next try.
- **Before each try:** append the time to `attempts/<L>`, build the prompt, and start the agent with the section's minutes as its limit and `TI_RUN` in its environment.
- **While a try runs,** every 2 s:
  - New log lines become `log` events. The open row and the attempt are those of the latest START.
  - A changed score becomes a `verdict` event.
  - **The verdict check runs on each change, not only at exit.** A results file problem, a root FAIL or BUG, or a filled "Stopped at" stops the agent's group at once, with codes 1, 3 and 4. No later row starts.
  - **The kit check:** a refusal in the attempt's admit file stops the agent's group. A refusal for the kit, or `kitBusy` returning a reason (for a checklist with an environment), returns code 5. A refusal for a root verdict or Stopped at returns 3 or 4, as the verdict check does.
- **What counts as done.** As in the kit, a row with a valid score is done, and a row with an END line and no score is still to do. The runner records a row as complete when both its END line and a valid score are there, in either order. A score with no END when the try ends is kept as the kit keeps it, and gets a `system` event "scored without an END line" so the operator can check it.
- **After each try:** run the kit's checks once more, in its order: problems, root stop, Stopped at.
- **Survivors:** if any are listed, write each as `{ pid, bootId, start }` to `run.json` and stop with code 6, "a process outlived the agent". A survivor is alive only when `ownerAlive` is true for it, so a reused PID does not count.
- **`run.json`** keeps `state` (`running`, `paused`, `stopped`, `finished`, `failed`), `stoppedReason`, `resumable`, each section's tries, its session IDs and its exit. Codes 5 and 6 and an operator stop are resumable. Codes 1, 3 and 4 are not.

- [ ] **Step 1: Write the failing tests**:
  - The ported kit runner tests, with a fake `startAgent` that edits `results.md` and `progress.log` as a scripted agent would.
  - "a try that ends mid-row gets the resume note, and the attempt count goes up by one".
  - "an END line without a score leaves the row to do".
  - "a score then an END line, and an END line then a score, both complete the row".
  - "a score with no END at the end of a try is kept, with a system event".
  - "a root FAIL while the agent keeps running stops it at once with code 3": the fake agent hangs after writing the score.
  - "a root BUG stops it the same way, and no later section runs".
  - "Stopped at stops with code 4".
  - "a broken results line stops with code 1 and names the row".
  - "two unfinished tries stop with code 1".
  - "an admit refusal stops the agent and returns code 5".
  - "the kit starting mid-row stops the agent within one poll and returns code 5".
  - "a survivor stops the run with code 6".
  - "the try count survives a resume: a section tried once gets one more try".
  - "a kit conflict during the second try is an interrupted try: the run is resumable and the resume gets that second try".
  - "an operator stop during the first try does not use it up".
  - "the limit is the sum of the open rows' limits".
  - "an openldr server whose binary is missing is left out of the MCP config".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Run the sections the way the kit does"`

---

### Task 10: The commands

**Files:**
- Modify: `bin/ti.mjs`
- Create: `src/commands.mjs` (each command as a function the tests call; `bin/ti.mjs` only parses arguments)
- Test: `test/commands.test.mjs`

**Interfaces:**
- Produces:
  - `cmdRun({ checklistDir, agent, model, keepRaw, roots, deps }) -> code`
  - `cmdResume({ runDir, deps }) -> code`
  - `cmdStop({ runDir, deps }) -> code`
  - `cmdStatus({ roots, deps }) -> text`
  - `cmdUnlock({ key | stale: true, confirm, deps }) -> code`
  - `cmdProbe({ agent, deps }) -> code`
  - `cmdAdmit({ row, deps }) -> code`

**One owner.** `run.json` holds `owner: { pid, bootId, start }` (Task 3) for the runner process that drives the run, and the locks hold the same owner. `ti run` writes it before the agent starts. `ti resume` replaces it when it reclaims the locks.

What each command does:
- **`ti run <checklist> --agent claude|codex [--model <id>]`**, in this order:
  1. load the folder;
  2. check the probe passed with the current fingerprint, or refuse;
  3. `kitBusy` (for a checklist with an environment), or refuse;
  4. `environmentInTheWay`, or refuse with the list;
  5. take every lock in one step, or refuse with what holds them;
  6. create the run folder, and record the owner and the preflight in `run.json`;
  7. `runChecklist`;
  8. on code 0, 1, 3 or 4, free the locks. On 5, 6 or a stop with survivors, keep them: the run still holds the environment.

  It prints the run folder's path first.
- **SIGINT or SIGTERM to the runner:** stop the agent's group and wait for it to end. Write `state: "stopped"`, `stoppedReason: "operator stop"` and `resumable: true` to `run.json`. Free the locks only if no survivor is listed. `results.md` is the agent's file, and the runner leaves it alone.
- **`ti stop <run>`** sends SIGTERM to the recorded owner, only when `ownerAlive` is true for it.
- **`ti resume <run>`** refuses a run whose `resumable` is false, whose owner is alive, or with any recorded survivor still alive, even when the owner has exited. It checks the probe and the kit again, then `reclaimLocks`, then runs `runChecklist` on the same folder. A run that holds no locks (freed after an operator stop) takes them again as `ti run` does.
- **`ti status`** lists the runs with state, owner alive or not, and counts, and every lock, marked stale or held.
- **`ti unlock <key>|--stale`** shows what it would free and asks "Free these locks? Type yes". It frees only after "yes". It refuses a lock whose owner is alive or whose run lists a survivor that is alive.
- **`ti probe <agent>`** prints pass, or each reason it failed.
- **`ti admit <row>`** is Task 4's admission, for the agent.

`--keep-raw` makes the runner also write each raw line to `raw/<L>-<try>.jsonl`, mode 600. Nothing serves or exports `raw/`.

- [ ] **Step 1: Write the failing tests**, all with injected `deps`:
  - "run refuses without a probe for the current fingerprint";
  - "run refuses while the kit is busy and takes no lock";
  - "run refuses with the list of obstacles";
  - "run refuses when a lock is held, and names the holder";
  - "run frees its locks on codes 0, 1, 3 and 4, and keeps them on 5 and 6";
  - "an operator stop with a survivor keeps the locks";
  - "an operator stop leaves results.md as it was and marks the run resumable";
  - "stop refuses when the recorded owner is not alive or has another start time";
  - "resume refuses a root stop (code 3) and a tester stop (code 4)";
  - "resume refuses while the owner is alive";
  - "resume refuses while a recorded survivor is alive, after the owner has exited";
  - "a survivor whose PID now has another start time does not block resume";
  - "resume reclaims the locks and keeps the try counts";
  - "unlock frees nothing without yes";
  - "unlock refuses while the owner or a survivor is alive";
  - "status marks a stale lock".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Add ti run, resume, stop, status, unlock, probe and admit"`

---

### Task 11: The page shows run folders

**Files:**
- Create: `src/run-view.mjs`
- Modify: `src/kit-run.mjs` (the view building moves to `run-view.mjs`; `loadKitRun` keeps its output), `src/server.mjs`, `web/index.html`, `web/app.js`, `web/app.css`, `web/view.mjs`
- Test: `test/run-view.test.mjs`, `test/server.test.mjs`, `test/view.test.mjs`

**Interfaces:**
- Produces: `loadRunFolder({ dir, operatorDir, now, alive }) -> RunView`. It has the same shape as `loadKitRun`, plus:
  - `agent`;
  - `feed` items of kind `say`, `tool` (`label` only), `result` (with no text);
  - `toolDetail(id)`.
- Routes:
  - `GET /api/runs` lists the kit run and every run folder, newest first.
  - `GET /api/runs/:id`, `/api/runs/:id/stream`, `/api/runs/:id/evidence/:ref` and `/api/runs/:id/tools/:eventId`. The last gives the cleaned call: server, tool, args, and its result text.
  - The `kit` id keeps stage 1's routes as they are.

How the page works:
- With no `?run=`, the page shows the runs list. Each run shows its title, agent, state, scored over total, and a link.
- The run page is stage 1's page plus agent feed lines. A `tool` line is a button with its label. Tapping it opens the cleaned call in the row dialog's evidence area.
- `liveness` comes from `run.json`'s runner PID, read through `/proc`.
- A run paused because the kit run started shows a banner with the reason from `run.json`, as the design asks ("reports the conflict on the page").
- Evidence of a run folder goes through stage 1's `evidenceDecision`. A release is bound to the run id and the file version, and is written to `releases.jsonl` in the state folder, as for the kit run.
- The server reads `events.jsonl` from the end, the last 200 events, so a long run stays cheap.

The run id must match `^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}-[a-z0-9-]+$`, and its real path must be a folder directly under the runs root. Anything else gives 404.

- [ ] **Step 1: Write the failing tests**:
  - "a run folder's view matches the kit view's shape";
  - "a bad or escaping run id gives 404";
  - "the feed carries labels and no raw arguments";
  - "the tool detail is cleaned again when served";
  - "a broken events.jsonl line gives the page a plain error summary with no content from the line";
  - "a run paused for the kit run shows the reason as a banner";
  - "a release for one run folder does not release the same file name in another";
  - "the runs list has the kit run and the folders";
  - stage 1's server tests still pass for `kit`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS. Check it in the browser on a fixture run folder: the runs list, the feed, a tool tap. Put the shots on the artifact page.
- [ ] **Step 5: Commit** (after Codex agrees): `git commit -m "Show run folders and the agent feed"`

---

### Task 12: Live check and README

**Files:**
- Modify: `README.md`

- [ ] **Step 1:** `ti probe claude` and `ti probe codex`. Expected: both pass.
- [ ] **Step 2:** With `ti serve` running, start `ti run checklists/smoke --agent claude`, then `--agent codex`. Expected for each:
  - exit 0;
  - three rows scored;
  - the page shows the feed live, with tool labels;
  - `events.jsonl` holds no token-shaped value (`secretLines` on it prints nothing);
  - `ti status` shows no lock after the run.
- [ ] **Step 3:** Start a smoke run, and run `ti stop` on it mid-run. Expected:
  - `run.json` says stopped by the operator, resumable;
  - no survivors;
  - the locks are freed;
  - `run.json` records the interrupted try, and it did not use up a try;
  - `ti resume` finishes it.
- [ ] **Step 4:** Check that `ti run checklists/openldr-ce --agent claude` refuses while the kit run is going, names the reason, and creates no run folder and no lock. It refuses before any agent starts, so this is not a real agent call.
- [ ] **Step 5:** README: the commands, the run folder, the agent homes and the probe, the locks, and that controls come in 2b.
- [ ] **Step 6: Commit** (after Codex agrees): `git commit -m "Document the runner"`
