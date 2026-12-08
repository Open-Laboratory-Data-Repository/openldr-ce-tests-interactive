# Stage 1: the watcher. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A page, on this box and on the operator's Tailscale, that shows the kit run in `~/cli-run` live: the current row with its exact Step and "Pass when", the time against the row's limit, the scores, each verdict with its note, and evidence under the checklist's evidence setting.

**Architecture:** Pure modules read the checklist, the results file and the progress log and build one `RunView` object. A small Node HTTP server builds that view from the kit's folder (read only), pushes it to the page over server-sent events, and serves evidence only through a per-request policy check. The page is plain HTML, CSS and an ES module, based on the Codex mockup.

**Tech Stack:** Node 24, plain JavaScript modules, no dependencies, no build step, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-tests-interactive-design.md` (stage 1, "The safe view", "Scores", "The page"). Stages 2 to 4 get their own plans after this one ships. They reuse every module here.

## Global Constraints

- Node 24 or later (`"engines": { "node": ">=24" }`), `"type": "module"`, no runtime dependencies.
- The kit folder (`~/cli-run` by default) is read only. Nothing in this stage writes, renames or locks anything there, signals its processes, or touches `~/cu-test`, `~/cu-runs`, Docker or ports 8081-8083 and 8444-8446.
- openldr_ce is read only: read files with `git -C <repo> show <commit>:<path>`; never switch its branch.
- Port 7090 by default (`--port`). Listen on `127.0.0.1` and on the IPv4 address of `tailscale0` when it has one.
- On Tailscale, every request (reads, the event stream, writes) needs the operator's own identity, checked with local `tailscaled` as agent-relay's `sameTailnetOwner` does. Loopback is the operator.
- Every write needs an `Origin` header equal to the page's own address; a write without one is refused with 403.
- Nothing reaches the browser except through the safe view: text through `cleanText`, evidence through `evidenceDecision`.
- Step and "Pass when" show the checklist's exact words.
- Row squares carry spoken labels, for example "C2, passed".
- Kit runs have no controls in this stage.
- Copy rules for any text the page shows: short plain sentences, no em dashes, no emoji.
- Commit after each task once Claude and Codex both agree on it (operator, 2026-12-08). No Co-Authored-By lines.

## Review Focus

1. The agent is mid-write on `results.md` (a torn last line, or a row with too few cells). The view keeps working and lists the row under problems. Test in Task 3.
2. The progress log has a START with no END and then a START for the next row. The open row is the latest START; the earlier row shows "no END line". Test in Task 4.
3. An escaped pipe (`\|`) in a Step, a note or a baseline cell. Cells split only on unescaped pipes, and the page shows a plain `|`. Test in Task 1.
4. The kit folder is missing or empty (before a run, or after it was archived). The runs list shows "No kit run at <dir>" and the run page says so; nothing returns 500. Tests in Tasks 6 and 8.
5. An evidence name with `../`, `%2e%2e`, an absolute path, or a symlink that points outside `evidence/`. All give 404 and read no file. Tests in Tasks 7 and 8.

---

## File structure

| File | Responsibility |
|------|----------------|
| `package.json` | name `openldr-ce-tests-interactive`, `bin: { "ti": "bin/ti.mjs" }`, script `test: node --test 'test/*.test.mjs'` |
| `src/table.mjs` | splitting markdown table lines |
| `src/checklist.mjs` | parsing a checklist file, loading a checklist folder |
| `src/results.mjs` | the kit's results rules, ported |
| `src/progress.mjs` | parsing the progress log |
| `src/clean.mjs` | cleaning text for the safe view |
| `src/kit-run.mjs` | building a `RunView` from a kit folder |
| `src/evidence.mjs` | evidence lookup, versions, the serve decision |
| `src/releases.mjs` | the operator's evidence releases, in the state folder |
| `src/access.mjs` | who is asking, and whether a write's origin is allowed |
| `src/server.mjs` | routes, event stream, binding |
| `bin/ti.mjs` | `ti serve` |
| `web/index.html`, `web/app.css`, `web/app.js` | the page |
| `web/view.mjs` | pure formatting used by the page, tested in Node |
| `checklists/openldr-ce/` | `checklist.md`, `settings.json`, `SOURCE.md` |
| `test/*.test.mjs`, `test/fixtures/` | tests and synthetic fixtures |

---

### Task 1: Tables and checklist parsing

**Files:**
- Create: `package.json`, `.gitignore` (`node_modules/`), `src/table.mjs`, `src/checklist.mjs`
- Test: `test/checklist.test.mjs`, `test/fixtures/checklist.md`

**Interfaces:**
- Produces:
  - `cells(line: string) => string[]`: splits on unescaped `|`, trims, drops the outer empty cells. An escaped `\|` stays in the cell as `\|`.
  - `unescapeCell(text: string) => string`: turns `\|` into `|`.
  - `parseChecklist(md: string) => Checklist`, where
    `Checklist = { sections: Section[], rows: Map<string, Row>, ids: string[], roots: string[], baselineNames: string[] }`,
    `Section = { letter: string, title: string, ids: string[] }`,
    `Row = { id, section, step, passWhen, needs: string[], root: boolean, baseline: Record<string,string> }`.
    Sections are `## <letter>. <title>`; a `## ` line that does not match ends the current section. The table header names the columns; columns after `Needs` are baseline columns, keyed by header name. `needs` is the Needs cell split on commas and spaces, kept only where it matches `^[A-Z][0-9]+$`. `root` is true when the Step holds `**root**`. Text cells are unescaped.

- [ ] **Step 1: Write the fixture and failing tests**

`test/fixtures/checklist.md` holds two sections. A has A1 (`**root**`, no Needs) and A2 (Needs `A1`, Step with an escaped pipe `a \| b`). B has B1 (Needs `A2, A1`). Columns are `| ID | Step | Pass when | Needs | Claude | Codex |`; A1 and A2 have Claude `PASS`, and B1's Claude cell is `FAIL: x \| y`.

```js
test('parseChecklist reads sections, rows, roots and baseline columns', () => {
  const c = parseChecklist(read('fixtures/checklist.md'));
  assert.deepEqual(c.sections.map((s) => s.letter), ['A', 'B']);
  assert.deepEqual(c.ids, ['A1', 'A2', 'B1']);
  assert.deepEqual(c.roots, ['A1']);
  assert.deepEqual(c.baselineNames, ['Claude', 'Codex']);
  assert.deepEqual(c.rows.get('B1').needs, ['A2', 'A1']);
  assert.equal(c.rows.get('A2').step, 'a | b');
  assert.equal(c.rows.get('B1').baseline.Claude, 'FAIL: x | y');
});
test('cells keeps an escaped pipe inside its cell', () => {
  assert.deepEqual(cells('| A1 | a \\| b | c |'), ['A1', 'a \\| b', 'c']);
});
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/checklist.test.mjs`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/table.mjs` and `parseChecklist` in `src/checklist.mjs`**

Port `cells` from the kit's `results.mjs` (split on `/(?<!\\)\|/`).

- [ ] **Step 4: Run and see them pass**

Run: `node --test test/checklist.test.mjs`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json .gitignore src/table.mjs src/checklist.mjs test/
git commit -m "Parse checklist tables"
```

### Task 2: The OpenLDR checklist folder

**Files:**
- Create: `checklists/openldr-ce/checklist.md`, `checklists/openldr-ce/settings.json`, `checklists/openldr-ce/SOURCE.md`
- Modify: `src/checklist.mjs` (add `loadChecklistFolder`)
- Test: `test/checklist-folder.test.mjs`, `test/helpers.mjs`

**Interfaces:**
- Consumes: `parseChecklist` (Task 1).
- Produces:
  - `loadChecklistFolder(dir: string) => { dir, checklist: Checklist, settings: Settings }`, where
    `Settings = { name: string, timeLimits: { default: number, [id: string]: number }, evidence: 'open'|'held'|'strict', heldRows: string[], baseline: { column: string, label: string } }`.
    It throws an error naming `settings.json` and the key if a key is missing or `evidence` has another value.
  - `test/helpers.mjs`: `fixtureFolder(settingsOverrides) => string` (a temp folder with the Task 1 fixture as `checklist.md` and a full `settings.json`: name `Fixture`, limits `{ default: 15 }`, evidence `open`, heldRows `['A2']`, baseline `{ column: 'Claude', label: 'Dec 4 Claude' }`, then the overrides), and `tmp() => string`.

- [ ] **Step 1: Import the checklist, read only**

```bash
git -C /home/fredrick/Projects/Repositories/openldr_ce show cc5160760:docs/testing/computer-use-checklist.md > checklists/openldr-ce/checklist.md
```

`SOURCE.md` says where it came from: the repo, the path, commit `cc5160760`, the date, and that this repo never writes back.

- [ ] **Step 2: Write `settings.json`**

```json
{
  "name": "OpenLDR CE computer-use checklist",
  "timeLimits": { "default": 15, "E9": 90, "E10": 90 },
  "evidence": "open",
  "heldRows": ["A4", "A9", "B1", "C1", "C2", "C3", "C9", "R1", "R11"],
  "baseline": { "column": "Claude", "label": "Dec 4 Claude" }
}
```

`evidence` is `open` by the operator's choice on 2026-12-08 (throwaway installs). `heldRows` is the builder's list of rows that show passwords or setup codes, from the tester brief's secrets section. The operator checks it during review.

- [ ] **Step 3: Write the failing tests**

```js
test('the OpenLDR checklist has 197 rows and roots A1 to A5', () => {
  const { checklist, settings } = loadChecklistFolder('checklists/openldr-ce');
  assert.equal(checklist.ids.length, 197);
  assert.equal(new Set(checklist.ids).size, 197);
  assert.deepEqual(checklist.roots, ['A1', 'A2', 'A3', 'A4', 'A5']);
  assert.equal(checklist.sections.at(-1).letter, 'U');
  assert.equal(settings.timeLimits.E9, 90);
  assert.equal(checklist.rows.get('A1').baseline.Claude, 'PASS');
});
test('loadChecklistFolder refuses an unknown evidence mode', () => {
  assert.throws(() => loadChecklistFolder(fixtureFolder({ evidence: 'shown' })), /settings\.json.*evidence/);
});
```

- [ ] **Step 4: Run, implement `loadChecklistFolder` and the helpers, run again**

Run: `node --test test/checklist-folder.test.mjs`. Expected: FAIL, then PASS.

- [ ] **Step 5: Commit**

```bash
git add checklists/ src/checklist.mjs test/
git commit -m "Import the OpenLDR checklist and its settings"
```

### Task 3: The kit's results rules

**Files:**
- Create: `src/results.mjs`
- Test: `test/results.test.mjs`

**Interfaces:**
- Consumes: `cells`, `unescapeCell` (Task 1).
- Produces:
  - `scoreKind(score: string) => 'empty'|'pass'|'fail'|'bug'|'blocked'|'given'|'unknown'`: as the kit's `kind` (ignores backticks, bold and case), plus `GIVEN`.
  - `readScores(md: string) => Map<string, { score, via, note }>`: rows with exactly 5 cells (`ID | baseline | score | Via | Note`); text unescaped.
  - `problems(md: string, ids: string[]) => string[]`: as the kit's, in checklist order: `<id>: no line`, `<id>: <n> lines`, `<id>: <n> cells, expected 5`, `<id>: unknown score`, then `<id>: not a checklist row`.
  - `whereRunIs(md: string) => Record<string,string>`: the "Where a run is" block, label to value (for example `'Model (exact ID)'`, `'Started (date, time)'`, `'Last row done'`, `'Stopped at (if stopped)'`).
  - `secretPatterns: RegExp[]`: the kit's three patterns, exported for Task 5.

- [ ] **Step 1: Write the failing tests**

Port the kit's tests for `kind`, `readScores`, `problems` and `stoppedAt` (from `openldr_ce/docs/testing/cli-run/results.test.mjs` at `cc5160760`, read with `git show`) using small inline tables, and add:

```js
test('GIVEN is a known score', () => assert.equal(scoreKind('GIVEN'), 'given'));
test('a torn last line is a problem, not a crash', () => {
  const md = '| A1 | | PASS | MCP | ok |\n| A2 | | PA';
  assert.deepEqual(problems(md, ['A1', 'A2']), ['A2: 2 cells, expected 5']);
  assert.equal(readScores(md).get('A1').score, 'PASS');
});
test('whereRunIs reads the block', () => {
  assert.equal(whereRunIs('| Model (exact ID) | claude-sonnet-5-5 |\n')['Model (exact ID)'], 'claude-sonnet-5-5');
});
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/results.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `src/results.mjs`**

- [ ] **Step 4: Run and see them pass**

Run: `node --test test/results.test.mjs`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/results.mjs test/results.test.mjs
git commit -m "Port the kit's results rules"
```

### Task 4: The progress log

**Files:**
- Create: `src/progress.mjs`
- Test: `test/progress.test.mjs`

**Interfaces:**
- Produces: `parseProgress(text: string) => Progress`, where
  `Progress = { lines: LogLine[], rows: Map<string, { startedAt, endedAt: string|null, verdict: string|null, waits: number }>, open: { id, startedAt } | null, noEnd: string[], runEnd: string|null }`,
  `LogLine = { t: string, type: 'START'|'WAIT'|'END'|'RUN-END'|'OTHER', row: string|null, text: string }`.
  Times are the log's local times (`YYYY-MM-DDTHH:MM:SS`), kept as written. The latest START with no END after it is `open`. A START followed by another row's START with no END between goes in `noEnd`. A row started again after its END starts a new entry (the later one wins in `rows`). Blank lines are dropped; other unparseable lines become `OTHER` and are kept.

- [ ] **Step 1: Write the failing tests**

```js
const log = [
  '2026-12-08T12:38:48 START C1', '2026-12-08T12:39:04 END C1 PASS',
  '2026-12-08T12:39:04 START C2', '2026-12-08T12:45:00 WAIT C2 page load (curl 200)',
  '2026-12-08T12:46:00 START C3', '',
].join('\n');
test('the latest START with no END is open', () => {
  const p = parseProgress(log);
  assert.deepEqual(p.open, { id: 'C3', startedAt: '2026-12-08T12:46:00' });
  assert.equal(p.rows.get('C1').verdict, 'PASS');
  assert.equal(p.rows.get('C2').waits, 1);
});
test('a row left without END is listed', () => assert.deepEqual(parseProgress(log).noEnd, ['C2']));
test('RUN-END is kept', () => assert.equal(parseProgress('2026-12-08T20:00:00 RUN-END 170').runEnd, '170'));
```

- [ ] **Step 2: Run, implement, run again**

Run: `node --test test/progress.test.mjs`. Expected: FAIL, then PASS.

- [ ] **Step 3: Commit**

```bash
git add src/progress.mjs test/progress.test.mjs
git commit -m "Parse the progress log"
```

### Task 5: Cleaning text

**Files:**
- Create: `src/clean.mjs`
- Test: `test/clean.test.mjs`

**Interfaces:**
- Consumes: `secretPatterns` (Task 3).
- Produces: `cleanText(text: string) => string`. Every match of a secret pattern becomes `[hidden]`. For the labelled pattern (`password is ...`, `token: ...`), the label stays and only the value is hidden. A 7 to 40 character hex run is left alone (a commit ID), as in the kit. It never throws, and returns `''` for `null` or `undefined`.

- [ ] **Step 1: Write the failing tests**

```js
test('a labelled value is hidden, the label kept', () =>
  assert.equal(cleanText('the password is Xk9#pq2!'), 'the password is [hidden]'));
test('a long mixed run is hidden', () =>
  assert.equal(cleanText('key a1b2c3d4e5f6g7h8i9 end'), 'key [hidden] end'));
test('a commit ID stays', () => assert.equal(cleanText('at cc5160760'), 'at cc5160760'));
test('plain text is unchanged', () => assert.equal(cleanText('Only lab pages show.'), 'Only lab pages show.'));
```

- [ ] **Step 2: Run, implement, run again**

Run: `node --test test/clean.test.mjs`. Expected: FAIL, then PASS.

- [ ] **Step 3: Commit**

```bash
git add src/clean.mjs test/clean.test.mjs
git commit -m "Clean text for the safe view"
```

### Task 6: The kit run view

**Files:**
- Create: `src/kit-run.mjs`
- Test: `test/kit-run.test.mjs`, `test/fixtures/kit-run/` (`results.md`, `claude-cli.log`, `runner.txt`, `section-A.out`, `checklist.md`, `evidence/A1-host.txt`, `evidence/A2-shot.png`), all synthetic, built on the Task 1 fixture checklist. A1 and A2 are scored PASS with Via `MCP` and `MCP+browser`; the log has B1 open since `2026-12-08T12:40:00`.

**Interfaces:**
- Consumes: Tasks 1 to 5.
- Produces:
  - `kitAlive({ procRoot = '/proc' } = {}) => boolean`: true when some `<procRoot>/<pid>/cmdline` holds `run-all.sh` or `run-section.sh`. It reads only; a pid that vanishes mid-read is skipped.
  - `loadKitRun({ dir, folder, now = new Date(), alive = kitAlive() }) => RunView`. `folder` is the `loadChecklistFolder` result. `RunView`:

```
{ id: 'kit', kind: 'kit', dir, title: settings.name,
  state: 'missing'|'idle'|'running'|'stopped'|'finished',
  model, startedAt,                       // from whereRunIs
  current: null | { id, section, sectionTitle, step, passWhen,
                    needs: [{ id, state }], startedAt, elapsedMs, limitMs, overLimit },
  sections: [{ letter, title, ids }],
  rows: [{ id, section, step, passWhen, root, state, score, via, note,
           startedAt, endedAt, noEnd, evidence: [name] }],
  scores: { agent, unattended, reviewed, scored, total,
            counts: { pass, fail, bug, blocked, given },
            cliOnly, baseline: { label, score, covers, total } },
  feed: [{ t, kind: 'log'|'system'|'say', row, text }],
  problems: string[], controls: false }
```

Rules:
- `state`: `missing` when `dir` or its `results.md` does not exist; `finished` when `runner.txt`'s last line ends in `run finished` or the log has RUN-END; `stopped` when `runner.txt`'s last line holds `stopped:`; `running` when `alive`, or when the last log line is under 30 minutes before `now`; otherwise `idle`.
- Row `state` is the score kind (`pass`, `fail`, `bug`, `blocked`, `given`, `unknown`), or `open` for the open row, or `todo`. `score`, `via` and `note` go through `cleanText`.
- `scores.agent` counts PASS +1, FAIL -1, BUG 0, BLOCKED and GIVEN none. In this stage `unattended` and `reviewed` equal `agent` (no marks, no operator verdicts yet). `cliOnly` counts scored rows whose Via parts are all `MCP` or `CLI`, as the kit does.
- `scores.baseline` scores the settings' baseline column, by the same table, over the scored IDs only: `covers` is how many scored IDs have a baseline value, `total` is the checklist's row count.
- `current.limitMs` comes from `settings.timeLimits` (the row's own entry, else `default`), minutes times 60000. `overLimit` is `elapsedMs > limitMs`.
- `feed` holds the log lines (`log`), the `runner.txt` lines (`system`), and each `section-<letter>.out` body between its `start` and `end` lines as one `say` event at the end line's time, all through `cleanText`, newest first, at most 300.
- `evidence` lists file names in `dir/evidence/` that start with `<id>-` or `<id>.`.
- `problems` holds `results.mjs` problems, `noEnd` rows as `<id>: no END line`, and every ID in the kit's `checklist.md` that the folder's checklist lacks.
- It never throws on missing or partial files; a file that cannot be read adds a problem.

- [ ] **Step 1: Write the fixtures and failing tests**

```js
const folder = loadChecklistFolder(fixtureFolder({}));
const dir = 'test/fixtures/kit-run';
const now = new Date('2026-12-08T12:50:00');
test('the open row carries its exact words and its limit', () => {
  const v = loadKitRun({ dir, folder, now, alive: false });
  assert.equal(v.state, 'running');
  assert.equal(v.current.id, 'B1');
  assert.equal(v.current.passWhen, folder.checklist.rows.get('B1').passWhen);
  assert.equal(v.current.limitMs, 15 * 60000);
  assert.deepEqual(v.current.needs, [{ id: 'A2', state: 'pass' }, { id: 'A1', state: 'pass' }]);
});
test('scores and baseline coverage', () => {
  const v = loadKitRun({ dir, folder, now, alive: false });
  assert.deepEqual(v.scores.counts, { pass: 2, fail: 0, bug: 0, blocked: 0, given: 0 });
  assert.equal(v.scores.agent, 2);
  assert.equal(v.scores.unattended, 2);
  assert.equal(v.scores.cliOnly, 1);
  assert.deepEqual(v.scores.baseline, { label: 'Dec 4 Claude', score: 2, covers: 2, total: 3 });
});
test('section output reaches the feed cleaned', () => {
  const v = loadKitRun({ dir, folder, now, alive: false });
  const say = v.feed.find((e) => e.kind === 'say');
  assert.ok(say.text.includes('[hidden]'));
  assert.ok(!say.text.includes('Xk9#pq2!'));
});
test('a missing folder is a state, not an error', () => {
  assert.equal(loadKitRun({ dir: '/nonexistent', folder, now, alive: false }).state, 'missing');
});
test('kitAlive finds run-all.sh in a fake /proc', () => {
  assert.equal(kitAlive({ procRoot: fakeProc(['bash\0run-all.sh\0']) }), true);
  assert.equal(kitAlive({ procRoot: fakeProc(['node\0server.mjs\0']) }), false);
});
```

`section-A.out` includes the line `the password is Xk9#pq2!`. `fakeProc` (in `test/helpers.mjs`) writes `<tmp>/<pid>/cmdline` files.

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/kit-run.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `src/kit-run.mjs`**

- [ ] **Step 4: Run and see them pass**

Run: `node --test test/kit-run.test.mjs`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/kit-run.mjs test/
git commit -m "Build a run view from a kit folder"
```

### Task 7: Evidence and releases

**Files:**
- Create: `src/evidence.mjs`, `src/releases.mjs`
- Test: `test/evidence.test.mjs`

**Interfaces:**
- Produces:
  - `resolveEvidence(root: string, name: string) => null | { path, name, size, mtimeMs, type: 'image'|'text', contentType, version }`. `name` must match `^[A-Za-z0-9][A-Za-z0-9._-]*$`; the file's real path (`fs.realpathSync`) must sit directly in the real path of `root` and be a regular file; the extension must be `.png`, `.jpg`, `.jpeg`, `.webp`, `.txt`, `.log` or `.md`. `version` is the hex SHA-256 of the content. Anything else gives `null`.
  - `evidenceDecision({ mode, heldRows, row, version, releases }) => 'serve'|'held'|'approval'`. `open` serves. `held` serves unless `row` is in `heldRows` and no release for this name matches `version`; then `held`. `strict` serves only with a release that matches `version`, else `approval`.
  - `rowOf(name: string) => string|null`: the leading row ID (`^[A-Z][0-9]+`).
  - `createReleases(stateDir: string) => { list(runId): Release[], add({ runId, name, version, who }): Release }`, stored as `releases.jsonl` in `stateDir` (file mode 600, folder mode 700). `Release = { runId, name, version, who, t }`.
  - Text evidence goes through `cleanText` when served (Task 8 does this).

- [ ] **Step 1: Write the failing tests**

```js
test('names that leave the folder give null', () => {
  for (const n of ['../x.txt', '%2e%2e', '/etc/passwd', 'a/b.txt', 'link.txt'])
    assert.equal(resolveEvidence(root, n), null);   // link.txt is a symlink to a file outside root
});
test('a release binds to the file version', () => {
  const r = { runId: 'kit', name: 'C3-x.png', version: 'v1' };
  assert.equal(evidenceDecision({ mode: 'held', heldRows: ['C3'], row: 'C3', version: 'v1', releases: [r] }), 'serve');
  assert.equal(evidenceDecision({ mode: 'held', heldRows: ['C3'], row: 'C3', version: 'v2', releases: [r] }), 'held');
  assert.equal(evidenceDecision({ mode: 'strict', heldRows: [], row: 'A1', version: 'v9', releases: [] }), 'approval');
  assert.equal(evidenceDecision({ mode: 'open', heldRows: ['C3'], row: 'C3', version: 'v2', releases: [] }), 'serve');
});
test('releases are kept in the state folder', () => {
  const rel = createReleases(tmp());
  rel.add({ runId: 'kit', name: 'C3-x.png', version: 'v1', who: 'local' });
  assert.equal(rel.list('kit')[0].version, 'v1');
});
```

- [ ] **Step 2: Run, implement, run again**

Run: `node --test test/evidence.test.mjs`. Expected: FAIL, then PASS.

- [ ] **Step 3: Commit**

```bash
git add src/evidence.mjs src/releases.mjs test/evidence.test.mjs
git commit -m "Decide evidence per request, bound to the file version"
```

### Task 8: Server, access and `ti serve`

**Files:**
- Create: `src/access.mjs`, `src/server.mjs`, `bin/ti.mjs`
- Test: `test/server.test.mjs`

**Interfaces:**
- Consumes: Tasks 2, 5, 6, 7.
- Produces:
  - `originAllowed(origin: string|undefined, allowed: string[]) => boolean`.
  - `sameTailnetOwner(socket, lookup?) => Promise<boolean>`: copied from agent-relay's `tailnet.mjs` with its `ownerOf`; it asks local `tailscaled` for both ends' identities.
  - `createServer({ kitDir, folder, stateDir, evidenceMode?, identify, allowedOrigins, pollMs = 2000, alive? }) => http.Server`. `identify(socket) => Promise<string|null>` returns `'local'`, a Tailscale user ID, or `null`.
  - `serve({ port = 7090, kitDir, checklistDir, stateDir, evidenceMode }) => Promise<void>`: listens on `127.0.0.1` (identify gives `'local'`) and on `tailscale0`'s IPv4 address (identify via `sameTailnetOwner`), rebinding when that address changes, as agent-relay's `serveTailnet` does. `allowedOrigins` are `http://127.0.0.1:<port>`, `http://localhost:<port>` and `http://<tailscale ip>:<port>`.
  - Routes, all needing a non-null identity, else 403:

| Method and path | Answer |
|-----------------|--------|
| `GET /`, `/app.js`, `/app.css`, `/view.mjs` | files from `web/` |
| `GET /api/runs` | `[{ id, title, state, scored, total, unattended }]`, the kit run even when `missing` |
| `GET /api/runs/kit` | the `RunView`, plus `evidenceMode` |
| `GET /api/runs/kit/stream` | `text/event-stream`; a `run` event with the `RunView` at once and whenever its JSON changes (checked every `pollMs`); a `: ping` comment every 15 s |
| `GET /api/runs/kit/evidence/:name` | 404 if `resolveEvidence` is null; 423 with `{ decision, name, row, size, version }` if the decision is `held` or `approval`; else the file (text through `cleanText`) with `Cache-Control: no-store` and its content type |
| `POST /api/runs/kit/evidence/:name/release` | needs `originAllowed`, else 403; body `{ version }`; 409 if `version` is not the file's current version; else records the release (`who` is the identity) and answers 204 |

  Every answer carries `Content-Security-Policy: default-src 'self'` and `X-Content-Type-Options: nosniff`. `evidenceMode` is the server's `evidenceMode` if given (`ti serve --evidence`), else the checklist setting.
  - `bin/ti.mjs`: `ti serve [--port 7090] [--kit ~/cli-run] [--checklist checklists/openldr-ce] [--state ~/tests-interactive/state] [--evidence open|held|strict]`; prints the loopback and Tailscale addresses.

- [ ] **Step 1: Write the failing tests**

Start `createServer` on port 0 against `test/fixtures/kit-run` with `alive: false`, `identify` returning `'local'` unless a test calls `denyNext()`, and `allowedOrigins: [origin]` where `origin` is the test server's own address.

```js
test('no identity, no answer', async () => { denyNext(); assert.equal((await get('/api/runs/kit')).status, 403); });
test('the run view is served', async () => {
  assert.equal((await (await get('/api/runs/kit')).json()).current.id, 'B1');
});
test('a write without the page origin is refused', async () => {
  assert.equal((await post('/api/runs/kit/evidence/A2-shot.png/release', { version: 'x' }, {})).status, 403);
});
test('held evidence answers 423 until released for its version', async () => {
  // this server uses evidenceMode 'held'; the fixture settings hold A2
  assert.equal((await get('/api/runs/kit/evidence/A2-shot.png')).status, 423);
  const { version } = resolveEvidence(evidenceRoot, 'A2-shot.png');
  assert.equal((await post('/api/runs/kit/evidence/A2-shot.png/release', { version }, { origin })).status, 204);
  assert.equal((await get('/api/runs/kit/evidence/A2-shot.png')).status, 200);
});
test('escaping names give 404', async () => {
  assert.equal((await get('/api/runs/kit/evidence/..%2fresults.md')).status, 404);
});
test('the stream sends the view first', async () => {
  assert.match(await firstEvent('/api/runs/kit/stream'), /^event: run/);
});
test('a missing kit folder lists as missing', async () => {
  const list = await (await getFrom(missingServer, '/api/runs')).json();
  assert.equal(list[0].state, 'missing');
});
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/server.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `src/access.mjs`, `src/server.mjs`, `bin/ti.mjs`**

- [ ] **Step 4: Run all tests**

Run: `npm test`. Expected: every test passes.

- [ ] **Step 5: Commit**

```bash
git add src/access.mjs src/server.mjs bin/ti.mjs test/server.test.mjs
git commit -m "Serve the run view, the event stream and evidence"
```

### Task 9: The page

**Files:**
- Create: `web/index.html`, `web/app.css`, `web/app.js`, `web/view.mjs`
- Test: `test/view.test.mjs`

**Interfaces:**
- Consumes: the routes of Task 8 and the `RunView` of Task 6.
- Produces, in `web/view.mjs`:
  - `rowLabel(id: string, state: string) => string`: `'C2, passed'`, `'C3, open'`, `'C4, to do'`, `'B3, bug'`, `'A8, failed'`, `'X1, blocked'`, `'E1, given'`, `'Q1, unknown score'`.
  - `clock(ms: number) => string`: `'6:12'`, `'1:30:00'`.
  - `coverageLine(baseline) => string`: `'Dec 4 Claude: 2, compares 2 of 3 rows'`.

The page follows `docs/superpowers/mockups/live-codex.html` (its CSS is the starting point for `app.css`), with these changes:
- No note box, Pause, Skip or Stop, and no partial-run preview: kit runs have no controls in this stage. The header shows a "Read only" tag instead.
- Step and "Pass when" come from the view as they are, never reworded.
- The metric cards: Scored rows (`scored / total`), Unattended score (with "Agent n · Reviewed n" under it), CLI only, and the baseline with `coverageLine`.
- A banner when `state` is `missing` ("No kit run at <dir>"), `stopped` or `finished`, and when `current.overLimit` is true ("C3 is past its 15 minute limit").
- Problems show in the Results tab.
- The row dialog lists evidence names. Tapping one fetches it: 200 shows it; 423 shows a held card with the name, row and size, and a button. In `held` mode the button is Release, with a warning that the picture may show a password; in `strict` mode it is Approve. The button posts the `version` from the 423 answer, then fetches again. Evidence never shows inline in the feed.
- Live updates use `EventSource('/api/runs/kit/stream')`; while it is down the page shows "Reconnecting" and EventSource retries.
- Phones (under 760 px) show Now, Rows and Results as real tabs, keyboard-navigable as in the mockup.

- [ ] **Step 1: Write the failing tests for `web/view.mjs`**

```js
test('spoken labels', () => {
  assert.equal(rowLabel('C2', 'pass'), 'C2, passed');
  assert.equal(rowLabel('C4', 'todo'), 'C4, to do');
});
test('clock', () => { assert.equal(clock(372000), '6:12'); assert.equal(clock(5400000), '1:30:00'); });
test('coverage', () => assert.equal(
  coverageLine({ label: 'Dec 4 Claude', score: 2, covers: 2, total: 3 }),
  'Dec 4 Claude: 2, compares 2 of 3 rows'));
```

- [ ] **Step 2: Run, implement `web/view.mjs`, run again**

Run: `node --test test/view.test.mjs`. Expected: FAIL, then PASS.

- [ ] **Step 3: Build `web/index.html`, `web/app.css`, `web/app.js`**

- [ ] **Step 4: Look at it**

Run `node bin/ti.mjs serve --kit test/fixtures/kit-run --checklist <a fixtureFolder path> --port 7091`, then take headless Chrome screenshots at 1440x1000 and 390x1500 (`google-chrome --headless=new --screenshot=<file> --window-size=<w>,<h> http://127.0.0.1:7091/`). Expected: the layout of `desktop-codex.png` and `phone-codex.png`, with no note box and with the "Read only" tag. Check that the phone tabs switch and that a row square's `aria-label` reads "A2, passed".

- [ ] **Step 5: Commit**

```bash
git add web/ test/view.test.mjs
git commit -m "Add the live page"
```

### Task 10: Against the real run, and the README

**Files:**
- Create: `README.md`

- [ ] **Step 1: Run against `~/cli-run`, read only**

Touch a marker file in the scratch folder, then run `node bin/ti.mjs serve --kit ~/cli-run --checklist checklists/openldr-ce --state ~/tests-interactive/state` and open `http://127.0.0.1:7090/`. Expected: the run's real current row, and scores that match `node <openldr_ce>/docs/testing/cli-run/results.mjs totals ~/cli-run/results.md <openldr_ce>/docs/testing/computer-use-checklist.md` (it only reads). Then `find ~/cli-run -newer <marker> -not -path '*/browser*'` lists only files the kit's own run writes (results, log, section output, evidence), never a file this tool would write.

- [ ] **Step 2: Check it from the phone**

Open the Tailscale address on the operator's phone (`tailscale ip -4`, port 7090). Send the operator a phone-width screenshot with one line on what to look at. If the operator is away, say that the phone check is untested.

- [ ] **Step 3: Write `README.md`**

What it is, `npm test`, `ti serve` and its options, the evidence modes, that the kit folder is read only, and that stages 2 to 7 come later (link the design).

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "Add the README"
```

## How each task is closed

Operator, 2026-12-08: build natively in one session. After each task, Claude reviews it, then sends it to Codex over the relay (`@claude-tests-interactive` to `@codex-49a7a872c447`). The task's commit step runs only when both agree; the next task starts after that.
