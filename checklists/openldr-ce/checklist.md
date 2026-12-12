# OpenLDR CE: computer-use feature checklist

Draft for agreement, 2026-12-03. Revised after Codex review #843 (8 findings, all taken). Nothing is
run until the operator approves it. Calls marked "Claude's call" are open to the operator.

Testers: read `docs/testing/TESTER-BRIEF.md` first. It says how to act, how to use the virtual
screen, and how to keep your place.

## How a run works

- One tester runs the whole list from the top: first Claude, then Codex. The operator then compares
  the two columns.
- Models (operator's rule, agreed 2026-12-03): Claude runs on Claude Sonnet 5.5 (`claude-sonnet-5-5`)
  only. Codex runs on GPT-6.2 Sol (`gpt-6.2-sol`) only, OpenAI's tier match for Sonnet as Codex
  proposed and the operator approved. Write the exact model ID in "Where a run is". A run on any
  other model does not count.
- How a tester acts (operator's decision 2026-12-03):
  - Studio and every web page: through a browser, by clicking and typing, like a person.
  - Terminal steps: through the tester's own shell, running only the exact commands a guide gives
    (the installer, the `openldr` CLI, the webhook call in "Load data", the backup commands in
    "Upgrading"), with only the values the guide says to fill in changed.
  - Not allowed: writing your own scripts or code, reading OpenLDR's source to find an answer, or
    using the database in a way no guide describes.
  - Data goes in only from the files in `docs/testing/fixtures/README.md`, and only the ways a
    guide gives: Studio's import pages, the webhook command in the guides, the scripts shipped in
    `examples/` (run as their README says; they are part of the release, not the tester's own), and
    the `openldr` import and load commands. So both runs load the same data the same way.
  - The desktop app's own window and tray: through the shared virtual screen only
    (`docs/testing/vscreen/vscreen`: `shot` to look, `click`, `rclick`, `type`, `key` to act, `run`
    to start a program). Both testers use the same commands, so they have the same eyes and hands,
    and nothing reaches the operator's own desktop.
- Scratch environment on this computer (the operator's Linux box). Everything runs here: both
  OpenLDR server installs (site and central), the desktop app, the standalone launcher, SQL Server.
  It can be wiped and reinstalled between runs. Make whatever users, data and settings a step needs.
- A restart can end your sign-in, in the browser, the CLI or MCP. Signing in again with the run's own
  test users is part of the run, not help. Do not score a row FAIL only because a session ended.
- No help from the operator during a run, from install to the last row. If the tester needs the
  operator for anything (a password, a click, a fix), that row is FAIL for the tester. Host
  preparation agreed before the run, the same for both testers, is not help.
- Leave everything else on this computer alone: the operator's dev stack (ports 3000, 5173, 5174,
  4173, its Postgres and Keycloak containers) and the other Docker containers. Ports 80 and 443 are
  taken by another container, so every install here uses its own ports (below). Stop and remove only
  what a run itself started.
- Each run starts from a clean machine and writes its scores in its own column.
- Both runs use the same inputs, so the scores compare: OpenLDR 0.1.29 (installer `--version 0.1.29`,
  desktop app and launcher 0.1.29), the installer flags below, the same plugin and content-pack
  versions, and the input files listed in `docs/testing/fixtures/README.md`. Record them in "Where a
  run is".
- Install flags (Claude's call): the site is `install.sh --version 0.1.29 --auth local --seedless --dir ~/cu-test/site
  --http-port 8081 --https-port 8444`, so A7 tests loading sample data. Section R adds central:
  `install.sh --version 0.1.29 --auth keycloak --dir ~/cu-test/central --http-port 8082 --https-port 8445`, because
  enrolling a site needs Keycloak. Change a port only if it is taken, and record the change.
- Each row gets at most 15 minutes, except the LOINC and SNOMED CT imports (E9, E10), which get
  90 minutes each. Past that, score it FAIL ("ran out of time") unless OpenLDR is at fault.

## Scores

Write one of these in your column for every row:

| Write | Score | When |
|-------|-------|------|
| `PASS` | +1 | The step worked and the result matches "Pass when". |
| `FAIL: <what went wrong>` | -1 | The tester could not do the step, but OpenLDR was not at fault: a wrong click, misread screen, gave up, ran out of time. |
| `BUG: <what OpenLDR did wrong>` | 0 | A real OpenLDR error or blocker. Say what you saw, the page, and the exact message. |
| `BLOCKED by <id> (<cause>)` | none | A row this one needs scored FAIL or BUG, or was itself BLOCKED, so it was not tried. Name the first row that broke the chain. |

Stop rule: rows marked **root** are needed by everything after them (A1 to A5 are the common roots).
A failure in any other row, A7 included, blocks only the rows whose Needs list it. If a root row scores
FAIL or BUG, stop the run there, write the reason, and mark nothing else. Otherwise mark every row
that needs it, directly or through another row, BLOCKED and carry on.

Look before you click. Take a screenshot before you use a button or a `⋯` menu, and use it only if a
person could see it there. An action that shows only while the mouse is over it, or that you can reach
only through the page's structure, is `BUG: hidden control` (say where). People found Save as dataset
missing on 2026-12-11 for this reason, while K3, K6 and K7 had passed.

A step is PASS only when every part of "Pass when" holds. Partly working is BUG (or FAIL), with the
reason.

## Before each run (preflight, not scored)

Check these and write the result in "Where a run is". If one is missing, do not start: it is a
setup gap, not a score.

- OpenLDR 0.1.29 is published (GitHub release `v0.1.29`, images `:0.1.29`) and signed with the
  release key trusted in `packages/core/src/release-keys.ts`. Its desktop app is expected to start
  (the 0.1.17 and 0.1.18 apps do not); V2 checks it.
- The fixtures in this checkout match the release: `git diff --stat v0.1.29 HEAD -- examples
  apps/web/public/docs-samples` prints nothing. Write the result in "Where a run is".
- OpenLDR 0.1.30 is published and signed with the same key: the update rows (V6, X2) update 0.1.29
  to it. The refusal row (X3) needs no newer release. Every fresh install names `--version 0.1.29`, so
  nothing starts on 0.1.30 by default; record the installed version before V6 and X2.
- Ports free on this computer: 8081, 8444 (site), 8082, 8445 (central), 8083, 8446 (SQL Server
  evaluation install), 3100 (standalone launcher). The operator's dev API already uses 3000.
- `~/cu-runs/<tester>.log` is empty or moved aside, so `cu-watch` reads only this run.
- `~/cu-test/` does not exist yet (a fresh start), and no desktop app or launcher data folder from
  an earlier run is left (see V8 and U6).

## Where a run is

Each run keeps this block up to date, so a power cut or a new session can pick it up:

| | Claude | Codex |
|---|---|---|
| Model (exact ID) | claude-sonnet-5-5 | gpt-6.2-sol |
| Started (date, time) | 2026-12-04 14:39 EAT | 2026-12-04 18:27 EAT |
| Install kind and settings | server, --version 0.1.19 --auth local --seedless --dir ~/cu-test/site, ports 8081/8444. Preflight OK: v0.1.19 and v0.1.20 published, SHA256SUMS and IMAGES signatures verified against the trusted key, fixtures diff empty, all test ports free, no ~/cu-test, no desktop or launcher data folder (an Electron profile ~/.config/openldr-desktop from 2026-12-04 02:21 and the operator's openldr-desktop-spike from November are present; neither is a folder the guides name); previous claude.log and evidence moved aside | Installed the site with `--version 0.1.19 --auth local --seedless --dir ~/cu-test/site --http-port 8081 --https-port 8444`. Both releases were published. OpenSSL verified both SHA256SUMS and IMAGES signatures for each release against the trusted key. All six image tags per release matched the signed digests. All seven test ports were free. `rmdir` removed the empty `~/cu-test` directory before preflight. No Codex log or documented desktop or launcher data folder was present. An older `~/.config/openldr-desktop` profile exists outside the documented data paths. Central used Keycloak on 8082/8445. The evaluation peer used 8083/8446. Desktop used its automatic local port 46875 and shared on 3443. Standalone used 3100. |
| Last row done | U7 | U7 |
| Stopped at (if stopped) | Not stopped. Ran from A1 through U7, finished 2026-12-04 17:50 EAT | Finished A1 through U7 on 2026-12-04 at 20:55 EAT. The tool session disconnected during X2 and resumed after the site rolled back. This interrupted progress logging until the tool returned. |
| OpenLDR build (version, image tag) | 0.1.19 (update target 0.1.20) | Docker site and central started on 0.1.19. Desktop updated from 0.1.19 to 0.1.20. The Docker update to 0.1.20 rolled back to 0.1.19. Standalone source tag v0.1.19. |
| Plugin, pack and fixture versions | lab-bench 0.6.2 from the local bundle and 0.7.0 from Default registry; ui-reference 0.1.0; my own lab-hello 0.1.0 and my-pack 0.1.0 (Y3, Y5). No profile pack available. Fixtures at 68efeed28. | Lab Bench 0.6.2 from the local bundle, 0.7.0 from Default registry, rollback to 0.6.2, and 0.7.0 for Y6 through Y8. ui-reference 0.1.0, lab-hello 0.1.0 and my-pack 0.1.0. No profile pack was available. Fixtures at `68efeed28`. `git diff --stat v0.1.19 HEAD -- examples apps/web/public/docs-samples` printed nothing. |
| Rows attempted | 197 rows scored. 196 tried and 1 blocked. | 197 scored. 196 tried and 1 blocked. |
| Total score | 173 | 173 |
| PASS / FAIL / BUG / BLOCKED counts | 178 / 5 / 13 / 1 | 178 / 5 / 13 / 1 |

On 2026-12-07, F10 was rescored for both testers under the revised specimen criterion.
Codex and Claude each reran E1, E2, F14, X2, Y11 and U1 that day. Those six rows show the
rerun results. Both testers installed from release 0.1.19.

On 2026-12-10, D9, G7, N3 and O8 were reworded after the CLI run of that day. D9 names Settings > General >
About, since there is no Environment page. G7 expects no Patients page for a limited user, as the
Users guide says. N3 diagnoses the SQL Server from the evaluation install's own Studio, since the
guide says another install cannot reach it. O8 uses `dhis2-sink` and a plugin destination
connection, since a database connection lists import plugins only and lab-bench is not one. The
Dec 4 scores above were given under the old wording. N2 no longer keeps its connection for O8, and
O9 names lab-bench, since O8 now installs a second plugin. O10 installs the collection-site profile
pack from a local bundle, since no profile pack was available before.

On 2026-12-11 the release under test moved from 0.1.19 to 0.1.23, and the update target from
0.1.20 to 0.1.24, so the next run tests the I7, U4 and T2 fixes. The Dec 4 scores and the
run record above were given on 0.1.19.

On 2026-12-11 the release under test moved again, from 0.1.23 to 0.1.25, and the update target
from 0.1.24 to 0.1.26, so the next run tests the dataset widget (Y2), backups and restore, and the
sync lock fixes.

On 2026-12-11 C4 was reworded. Studio keeps one role per person, so the old step could not
be done there. The row now checks that saving in Studio keeps a second role added with the CLI.
The scores above were given under the old wording.

On 2026-12-11 Y9 was reworded too. A run cannot wait a week for a backup to age, and OpenLDR
reads a backup's age from its folder name, so the row now plants two old-named folders first. The
scores above were given under the old wording.

On 2026-12-11 the release under test moved to 0.1.27, and the update target to 0.1.28, so the
next run tests the C4 role fix and the new Y9 setup.

On 2026-12-12 the release under test moved to 0.1.29, and the update target to 0.1.30. The 0.1.27
runs found three more: Studio could show a role added with the CLI and replace it (C4), the bell
named a sign-in failure by its code (B3), and "Write a plugin" could not be followed with the Docker
launcher (Y3). 0.1.29 carries all three fixes.

Later on 2026-12-12 rows A6 and A7 moved before A5. With A5 first, Codex skipped First run to sign
out, did not find the second place to load sample data, and scored A7 FAIL, which blocked E1, E2, E3
and E7. A7 now names both places. The scores above were given in the old order.

Run order is the order of this file. "Needs" lists the rows a row depends on; A rows are needed by
everything.

---

## A. Install and first start (root)

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| A1 | Prepare the host as the web guide "Install" says (Linux, Docker). **root** | Docker runs; the host meets "Requirements". | | PASS | PASS |
| A2 | Install the server edition: `install.sh --version 0.1.29 --auth local --seedless` with the folder and ports below. **root** | The installer finishes with no error and prints the address. | A1 | PASS | PASS |
| A3 | Open Studio at the printed address in a browser. **root** | The Studio sign-in or setup page shows. The certificate warning, if any, is handled as the guide says. | A2 | PASS | PASS |
| A4 | Get a setup code (`openldr auth setup-code`) and create the first administrator. **root** | The admin is created and lands in Studio. | A3 | PASS | PASS |
| A6 | First run: name the laboratory. | The name shows where the guide says. | A4 | PASS | PASS |
| A7 | First run: load the sample data (the install was seedless). Do it before A5 signs out. If First run was closed or skipped, load it from Settings → Setup checks, ⋯ menu, Load sample data (in-app guide "Setup checks"). | Sample data loads; dashboards show numbers. | A4 | PASS | PASS |
| A5 | Sign out, then sign in again as the admin. **root** | Sign-in works; the dashboard shows. | A4 | PASS | PASS |
| A9 | Sign in to the CLI as the admin (web guide "CLI access", `openldr login`). | `openldr whoami` names the admin. | A5 | PASS | PASS |
| A8 | Read the setup checks, follow one warning, run the checks again. | The report shows; the fixed warning clears. | A5 | PASS (ran after G6: mapping all four facilities cleared the one warning; Setup checks show All checks passed) | PASS |

## B. Your own account

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| B1 | Change your password, sign out, sign in with the new one. | The old password is refused, the new one works. | A5 | PASS | PASS |
| B2 | Sign in with a wrong password several times. | Sign-in is refused; the lock message matches the guide. | A5 | PASS | PASS |
| B3 | Change language to French, then Portuguese, then back to English. | The whole UI switches each time; no raw `{keys}` show. | A5 | BUG: in French and Portuguese the Dashboard keeps English page title "Dashboard", "Period", "Test", "Priority", "Pick a date range" and "All" (B3-french-dashboard.png); the user-preferences guide says some pages still have English text | BUG: Switched Studio to French and Portuguese. The Dashboard still showed "Dashboard", "Period" and "Priority" in both languages. Returned to English. B3-french-dashboard.png. |
| B4 | Switch light and dark theme. | The theme changes and stays after a reload. | A5 | PASS | PASS |
| B5 | Choose which page opens first; sign out and in. | That page opens after sign-in. | A5 | PASS | PASS |
| B6 | Collapse and expand the sidebar for more room. | The page widens; the choice is remembered. | A5 | PASS | PASS |

## C. Users, roles and layouts

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| C1 | Create a user `tech1` with role Lab technician and a temporary password. | The user is listed with that role. | A5 | PASS | PASS |
| C2 | Sign in as `tech1` with the temporary password. | Studio asks for a new password before anything else. | C1 | PASS | PASS |
| C3 | Set the new password as `tech1`. | Sign-in works; only lab-technician pages show. | C2 | PASS | PASS |
| C4 | As admin, give `tech1` a second role with `openldr user assign-role`, then change `tech1`'s role in Studio's Users sheet. | The role change saves and shows on the user, and `openldr users list` still shows the role the CLI added. | C1 | FAIL: Studio keeps one role per person (the Users guide says so), so the step cannot be done in Studio. A second role came from the CLI and Edit user shows only the first. Not a bug; the checklist step is wrong (code review 2026-12-06) | FAIL: Studio keeps one role per person (the Users guide says so), so the step cannot be done in Studio. A second role came from the CLI and Edit user shows only the first. Not a bug; the checklist step is wrong (code review 2026-12-06) |
| C5 | Disable `tech1`; try to sign in as `tech1`. | Sign-in is refused. | C1 | PASS | PASS |
| C6 | Restore `tech1`; sign in again. | Sign-in works. | C5 | PASS | PASS |
| C7 | Reset `tech1`'s password. | A new temporary password is shown once; it works and forces a change. | C1 | PASS | PASS |
| C8 | End `tech1`'s sessions while `tech1` is signed in (second browser). | `tech1`'s open session stops working. | C1 | PASS | PASS |
| C9 | Make an access key for a user; revoke it. | The key shows once; after revoke, the check the guide gives refuses it. | C1, A9 | PASS | PASS |
| C11 | Inspect a role before changing it. | Its permissions and members show. | A5 | PASS (permissions show in the role sheet; members show as a count in the list) | PASS |
| C12 | Create a role with chosen permissions; give it to a user. | The user sees only what the role allows. | C1 | PASS | PASS |
| C13 | Change the role's description and permissions. | The change takes effect for its user. | C12 | PASS | PASS |
| C16 | Create a sidebar layout for a team; give it to a role. | Users with that role see that sidebar. | C12 | PASS | PASS |
| C17 | Change the layout; choose a layout for yourself; return to the role default. | Each change shows in the sidebar. | C16 | PASS | PASS |
| C18 | Remove the unused layout. | It is gone from the list. | C16 | PASS | PASS |
| C19 | Create a throwaway role `temp-role`, give it to a user, then delete the role. | It is gone; its user falls back as the guide says. | C1 | PASS (after deletion tech1 loses its permissions and sees only Docs, as the Roles guide says) | PASS |

## D. Laboratory, settings and data exposure

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| D1 | Save the laboratory details (name, address, contact, country, timezone). | They save and show again after reload. | A5 | PASS | PASS |
| D2 | Upload a laboratory logo; remove it; upload again. | The logo shows and is removed as asked. | D1 | BUG: Settings > Laboratory > Logo: after Clear, choosing the same file again does nothing. The file input is never reset, so the browser sends no change event (Laboratory.tsx:235). Found by Codex; my first PASS missed it | BUG: Laboratory > Logo accepted the file and cleared it. Choosing the same file again showed no preview or message until I reloaded Laboratory. D2-logo-reupload.png. |
| D3 | Read the running version and update state. | Version and update state show. | A5 | PASS | PASS |
| D4 | Turn automatic update checks off and on. | The setting changes and stays. | A5 | PASS | PASS |
| D5 | Change a runtime limit. | The new value saves and shows. | A5 | PASS | PASS |
| D6 | Change incoming-data validation level. | The level saves; it is shown as set. | A5 | PASS | PASS |
| D7 | Hide an extra dashboard column in Data exposure; discard an unsaved change. | The hide saves; the discarded change does not. | A5 | PASS | PASS |
| D8 | Show a personally identifying column (with the PII approval), then hide it again. | The warning appears; both changes save. | A5 | PASS | PASS |
| D9 | Read the install's environment: Settings > General > About. | The install's version, environment and license show; no secrets show. | A5 | PASS (no separate Environment page; Settings > General > About shows version, environment and license, no secrets) | PASS |
| D10 | Feature flags: turn "Dashboard raw SQL" on, check the save message; turn it off; turn it on again for L3. | Each change saves and takes effect. | A5 | PASS | PASS |

## E. Terminology

E9 and E10 come first. E1 and E2 browse the ontology, and only these imports load it.

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| E9 | Import LOINC 2.82 with Studio's "Import distribution" (in-app guide "Terminology"), from the LOINC zip in the fixtures; accept the licence as the importer asks. | The import finishes; a LOINC code (for example 718-7) can be found with its name. | A5 | PASS (imported by 15:01; 718-7 found as Hemoglobin [Mass/volume] in Blood) | PASS |
| E10 | Import SNOMED CT (international, June 2026) the same way, from its zip in the fixtures. | The import finishes; the ontology browser finds a SNOMED concept (for example 119297000, Blood specimen) and shows its hierarchy. | A5 | PASS (imported 532824 concepts by 15:01; 119297000 Blood specimen found and shown in the hierarchy) | PASS |
| E1 | Open the ontology browser and search for a term. | Results show. | A7, E9, E10 | PASS (Claude rerun on 0.1.19, Dec 7. Imported LOINC 2.82 and SNOMED CT through Studio. LOINC ontology search for 718-7 showed Hgb Bld-mCnc. E1-rerun-1207-search.png.) | PASS (Codex rerun on 0.1.19, Dec 7. Imported LOINC 2.82 and SNOMED CT before opening the ontology. LOINC search found 718-7, Hgb Bld-mCnc.) |
| E2 | Browse a hierarchy; read and copy a concept. | The concept's details show; copy works. | E1 | PASS (Claude rerun on 0.1.19, Dec 7. Opened 718-7 in the Hemoglobin hierarchy and read its details. Copy code showed Copied. E2-rerun-1207-copied.png.) | PASS (Codex rerun on 0.1.19, Dec 7. Opened 718-7 in the Hemoglobin hierarchy, read its details and clicked Copy code. Studio showed Copied.) |
| E3 | Find a code and read its details. | Code details show. | A7 | PASS | PASS |
| E4 | Create a code system for your own list. | It is listed. | A5 | PASS | PASS |
| E5 | Add a term; change its display name. | The term shows with the new name. | E4 | BUG: in a new code system made as E4 says (Canonical URL left blank, which the Terminology guide allows), the term list says "Could not load this list" with toast "search terms failed: coding system has no url: cs-...", and New term > Create fails with "create term failed: coding system has no url"; nothing is stored (E5-list-error.png) | BUG: CODEX-LOCAL > New term > Create showed "create term failed: coding system has no url". The form allows a blank Canonical URL for custom systems. E5-create-term.png, E5-term-list.png. |
| E6 | Import several terms from a file. | The terms are added; the count matches the file. | E4 | BUG: Term actions > Import terms with examples/terminology/terms.csv into the E4 code system fails with "import terms failed: coding system has no url: cs-..."; 0 terms (E6-import-terms.png) | BUG: CODEX-LOCAL > Import terms rejected terms.csv with "import terms failed: coding system has no url". The list stayed at 0 terms. E6-import-terms.png. |
| E7 | See which codes a value set allows. | The codes show. | A7 | PASS | PASS |
| E8 | Create an allowed-code list (value set). | It is listed with the chosen codes. | E5 | BLOCKED by E5 (the new code system cannot take terms) | BLOCKED by E5 (the new code system rejected terms) |

## F. Test catalog

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| F1 | Add a test; finish and save it. | The test is listed. | A5 | PASS | PASS |
| F2 | Make the test available at this lab; set this lab's name and specimen choices. | The lab-specific values save. | F1 | PASS | PASS |
| F3 | Change a test's Test code. | The new code shows. | F1 | PASS | PASS |
| F4 | Find tests and export them. | The export file downloads with the tests. | F1 | PASS | PASS |
| F5 | Import a test-list file: map columns, resolve values, review, apply. | The tests are added as the review said. | A5 | PASS | PASS |
| F6 | Choose the result fields for a test. | They save. | F1 | PASS (no result dictionary on this install, so the field was made with "Add field") | PASS |
| F7 | Set a reference band; limit a range by country, dates or pregnancy. | The ranges save and show. | F6 | PASS | PASS |
| F8 | Add critical limits to a reference band. | They save and show. | F7 | PASS | PASS |
| F9 | Set the turnaround time; review. | It saves. | F1 | PASS | PASS |
| F10 | Add a new test and fill it from LOINC 2093-3 (Cholesterol), as "Fill a test from LOINC" says; then add a result field from the test and link a result field to LOINC. | Name and short name fill from LOINC; a category is chosen or shown as suggested; Serum or plasma, the specimen type LOINC links the code to, is ticked or shown as suggested; the Cholesterol result field is added with LOINC's unit; all of it saves. | F1, E9 | PASS (rescored under the revised criterion. LOINC 2093-3 suggested Serum or plasma and saved the linked Cholesterol result field in mg/dL. F10-specimens.png.) | PASS (rescored under the revised criterion. LOINC 2093-3 suggested Serum or plasma and saved the linked Cholesterol result field in mg/dL. F10-specimen-suggestions.png.) |
| F11 | Add another code for the test. | The code shows on the test. | F1 | PASS (added a Test rejection reasons code; note: the Add coding system list does not offer SNOMED CT although it is imported) | PASS |
| F12 | Link a received test code to the catalog; match received result codes to the dictionary. | The links save. | A7, F1 | PASS | PASS |
| F13 | Rebuild the requisition index. | It finishes as the guide says. | A5 | PASS | PASS |
| F14 | Specimen suggestions through SNOMED: add a specimen type the 16 built-in ones do not include (Vaginal swab). It takes two steps. In Terminology > System > LOCAL, add a term for it. Then in Terminology > System > Value sets, open Specimen Type and add the same code to it, or the type never shows in the test sheet. Map the term to 119394009 Specimen from vagina, the SNOMED specimen LOINC links its vaginal tests to, found with the SNOMED CT browser, as "Specimen types and SNOMED" in the in-app guide "Test catalog" says. Then add a new test and pick LOINC 101433-1 (Bacterial vaginosis score in Vaginal fluid). | The SNOMED code is found in the browser and the link saves; the test sheet lists Vaginal swab; the LOINC pick shows Vaginal swab as suggested, and does not suggest Sputum. | E9, E10, F10 | BUG: Claude rerun on 0.1.19, Dec 7. SNOMED Browse found Vaginal swab (specimen), 258520000. In Terminology > LOCAL > Vaginal swab > Mappings > Add mapping, the System list omitted SNOMED CT, both in the picker and under Enter manually. The link could not be saved, so the LOINC suggestion was not checked (F14-rerun-1207-picker-list.png, F14-rerun-1207-manual-list.png). | BUG: Codex rerun on 0.1.19, Dec 7. SNOMED Browse found Vaginal swab (specimen), 258520000. In Terminology > LOCAL > Vaginal swab > Mappings > Add mapping, the System list omitted SNOMED CT, including under Enter manually. The link and LOINC suggestion could not be verified (F14-rerun-snomed-target.png). |

## G. Facilities

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| G1 | Register the source of your facility list. | The source saves. | A5 | PASS | PASS |
| G2 | Start a facility record, finish and save it. | It is listed. | G1 | PASS | PASS |
| G3 | Find and change a facility; see what changed. | The change and its history show. | G2 | PASS | PASS |
| G4 | Import a register file: choose file, map columns and fixed values, decide unrecognised values, review, apply. | The facilities are added as the review said. | G1 | PASS | PASS |
| G5 | Refresh an existing register. | Changes apply as reviewed. | G4 | PASS | PASS |
| G6 | Link received codes that match the register; link a code that differs in the source. | The links save. | A7, G4 | PASS | PASS |
| G7 | Limit user `tech1`'s data to some places (facilities). | `tech1`'s dashboards count only those places. `tech1` has no Patients page, as the Users guide says a limited user loses patients. | C1, G2 | PASS (limited to CU District Hospital North: tech1's dashboard counts 23 of 60 orders; a limited user gets no Patients page, as the Users guide says) | PASS |

## H. Patients

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| H1 | Find a patient and read their details. | Details show. | A7 | PASS | PASS |
| H2 | Name an identifier system and show it in the list; find a patient by it. | The column shows; search finds the patient. | H1 | PASS | PASS |
| H3 | Find records marked Merged; follow a replacement reported by the source. | They show as the guide says. | A7 | PASS | PASS |
| H4 | Inspect a possible duplicate group; record that it holds different people; show it again. | Each action works and shows. | A7 | PASS | PASS |
| H5 | Export open duplicate groups. | The file downloads. | A7 | PASS | PASS |

## I. Forms and lab orders

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| I1 | Start a request-form design; choose starter-pack fields; save a draft. | The draft is listed. | A5 | PASS | PASS |
| I2 | Change a field's wording; try the design without capturing data. | The preview shows the change; nothing is stored. | I1 | PASS | PASS |
| I3 | Save and publish the design. | It is published with a version. | I1 | PASS | PASS |
| I4 | Make a later change and publish it; compare with the earlier version. | Both versions show; the difference shows. | I3 | PASS | PASS |
| I5 | Restore the content of a published snapshot; publish it. | The restored content is published. | I4 | PASS | PASS |
| I6 | Choose who may open and submit the form. | A user without access cannot open it. | I3, C1 | PASS (tech1 gets "get form failed: not found" and cannot open it) | PASS |
| I7 | Export the form; import it from the file. | The imported form matches. | I3 | BUG: Forms row menu > Export (and builder > Export) saves no file: the download of /api/forms/<id>/questionnaire answers 401 {"error":"authentication required"} (plain link without the sign-in token), no message on screen, so nothing to import (I7-export-401.png) | BUG: Export from the form row and builder started downloading "Codex request form.questionnaire.json". Both attempts reported an error without a file or a Studio message. I7-export-no-file.png. |
| I8 | Make a separate draft; archive or delete an unused copy. | The copy is archived or deleted. | I3 | PASS | PASS |
| I9 | Lab order: choose the patient, test and specimen; review and submit. | The order is saved and listed. | A7, F1 | PASS | PASS |
| I10 | Enter a form at your own site; see its entries. | The entry is listed. | I3 | PASS | PASS |
| I11 | Fix a repeated requisition number. | The fix saves as the guide says. | I9 | PASS | PASS |
| I12 | Mark an entry as entered in error; choose which answers the entries list shows. | Both changes show. | I10 | PASS | PASS |

## J. Workflows and loading data

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| J1 | Find the shipped Ingest workflow; set its webhook secret. | The secret saves. | A5 | PASS | PASS |
| J2 | Send a practice row to Ingest; map it; save the mapping; send it again. | The run succeeds; the records are stored. | J1 | PASS | PASS |
| J3 | Find the stored practice records. | They show where the guide says. | J2 | BUG: Patients search "Docs Example" (the Workflows guide step) says "No patient matches", though the patient "Docs Example" is stored (found by DOCS-INGEST-001); a two-word name finds nothing (J3-search-no-match.png) | BUG: Patients search for "Docs Example", as the Workflows guide directs, returned "No patient matches." Searching DOCS-INGEST-001 opened the patient and its request. J3-patient-name.png. |
| J4 | Read a run and its webhook receipt. | The run detail and receipt show. | J2 | PASS | PASS |
| J5 | Map to FHIR: get a sample, pick a column per field, add a rule, test, inspect records, save. | The mapping saves and its test passes. | J1 | PASS | PASS |
| J6 | Build and run a warehouse-count workflow. | The run finishes with a count. | A7 | PASS | PASS |
| J7 | Export a workflow; make a copy; import the export; remove the custom one; restore a shipped one. | Each action works. | J6 | PASS | PASS |
| J8 | Load a file through the installed CLI (web guide "Load data"). | The records arrive. | J1, A9 | PASS | PASS |
| J9 | Import the example workflow `examples/workflows/ingest-lab-rows.workflow.json`, set its webhook secret, turn it on, then send `examples/workflows/payload.json` with `examples/workflows/send.sh` as `examples/workflows/README.md` says. | The run stores the three made-up patients (surname Example, IDs starting `EXAMPLE-`) with their results; nothing is held. | J1 | PASS | PASS |

## K. Query

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| K1 | Browse a source table. | Rows show. | A7 | PASS | PASS |
| K2 | Run a warehouse count; add a required date-range parameter; run with chosen dates. | Results show and change with the dates. | A7 | PASS | PASS |
| K3 | Save the query; rename it; put it in a group. | It is listed, renamed, grouped. | K2 | PASS | PASS |
| K4 | Export selected queries; review and import the file. | The imported queries match. | K3 | PASS | PASS |
| K5 | Open a workflow dataset. | Its rows show. | J6 | PASS | PASS |
| K6 | Remove a group and keep its queries; remove a saved query. | Both work as the guide says. | K3 | PASS | PASS |
| K7 | Save a saved query that has no parameters as a dataset (in-app guide "Query", "Save a query as a dataset"); save a second one with `openldr query dataset`. | Each shows under Datasets with its row count, and its Details name the query it comes from. | K3, A9 | PASS | PASS |

## L. Dashboards

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| L1 | Create a dashboard; add a widget. | The widget shows data. | A7 | PASS | PASS |
| L2 | Move and resize widgets; add a dashboard filter. | The layout saves; the filter changes the widgets. | L1 | PASS | PASS |
| L3 | Add a widget written in SQL. | It shows its result. | L1, D10 | PASS | PASS |
| L4 | Export, import and copy a dashboard. | The copies match. | L1 | PASS | PASS |
| L5 | Share a dashboard with some roles. | A user without those roles cannot see it. | L1, C12 | PASS | PASS |
| L6 | Sign in as the data-limited user `tech1` and open the dashboard. | Only that user's places count. | G7, L1 | PASS | PASS |
| L7 | Delete a dashboard. | It is gone. | L4 | PASS | PASS |

## M. Reports

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| M1 | Find and open a report; choose filters; run it. | The result shows. | A7 | PASS | PASS |
| M2 | Download the document and spreadsheet. | Both files download and open. | M1 | PASS | PASS |
| M3 | Filter and arrange spreadsheet rows; refresh; read run history. | Each works. | M1 | PASS | PASS |
| M4 | Create a schedule; run it now; download its saved output; disable, change, remove it. | Each works. | M1 | PASS | PASS |
| M5 | Report designer: inspect a design; create a table design; choose its query, filter and preview defaults; choose a printed column. | The preview shows. | A7 | PASS | PASS |
| M6 | Save and inspect the PDF; publish a revision; inspect versions. | PDF opens; versions list. | M5 | PASS (note: Versions shows the publisher as a user id, not a name) | PASS |
| M7 | Create the report library entry; export from the designer. | The report is in the library; export downloads. | M6 | PASS | PASS |
| M8 | Unpublish and delete a library report. | It is gone from the library. | M7 | PASS | PASS |
| M9 | Report pipeline: summary query, save as dataset, download rows, build workbook workflow, run it, set a rebuild schedule. | The workbook builds; the schedule saves. | K2 | BUG: workbook built (A2=69) and schedule saved, but Workflows > Datasets > CSV saves no file and shows no message; GET /api/workflows/datasets/request_summary.csv answers 401 (M9-dataset-csv.png, M9-dataset-csv-401.log) | BUG: Workflows > Datasets > CSV started the download without producing a file or showing a Studio message. The workbook downloaded with 69 in A2, and the rebuild schedule saved. M9-dataset-csv.png. |
| M10 | Run a report from the CLI. | The CLI produces the report. | M1, A9 | PASS | PASS |
| M11 | Give a schedule its own Hour and Timezone (in-app guide "Reports"); change the hour; list the schedules with `openldr report schedules list`. | The list shows the hour and timezone and a next due time that follows the change; the CLI lists the same. | M4, A9 | PASS | PASS |

## N. Connectors

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| N1 | Add a PostgreSQL connection to the site install's own analytics database (details as the in-app guide "Connectors" says where to find them); test it. | The test passes. | A5 | PASS | PASS |
| N2 | Change its settings; disable it; enable it again. | Each works. | N1 | PASS | PASS |
| N3 | Make the SQL Server evaluation install from the web guide "Install" (Try SQL Server for evaluation) as its own install: `--version 0.1.29 --dir ~/cu-test/mssql`, ports 8083/8446. In that install's own Studio, add a SQL Server connection to its SQL Server with the settings the installer gave it: host `mssql`, port 1433, database `openldr_target`, user `sa`, the password the installer printed, Encrypt off and Trust server certificate on (these two apply to this evaluation SQL Server only). Diagnose it. Then stop and remove the evaluation install. | The diagnosis shows each check passing; the evaluation install is gone afterwards. | N1 | FAIL: evaluation install made (8083/8446) and removed, but the site cannot reach its SQL Server: diagnosis stops at Server name, ENOTFOUND mssql, as the web guide Install now says it will; the row cannot pass from another install (N3-sql-diagnose.png) | FAIL: The evaluation install started. Site connector Diagnose stopped at Server name with "getaddrinfo ENOTFOUND mssql", as the Install guide says it will across installs. Removed the evaluation install and its volumes. N3-server-name.png. |
| N4 | Add a second, throwaway connection and remove it. | It is gone; the first one is untouched. | N1 | PASS | PASS |

## O. Marketplace, plugins and profile packs

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| O1 | Find a package; read it before installing. | Its details and permissions show. | A5 | PASS | PASS |
| O2 | Add a registry; change it. | It is listed and changes save. | A5 | PASS | PASS |
| O3 | Install lab-bench 0.6.2 from its local bundle, as the marketplace guide's "Use a local bundle from the CLI" says (bundle in `docs/testing/fixtures/README.md`); approve its permissions. | lab-bench 0.6.2 is installed and its pages show. | O1, A9 | PASS | PASS |
| O4 | Disable and enable the plugin. | Its pages go and come back. | O3 | PASS | PASS |
| O5 | Update lab-bench to 0.7.0 from the default registry; roll back to 0.6.2. | The version shows 0.7.0, then 0.6.2. | O3 | PASS (note: after update or rollback the open detail panel keeps the other version's checksum and permissions until reopened; O5-stale-details-after-rollback.png) | PASS |
| O6 | Plugin cards and panels: install `ui-reference` from Default registry (fixtures README), then read its card, open its panel, switch them off and on. | Each works. | O3 | PASS | PASS |
| O7 | Give a role a plugin's permissions. | The plugin's pages appear for users of that role. | C12, O3 | PASS | PASS |
| O8 | Install `dhis2-sink` from Default registry. Add a plugin destination connection for it, as the in-app guide "Connectors" says (Category Plugin, with a test Base URL, user and password). Then let the plugin use that connection, as "Let a plugin use a connection" says. | The plugin shows Uses it as a connector and stays switched on. | O1 | FAIL: lab-bench cannot be allowed on the N1 PostgreSQL connection. Plugin access says No installed plugin can use this connector; the Connectors guide says a database connection lists import plugins only, and lab-bench is not one (O8-access.png) | FAIL: Plugin access for Codex Analytics Connector said "No installed plugin can use this connector." The guide limits database connector access to import plugins. O8-plugin-access.png. |
| O9 | Remove lab-bench. | It is gone. | O3 | PASS | PASS |
| O10 | Read the collection-site profile pack 0.3.0's summary with a dry run of its local bundle (`openldr market install <bundle> --dry-run`, as the marketplace guide's "Use a local bundle from the CLI" says; bundle in `docs/testing/fixtures/README.md`). Install it. Leave the Sample Clerk role unassigned. Remove it as the Profile packs guide says: the removal preview first, then the removal with `--force`. | The dry run lists a role, a layout and a form. After install, the Sample Clerk role and the Collection site layout appear. After removal they are gone, and the Lab request form stays, as the guide says. | O1 | FAIL: no profile pack to install. The default registry has only two report content packs (no role or layout steps), the fixtures list none, and the guide gives no file | FAIL: The Default registry listed only report content packs, with no role or layout steps. The fixtures supplied no profile pack. |

## P. Network

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| P1 | Share this OpenLDR on the network; open it by this computer's network address in a second browser profile (stands in for another PC). | Studio opens there over the network address. | A5 | PASS | PASS |
| P2 | Trust another OpenLDR's certificate; remove it. | It is listed, then gone. | A5 | PASS | PASS (matched the peer's SHA-256 fingerprint, verified In use after restart, then removed it) |
| P3 | Let a workflow call another host; unlock the list. | The host is allowed. | A5 | PASS (note: no change was ever interrupted, so there was no lock and no Unlock to use) | PASS (hub.example.org listed as allowed. The guide says Unlock appears only after an interrupted change, and the list stayed available) |

## Q. Audit, activity and notifications

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| Q1 | Find audit events for an action done earlier (for example C1); read one. | The event and its values show. | C1 | PASS | PASS (Audit opened the user.update event with Before and After values) |
| Q2 | Activity: follow one payload; show complete payloads; check whether the warehouse is up to date. | Each shows. | J2 | PASS | PASS (webhook payload showed Received and Persisted, Status = Complete returned 10 payloads, and Warehouse said Up to date) |
| Q3 | Open notifications; read one. | They show. | A5 | PASS | PASS (read the LOINC import completion notice for 109325 concepts) |

## R. Sync and central management (needs a second install)

The install from section A is the site. Central is a second install with Keycloak, because
enrolling a site needs Keycloak client administration (in-app guide "Distributed sync").

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| R0 | Install central: `install.sh --version 0.1.29 --auth keycloak --dir <other folder> --http-port <n> --https-port <n>`; sign in to its Studio as its admin. | Central's Studio opens and its Sites page loads. Setup only: a missing service here is FAIL, not BUG, unless OpenLDR is at fault. | A1 | PASS | PASS (0.1.19 with Keycloak, changed the initial password and opened Settings > Sites) |
| R1 | At central, enroll the site with the Central URL `https://host.docker.internal:8445` (central is on this computer; in-app guide "Distributed sync", "Central on the same computer"). | The enrollment values show once. | R0 | PASS | PASS (enrolled codex-site; the one-time credential sheet showed client ID, secret, issuer and central URL) |
| R2 | At the site, trust central's certificate (Settings > Network), then enter the values in Distributed sync, with `localhost` in the OIDC issuer URL changed to `host.docker.internal`; save. | Sync runs; Activity shows no error. | R1 | PASS | PASS (trusted central's matching certificate, pushed 259 and pulled 44 records, both marked synced) |
| R3 | At central, see the site's health. | The site shows its version and last report. | R2 | PASS | PASS (central Sites showed Healthy, version 0.1.19 and its last report) |
| R4 | At central, set a plan for the site (revision 1). | The site's Central changes shows it, waiting. | R2 | PASS (note: the plan reached the site only at the 15-minute pass; Sync now, used twice after the save, did not fetch it) | PASS (revision 1 showed Waiting for approval after resaving Distributed sync settings. Sync now alone left the list empty) |
| R5 | At the site, decline revision 1. Then save a changed plan at central (revision 2) and approve it at the site. | Central shows "declined" for 1 and "applied" for 2. | R4 | PASS | PASS (central showed revision 1 declined, then revision 2 applied with its 25-minute interval) |
| R6 | At central, ask the site to add a user; approve at the site. | The user signs in with the temporary password and must change it; central sees "done". | R2 | PASS | PASS (codex.remote signed in with the temporary password, changed it when prompted, and central showed Done) |
| R7 | Ask the site to reset and to disable that user; approve each. | The reset works; after disable, sign-in is refused. | R6 | PASS | PASS (reset password forced a new password at sign-in, then disable refused a fresh sign-in) |
| R8 | Turn on "Keep a live link to central"; save a plan at central. | The site shows it within seconds. | R2 | PASS | PASS (revision 3 was already waiting at the site on the first check, about 2 seconds after saving at central) |
| R9 | Set the site's sync interval to 60 minutes and turn the live link off. At central, add two user jobs; wait until both show at the site (Sync now if needed). Then approve one in Studio and decline the other with the CLI (`openldr central approve-job`, `decline-job`). Time from each decision to central showing its result. | Each result shows at central within 10 seconds of its decision. | R6, A9 | BUG: Distributed sync > Activity > Sync now does not fetch central's user jobs (or plans, see R4): 20 s after it the site showed neither of the two new jobs (R9-sync-now-no-jobs.png); saving the sync settings again brought them. Both decisions then reached central within 10 s (approve in Studio about 7 s, decline by CLI about 4 s) | BUG: Distributed sync > Activity > Sync now said Sync triggered but both new user jobs were absent from Central changes after about 20 seconds at a 60-minute interval with live link off (R9-sync-now-jobs-absent.png). Resaving brought both. Central showed Done for the Studio approval within 6 seconds and Declined for the CLI decision within 6 seconds. |
| R10 | At central, save a new plan revision; at the site, decline it with the CLI (`openldr central decline`); save another; approve it with the CLI (`openldr central approve`). | Central shows each result. | R5, A9 | PASS | PASS (CLI declined revision 4 and approved revision 5; central showed each result) |
| R11 | At central, rotate the site's secret; put the new secret in the site's sync settings. | Sync works again with the new secret; the old one is refused. | R2 | PASS (old secret refused with 401; new one pulled plan revision 6 and central showed Last send and Last receive Worked. Note: the site Distributed sync page and Setup checks kept showing the old 401 warning after that) | PASS (the old secret got HTTP 401; the rotated secret fetched revision 6. Activity retained the earlier 401 in its history) |

## S. Command line

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| S1 | `openldr doctor`. | It reports the install's state. | A9 | BUG: openldr doctor says PASS Sync with central and All checks passed, while Settings > Setup checks (which calls itself the same list) shows Warning: The last sync cycle failed (S1-doctor.txt, S1-setup-checks.png) | BUG: openldr doctor says PASS Sync with central. Settings > Setup checks says The last sync cycle failed. The sync page shows why. (S1-doctor.txt, S1-setup-checks.png) |
| S2 | List users and roles from the CLI. | They match Studio. | C1, A9 | PASS | PASS (four users with matching status and six roles matched the Studio lists) |
| S3 | Change a setting from the CLI. | Studio shows the new value. | A9 | PASS | PASS (CLI set FHIR validation from Medium to High; Settings > General displayed High) |
| S4 | Sign out of the CLI; run `whoami`; sign in again. | After sign-out the CLI says you are not signed in; after sign-in `whoami` names you. | A9 | PASS | PASS (whoami said Sign in first after logout and named codex.admin after login) |

## T. Help and phone view

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| T1 | Open the in-app docs; search; open a guide. | The guide shows, no broken images or raw keys. | A5 | PASS | PASS (searched the in-app docs for Facilities. Its guide and first illustration rendered normally) |
| T2 | Phone width: open Users, Dashboards, a report and Central changes at phone size. | Nothing is cut off; menus open on screen. | A5 | BUG: at 375 px the report Document opens at a fixed 120 percent (PdfCanvasViewer.tsx:27), so the page is wider than the pane until zoomed out. Users, Dashboard and Central changes fit | BUG: Reports > Test Volume Over Time > Run opened the Document at 120 percent, clipping its right side at 375×812 (T2-report-default-zoom-clipped.png). Users, Dashboard and Central changes opened. Browser viewport only. |

## V. Desktop app (Linux)

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| V1 | Install the desktop app 0.1.29 with the Linux command in the web guide "Desktop app", in its one-version form (`\| bash -s -- --version 0.1.29`). | The installer finishes and the app is installed. On this computer it asks for the administrator password once (AppArmor profile); see "Host preparation" below. | A1 | PASS | PASS (Linux installer verified the checksum and installed 0.1.19 without prompting for sudo) |
| V2 | Start the virtual screen (`vscreen start`). First run: start the app on it (`vscreen run` with the app's command from the guide); it starts its own OpenLDR; sign in. | Studio shows in the app window on the virtual screen. | V1 | PASS | PASS (first-run code was filled by the app, admin signed in to Studio; desktop selected local port 46875 because 3000 is occupied) |
| V3 | The window and the tray: hide to tray, open again, quit from the tray. | Each works as the guide says. | V2 | PASS | PASS (window closed to tray, reopened from Open OpenLDR, and Quit stopped the launcher on 46875) |
| V4 | Share on the lab network from the tray; open the shown address in a browser. | Studio opens there. | V2 | PASS | PASS (tray showed https://fredrick-station:3443/studio/ and the second browser opened Studio there) |
| V5 | Connect mode: change the app to connect to the site server from section A; check its certificate. | The app shows the site's Studio. | V2, A5 | PASS | PASS (compared all SHA-256 fingerprint pairs with the site certificate, accepted the match, and signed in to the site's Reports page) |
| V6 | Update the app from 0.1.29 to 0.1.30 (web guide "Update"). | The app updates and starts on 0.1.30. | V2 | PASS | PASS (installer replaced 0.1.19 with 0.1.20. Switched the app back to local mode and confirmed Studio opened and last-version.json read 0.1.20) |
| V7 | Lock this PC to OpenLDR: lock with a PIN; check that closing the window does nothing; unlock with `Ctrl+Shift+L` and the PIN; check a wrong PIN is refused; quit. Then check the app no longer starts at sign-in: no OpenLDR entry is left in `~/.config/autostart/`. | Each part works as the guide says, and no autostart entry is left. If one is left, remove it and write BUG. | V2 | BUG: lock, close, Ctrl+Shift+L, wrong PIN and unlock worked, but locking turned Start when I sign in on (it was off) and it stayed on after unlock and quit, leaving ~/.config/autostart/openldr-desktop.desktop (removed by hand; V7-autostart-still-ticked.png, V7-leftover-autostart.desktop) | BUG: tray Lock this PC to OpenLDR kept the window open on Alt+F4. Ctrl+Shift+L opened Unlock, a wrong PIN showed That PIN is not right, and the right PIN unlocked. Start when I sign in stayed checked after unlock and Quit left an autostart entry, which I removed (V7-autostart-checked-after-unlock.png, V7-leftover-autostart.desktop). |
| V8 | Remove the app as the guide says, then delete its data folder as the guide's "Where the data is" says, so W starts clean. Stop the virtual screen (`vscreen stop`). | The app is gone and its data folder too. Removing the app also tries to remove the AppArmor profile with `sudo`; without a password that part ends with a warning and the profile stays. That warning is expected: score on the app and its data folder. | V1 | PASS (AppArmor profile removal ended with the expected sudo warning) | PASS (app and its scratch data removed, no listeners on 46875 or 3443, virtual screen stopped. AppArmor removal gave the expected sudo warning) |

## W. Standalone launcher (Linux)

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| W1 | Build it as the web guide "Standalone" says (clone to `~/cu-test/standalone`, then `git checkout v0.1.29`, install, build). | The build finishes. | A1 | PASS | PASS (checked out v0.1.19, installed the frozen lockfile, and both Studio and launcher builds exited 0) |
| W2 | Before the first start, set the launcher's port to 3100 as "Change a setting" says (3000 is the operator's dev API). Start OpenLDR; find the data folder; create the first admin; sign in. | Studio opens on port 3100. | W1, V8 | PASS | PASS (started on 3100 using --port, created and signed in as admin, and status identified the launcher data folder) |
| W3 | Check, stop and restart it. | Each command does what the guide says. | W2 | PASS | PASS (status said running, stop said Stopped, status returned 3 while stopped, and restart restored port 3100) |
| W4 | Run a CLI command against it; change a setting. | Both work. | W2 | PASS | PASS (launcher CLI identified codex.standalone and changed FHIR validation from high to medium) |
| W5 | Share it on the lab network; open it in a second browser profile. | Studio opens there. | W2 | PASS | PASS (started with --share and opened Studio at the launcher network address in the second browser) |
| W6 | Back up and restore it. | The restore brings back a change made before the backup. | W2 | PASS | PASS (copied the stopped data folder, changed the original to Low, and started the backup on 3100. CLI read Medium from the restored data) |

## X. Self-update

The site install from section A is the update target: it is enrolled at central (R2) and still
active, because the revoke and the danger-zone rows come after this section.

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| X1 | Add the Docker self-update helper to the site install: `install.sh --version 0.1.29 --self-update --dir ~/cu-test/site` (with the site's ports and install settings). | The helper runs beside the site's services. | A2 | PASS | PASS (Compose showed updater 0.1.19 running alongside the healthy site API on 0.1.19) |
| X2 | At central, put OpenLDR 0.1.30 in the site's plan; approve it at the site. | The site updates to 0.1.30 and comes back; central shows 0.1.30 for the site. | X1, R4 | PASS (Claude rerun, Dec 7. About 35 seconds after approval the Docker site was back on 0.1.20 and healthy. Central Sites showed Healthy on 0.1.20 at about 40 seconds. X2-rerun-1207-central-sites.png.) | PASS (Codex rerun on Dec 7. After approval, the Docker site came back on 0.1.20 and central Sites listed 0.1.20 and Healthy within 68 seconds.) |
| X3 | At central (section R's central install, not the launcher), put OpenLDR 0.1.30 in the plan for a site that cannot self-update: enroll the standalone launcher from W (a source build), or use the guide's own refusal case. | The site refuses with the reason the guide gives (a source build cannot update itself); nothing changes. | W2, R1 | PASS (enrolled the source build at central; it refused with: This copy runs from source code. Update it with git.) | PASS (enrolled the standalone source build and approved the version plan; Studio said This copy runs from source code. Update it with git.) |

## Y. Goals with no steps given

These rows state only what a person wants, the way a lab would ask for it. The row gives no page,
no guide and no command. Find the way yourself, from Studio and the guides, as a new user would.
They come from the goal audit of 2026-12-04 (`docs/testing/goal-audit-2026-12-04.md`).

- If you find a way and it works, score PASS. Say in one line which page or guide got you there.
- If OpenLDR has no way to do it, or no guide says how, score `BUG: no path` and list where you
  looked. Missing features are what these rows are for.
- If a way exists and you did not find it, score FAIL.
- Y3 and Y5 are the only rows where you may write files: the plugin the scaffold makes (left as the
  scaffold made it) and the two pack files, `pack.json` and `manifest.json`, as the web guide
  "Write a content pack" says. They need the Rust tool chain from the host preparation.

| ID | Goal | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| Y1 | "Make a dataset from my own query, so others can reuse it." | The dataset holds the query's rows and opens in Query. | A7 | PASS (Query guide, Save a query as a dataset: saved query, Save as dataset; q_requests_by_priority held 4 rows and opened in Query) | PASS (Query guide, Save a query as a dataset. Saved Codex Requests by Month and opened q_codex_requests_by_month with five rows in Query.) |
| Y2 | "Put that dataset on a dashboard." | A dashboard widget shows the dataset's numbers. | Y1, L1 | PASS (Dashboard guide, a widget written in SQL, after turning on Dashboard raw SQL; select from dataset.q_requests_by_priority showed 37, 8, 19, 5. The Builder lists no datasets) | PASS (Dashboards guide, a widget written in SQL. Enabled raw SQL and saved Codex Dataset Orders. It displayed the dataset sum of 69.) |
| Y3 | "Make my own plugin and install it here." Use the plugin the scaffold makes, unchanged. | It builds, is signed with your own key and shows as installed. | A5 | PASS (web guide Write a plugin; scaffold built, tested, signed with my own key, installed on the standalone and shown Active under Installed) | PASS (Write a plugin guide. Unchanged lab-hello 0.1.0 built, passed the scaffold test, was signed with a new key, and showed as installed on the standalone.) |
| Y4 | "Show a plugin's card on the dashboard and its panel beside my work." | The card shows on the dashboard and the panel opens. | A5 | PASS (in-app guide Plugin cards and side panels; installed ui-reference from Default registry: Reference card on the dashboard, Reference panel open beside it) | PASS (Plugin cards and side panels guide. Installed ui-reference 0.1.0 from Default registry; the Reference card and open Reference panel both appeared on Dashboard.) |
| Y5 | "Make a content pack that adds a dataset, and install it." | The pack installs and its dataset is built. | A7 | PASS (web guide Write a content pack; signed my pack with the datasets step, installed it on the site; db datasets list showed my_requests_by_month built, 5 rows) | PASS (Write a content pack guide. Signed and verified my-pack 0.1.0, dry-ran and installed it. CLI listed my_requests_by_month built with five rows.) |
| Y6 | "Set up the lab module and issue one result to the reports." | The issued result shows in CE's reports or dashboards. | F2 | PASS (web guide The Laboratory plugin and the plugin actions: installed lab-bench, chose the performing lab, allowed self-authorisation, received, entered, accepted and issued CU-LAB-001 to CE; dashboard orders 69 to 70 and results 56 to 57) | PASS (Laboratory plugin guide and its User guide. Lab Bench 0.7.0 issued CU-LAB-001. CE Dashboard totals increased from 69 to 70 orders and 56 to 57 results.) |
| Y7 | "Correct a report the lab already issued, and keep the original." | A new edition is issued and the original is marked superseded. | Y6 | PASS (web guide The Laboratory plugin: reason code, Amend report, new value, review, issue; Reports tab shows edition 2 and edition 1 Superseded) | PASS (Laboratory plugin guide. Amended CU-LAB-001 with reason CORRECTION, reviewed and issued it. Reports showed edition 2 and edition 1 Superseded.) |
| Y8 | "Record a failed quality control and what we did about it." | The exception and its corrective action show in the history. | Y6 | PASS (Laboratory page, Quality tab: quality program with limits, 15.5 recorded Outside limits 1:3s, corrective action RECALIBRATE shows in run history) | PASS (Laboratory User guide and Quality tab. A 15.5 mg/dL reading showed Outside limits and 1:3s. Run history showed the saved RECALIBRATE action.) |
| Y9 | "Back up the site every night and keep a week of backups." Before the scheduled run, make two empty folders in the backups volume, one named for 30 days ago and one for 2 days ago, for example `docker compose exec api mkdir /var/lib/openldr-backups/YYYY-MM-DD-020000`. OpenLDR reads a backup's age from its folder name, so this is the intended way to have old backups, not a fake. | A schedule runs a backup that restores. After it, the 30-day folder is gone, the 2-day folder and the new backup stay, and the api log shows "backup: removed, older than the keep days". | A5 | FAIL: found the way (web guide Nightly backups: openldr-backup.sh, crontab line, OPENLDR_BACKUP_KEEP_DAYS=7, restore script) but did not run it. It needs a crontab entry on the operator account, which needs the operator's permission, and saving a script, which the checklist allows only in Y3 and Y5. Not verified | FAIL: Nightly backups describes openldr-backup.sh, a cron entry and OPENLDR_BACKUP_KEEP_DAYS=7. The test rules only allow authored files in Y3 and Y5. No scheduled backup, retention or restore was exercised. |
| Y10 | "Send me this report every Monday at 08:00 my time." | The schedule's next run shows 08:00 local time. | M1 | PASS (Reports, report dots, Schedules, New Schedule: weekly Mon 08:00 Africa/Dar_es_Salaam; next run shows 2026-12-07 08:00) | PASS (Reports > Test Volume Over Time > Schedules. Weekly Monday at 08:00 showed its next run as 2026-12-07 08:00 Africa/Dar_es_Salaam.) |
| Y11 | "When I approve a central change at the site, when does central know?" | Central shows the site's answer, at the time a guide says. | R4 | BUG: Claude rerun, Dec 7, same approval as X2, live link off, no sync forced. At 3, 45, 75 and 319 seconds central Plan said Waiting for the site to approve revision 2, while Sites showed Healthy on 0.1.20 and the site showed Applied. The site synced next at 35 minutes 25 seconds. Central showed Revision 2 applied at the next check, 37 minutes. No check was made between 5 and 37 minutes. The Distributed sync guide says the answer shows within seconds (Y11-rerun-1207-central-plan-319s.png, Y11-rerun-1207-central-applied.png). | BUG: Codex rerun on Dec 7 timed the same kind of approval as Claude, an OpenLDR update. At 76 seconds, central Plan still said Waiting for the site to approve revision 2, although Sites already showed Healthy on 0.1.20. The Distributed sync guide says the site answer shows within seconds if it can reach central (Y11-rerun-central-plan.png). |
| Y12 | "I forgot the admin password. Get me back in from the server." | The admin signs in again and must set a new password. | A5 | PASS (in-app guide Sign in: openldr user reset-password cu.admin --force on the server; signed in with the temporary password and had to choose a new one) | PASS (Sign in guide. Server reset gave a one-time password. Studio required a new password and then opened as codex.admin.) |

## U. Danger zone and upgrade (last)

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| U1 | Back up and prove the backup restores (web guide "Upgrading"). | The restore check passes. | A5 | PASS (Claude rerun on 0.1.20, Dec 7. Sync off and central stopped. Restored both databases, roles and Garage into a separate Compose project on 3100/3443. Row counts matched in every table, 60 requests on both sides, and two stored files had matching checksums. Doctor passed Secrets key and Connectors. Signed in to the restored Studio and saw the saved logo. U1-rerun-1207-restore-check.txt, U1-rerun-1207-restored-logo.png.) | PASS (Codex rerun on Dec 7. Restored both databases, roles and Garage in a separate Compose project with sync disabled and central stopped. Both warehouses had 60 requests, the restored object checksum matched and Studio loaded the saved laboratory logo. Doctor passed Services, Sign-in, Secrets key and Connectors (U1-rerun-doctor.txt, U1-rerun-restored-logo.png). |
| U2 | Reset all dashboards to the sample. | Dashboards return to the sample. | L1 | PASS (only Lab Overview (Sample) remains; my other dashboard and added widget are gone) | PASS (dashboard selector showed Lab Overview (Sample) as the only dashboard; the custom dashboards and widgets were gone.) |
| U3 | Clear audit events and workflow run history. | The old events and the run history are gone. Audit holds only what the clear itself writes, as the in-app guide "Settings" says: the clear's own event, and a `cli.run` event when you used the CLI. | Q1 | PASS (run history shows No runs yet; Audit holds only the settings.danger.clear-audit event, which the in-app Settings guide says the clear itself writes) | PASS (workflow History said No runs yet. Audit contained only settings.danger.clear-audit, the event that clearing the log writes.) |
| U4 | Restore internal factory defaults. | The install returns to its first state. | A5 | PASS (factory reset returned the site to Create the administrator) | PASS (factory reset completed. Reloading Studio returned to Create the administrator.) |
| U5 | At central, revoke the site. | The site's next sync is refused. | R2 | PASS (after Revoke at central, Sync now at the site was refused: identity provider responded 401. Sync settings were re-entered after U4) | PASS (restored the site's sync settings after factory reset, revoked codex-site at central, then Sync now produced fresh HTTP 401 failures at 20:55 EAT.) |
| U6 | Stop it and delete `~/cu-test/standalone` and its data folder. | Nothing of it is left running. | W2 | PASS | PASS (standalone returned running:false, the launcher checkout and data folder were deleted, and ports 3100 and 3443 had no listeners.) |
| U7 | "Remove the central install from this server, with its data." No steps given, as in section Y. | No container or volume of central is left and its ports are free. | U5 | PASS (web guide Install, Remove OpenLDR from this server: compose down -v with the project name, folder and CLI sign-in removed; no container or volume left, ports 8082 and 8445 free) | PASS (Install guide, Remove OpenLDR from this server. Compose down -v and directory removal left no central containers, volumes or listeners on 8082 and 8445.) |

## Host preparation (before both runs, the same for both)

The operator does these once, as `docs/testing/vscreen/HOST-SETUP.md` says:

- Install the virtual screen (`xvfb`, `fluxbox`, `stalonetray`, `imagemagick`, `xdotool`).
- Check the desktop app's AppArmor profile is already in place and matches what the installer
  writes (the check is in `HOST-SETUP.md`). Then V1 needs no password and runs unattended.
- Docker installed, and the run's user in the `docker` group (true on this computer today).
- Releases: 0.1.29 and 0.1.30 published and signed (see "Before each run").

## Not in this list

- Windows and macOS: this computer is Linux, and every row runs on this computer.
- Desktop app serial ports: no published plugin asks for a serial port, so nothing can open the
  port chooser.
