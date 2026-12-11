# Click proof Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For each checklist row, the run page shows the browser calls the agent made for that row, taken
from the browser tool's own log, and flags a row with no click or with an expected button not clicked.

**Architecture:** `tools/cu-browser` turns on `--save-session`, so each browser writes
`{{RUN}}/browser/session-<n>/session.md` and `{{RUN}}/browser-2/session-<n>/session.md` (the run settings
already point `CU_BROWSER_OUT` into the run folder, so nothing is copied). A new `src/click-log.mjs` parses
those logs and splits the calls by row, using a snapshot the agent saves as `<row>-start.md` as each row's
marker. `buildView` adds the result to each row, and `web/ui/run.jsx` shows it.

**Tech Stack:** Node 24 ES modules, `node --test`, React and shadcn/ui built by `web/ui/build.mjs`,
`@playwright/mcp@0.0.80`.

**Spec:** `docs/superpowers/specs/2026-12-11-click-proof-design.md`

## Global Constraints

- Browser tool stays pinned at `@playwright/mcp@0.0.80`.
- Row marker: `browser_snapshot` with `filename: "<row>-start.md"`, for example `"A2-start.md"`.
- Labels shown on the page, exactly: `no click recorded`, `not clicked: <name>`, `no browser log for this run`.
- Expected buttons live in the checklist folder's `settings.json` as `"clicks": { "<row>": ["<name>", ...] }`.
  The agent never sees them. The checklist copy (`checklist.md`) is not edited.
- A click matches an expected name when its `element` argument, or the `name` in its Playwright line,
  equals the name ignoring case and spaces at the ends.
- Text typed into the page is never shown: no `text`, field `value`, uploaded paths, or the code of
  `browser_type`, `browser_fill_form`, `browser_file_upload`, `browser_evaluate`, `browser_run_code`.
  Everything else shown passes through `cleanText` (`src/clean.mjs`).
- New writing follows unslop: no em dashes, short sentences.

## Review Focus

1. A run started before this change has no `browser/session-*` folder. Its rows must show
   `no browser log for this run` once, not `no click recorded` on all 197 rows. (Task 2 test.)
2. A password typed with `browser_type` must not appear anywhere in the view. (Task 2 test.)
3. A row resumed after a pause or a second try starts a new `session-<n>` file with no marker before
   its first calls. Those calls belong to the last marked row in that browser, read in folder-name
   order. (Task 2 test.)
4. A long run's `session.md` can be tens of megabytes, and the page reloads the view every few
   seconds. Parsing must be cached by path, size and mtime. (Task 2 test: second call does not reread.)
5. A malformed or cut-off `session.md` (the browser still writing) must not break the view: keep the
   calls parsed so far and add one problem line. (Task 2 test.)

---

### Task 1: Browser log on, and the row marker in the brief

**Files:**
- Modify: `tools/cu-browser` (the `out=` line and the `exec` line)
- Modify: `checklists/openldr-ce/brief.md` (section 7, after the `{{ADMIT}} <row>` bullet)
- Test: `test/cu-browser.test.mjs` (new)

**Interfaces:**
- Produces: browser logs at `<CU_BROWSER_OUT>/session-<n>/session.md`; marker snapshots at
  `<CU_BROWSER_OUT>/<row>-start.md`.

- [ ] **Step 1: Write the failing test** `test/cu-browser.test.mjs`: read `tools/cu-browser` as text and assert
  - `test('cu-browser saves its session log')`: the exec line contains `--save-session`.
  - `test('cu-browser runs from its output folder')`: the script contains `mkdir -p "$out"` and `cd "$out"` before `exec`.
  - `test('brief asks for the row marker in each browser')`: `checklists/openldr-ce/brief.md` contains `filename` and `<row>-start.md`.
- [ ] **Step 2: Run** `node --test test/cu-browser.test.mjs`. Expected: 3 failures.
- [ ] **Step 3: Edit `tools/cu-browser`**: add `--save-session` to the exec args; before `exec`, `mkdir -p "$out"` and
  `cd "$out"`. Why the `cd`: a snapshot saved with a bare file name lands in the browser's working folder, which
  in a run is the run folder (checked 2026-12-11). Add one comment line saying both.
- [ ] **Step 4: Edit the brief**, one new bullet after the `{{ADMIT}}` bullet:
  "Before your first action in a browser for a row, take a page snapshot in that browser saved as
  `<row>-start.md`, for example `browser_snapshot` with `filename: "C4-start.md"`. Do it again in the
  second browser if the row uses it. The run page uses it to show which clicks belong to which row."
- [ ] **Step 5: Run** `node --test test/cu-browser.test.mjs` and `bash -n tools/cu-browser`. Expected: PASS, no output.
- [ ] **Step 6: Commit** `Save each browser's own log, and mark each row in it`.

### Task 2: Parse the browser logs and split them by row

**Files:**
- Create: `src/click-log.mjs`
- Create: `test/click-log.test.mjs`
- Create: `test/fixtures/click-log/session.md` (copied from the 2026-12-11 probe: `navigate`,
  `snapshot filename A2-start.md`, `click Query actions`, `click Save as dataset`, `close`)

**Interfaces:**
- Produces:
  - `parseSession(text: string) => { calls: Call[], cut: boolean }`, where
    `Call = { tool: string, args: object, code: string|null, page: string|null }`. Splits on
    `### Tool call: `, reads the fenced JSON after `- Args` and `- Result`. `cut` is true when the last
    block does not parse; the calls before it are kept.
  - `rowClicks(dir: string, ids: string[], expected: Record<string,string[]> = {}, read = readRegular) =>
    { hasLog: boolean, rows: Map<string, RowClicks>, problems: string[] }`, where
    `RowClicks = { calls: Shown[], clicked: boolean, notClicked: string[] }` and
    `Shown = { browser: 'cu-browser'|'cu-browser-2', tool: string, element: string, code: string, page: string }`.
  - `markerRow(call: Call) => string|null`: the row of a `browser_snapshot` whose `args.filename` matches `^([A-Z][0-9]+)-start\.md$`.

- [ ] **Step 1: Write the failing tests** in `test/click-log.test.mjs`:
  - `parseSession reads each call`: the fixture gives 5 calls; the fourth has `code` `await page.getByRole('button', { name: 'Save as dataset' }).click();`.
  - `parseSession keeps calls before a cut block`: fixture text cut mid-JSON in its last block gives the earlier calls and `cut: true`.
  - `markerRow reads the row from the snapshot file name`: `A2-start.md` gives `A2`; `notes.md` and a click give `null`.
  - `rowClicks splits calls by marker`: in `<tmp>/browser/session-1/session.md`, markers A1 then A2; A1's calls are listed under A1 only, A2's under A2. Marker calls are not listed.
  - `a resumed session continues the last marked row`: `session-1` ends inside A2; `session-2` starts with a click and no marker. That click is under A2.
  - `the second browser is read on its own`: a click in `browser-2` after its own A2 marker shows with `browser: 'cu-browser-2'`.
  - `no click recorded`: a row with a marker and only a `browser_navigate` has `clicked: false`; a row with a `browser_click` has `clicked: true`.
  - `expected names`: `expected = { A2: ['Save as dataset', 'Delete'] }` gives A2 `notClicked: ['Delete']`; matching ignores case and end spaces, and matches the Playwright `name:` when `element` differs.
  - `no log`: a run folder with no `browser*/session-*` gives `hasLog: false` and an empty map.
  - `typed text never shows`: a `browser_type` call with `text: 'S3cret!pw'` and a `browser_fill_form` with a field value: `JSON.stringify(result)` contains neither; their `code` is `''`.
  - `a cut log adds one problem`: the cut fixture gives one problem naming the file.
  - `the log is read once while unchanged`: call `rowClicks` twice with an injected `read` that counts; the second call does not read. After appending to the file, it reads again.
- [ ] **Step 2: Run** `node --test test/click-log.test.mjs`. Expected: fails, module not found.
- [ ] **Step 3: Implement `src/click-log.mjs`.** Calls before any marker in a browser's first session belong to
  no row and are dropped. Session folders sort by name (`session-<ms>`). Files are read with `read` (default
  `readRegular` from `run-view.mjs`, 64 MiB cap); one that fails to read adds a problem and is skipped. Cache keyed by
  path with `size` and `mtimeMs`. `element` is `args.element ?? ''`; `page` is the first two lines of the result's
  `page` (URL and title); `element`, `page` and `code` go through `cleanText`. Clicked tools: `browser_click`,
  `browser_select_option`. Hidden-code tools: the list in Global Constraints.
- [ ] **Step 4: Run** `node --test test/click-log.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `Read the browser logs and split them by row`.

### Task 3: Expected buttons in the settings, and the rows in the view

**Files:**
- Modify: `src/checklist.mjs` (`SETTINGS_KEYS` line 70; the checks after `heldRows`, line 93)
- Modify: `src/run-view.mjs` (`buildView`, the row object near line 224)
- Modify: `checklists/openldr-ce/settings.json`, `checklists/openldr-ce/SOURCE.md`
- Test: `test/checklist-folder.test.mjs`, `test/run-view.test.mjs`

**Interfaces:**
- Consumes: `rowClicks` from Task 2.
- Produces on each view row: `clicks: { calls: Shown[], clicked: boolean, notClicked: string[] } | null`, and on the view:
  `clickLog: boolean` (true when `hasLog`). `clicks` is `null` when the run has no log.

- [ ] **Step 1: Write the failing tests.**
  - `test/checklist-folder.test.mjs`, the bad-settings table: `['clicks is not an object', { clicks: [] }, /clicks/]`,
    `['clicks names no row', { clicks: { Q7: ['Save'] } }, /clicks.*Q7/]`, `['clicks needs names', { clicks: { A2: [] } }, /clicks.*A2/]`.
  - `test/checklist-folder.test.mjs`, the bundled folder test: `settings.clicks.K7` deep-equals `['Save as dataset']`.
  - `test/run-view.test.mjs`: a run folder with a browser log gives the row `clicks.calls` and `clicked`, and
    `notClicked` from `settings.clicks`; a run folder with none gives `view.clickLog === false` and `clicks === null` on every row.
- [ ] **Step 2: Run** `node --test test/checklist-folder.test.mjs test/run-view.test.mjs`. Expected: the new cases fail.
- [ ] **Step 3: Implement.** `clicks` is optional: an object whose keys are checklist rows and values non-empty lists of
  non-empty strings. In `buildView`, call `rowClicks(dir, checklist.ids, settings.clicks ?? {})` once, push its
  problems, and set the fields. Add to the bundled `settings.json`: `"clicks": { "K7": ["Save as dataset"], "Y1": ["Save as dataset"] }`.
  Add one line to `SOURCE.md` under `settings.json`: what `clicks` is, that the agent never sees it, and that the operator picks the rows.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `Show each row's clicks in the run view, and name expected buttons in the settings`.

### Task 4: The page

**Files:**
- Modify: `web/ui/run.jsx` (the row detail, next to the Evidence controls near line 706; the score line of the row header)
- Modify: `web/ui/browser-check.mjs` if it pins row content
- Generated: `web/app.js`, `web/app.css` (from `npm run build` in `web/ui`)
- Modify: `README.md` (one paragraph on click proof)

**Interfaces:**
- Consumes: `row.clicks`, `view.clickLog` from Task 3.

- [ ] **Step 1: Add a "Clicks" block** under the row's Evidence. Each call is one line: browser (only when the run used both),
  tool without the `browser_` prefix, the element name, then the Playwright line in `<code>` and the page on a second small line.
  Lines wrap; nothing scrolls sideways at 375px. Empty list: `None`.
- [ ] **Step 2: Add badges** beside the row's score with the existing `Badge`: `no click recorded` when `clicks.clicked`
  is false and the row has a START; one `not clicked: <name>` per entry. When `view.clickLog` is false, one line above the
  rows: `no browser log for this run`, and no badges.
- [ ] **Step 3: Build** in `web/ui`: `npm run build`. Expected: exit 0, `web/app.js` changed.
- [ ] **Step 4: Run** `npm test` from the root. Expected: all pass.
- [ ] **Step 5: Check the page** with `ti serve` on port 7091 over a test run folder holding the Task 2 fixture logs:
  desktop and 375x812. Screenshots to the operator's Artifact page.
- [ ] **Step 6: README**: what click proof shows, the marker, the `clicks` setting, and that typed text is never shown.
- [ ] **Step 7: Commit** `Show each row's clicks on the run page`.

### Task 5: Live check with a real agent

- [ ] **Step 1:** One real Claude run of a few browser rows of `openldr-ce` with `ti run` and a partial scope, on a
  throwaway install. Confirm `browser/session-*/session.md` exists, each row has its marker, and the page shows the clicks.
- [ ] **Step 2:** Write HONEST NON-PROOF for anything not seen (for example Codex, or the second browser, if not exercised).
