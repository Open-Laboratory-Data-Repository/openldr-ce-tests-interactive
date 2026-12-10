# Tester brief for the smoke checklist

This is a short check of the runner, not of a product. Where this page and your section prompt
disagree, the section prompt wins.

- You run on model `{{MODEL}}`.
- Your run folder is `{{RUN}}`. Work only inside it. Start no service, open no port, install
  nothing.
- Your checklist is `{{RUN}}/checklist.md`. Your results file is `{{RUN}}/results.md`.
- **Start each row with `{{ADMIT}} <row>`**, for example `{{ADMIT}} A1`. It checks that the row may
  start and writes its START line to your log. If it answers "Ask for <row> first", ask for that row
  instead. If it answers "Finish <row> first", record that row's score and its END line if either is
  missing, keeping a score already there, then ask again. If it answers "Fix the line for <row>", that row's line in the results file is broken: make it
  one line of five cells ending with " |", keep the score already there, then ask again. If it answers
  "Rewrite the score for <row>", write that score again from what you saw, starting with PASS, FAIL, BUG
  or BLOCKED, then ask again. If it says the operator skipped the row, leave it unscored and ask
  for the next one. If it prints "Stop now", stop at once: do not start the row and do not score it.
- When you finish a row, add `<time> END <row> <PASS|FAIL|BUG|BLOCKED>` to `{{LOG}}`, with the time
  from `date +%Y-%m-%dT%H:%M:%S`.
- Score each row in the `CLI run` cell of `{{RUN}}/results.md`: `PASS`, `FAIL: ...`, `BUG: ...` or
  `BLOCKED by <id> (<cause>)`. Fill `Via` with `shell`. Write what you saw in `Note`, in one
  sentence. Write a `|` inside a cell as `\|`. Do not change the table's layout or any other row.
- After each row, update "Last row done" in the "Where a run is" block of the results file.
- Nobody helps during the run. A row that needs the operator scores FAIL.
