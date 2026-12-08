# Where this checklist comes from

`checklist.md` is a copy of `docs/testing/computer-use-checklist.md` in the openldr_ce repo, at
commit `cc5160760`, taken on 2026-12-08 with `git show`. This repo never writes back to openldr_ce.
To take a newer copy, run the same `git show` at the new commit and update the commit here.

`settings.json` is this repo's own:

- `evidence` is `open` because the operator chose it on 2026-12-08: the installs are throwaway
  builds with test passwords.
- `heldRows` lists rows whose screenshots may show a password, key, secret, PIN or setup code: the
  tester brief's secret rows (C1, C7, R6, R1, R11, C9), and every row that signs in, sets or resets
  a password, enters enrollment or sync values, sets a webhook secret, signs with a key, or reads
  the Environment page. It matters only when a run uses `held`; `strict` holds every screenshot.
- `timeLimits` follows the checklist: 15 minutes a row, 90 for E9 and E10.
- `baseline` compares runs with the Dec 4 Claude column.
