# Stage 4: Partial Runs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Start a run of some rows (or the whole checklist) from the page, with a scope preview, reuse or clean, and removal of an old install only after the operator confirms.

**Architecture:** A pure scope module resolves chosen rows into chosen plus setup rows. The run folder records the scope, the runner and section prompt honour it, and scores count only chosen rows. The server gains a preview route, a removal plan and confirm route, and a start route that spawns `ti run` as its own detached process. The page gains a Start screen.

**Tech Stack:** Node 24, ES modules, node:test; React and shadcn in `web/ui`, built to `web/app.js` and `web/app.css`.

**Spec:** `docs/superpowers/specs/2026-12-08-stage-4-partial-runs-design.md` (approved, 43167b3). Parent: `docs/superpowers/specs/2026-12-08-tests-interactive-design.md`.

## Global Constraints

- Node 24, ES modules, no new dependencies. Tests: `timeout 300 npm test`. Page build: `cd web/ui && npm run build`; browser check: `cd web/ui && CHROME_BIN=/usr/bin/google-chrome node browser-check.mjs`.
- One run at a time, the existing locks, the kit-busy check and the agent homes as today.
- Only what `environment.absent` names, minus `environment.manual`, and the compose projects found under `containersFrom` are ever removed. Docker only through `docker compose down -v` in those project folders and the existing read-only listing.
- Nothing is removed while the kit run is busy, any `ti run` is going, or any lock is held.
- Starting and removing are writes: page's own origin only, loopback or the same Tailscale person, and the run records who started it ("local" or the Tailscale name).
- The sign-in copies in the agent homes never appear in anything served, logged or recorded. The unit suite never reads real sign-in files, never runs docker, and never removes a real path.
- Reuse is never offered with the whole checklist. `--clean` on the command line never removes anything.
- Copy rules: short plain sentences, no em dashes.

## Review Focus

1. A chosen row that is also a root row, or needed by another chosen row: it stays chosen, appears once, and counts in the score. Test in Task 1.
2. The removal list changes between preview and confirm (a container appears, a folder is removed by hand): confirm gets 409 and nothing is removed. Test in Task 5.
3. A start while the kit run becomes busy, or Start tapped twice quickly: exactly one run starts; the other gets the refusal reason. Test in Task 6.
4. `ti resume` of a partial run: the scope, setup rows and switch are kept, and out-of-scope rows are never started. Test in Task 2.
5. A reused install's ports answer: they do not block; a port answered by something not under `containersFrom` blocks. Test in Task 3.

---

### Task 1: Scope

**Files:**
- Create: `src/scope.mjs`
- Test: `test/scope.test.mjs`

**Interfaces:**
- Produces: `parseRows(text: string, checklist) -> { ok: true, chosen: string[] } | { ok: false, error: string }` (section letters and row IDs, comma separated, spaces allowed; an unknown letter or ID is an error naming it; empty is an error).
- Produces: `resolveScope(checklist, chosen: string[]) -> { chosen: string[], setup: string[] }`. Setup is every row the chosen rows need through Needs to the end, plus every root row, minus chosen rows. Both lists in checklist order, no duplicates. Chosen equal to every row gives `setup: []`.
- Produces: `scopeOf(record) -> null | { chosen: Set, setup: Set, install: 'reuse'|'clean' }`, reading a run record's `scope` field `{ chosen: string[], setup: string[], install }`; null for a whole run (no field).

- [ ] **Step 1: Write the failing tests** in `test/scope.test.mjs`, on a small checklist built with `parseChecklist` (A1 root; A2 root needing A1; B1 needing A2; B2 needing B1; C1 needing B2; C2 needing A2):
  - `parseRows('B', c).chosen` deep-equals `['B1','B2']`; `parseRows('C1, a2', c).ok === false` (IDs are case-sensitive); `parseRows('Z', c).error` contains `Z`; `parseRows('', c).ok === false`.
  - `resolveScope(c, ['C1'])` deep-equals `{ chosen: ['C1'], setup: ['A1','A2','B1','B2'] }`.
  - Review Focus 1: `resolveScope(c, ['A2','C2'])` deep-equals `{ chosen: ['A2','C2'], setup: ['A1'] }`.
  - `resolveScope(c, ['B2','B1']).chosen` deep-equals `['B1','B2']`.
  - `scopeOf({})` is null; `scopeOf({ scope: { chosen: ['C1'], setup: ['A1'], install: 'reuse' } }).chosen.has('C1')` is true.
- [ ] **Step 2: Run** `node --test test/scope.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `src/scope.mjs`.** Walk Needs with a stack and a visited set over `checklist.rows.get(id).needs`; roots from `checklist.roots`. The checklist reader already refuses loops, unknown and later Needs.
- [ ] **Step 4: Run** the test file. Expected: PASS.
- [ ] **Step 5: Commit** `git add src/scope.mjs test/scope.test.mjs && git commit -m "Resolve a partial run's scope"`.

### Task 2: The run honours its scope

**Files:**
- Modify: `src/run-folder.mjs:52` (`createRunFolder` takes `scope = null, by = 'local'` and writes `scope` and `startedBy` to the run record), `src/runner.mjs:235-248` (todo), `src/section.mjs:29-52` (`sectionPrompt`), `src/commands.mjs:246-251` (status count), `src/checklist.mjs` (optional `run.notes.reuse` string), `checklists/openldr-ce/settings.json`, `checklists/smoke/settings.json`
- Test: `test/runner.test.mjs`, `test/section.test.mjs`, `test/run-folder.test.mjs`, `test/checklist.test.mjs`

**Interfaces:**
- Consumes: `scopeOf(record)` from Task 1.
- Produces: run record fields `scope: { chosen, setup, install }` (absent for a whole run) and `startedBy: string`.
- Produces: `sectionPrompt({ ..., scope = null, reuseNote = '' })`. With a scope, `ROWS_TO_DO` lists only rows in chosen or setup; a section with none of those left is not started by the runner.

- [ ] **Step 1: Write the failing tests.**
  - section "a scoped prompt lists only scoped rows and names the setup rows": scope `{chosen:['B2'], setup:['B1'], install:'clean'}` on a section of B1 to B3 gives `ROWS_TO_DO` `B1, B2`, and the prompt contains `Setup rows: B1. They are not scored for this run's scope; do them as written.`
  - section "reuse tells the agent to check Pass when first": with `install:'reuse'` the prompt contains `Setup rows: B1. For each, first check its "Pass when" without doing the step. If it holds, write GIVEN with what you checked. If not, do the row as written and score it.`
  - section "reuse replaces the start note": with `install:'reuse'`, the first section of the run gets `reuseNote` and not `notes.start[letter]`.
  - runner "a scoped run never starts an out-of-scope row or section": fake agent; scope `{chosen:['C1'], setup:['A1','A2','B1','B2'], install:'clean'}`; sections started A, B, C; no open rows list includes C2; the run ends `finished` with C2 unscored.
  - runner, Review Focus 4: stopped after section A, then resumed: the record's scope is unchanged and C2 is never started.
  - run-folder: `createRunFolder({..., scope, by: 'tailscale:x'})` writes both fields.
  - checklist: a `run.notes.reuse` that is not a string is refused.
- [ ] **Step 2: Run** those test files. Expected: FAIL on the new tests only.
- [ ] **Step 3: Implement.** Runner: `const sc = scopeOf(record)`; `todo` also keeps only `id => !sc || sc.chosen.has(id) || sc.setup.has(id)`; pass `scope` and `run.notes.reuse` to `sectionPrompt`. OpenLDR `run.notes.reuse`: `This run reuses the install in ~/cu-test. Before the first row, write in "Where a run is" the version each install in ~/cu-test reports (openldr --version in its folder). Do not do the preflight in "Before each run".` Smoke: `This run reuses what an earlier run left.` `cmdStatus` counts "N of M rows scored" over chosen plus setup for a scoped run.
- [ ] **Step 4: Run** `timeout 300 npm test`. Expected: all pass.
- [ ] **Step 5: Commit** "Run only a partial run's rows".

### Task 3: Command line and the reuse checks

**Files:**
- Modify: `bin/ti.mjs:70-90` (`run`: options `rows`, `by`; flags `reuse`, `clean`), `src/commands.mjs:145-182` (`cmdRun`), `src/preflight.mjs:83-118`
- Test: `test/commands.test.mjs`, `test/preflight.test.mjs`

**Interfaces:**
- Consumes: `parseRows`, `resolveScope` (Task 1); `createRunFolder({ scope, by })` (Task 2).
- Produces: `cmdRun({ checklistDir, agent, model, rows = null, install = 'clean', by = 'local', keepRaw, roots, deps })`. `--rows` naming every row is a whole run (no scope field).
- Produces: `environmentInTheWay(env, { install = 'clean', ..., publishedPortsUnder })`. Reuse: absent paths and containers are not obstacles; a lock port that answers is an obstacle only if no container under `containersFrom` publishes it; if no `containersFrom` folder exists, the obstacle is `nothing to reuse: <folder> does not exist`.
- Produces: `publishedPortsUnder(dir) -> Promise<number[]>`, the `containersUnder` listing with `{{.Ports}}`, host ports parsed.

- [ ] **Step 1: Write the failing tests.**
  - commands: `--reuse` without `--rows` refuses with `Reuse needs some rows; the whole checklist runs clean.`; `--reuse --clean` refuses with `Choose --reuse or --clean, not both.`; `--rows Z` refuses naming Z; `--by someone` refuses; `--rows C1 --reuse` creates a run whose record has `scope.install === 'reuse'` and the resolved setup.
  - preflight, Review Focus 5 (fakes): reuse with port 8082 answering and published under `~/cu-test` gives `[]`; port 3100 answering and unpublished gives `['port 3100 is taken']`; reuse with `~/cu-test` missing gives the `nothing to reuse` line; clean is unchanged (existing tests stay green).
- [ ] **Step 2: Run** the two test files. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.** `cmdRun` resolves the scope before the environment check, passes `install` to `inTheWay`, and `scope` and `by` to `createRunFolder`. `--by` is accepted only as `local` or `tailscale:<name>`.
- [ ] **Step 4: Run** `timeout 300 npm test`. Expected: all pass.
- [ ] **Step 5: Commit** "Start a partial run from the command line".

### Task 4: Scores and the run page for a scope

**Files:**
- Modify: `src/scores.mjs:22` (`computeScores` takes `counted = null`), `src/run-view.mjs:148` (rows get `scope: 'chosen'|'setup'|'out'|null`; the view gets `scope`), `web/view.mjs`, `web/ui/run.jsx`, `web/ui/styles.css`, `web/ui/browser-check.mjs`, `web/app.js`, `web/app.css`
- Test: `test/scores.test.mjs`, `test/run-view.test.mjs`, `test/view.test.mjs`, browser check

**Interfaces:**
- Consumes: `scopeOf` (Task 1), the run record `scope` (Task 2).
- Produces: `computeScores({ ..., counted: Set|null })`. With `counted`, counts, `scored`, `total` and all three scores count only counted ids; the Needs chains still walk every id, so a setup FAIL or helped setup row still blocks a chosen row. `null` keeps today's behaviour.
- Produces: `scopeLine(view) -> string`, e.g. `Partial run · 5 rows · 8 setup rows · reuse`; empty for a whole run.

- [ ] **Step 1: Write the failing tests.**
  - scores: chosen `['C1']`, setup A1 to B2, all PASS: `total` 1, `scored` 1, agent 1. With a helped mark on B2, the unattended kind of C1 is BLOCKED.
  - scores: a GIVEN setup row counts nowhere.
  - run-view: a scoped folder's rows carry `scope`; out-of-scope rows are unscored and not "to do"; `scores.total` is the chosen count; the baseline line covers chosen rows only.
  - view: `scopeLine` for reuse and for clean.
  - browser check, at 390px and 1440px: a scoped mock run shows a "Setup" group with dimmed rows (class `setup`), the chosen rows, a "Not in this run (N)" fold for out-of-scope rows, the score "of 1 rows", and `scopeLine` under the title.
- [ ] **Step 2: Run** the unit tests. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.** `buildView` passes `counted = sc ? sc.chosen : null`. The page groups rows by `scope` when the view has one and keeps today's sections for a whole run.
- [ ] **Step 4: Run** `timeout 300 npm test`, build, browser check. Expected: all pass at both widths.
- [ ] **Step 5: Commit** "Show a partial run's scope and score it".

### Task 5: The removal plan for Clean

**Files:**
- Create: `src/removal.mjs`
- Modify: `src/checklist.mjs` (optional `environment.manual: string[]`), `checklists/openldr-ce/settings.json` (`"manual": ["~/.local/share/openldr-desktop", "~/.local/bin/openldr-standalone"]`, from the desktop app guide's install and Remove sections)
- Test: `test/removal.test.mjs`, `test/checklist.test.mjs`

**Interfaces:**
- Produces: `removalPlan(env, deps) -> Promise<{ items, blockers: string[], token: string }>`. Items in order: `{ kind: 'compose', dir }` for each distinct compose working folder under a `containersFrom` folder, then `{ kind: 'path', path }` for each existing `absent.paths` entry not in `manual`. Blockers: each existing `manual` path (`<path> is the desktop app. Remove it with the guide's Remove steps, then check again.`); each live process whose `/proc/<pid>/cwd` or an open fd is under a listed path (`process <pid> (<comm>) is using <path>`); a live virtual screen (`/tmp/.X99-lock` whose PID is alive: `the virtual screen :99 is running (process <pid>)`). `token` is the sha256 hex of the JSON of items and blockers.
- Produces: `removeInstall(env, token, deps) -> Promise<{ ok, status: 200|409|423, steps: [{ what, code }], left: string[] }>`. Builds the plan again: a different token is 409, any blocker 423, both with nothing run. Otherwise `docker compose down -v` in each compose dir, stopping at the first non-zero code; then each path removed; then `left` from `environmentInTheWay(env)`. Each step is appended to `<stateDir>/removals.jsonl` with `t` (ISO time).
- `deps`: `{ exists, listContainers, procRoot, run(cmd, args, { cwd }), rm(path), alive(pid), stateDir, now }`; the tests use fakes only.

- [ ] **Step 1: Write the failing tests** (fakes only; Review Focus 2):
  - with two compose projects and `~/cu-test` present, compose items come before paths, and `~/.local/share/openldr-desktop` is never an item even when it exists; it is a blocker instead.
  - a fake process with its cwd under `~/cu-test` is a blocker naming its PID and comm; a live `/tmp/.X99-lock` PID is a blocker.
  - a stale token: 409, and neither `run` nor `rm` was called.
  - blockers: 423, nothing removed.
  - a fresh token: `docker compose down -v` with `cwd` each project dir, then `rm` each path, one record line per step, `left: []`.
  - a failing `docker compose down` stops before any `rm`: `ok: false`, its code in the steps.
  - checklist: a `manual` that is not a list of strings is refused.
- [ ] **Step 2: Run** `node --test test/removal.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Paths through `expandHome`; the real `rm` is `rmSync(path, { recursive: true })`; only the plan's items are ever passed to it.
- [ ] **Step 4: Run** `timeout 300 npm test`. Expected: all pass.
- [ ] **Step 5: Commit** "Plan and confirm removing an install".

### Task 6: Server routes: checklists, preview, remove, start

**Files:**
- Create: `src/start.mjs`
- Modify: `src/server.mjs` (routes; `createServer` takes `checklistsDir`), `bin/ti.mjs` (`serve --checklists <dir>`, default the repo's `checklists/`), `src/commands.mjs` (export the readiness checks `cmdRun` uses, so the preview gives the same reasons)
- Test: `test/start.test.mjs`, `test/server.test.mjs`

**Interfaces:**
- Consumes: Tasks 1, 3 and 5.
- Produces routes (JSON; each POST needs the page's origin, else 403):
  - `GET /api/checklists` -> `[{ id, name, agents: { <agent>: { model } }, sections: [{ letter, title, rows: [{ id, step }] }] }]`, only folders with a run block.
  - `POST /api/start/preview` `{ checklist, rows: string|null, install }` -> `{ chosen, setup, blockers: string[], removal: null | { items, blockers, token } }`. `rows: null` is the whole checklist; reuse with it gives the blocker `Reuse needs some rows.` Blockers use the `ti run` texts: a run going, kit busy, locks held, environment in the way (reuse rules). `removal` is set only for clean with the environment in the way.
  - `POST /api/start/remove` `{ checklist, token }` -> 409 with the blocker text while a run is going, the kit run is busy or any lock is held (checked before `removeInstall` is called); otherwise the `removeInstall` result with its status.
  - `POST /api/start` `{ checklist, agent, model, rows, install }` -> 201 `{ id }`, or 409 `{ error }` with the blocker text, or 409 `A run is starting.` while another start is in progress.
- Produces in `src/start.mjs`: `startRun({ args, stateDir, spawn, waitMs = 20000 }) -> Promise<{ id } | { error, log }>`: spawns `process.execPath bin/ti.mjs run ...` with `detached: true`, stdio to `<stateDir>/starts/<stamp>.log` (mode 600), `unref()`, then waits for the log's first line (the run folder path) and returns its basename; no line within `waitMs` gives `{ error: 'The run did not start. See <log>.' }`. And `checklistList(dir)`.

- [ ] **Step 1: Write the failing tests** (fake spawn and deps):
  - wrong origin on each POST: 403.
  - preview for `rows: 'C1'` returns Task 1's chosen and setup; reuse with `rows: null` has the reuse blocker; kit busy gives the `ti run` reason.
  - Review Focus 3: two `POST /api/start` at once spawn once, the second gets 409 `A run is starting.`; with kit busy there is no spawn and 409 with the reason.
  - start passes `--by tailscale:<name>` for a Tailscale request and `--by local` on loopback.
  - start answers the run ID from the fake log; no line within `waitMs` answers 500 with the log path.
  - remove with a stale token: 409, and the fake removal never ran. Remove while the kit run is busy or a lock is held: 409 with the reason, and the fake removal never ran.
  - `/api/checklists` JSON contains no agent home path.
- [ ] **Step 2: Run** the test files. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.** A `starting` flag in the server guards the start and clears when `startRun` settles.
- [ ] **Step 4: Run** `timeout 300 npm test`. Expected: all pass.
- [ ] **Step 5: Commit** "Start and clear runs from the server".

### Task 7: The Start screen

**Files:**
- Create: `web/ui/start.jsx`
- Modify: `web/ui/main.jsx` (route `?start`), `web/ui/library.jsx` (a "Start a run" button on the runs list), `web/ui/styles.css`, `web/ui/browser-check.mjs`, `web/app.js`, `web/app.css`

**Interfaces:**
- Consumes: the Task 6 routes.
- Produces: `StartScreen({ api })`, as the spec's sketch: checklist, agent, model, Whole checklist or Some rows, section chips that pick a whole section, an opened section to tick single rows, Reuse or Clean (Reuse disabled with `Reuse needs some rows.` for the whole checklist), the preview (Your rows; Setup, dimmed; the reuse line), blockers above the button, and Start. The preview is fetched again 300 ms after the last change. Clean with a removal plan shows the list and "Remove and start clean": remove with the token, then start. A 409 shows `The install changed since you opened this. Check the list again.` and fetches the preview again.

- [ ] **Step 1: Extend the browser check first** with mocked routes, at 390px and 1440px: pick section C and see its setup rows; switch to Reuse; Start sends `{ rows: 'C', install: 'reuse' }` and the page opens `?run=<id>`; with Whole checklist, Reuse is disabled with its reason; Clean with a removal plan lists the items, confirm sends the token, a 409 shows the changed message; a blocker disables Start and shows its text; the form fits the width.
- [ ] **Step 2: Run** the browser check. Expected: FAIL (no Start screen).
- [ ] **Step 3: Implement** `start.jsx` with the shared components (`Choice`, `Button`, `Modal`), then build.
- [ ] **Step 4: Run** `timeout 300 npm test`, build, browser check. Expected: pass at both widths.
- [ ] **Step 5: Commit** "Start a run from the page" (with `web/app.js` and `web/app.css`).

### Task 8: README and a live check

**Files:**
- Modify: `README.md`

- [ ] **Step 1: README.** Opening: stage 4 of 7. A new section "Starting a run": the Start screen, scope and setup rows, Reuse (signs in as a full run does, records the version, GIVEN) and Clean (what may be removed, the confirm, what is never removed, the removal record), and `ti run --rows`, `--reuse`, `--clean`. "Later stages" now lists 5 to 7.
- [ ] **Step 2: Live check on a scratch server** (port 7091; scratch state, runs and operator folders; never the OpenLDR checklist, `~/cu-test` or `~/cli-run`): with a scratch copy of the smoke checklist, start a one-row run from the page at 390px and watch it finish, with its scope line and score. Give the scratch copy an `environment.absent` naming a scratch folder, then preview Clean and confirm the removal of that folder only. Screenshot the Start screen and the scoped run at 390px and 1440px; send the key ones to the operator with one line each and add them to the "OpenLDR Lab Screenshots" artifact.
- [ ] **Step 3: Full suite, Codex review, commit** `git add README.md && git commit -m "Document starting a run"`.

After Task 8: the whole-branch review, then the operator chooses how to merge.
