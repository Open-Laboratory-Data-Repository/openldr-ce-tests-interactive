# Deferred Minors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the six minors deferred by the small-fixes stage (M2 to M7).

**Architecture:** Each fix is local to one module, with one test that fails first. No new files except this plan.

**Tech Stack:** Node 24, ES modules, node:test; React page in web/ui.

**Spec:** none. The source is the small-fixes final review (ledger lines M2 to M7). Rulings are provisional and reach the operator.

## Global Constraints

- Plain short sentences in every text the operator reads. No em dashes.
- The unit suite never reads real sign-in files and never spawns a real `ti run` with real agent homes.
- Each task: test first, watched failing; Codex reviews the task before the commit. No Co-Authored-By lines.
- Run the suite with `timeout 300 npm test`.

## Review Focus

- A file still being written must stay hidden; only a file whose time is far ahead of the clock is now shown.
- The removal check must never call a folder removable when rm would stop halfway.
- A folder left by a killed setup must never be offered for resume.

---

### Task 1: M2, evidence with a future time is shown

**Files:** Modify `src/run-view.mjs` (evidenceByRow, `quiet`). Test: `test/run-view.test.mjs`.

- [ ] Test `evidence dated in the future is listed`: write evidence with mtime now + 1 hour; loadRunFolder lists it. A file dated now is still hidden.
- [ ] Watch it fail.
- [ ] Change `quiet` to `Math.abs(now - mtimeMs) >= EVIDENCE_QUIET_MS`. A file being written has a time near now, so it stays hidden. Update the comment and the README Evidence limits.
- [ ] Suite green, Codex review, commit.

### Task 2: M3, the removal folder check matches rm

**Files:** Modify `src/removal.mjs` (cannotEmpty). Test: `test/removal.test.mjs`.

- [ ] Test `an empty folder this user cannot write is not a blocker`: a folder with mode 0o555 and no entries, under a writable parent; cannotEmpty returns null.
- [ ] Test `a folder with entries this user cannot write is a blocker`: mode 0o555 with one file; returns that folder.
- [ ] Test `a sticky folder with an entry owned by another user is a blocker`: injected lstat and uid, since a test cannot make a file owned by another user. Returns the sticky folder.
- [ ] Watch them fail.
- [ ] cannotEmpty(path, { uid = process.getuid(), lstat = lstatSync } = {}): a folder needs read and search to be listed; write only when it has entries. In a sticky folder that this user does not own, every entry must be owned by this user. The same rule applies to the holder of path for path itself. uid 0 passes all.
- [ ] Suite green, Codex review, commit.

### Task 3: M4, a removal that does not run writes a log line

**Files:** Modify `src/removal.mjs` (removeInstall), `src/start.mjs` (remove). Test: `test/removal.test.mjs`, `test/start.test.mjs`.

- [ ] Tests: the 409 logs `ti: removal not run: what it would remove changed since it was shown`; the 423 logs `ti: removal not run: <first blocker>`; a throw from removal.remove logs `ti: removal failed: <first line>` and is thrown again.
- [ ] Watch them fail.
- [ ] Add the lines. The starter takes a `log` dep (default console.log).
- [ ] Suite green, Codex review, commit.

### Task 4: M5, the feed order comment says what is true

**Files:** Modify `src/run-view.mjs` comments at buildView's sort and its header line 154; README if it claims written order across logs.

- [ ] No test: comment and docs only (ruling). New text: events in the same second keep written order within one log; across the kit's logs they follow the order the logs are read, since the logs carry no finer time.
- [ ] Codex review, commit.

### Task 5: M6, the page says a start can take minutes

**Files:** Modify `web/ui/start.jsx`, `src/start.mjs` (busyText). Test: `test/start.test.mjs`, `web/ui/browser-check.mjs`.

- [ ] Test: while a start is under way, a second start gets `A run is starting. Copying its checkout can take up to 5 minutes.`
- [ ] Browser check: while the start request waits, the screen shows `Starting. Copying the checkout can take up to 5 minutes.` under Start run.
- [ ] Watch them fail.
- [ ] Add both texts. The 5 minutes comes from cloneMs, written in minutes.
- [ ] Suite and browser check green, pictures checked, Codex review, commit.

### Task 6: M7, a killed setup leaves a failed run, not a bare folder

**Files:** Modify `src/run-folder.mjs` (createRunFolder), `src/commands.mjs` (pass owner), `src/run-view.mjs` (folderState). Test: `test/run-folder.test.mjs`, `test/run-view.test.mjs`.

- [ ] Test: createRunFolder with a clone that checks run.json while it runs sees state `preparing` and the owner given.
- [ ] Test: a folder with state `preparing` and a dead owner shows as `failed` with `The run failed: its setup stopped before it finished.` A live owner shows `preparing`.
- [ ] Test: ti resume refuses it (resumable is false).
- [ ] Watch them fail.
- [ ] createRunFolder takes `owner`; right after the folder is made it writes run.json with state `preparing`, resumable false, and that owner. The final write is unchanged. cmdRun takes the owner before createRunFolder and passes it.
- [ ] Suite green, Codex review, commit.

### Final

- [ ] Codex reviews the whole branch. Fix Critical and Important with tests; ledger the rest.
- [ ] Ask the operator about merging.
