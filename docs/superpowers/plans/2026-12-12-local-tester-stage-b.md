# Local tester, stage B: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the local tester the tools stage A lacks, so rows that need a picture, a file upload, the
second browser or the desktop app's screen can be tried instead of scored `BLOCKED by stage A`.

**Architecture:** Stage B is a setting (`run.agents.local.stage: "b"`). It adds tools to the same program
(`tools/local-agent/`). Pictures go to the model as raw RGB in the engine's own format. The page tools
gain a `browser` argument for `cu-browser-2`. The desktop app is reached through the checklist's `vscreen`
kit, with the words on the screen read by `tesseract` when it is installed.

**Tech stack:** Node 24, no packages. `node:zlib` to read PNG files. Tests with `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-12-local-tester-design.md`, part "Stage B adds".

## Global constraints

- No package is added. `npm test` needs no engine, no browser, no Docker and no `tesseract`.
- No tool text names a page, a command or a value of any checklist row.
- Stage A keeps working unchanged: with `stage: "a"` the tool list and every request are as before,
  except Task 6, which is on for both stages.
- A picture for the engine is `data:image/x-rgb;w=<W>;h=<H>;base64,<raw RGB bytes>`. W and H are multiples
  of 48. `(W / 48) * (H / 48)` is at most 1,120 (`IMG_ROWS_MAX` in the engine's `server.c`). The sender
  resizes.
- Only the newest picture stays in the conversation. An older one is replaced by the text
  `[an earlier picture was removed to save room]`.
- A file the model uploads must be inside the run's checkout or the run's evidence folder.
- The virtual screen tools run only the kit at `<checkout>/docs/testing/vscreen/vscreen`, never another
  program.
- The model engine is started with `--mmproj <file>` only when the settings name `mmprojFile`.
- This work happens on branch `local-tester-b`. It is not merged while a `ti` run of the local tester is
  going, because the program is started fresh for each section.

## Review focus

1. A screenshot is not a PNG the reader knows (interlaced, 16-bit, a palette, cut short). Expected: the
   tool returns an error text to the model, and the row goes on.
2. A picture is larger than the engine takes. Expected: it is scaled down to fit, never refused.
3. The model asks to upload `~/.ssh/id_rsa` or `/etc/passwd`. Expected: refused, with the reason.
4. `tesseract` is not installed. Expected: `screen_look` still returns the picture and says the word list
   is missing; `screen_click_text` says to use `screen_click_at`.
5. A word is on the screen twice. Expected: `screen_click_text` does not click; it lists both places and
   asks for `screen_click_at`.

Each line has its test in the task named below (Tasks 1, 1, 4, 5, 5).

---

### Task 1: Read a PNG and fit it for the engine

**Files:**
- Create: `tools/local-agent/picture.mjs`
- Test: `test/local-picture.test.mjs`

**Interfaces:**
- Produces: `decodePng(buffer) -> { width, height, rgb: Buffer }` (throws `Error('not a PNG this reader knows: <why>')`);
  `fitForModel({ width, height, rgb }, { maxPatches = 1120 }) -> { width, height, url }`;
  `scaleOf(from, to) -> number` is not exported.

- [ ] **Step 1: Write the failing tests.** Build PNG files in the test with `zlib.deflateSync`: a helper
  `png({ width, height, colorType, pixels, filter = 0 })`. Tests:
  - an 8-bit RGB 4x2 picture decodes to the same 24 bytes;
  - an RGBA picture is laid over white (a pixel with alpha 0 becomes 255, 255, 255);
  - a greyscale picture and a palette picture decode to RGB;
  - each filter type 1 to 4 on a row decodes to the same pixels as filter 0;
  - an interlaced file, a 16-bit file and a file cut in half each throw `/not a PNG this reader knows/`;
  - `fitForModel` of 1600x1000 gives sides that are multiples of 48, at most 1,120 patches, and keeps the
    shape within 5 percent; its `url` starts `data:image/x-rgb;w=` and its base64 holds `width * height * 3` bytes;
  - `fitForModel` of 4000x3000 fits the same limits; of 50x30 gives 48x48.
- [ ] **Step 2: Run them.** `node --test test/local-picture.test.mjs`. Expected: fail, module missing.
- [ ] **Step 3: Write `picture.mjs`.** Chunks IHDR, PLTE, tRNS, IDAT, IEND. Colour types 0, 2, 3, 4, 6 at
  8 bits (and 1, 2, 4 bits for types 0 and 3). Resize by averaging the source pixels under each target
  pixel when shrinking, nearest when growing.
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "Local tester: read a PNG and fit it for the engine"`

### Task 2: Pictures through the MCP client, the model call and the row

**Files:**
- Modify: `tools/local-agent/mcp.mjs`, `tools/local-agent/row.mjs`, `test/fixtures/fake-mcp.mjs`
- Test: `test/local-mcp.test.mjs`, `test/local-row.test.mjs`

**Interfaces:**
- Consumes: `fitForModel`, `decodePng` from Task 1.
- Produces: `mcp.call(...)` returns `{ text, error, images: [{ mimeType, data }] }` (base64, empty list when none).
  A tool result in `runTool` may carry `picture: { width, height, url }`. `runRow` then adds, after the tool
  message, `{ role: 'user', content: [{ type: 'text', text: 'The picture:' }, { type: 'image_url', image_url: { url } }] }`.

- [ ] **Step 1: Failing tests.** Fake MCP gains `browser_take_screenshot` that returns a text part and an
  image part (a 2x2 PNG). Tests: `call` returns one image; a row whose tool result has a `picture` sends a
  request whose last message holds an `image_url` part; after a second picture, the first is the text
  `[an earlier picture was removed to save room]`; the size limit of the conversation counts a picture as
  1,200 characters, not its base64 length.
- [ ] **Step 2: Run.** Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the whole suite.** `npm test`. Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "Local tester: pictures reach the model"`

### Task 3: The stage setting, `see_page`, and the second browser

**Files:**
- Modify: `tools/local-agent/tools.mjs`, `tools/local-agent/main.mjs`, `tools/local-agent/rules.md`, `src/checklist.mjs`
- Test: `test/local-tools.test.mjs`, `test/local-main.test.mjs`, `test/commands.test.mjs`

**Interfaces:**
- Produces: `toolDefs({ servers, stage = 'a' })`. In stage `b`: `see_page {browser?}`; every page tool takes
  `browser: "1" | "2"` (only when a server named `cu-browser-2` exists; default `"1"`); `finish` has no
  `NEEDS-STAGE-B` score. `ctx.stage` reaches `runTool`. The checklist loader refuses a `stage` that is not
  `a` or `b`.

- [ ] **Step 1: Failing tests.** Stage `a` tool names are exactly today's list. Stage `b` adds `see_page`
  and the `browser` argument, and drops `NEEDS-STAGE-B`. `see_page` calls `browser_take_screenshot` on the
  chosen server and returns a `picture` plus the text `A picture of the page follows.` A call with
  `browser: "2"` goes to `cu-browser-2` (the fake logs which server got it). The first call to each browser
  in a row saves its own `<row>-start.md` marker (`<row>-start-2.md` for the second). A model that scores
  `NEEDS-STAGE-B` in stage `b` is told the score is not one of the four, and the row goes on.
- [ ] **Step 2: Run.** Expected: fail.
- [ ] **Step 3: Implement.** The rules text gains, for stage `b` only, one paragraph: when the element
  list cannot show what "Pass when" asks (a colour, a chart, a logo), call `see_page`; the second browser
  is a second person's browser.
- [ ] **Step 4: Run the whole suite.** Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "Local tester: stage B setting, see_page, second browser"`

### Task 4: `upload`

**Files:**
- Modify: `tools/local-agent/tools.mjs`, `test/fixtures/fake-mcp.mjs`
- Test: `test/local-tools.test.mjs`

**Interfaces:**
- Produces: tool `upload { paths: string[], browser? }` (stage `b`). It calls `browser_file_upload { paths }`.

- [ ] **Step 1: Failing tests.** A path inside `ctx.checkout` or the run's evidence folder is passed on as
  an absolute path. `~/.ssh/id_rsa`, `/etc/passwd`, `<checkout>/../x` and a path that does not exist are
  each refused with a text that says where uploads may come from; the server is not called.
- [ ] **Step 2: Run.** Expected: fail.
- [ ] **Step 3: Implement.** `ctx.checkout` comes from the settings file's `checkout`.
- [ ] **Step 4: Run the whole suite.** Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "Local tester: upload"`

### Task 5: The virtual screen tools

**Files:**
- Create: `tools/local-agent/screen.mjs`
- Modify: `tools/local-agent/tools.mjs`
- Test: `test/local-screen.test.mjs`, `test/fixtures/fake-vscreen.mjs`, `test/fixtures/fake-tesseract.mjs`

**Interfaces:**
- Produces: `createScreen({ kit, tesseract = 'tesseract', cwd }) -> { look(), clickText(word, { right, double }), clickAt(x, y, { right, double }), type(text), key(name), start(), run(command), stop() }`.
  Each returns `{ text, error, picture? }`. Tools (stage `b`, only when the kit file exists):
  `screen_start`, `screen_run {command}`, `screen_look`, `screen_click_text {text, button?}`,
  `screen_click_at {x, y, button?}`, `screen_type {text}`, `screen_key {key}`, `screen_stop`.

- [ ] **Step 1: Failing tests,** with a fake kit (a script that logs its arguments and, for `shot`, prints
  the path of a PNG it writes) and a fake `tesseract` (prints a TSV with words and boxes):
  - `look` returns the picture and a list `word (x, y)` with each word's centre, lines joined in reading order, at most 150 words, words of confidence below 40 left out;
  - `clickText('Sign in')` clicks the centre of the phrase when it is on the screen once; a phrase of two words matches two neighbouring words on one line;
  - a phrase that is there twice clicks nothing and lists both centres;
  - a phrase that is not there clicks nothing and says to call `screen_look` again;
  - with no `tesseract` program, `look` returns the picture and the text `The word list is missing: tesseract is not installed. Use the picture and screen_click_at.`;
  - `clickAt` outside the picture is refused; positions are given in the pixels of the real screen, and the picture sent to the model is scaled, so the text states the real size (`The screen is 1600 x 1000.`);
  - `screen_run` passes its words to `vscreen run` and nothing else: a command with `;`, `|`, `&` or `$(` is refused.
- [ ] **Step 2: Run.** Expected: fail.
- [ ] **Step 3: Implement.** `tesseract <png> stdout --psm 11 tsv`.
- [ ] **Step 4: Run the whole suite.** Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "Local tester: the virtual screen tools"`

### Task 6: A smaller page for the model

Found in the first real run (row A8): with a dialog open, the model still got the whole page, sidebar
first, about 7,000 tokens a step, and lost the dialog's own elements.

**Files:**
- Modify: `tools/local-agent/tools.mjs`
- Test: `test/local-tools.test.mjs`

**Interfaces:**
- Produces: `trimPage(snapshotText) -> string`, used on every page result, in both stages.

- [ ] **Step 1: Failing tests.** A snapshot with a `dialog` (or `alertdialog`) node returns the page's URL
  and title lines, the line `A dialog is open. Only the dialog is shown:` and the dialog's subtree, with its
  refs unchanged. A snapshot with no dialog is unchanged except that subtrees marked `[aria-hidden]` are
  left out. A snapshot whose dialog subtree is empty is returned whole. The full snapshot still goes to the
  evidence file.
- [ ] **Step 2: Run.** Expected: fail.
- [ ] **Step 3: Implement,** by indentation of the YAML list.
- [ ] **Step 4: Run the whole suite.** Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "Local tester: only the open dialog is shown to the model"`

### Task 7: Settings, the engine's picture model, the README, and a real check

**Files:**
- Modify: `src/engine.mjs`, `src/checklist.mjs`, `src/streams/local.mjs`, `checklists/openldr-ce/settings.json`, `README.md`
- Test: `test/engine.test.mjs`, `test/streams.test.mjs`

- [ ] **Step 1: Failing tests.** `{{MMPROJ_FILE}}` is filled in the start command from `mmprojFile`, and
  is an allowed placeholder there only. `localSettings` passes `stage` and the kit path
  (`<checkout>/docs/testing/vscreen/vscreen`).
- [ ] **Step 2: Run.** Expected: fail.
- [ ] **Step 3: Implement.** In `checklists/openldr-ce/settings.json`, `local` gets `mmprojFile`
  (`mmproj-gemma-4-E4B-it-Q8_0.gguf`, beside the model) and `--mmproj {{MMPROJ_FILE}}` in `start`. `stage`
  stays `a` there until the operator says to switch.
- [ ] **Step 4: Run the whole suite.** Expected: pass.
- [ ] **Step 5: README.** Under "A local model as the tester": what stage B adds, that `tesseract` is
  optional and how to install it, and the limits.
- [ ] **Step 6: A real check, outside `npm test`.** Only when no `ti` run holds the engine port. Start the
  engine by hand with the picture model, in a sandbox folder. Send one request with a screenshot of a
  known local page and ask what the heading says. Record the request size, the time, and whether the
  answer is right, in the ledger. Stop the engine by its process ID.
- [ ] **Step 7: Commit.** `git commit -m "Local tester: stage B settings and README"`
