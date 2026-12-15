# Where this checklist comes from

`checklist.md` is a copy of `docs/testing/computer-use-checklist.md` in the openldr_ce repo, at
commit `7595eeb42` (main after tag `v0.1.29`: rows A6 and A7 moved before A5), taken on 2026-12-12 with `git show` (first taken at `cc5160760` on 2026-12-08). This repo never writes back to openldr_ce.
To take a newer copy, run the same `git show` at the new commit and update the commit here.

`settings.json` is this repo's own:

- `evidence` is `open` because the operator chose it on 2026-12-08: the installs are throwaway
  builds with test passwords.
- `heldRows` lists rows whose screenshots may show a password, key, secret, PIN or setup code: the
  tester brief's secret rows (C1, C7, R6, R1, R11, C9), and every row that signs in, sets or resets
  a password, enters enrollment or sync values, sets a webhook secret, signs with a key, or reads
  the Environment page. It matters only when a run uses `held`; `strict` holds every screenshot.
- `clicks` names the buttons a row is expected to click, for click proof: the run page marks
  "not clicked: <name>" when the browser's own log shows no click on it. They are left out of the
  agent's copy of the settings. K7 and Y1 are examples; the operator picks the rest.
- `timeLimits` follows the checklist: 15 minutes a row, 90 for E9 and E10.
- `baseline` compares runs with the Dec 4 Claude column.

## Files for running it (stage 2)

`brief.md` is one tester brief, written on 2026-12-08 from two kit pages at the same commit
`cc5160760`: `docs/testing/cli-run/CLI-RUN-BRIEF.md` and `docs/testing/TESTER-BRIEF.md`. What
changed from them:

- One order of authority: the section prompt, then this brief, then the checklist. Where the two kit
  pages disagreed (which file you score in, whose column, who starts what), the CLI-RUN rule is kept.
- Every path is a whole reference to this run: `{{RUN}}/results.md`, `{{LOG}}`, `{{RUN}}/evidence/`
  and `{{RUN}}/checklist.md`, in place of `~/cli-run/...` and `~/cu-runs/...`. The checkout is
  `{{CHECKOUT}}` and the model `{{MODEL}}`.
- Each row starts with `{{ADMIT}} <row>`, which writes the START line. Claude and Codex can use
  `{{FINISH}} <row> <score> <via> <note>` to save the row and append END. The manual scoring and
  recovery rules still apply, including WAIT and RUN-END.
- The browser guidance reuses a current action snapshot, groups independent form fields and
  preserves the row-start snapshot and any required visual evidence.
- Dropped: the first-message texts, the per-tester checklist column, and `cu-watch`, which are about
  the kit's own way of starting a run.

`section-prompt.md` is the kit's `docs/testing/cli-run/section-prompt.md` with `{{MODEL}}` for the
fixed model name and `{{RUN}}/brief.md` for the brief's path in the checkout.

`settings.json` `run`:

- `checkout.commit` is `25389b5dc`, the `v0.1.29` release, so the fixture check against `v0.1.29` holds.

- `notes` are the kit's `section.mjs` texts, word for word, with `{{FIRST}}` for the first row to do.
- `agents.local.requiresPicture` lists the rows whose appearance criteria require image evidence.
  A local run without a picture tool marks those rows blocked for review.
- `environment.lock` is every host resource the rows share with another run: the ports of "Before
  each run" plus 3443, `~/cu-test`, `~/cu-runs`, the virtual screen's display `:99`,
  `~/.config/autostart` (V7), the CLI sign-in folder `~/.config/openldr`, and the desktop app's and
  launcher's folders from the web guide `desktop-app.md` "Where the data is".
- `environment.absent` is what a clean start must not find: `~/cu-test`, those app and launcher
  folders, the app's autostart file, the X99 display's socket and lock (another X server on :99 is
  live, not leftover), and containers whose compose folder is under `~/cu-test`.

Codex runs with the ChatGPT app's bundled CLI, `/usr/lib/chatgpt/resources/codex` (0.174.0-alpha.17 on
2026-12-08): the `codex` on PATH (0.159.2) is refused `gpt-6.2-sol` for this ChatGPT sign-in. The
operator chose this on 2026-12-08. The configuration check's fingerprint covers the CLI's real path and
version, so an app update makes the check run again.
