# Stage 3: operator verdicts and remarks

Date: 2026-12-08. Status: approved by the operator on 2026-12-08.

Parent spec: `docs/superpowers/specs/2026-12-08-tests-interactive-design.md`, section "Stage 3". This
document settles what that section left open. Where the two differ, this one wins for stage 3.

## Intent

The operator watches AI testers run the OpenLDR CE checklist and often disagrees with a verdict. Today
the page shows a "Reviewed score" that only copies the agent score ("Your review verdicts come
later"). Stage 3 lets the operator give their own verdict on any row, with a required remark and
optional pictures, so the Reviewed score is the whole run as the operator judges it. Every remark
also goes into a "for later" list that stage 7 turns into draft checklist rows.

The operator often works from a phone over Tailscale, so every part of this must work on a phone.

## Goals

1. From a row's detail, set a verdict: PASS, FAIL or BUG, with a required remark and up to 3
   pictures.
2. Change or withdraw that verdict later. The newest entry counts; every entry is kept.
3. A real Reviewed score, on every run the page serves, including the read-only kit run.
4. Show which rows are BLOCKED only because of the operator's verdicts.
5. A "for later" list of every remark on the run's Results tab.

## Non-goals

- Changing `results.md`, the agent's verdict, the agent score or the unattended score.
- Steering a running run. An operator verdict never pauses, skips or stops anything.
- Marking a row as helped. Only help during the row does that (parent spec).
- More than one operator, or roles.
- Editing or deleting a picture once saved. A new entry replaces the verdict; old pictures stay with
  the old entry.
- Stage 7's draft rows. Stage 3 only lists the remarks.

## Anti-goals

- Any write into `~/cli-run` (the kit run) or into any folder the agent can read. Reviews are never
  placed in the run folder, the agent's folders or its brief.
- A picture shown inline in the feed or anywhere without a tap.
- A Reviewed score that silently differs from the agent score without the page saying why.

## Constraints

- Node 24, ES modules, `node:test`, no new runtime dependencies. UI in `web/ui` (React and shadcn),
  built into `web/app.js` and `web/app.css`, which are committed.
- Writes go through the existing write checks: the Origin check and the identity (`'local'` on
  loopback, the Tailscale identity on the tailnet address). See `src/server.mjs` and `src/access.mjs`.
- Run state files are append-only JSON lines, mode 600, in folders of mode 700. Torn or bad lines
  are skipped on read, as `src/releases.mjs` does.
- The unit suite never reads the operator's real sign-in files (standing rule).

## Decisions (operator, 2026-12-08)

1. **Evidence is uploaded pictures.** PNG, JPEG or WebP. The operator chose this over pointing at the
   row's existing evidence or a remark only.
2. **The verdict counts on any row, and the needs chain applies.** A verdict counts on rows the agent
   scored and on rows it never scored (skipped, BLOCKED, not reached). If the operator's verdict
   turns a row into FAIL, the rows that need it, directly or through other rows, are BLOCKED in the
   Reviewed score, unless the operator gave those rows a verdict too.
3. **The calls below were shown to the operator and approved** ("Looks right, write it"): change or
   withdraw, newest counts, history kept; pictures up to 10 MB, 3 per verdict, opened only on a
   tap; a "blocked by your verdict" badge; the "for later" list on the Results tab; a "reviewed"
   mark on the grid.

## Approaches

1. **Two steps: pictures first, then the verdict as JSON (chosen).** The page uploads each picture
   as a raw body and gets a name back. Then it posts the verdict as small JSON naming the pictures.
   This reuses `readBody`, the JSON write checks and the error shapes the server already has, and
   needs no form parser.
2. **One multipart form.** One request carries the verdict and the pictures. It needs a multipart
   parser, either a new dependency or hand-written, and a second set of size and type checks.
   Dropped: more code and risk for no gain on the operator's side.
3. **Pictures as base64 inside the verdict JSON.** One request, no parser, but a 10 MB picture becomes
   about 13.4 MB of JSON held in memory, three of them about 40 MB. Dropped for memory and for the
   body limits the server keeps small on purpose.

Only approach 1 was a real choice; it was presented as the one sensible way and the operator approved.

## Design

### Where reviews live

- **A runner run:** `review.jsonl` and pictures in `review/`, both in the run's operator folder,
  `operator/<id>/`, beside the full checklist. My call, after the builder check: the parent spec's
  table puts `review.jsonl` in the run folder, but that folder is the agent's own working folder (its
  path is `RUN` in the brief), so the agent could read and change the verdicts. The operator folder is
  mode 700 and the runner keeps it apart from the runs folder. Files mode 600.
- **The kit run:** the kit folder is read only, so its reviews live in the state folder, under
  `state/reviews/<kit identity>/review.jsonl` and `.../review/`. The kit identity is
  `kitRunIdentity(kitDir)` (a `kit:` plus hash of model and start time). A new kit run gets a new
  identity, so old reviews never land on the wrong run. When the identity is null (no results.md
  header yet), the page refuses reviews for the kit run with a plain message.

The agent never sees either place. The runner does not read `review.jsonl`.

### The review entry

One JSON line per save or withdrawal:

```json
{"id":"r-<random>","row":"C2","verdict":"FAIL","remark":"...","pictures":["C2-r-ab12-1.png"],
 "who":"local","t":"2026-12-08T19:02:11.000Z"}
```

- `verdict` is `PASS`, `FAIL`, `BUG`, or `null` for a withdrawal. A withdrawal still needs a remark.
- `remark`: required, trimmed, at most 2000 characters (the same limit as notes, `NOTE_MAX`).
- `pictures`: 0 to 3 names, each one already uploaded for this run and this row.
- `who` and `t` are set by the server, never taken from the request.
- The row's current review is its newest entry. If that entry is a withdrawal, the row has no review.
- A row ID not in the run's checklist is refused.

### Pictures

- `POST /api/runs/<id>/review/pictures?row=<row>` with the raw bytes and a `Content-Type` of
  `image/png`, `image/jpeg` or `image/webp`. The server checks the first bytes match that type (the
  file signature), not only the header. Over 10 MB gives 413. Any other type gives 415.
- The server picks the name: `<row>-<random>.<ext>`. It returns `{name}`. Pictures that no entry ever
  names stay on disk and are not served; my call: no cleanup in stage 3.
- `GET /api/runs/<id>/review/pictures/<name>` serves a picture only when a review entry names it.
  The page shows a picture only after a tap, in the row detail. The evidence modes (`open`, `held`,
  `strict`) do not apply: these are the operator's own pictures, not the agent's.
- Pictures and `review.jsonl` are never put in `events.jsonl` or the feed.

### Saving

`POST /api/runs/<id>/review` with `{row, verdict, remark, pictures}`. 201 with the stored entry on
success; 400 for bad JSON, an unknown row, a bad verdict, a missing or long remark, more than 3
pictures or a picture name that was not uploaded for this run and row. The same Origin and identity
rules as the control route. Every page open on the run gets the change over the existing
server-sent event stream.

### Reviewed score

`computeScores` gains a `reviews` input: a map of row to the operator verdict kind (`pass`, `fail`,
`bug`). The Reviewed score walks the rows in checklist order, keeping a set of "chained" rows:

1. **A row with an operator verdict** takes that verdict, whatever the agent wrote, including skipped
   and not-reached rows.
2. **The chain starts** at a row whose operator verdict is FAIL and whose agent kind is not FAIL: the
   operator turned it into FAIL. An operator FAIL on a row the agent already failed starts nothing,
   because the agent score did not chain from that FAIL either.
3. **A row with no operator verdict that needs a chained row**, directly or through other rows, is
   chained too. The chain passes through every such row, whatever its agent kind. What it scores:
   - agent kind PASS, BUG or GIVEN: BLOCKED. These are the "blocked by your verdict" rows, returned as
     `blockedReviewed`, and the only rows that get the badge;
   - agent kind FAIL: stays FAIL. This is the same ruling as the unattended score (operator,
     2026-12-08): blocking never raises the score;
   - agent kind BLOCKED: stays BLOCKED, no badge;
   - skipped, not reached or unscored: stays outside the count, no badge.
4. **Any other row** keeps the agent's verdict. A skipped row with no operator verdict stays outside
   the count, as today.

A row with its own operator verdict is never changed by the chain, and it is chained only when it
starts a chain under rule 2. So an operator PASS or BUG on a row stops the chain at that row: its
dependents are chained only if they need some other chained row.

Points are the agent score's: PASS +1, FAIL -1, BUG and BLOCKED 0. The reviewed `scored` count is the
number of rows with a reviewed kind. With no reviews, Reviewed equals the agent score exactly, with
the same `scored` count (regression test). Only an operator FAIL starts a chain: an operator PASS on
a row the agent failed unblocks nothing, and stage 3 does not rerun anything.

The unattended score and the baseline comparison are unchanged.

### The page

- **Row detail:** under the agent verdict, a "Your verdict" block. With no review: the form (verdict
  select, remark box, "Add picture" up to 3, Save). With a review: the verdict, the remark, who and
  when, picture buttons that open on tap, and "Change" and "Withdraw". Withdraw asks for a remark.
  Earlier entries show as a short history under it.
- **Grid:** a reviewed row carries a small mark, and its spoken label adds "reviewed, now FAIL" (or the
  operator verdict). A row in `blockedReviewed` carries a "blocked by your verdict" badge in the row
  detail and the same words in its spoken label.
- **Results tab:** the Reviewed score line shows the number, then "N rows reviewed" and, when any,
  "M blocked by your verdicts". The text "Your review verdicts come later" goes. Below the scores, a
  "For later" list: each remark, newest first, with row ID, the verdict (or "withdrawn") and a link
  that opens the row.
- **Compare:** already shows the Reviewed score; it now differs when reviews exist. No other change.
- **Phone:** the form and the list work at 390px wide, as the browser check already measures.

### Who set it

`who` is the identity the server already uses for writes: `'local'` on loopback, the Tailscale
identity on the tailnet. Shown in the row detail and the "For later" list.

## Left to the builder

- How the upload and save are split across files (for example a `src/reviews.mjs` like
  `src/releases.mjs`), the random ID scheme, and the exact React layout, within the copy rules: short
  plain sentences, no em dashes.
- Whether the stream sends the whole run view on a review change or a smaller event, as long as an
  open page updates without a reload.
- Test fixtures. Picture tests use small generated byte strings with real signatures, never files
  from the operator's machine.
- README: a short "Your verdicts" section.

## Done when

- A verdict saved from a phone on a runner run and on the kit run shows on another open page without a
  reload, with its picture opening only on a tap.
- The Reviewed score follows the rules above, with tests for: no reviews, an override on a scored row,
  a verdict on a skipped row, the chain from an operator FAIL on an agent PASS, no chain from an
  operator FAIL on an agent FAIL, an agent-FAIL dependent that stays FAIL, a skipped dependent that
  stays outside the count, a reviewed dependent that the chain does not override, and a withdrawal.
- Bad uploads (wrong type, fake signature, over 10 MB, unknown row) and bad saves are refused with the
  codes above.
- `results.md`, the run folder and the kit folder are byte-for-byte unchanged after reviews (test).
- The browser check passes at 390px and 1440px.
