# Click proof for checklist rows

Status: for the operator to approve, 2026-12-11. Nothing is built.

## What the operator wants

A row says "Save as dataset". The operator wants two answers from the run, without trusting the
agent's own note:

1. **Where do I click?** The path to the control, for example: Query page, the dots menu on the
   query's row, then Save as dataset.
2. **Does that button exist?** Proof that the control was on the page, and what happened when it
   was clicked.

## What the browser tool can already prove

Tried on 2026-12-11 with `@playwright/mcp@0.0.80`, the version `tools/cu-browser` pins, on a local
test page with a dots menu and a Save as dataset button.

With `--save-session`, the tool writes `session-<n>/session.md` in its output folder. The tool
writes it, not the agent. For every successful call it keeps:

- the arguments, such as `{"element": "Save as dataset", "target": "e5"}`,
- the Playwright line it ran: `await page.getByRole('button', { name: 'Save as dataset' }).click();`,
- the page after the call, as an accessibility snapshot, for example
  `status [ref=e6]: Saved as dataset q_by_priority`.

Read in order, the clicks are the path the operator asked for. The snapshot before a click shows
the button existed, with its role and name. The snapshot after shows what it did.

## Limits found

- **A failed call is not logged.** A click on a missing button returned
  `Ref e999 not found in the current page snapshot`, and `session.md` held no line for it. The
  error is only in the agent's transcript, which the runner keeps with `--keep-raw`.
- **No times.** `session.md` has no time stamps, so it cannot be split by row on its own. Each
  section is a new agent session, so a section gets its own log; within a section, the rows are
  not separated.
- **`target` also takes a selector.** A click need not come from a snapshot ref. A missing control
  still fails, so this does not weaken the proof that a clicked control existed.
- **It proves the click, not that the click was right.** The row still has to say what the page
  should show afterwards.

## Proposed

1. Add `--save-session` to `tools/cu-browser`. One flag.
2. Nothing is copied. The run settings already point each browser's output into the run folder
   (`CU_BROWSER_OUT` is `{{RUN}}/browser` and `{{RUN}}/browser-2`), so the logs land there. The page
   reads them from there.
3. For each row, the page shows the clicks made for that row. To separate the rows, the agent's
   first browser action in every row is a page snapshot saved as `<row>-start.md`, for example
   `browser_snapshot` with `filename: "A2-start.md"`. The browser's own log keeps that file name,
   so the row's clicks are the calls between its marker and the next row's marker. It costs one
   extra tool call per row. The operator chose a snapshot at row start on 2026-12-11; the file
   name as the marker is my call, because `session.md` has no times and a plain snapshot does not
   say which row it belongs to.
4. A row with no browser click between its markers is marked "no click recorded". The operator
   sees that next to the agent's score. This is my call: rows do not name their buttons in a fixed
   way (Y2 says only "Put that dataset on a dashboard."), so the page cannot tell which button a
   row expects. It states what the log holds and leaves the judgment to the operator. A row done
   only with the command line will show "no click recorded" too, which is true.
5. Both browsers (`cu-browser` and `cu-browser-2`) keep their own log. The page shows both, each
   click labelled with its browser.

6. A row can name the buttons it expects, in this repo's `settings.json`:
   `"clicks": { "K7": ["Save as dataset"], "Y10": ["New Schedule"] }`. For each name, the page
   checks the row's clicks. A click matches when its element name or its Playwright locator name
   equals the expected name, ignoring case and spaces at the ends. A name with no match shows as
   "not clicked: Save as dataset" next to the score. The operator chose markers over matching
   quoted names on 2026-12-11: only 22 of 197 rows quote a short name, and almost all are guide
   titles or page names, while real buttons are written without quotes.
   The markers live in `settings.json`, not in the row text: that is my call. The checklist is
   an exact copy of openldr_ce's, which this repo never writes back to, and the agent reads the
   row text, so a marker there would give away the answer on goal rows such as Y2. The agent
   never sees `settings.json`. The build adds markers to a few rows as examples; the operator
   picks the rest.

## Not proposed

- Video or screenshots of every click. The snapshot text is smaller and searchable.
- Checking the agent's verdict automatically. The operator still decides.
