// Optional browser checks against a running ti serve. All API responses except
// the static page and bundle are intercepted. No real run or release is changed.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const base = process.env.TI_UI_ORIGIN || "http://127.0.0.1:7091";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
});
// A tiny real PNG for the picture route.
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082", "hex");
const row = {
  id: "A1",
  section: "A",
  step: "**root** Check `status`.",
  passWhen: "Service responds.",
  state: "open",
  score: "",
  note: "",
  via: "",
  evidence: [{ ref: "A1-ref", label: "Text evidence 1" }, { ref: "A1-grow", label: "Text evidence 2" }],
};
const current = {
  ...row,
  needs: [],
  elapsedMs: 2000,
  limitMs: 900000,
  startedAt: "2026-12-08T10:00:00Z",
  sectionTitle: "Install",
};
const v = {
  kind: "folder",
  id: "example",
  title: "Smoke",
  state: "running",
  agent: "claude",
  startedAt: current.startedAt,
  model: "test",
  current,
  sections: [{ letter: "A", title: "Install", ids: ["A1"] }],
  rows: [row],
  problems: [],
  scores: {
    counts: { pass: 0, fail: 0, bug: 0, blocked: 0, given: 0 },
    total: 1,
    scored: 0,
    unattended: 0,
    agent: 0,
    reviewed: 0,
    cliOnly: 0,
    baseline: { score: 0, unattended: 0, covers: 0, total: 1, label: "Reference" },
    helped: [],
    skipped: [],
    cutoff: null,
  },
  controls: {
    target: { attempt: "A-1", row: "A1", paused: false },
    stop: { attempt: "A-1", row: "A1" },
    canControl: true,
    requests: [
      { id: "r0", kind: "note", row: "A1", attempt: "A-1", text: "Use the CLI", status: "delivered", at: "2026-12-08T10:00:01Z" },
    ],
  },
  marks: [],
  reviewRun: "run:example",
  forLater: [],
  feed: [
    {
      kind: "system",
      row: "A1",
      text: "The agent sent something this page does not show.",
    },
    {
      kind: "tool",
      row: "A1",
      label: "Check service status",
      eventId: "123",
      t: current.startedAt,
    },
  ],
};
// A finished partial run: A2 chosen, A1 its setup row, B1 not in this run.
const partialRow = (id, section, scope, state) => ({ ...row, id, section, scope, state, score: state === "pass" ? "PASS" : "", evidence: [] });
const partial = {
  ...v,
  id: "partial",
  state: "finished",
  current: null,
  controls: false,
  feed: [],
  scope: { chosen: 1, setup: 1, install: "reuse" },
  // Its operator folder is gone: no verdicts, and a line says why.
  reviewRun: null,
  reviewOff: "Verdicts are off for this run: it has no operator folder to keep them in.",
  sections: [{ letter: "A", title: "Install", ids: ["A1", "A2"] }, { letter: "B", title: "Next", ids: ["B1"] }],
  rows: [partialRow("A1", "A", "setup", "pass"), partialRow("A2", "A", "chosen", "pass"), partialRow("B1", "B", "out", "out")],
  scores: { ...v.scores, counts: { pass: 1, fail: 0, bug: 0, blocked: 0, given: 0 }, total: 1, scored: 1, agent: 1, unattended: 1, reviewed: 1, reviewedRows: 0, blockedReviewed: [] },
};
// The Start screen's server: one checklist; an install in the way of Clean until it is removed.
const startList = [{
  id: "openldr-ce",
  name: "OpenLDR CE",
  agents: { claude: { model: "claude-sonnet-5-5" }, codex: { model: "gpt-6.2-sol" } },
  sections: [
    { letter: "A", title: "Install", rows: [{ id: "A1", step: "**root** Prepare." }, { id: "A2", step: "**root** Install." }] },
    { letter: "B", title: "Account", rows: [{ id: "B1", step: "Sign in." }] },
    { letter: "C", title: "Users", rows: [{ id: "C1", step: "Add a user." }, { id: "C2", step: "List users." }] },
  ],
}];
startList.push({ ...startList[0], id: "smoke", name: "Smoke copy" });
startList.push({ ...startList[0], id: "app", name: "Desktop app left" });
startList.push({ ...startList[0], id: "port", name: "Port held elsewhere" });
startList.push({ ...startList[0], id: "kit", name: "Kit run going" });
const KIT = "Not started: the kit run is going: kit run 2026-12-09T09:00:00 is going";
const PORT = "port 8081 is taken, and removing the install will not free it";
// A checklist whose settings do not load: listed first, with its reason, and never chosen.
startList.unshift({ id: "broken", name: "broken", error: "settings.json is not valid JSON" });
const APP = "~/.local/bin/openldr-standalone is the desktop app. Remove it with the guide's Remove steps, then check again.";
const IN_THE_WAY = "Not started: an earlier install is in the way.\n  ~/cu-test exists";
function startPreview(b, dirty) {
  const all = ["A1", "A2", "B1", "C1", "C2"];
  const picked = b.rows === null ? null : b.rows.split(",").map((w) => w.trim());
  const chosen = picked === null ? all : all.filter((id) => picked.includes(id) || picked.includes(id[0]));
  const setup = picked === null ? [] : all.filter((id) => !chosen.includes(id) && (id[0] === "A" || (chosen.some((c) => c[0] === "C") && id === "B1")));
  const blockers = [];
  if (b.install === "reuse" && picked === null) blockers.push("Reuse needs some rows.");
  if (picked?.includes("B")) blockers.push("Not started: the kit run is going: kit run 2026-12-09T09:00:00 is going");
  if (b.install === "clean" && dirty) blockers.push(IN_THE_WAY);
  // Only the desktop app is left: nothing the tool may remove, so only why Clean stays blocked.
  if (b.checklist === "app")
    return { chosen, setup, blockers: ["Not started: an earlier install is in the way.\n  ~/.local/bin/openldr-standalone is the desktop app: remove it yourself, then check again"], removal: { items: [], blockers: [APP], token: "tok3" } };
  // An install to remove, but a lock port another program holds: removal would not clear the way.
  // An install to remove, but the kit run also blocks the start: removing would not let it start.
  if (b.checklist === "kit")
    return { chosen, setup, blockers: [KIT, IN_THE_WAY], removal: { items: [{ kind: "path", path: "~/cu-test", id: "1:2" }], blockers: [], token: "tok5" } };
  if (b.checklist === "port")
    return { chosen, setup, blockers: [IN_THE_WAY], removal: { items: [{ kind: "path", path: "~/cu-test", id: "1:2" }], blockers: [PORT], token: "tok4" } };
  if (b.checklist === "smoke")
    return { chosen, setup, blockers, removal: blockers.includes(IN_THE_WAY) ? { items: [{ kind: "path", path: "/fixture/second", id: "3:4" }], blockers: [], token: "tok2" } : null };
  const removal = b.install === "clean" && dirty ? {
    items: [
      { kind: "compose", project: "site", dir: "/home/u/cu-test/site", configFiles: ["/home/u/cu-test/site/compose.yml"], containers: ["abc site-db-1"], volumes: ["site_db-data", "site_logs"] },
      { kind: "path", path: "~/cu-test", id: "1:2" },
    ],
    blockers: [],
    token: "tok1",
  } : null;
  return { chosen, setup, blockers, removal };
}
try {
  const firstRow = { ...v.rows[0] };
  for (const width of [390, 1440]) {
    // Each width starts with no verdicts from the operator.
    v.rows[0] = { ...firstRow };
    v.forLater = [];
    v.scores = { ...v.scores, reviewedRows: 0, blockedReviewed: [] };
    const p = await browser.newPage({ viewport: { width, height: 900 } }),
      errors = [],
      requests = [];
    let releases = 0,
      version = "v1";
    const controls = [];
    const compares = [];
    const verdicts = [];
    const uploads = [];
    const starts = [];
    const previews = [];
    const removes = [];
    let dirty = true;
    await p.exposeFunction("reportPolicyViolation", (v) =>
      errors.push("CSP: " + v),
    );
    await p.addInitScript(() =>
      document.addEventListener("securitypolicyviolation", (e) =>
        window.reportPolicyViolation(e.violatedDirective),
      ),
    );
    p.on("pageerror", (e) => errors.push(e.message));
    await p.route("**/api/**", async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      requests.push([req.method(), path]);
      if (path === "/api/checklists") return route.fulfill({ json: startList });
      if (path === "/api/start/preview") {
        previews.push(req.postDataJSON());
        const answer = startPreview(req.postDataJSON(), dirty);
        // The second checklist answers slowly, so a stale answer would show if the page kept it.
        if (req.postDataJSON().checklist === "smoke") await new Promise((r) => setTimeout(r, 1500));
        return route.fulfill({ json: answer });
      }
      if (path === "/api/start/remove") {
        removes.push(req.postDataJSON());
        if (removes.length === 1) return route.fulfill({ status: 409, json: { ok: false, status: 409, steps: [], left: [] } });
        dirty = false;
        return route.fulfill({ json: { ok: true, status: 200, steps: [{ what: "remove ~/cu-test", code: 0 }], left: [] } });
      }
      if (path === "/api/start") {
        starts.push(req.postDataJSON());
        // Answers after a moment, so the wait text can be seen.
        await new Promise((r) => setTimeout(r, 800));
        return route.fulfill({ status: 201, json: { id: "example" } });
      }
      if (path.endsWith("/review/pictures") && req.method() === "POST") {
        uploads.push(Object.fromEntries(new URL(req.url()).searchParams));
        return route.fulfill({ status: 201, json: { name: "A1-0123456789abcdef.png" } });
      }
      if (path.includes("/review/pictures/"))
        return route.fulfill({ contentType: "image/png", body: PNG });
      if (path.endsWith("/review") && req.method() === "POST") {
        const b = req.postDataJSON();
        verdicts.push(b);
        const entry = { id: "r-1", row: b.row, verdict: b.verdict, remark: b.remark, pictures: b.pictures, who: "local", t: "2026-12-08T10:03:00.000Z" };
        v.rows[0] = { ...v.rows[0], review: entry, reviewHistory: [], reviewed: "bug" };
        v.forLater = [{ ...entry, known: true }, { id: "r-0", row: "Z9", verdict: "FAIL", remark: "A row since removed", pictures: [], who: "local", t: "2026-12-08T09:00:00.000Z", known: false }];
        v.scores = { ...v.scores, reviewedRows: 1, blockedReviewed: [] };
        return route.fulfill({ status: 201, json: entry });
      }
      if (path.endsWith("/control")) {
        controls.push(req.postDataJSON());
        return route.fulfill({ status: 202, json: { id: "r" + controls.length } });
      }
      if (path.endsWith("/release")) {
        assert.deepEqual(req.postDataJSON(), { run: "fixture-run", version });
        releases++;
        if (releases === 1) version = "v2";
        return route.fulfill({ status: releases === 1 ? 409 : 204 });
      }
      // A file still being written: the server says so.
      if (path.includes("/evidence/A1-grow")) return route.fulfill({ status: 409, json: { error: "still being written" } });
      if (path.includes("/evidence/"))
        return releases < 2
          ? route.fulfill({
              status: 423,
              json: {
                row: "A1",
                run: "fixture-run",
                version,
                size: 12,
                decision: "held",
              },
            })
          : route.fulfill({
              contentType: "text/plain",
              body: "Cleaned evidence",
            });
      if (path.endsWith("/tools/123"))
        return route.fulfill({
          json: {
            tool: "status",
            args: { key: "[hidden]" },
            result: { text: "Ready", error: false },
            row: "A1",
          },
        });
      if (path.endsWith("/stream"))
        return route.fulfill({
          contentType: "text/event-stream",
          body: "retry: 150\nevent: run\ndata: " + JSON.stringify(path.includes("/partial/") ? partial : v) + "\n\n",
        });
      if (path === "/api/runs/example/rows/A1/events") {
        const from = new URL(req.url()).searchParams.get("from");
        return route.fulfill({
          json: from === "0"
            ? { events: [{ kind: "say", row: "A1", t: current.startedAt, text: "Replay first page" }], next: 50 }
            : { events: [{ kind: "say", row: "A1", t: current.startedAt, text: "Replay second page" }], next: null },
        });
      }
      if (path === "/api/runs/example") return route.fulfill({ json: v });
      if (path === "/api/runs/partial") return route.fulfill({ json: partial });
      if (path.startsWith("/api/runs/partial/")) return route.fulfill({ json: { events: [], next: null } });
      if (path === "/api/runs")
        return route.fulfill({ json: [
          { id: "example", title: "Smoke", agent: "claude", state: "finished", startedAt: current.startedAt },
          { id: "other", title: "Smoke", agent: "codex", state: "finished", startedAt: current.startedAt },
        ] });
      if (path === "/api/compare") {
        const q = new URL(req.url()).searchParams;
        compares.push([q.get("a"), q.get("b")]);
        const side = (id) => ({ id, title: "Smoke", label: id === "baseline" ? "Reference" : "", agent: id === "baseline" ? "" : id === "other" ? "codex" : "claude", model: "", startedAt: "", scores: id === "baseline" ? null : { agent: 2, unattended: 1, reviewed: 2, scored: 3, total: 3, cutoff: id === "example" ? "A1" : null } });
        const plain = (score, via) => ({ score, via, skipped: false, helped: false, counts: null });
        if (q.get("b") === "baseline")
          return route.fulfill({ json: {
            a: side(q.get("a")), b: side("baseline"), covers: 2, total: 3,
            pair: { unattended: -7, baseline: 9, covers: 2, total: 3, cutoff: "A1" },
            rows: [{ id: "A2", step: "Start the service", a: { score: "PASS", via: "CLI", skipped: true, helped: false, counts: "fail" }, b: plain("PASS", "") }],
          } });
        return route.fulfill({ json: {
          a: side(q.get("a")), b: side(q.get("b")), covers: 1, total: 3, pair: null,
          rows: [
            { id: "A2", step: "Start the service", a: plain("PASS", "CLI"), b: plain("FAIL", "UI") },
            { id: "A3", step: "Stop it", a: { score: "", via: "", skipped: true, helped: false, counts: null }, b: plain("PASS", "MCP") },
          ],
        } });
      }
      throw Error("Unexpected request " + path);
    });
    const headerLayout = () => p.locator("header").evaluate((header) => {
      const rect = (element) => {
        const { x, width } = element.getBoundingClientRect();
        return [x, width];
      };
      return {
        bar: rect(header), menu: rect(header.firstElementChild),
        tabs: [...header.querySelectorAll("nav a")].map(rect),
        controls: ["nav", ".theme-toggle", ".online"].map(
          (selector) => rect(header.querySelector(selector)),
        ),
      };
    });
    await p.goto(base + "/?run=example");
    await p.locator(".current h2").waitFor();
    assert.equal(
      await p.locator(".current h2").innerText(),
      "root Check status.",
    );
    assert.equal(await p.getByText(v.feed[0].text).count(), 0);
    await p.locator(".rowbody").getByText("Check service status").click();
    await p.getByRole("dialog").getByText("Ready", { exact: true }).waitFor();
    await p.keyboard.press("Escape");
    assert(!requests.some(([, path]) => path.includes("evidence")));
    await p.getByText("Text evidence 1", { exact: true }).click();
    await p.getByRole("button", { name: "Release", exact: true }).click();
    await p.getByText(/file or run changed/i).waitFor();
    assert.equal(releases, 1);
    await p.getByRole("button", { name: "Release", exact: true }).click();
    await p.getByText("Cleaned evidence").waitFor();
    await p.keyboard.press("Escape");
    await p.getByText("Text evidence 2", { exact: true }).click();
    await p.getByText("This file is still being written. Open it again in a moment.").waitFor();
    await p.keyboard.press("Escape");
    // The operator's controls: each sends exactly one request for the open row.
    const sent = async (n) => {
      for (let i = 0; i < 100 && controls.length < n; i++) await p.waitForTimeout(20);
      assert.equal(controls.length, n);
    };
    await p.getByText("Note for A1: delivered").first().waitFor();
    // The current card keeps its actions in one menu: no loose buttons until a note box is open.
    for (const name of [/^Show row/, /^Send note/, /^Cancel/]) assert.equal(await p.locator(".current").getByRole("button", { name }).count(), 0);
    await p.getByRole("button", { name: "Current row actions" }).click();
    await p.getByRole("menuitem", { name: "Show row A1" }).waitFor();
    await p.getByRole("menuitem", { name: "Send note to agent" }).click();
    await p.getByLabel("Note to the agent · A1").waitFor();
    assert.equal(await p.locator(".current").getByRole("button", { name: "Cancel" }).count(), 0);
    await p.getByRole("button", { name: "Current row actions" }).click();
    await p.getByRole("menuitem", { name: "Cancel note" }).click();
    await p.getByLabel("Note to the agent · A1").waitFor({ state: "detached" });
    await p.getByRole("button", { name: "Current row actions" }).click();
    await p.getByRole("menuitem", { name: "Send note to agent" }).click();
    await p.getByText("Marks this row as helped.").waitFor();
    await p.getByLabel("Note to the agent · A1").fill("Try the CLI");
    await p.getByRole("button", { name: "Send note", exact: true }).click();
    await sent(1);
    assert.deepEqual(controls[0], { kind: "note", attempt: "A-1", row: "A1", text: "Try the CLI" });
    await p.getByRole("button", { name: "Pause after A1" }).click();
    await sent(2);
    assert.deepEqual(controls[1], { kind: "pause", attempt: "A-1", row: "A1" });
    await p.getByRole("button", { name: "Stop", exact: true }).click();
    await p.getByRole("dialog").getByText(/cannot be resumed/).waitFor();
    await p.getByRole("button", { name: "Stop run" }).click();
    await sent(3);
    assert.deepEqual(controls[2], { kind: "stop", attempt: "A-1", row: "A1" });
    // A confirmation holds the attempt and row it opened for: when the live target moves on, it closes.
    const live = v.controls;
    await p.getByRole("button", { name: "Actions for A1", exact: true }).click();
    await p.getByRole("menuitem", { name: "Skip row" }).click();
    await p.getByRole("dialog").waitFor();
    v.controls = { ...live, target: { attempt: "A-2", row: "A2", paused: false }, stop: { attempt: "A-2", row: "A2" } };
    await p.getByRole("dialog").waitFor({ state: "detached" });
    await p.getByText("Not sent: the agent moved on from A1 before you confirmed.").waitFor();
    assert.equal(controls.length, 3);
    // A note box opened for A-1/A1 no longer sends once the target is A-2, even for the same row ID.
    v.controls = live;
    await p.getByRole("button", { name: "Current row actions" }).waitFor();
    await p.waitForFunction(() => document.querySelector('[aria-label="Pause after A1"]'));
    await p.getByRole("button", { name: "Current row actions" }).click();
    await p.getByRole("menuitem", { name: "Send note to agent" }).click();
    await p.getByLabel("Note to the agent · A1").fill("Late note");
    v.controls = { ...live, target: { attempt: "A-2", row: "A1", paused: false }, stop: { attempt: "A-2", row: "A1" } };
    await p.getByText("The agent moved on from A1.", { exact: false }).waitFor();
    assert.equal(await p.getByRole("button", { name: "Send note", exact: true }).isDisabled(), true);
    assert.equal(controls.length, 3);
    await p.getByRole("button", { name: "Current row actions" }).click();
    await p.getByRole("menuitem", { name: "Cancel note" }).click();
    // Stop stays available with no row target, before the first START or between rows.
    v.controls = { ...live, target: null, stop: { attempt: "A-2", row: "A2" } };
    await p.waitForFunction(() => !document.querySelector('[aria-label="Pause after A1"]:not([disabled])'));
    await p.getByRole("button", { name: "Stop", exact: true }).click();
    await p.getByRole("button", { name: "Stop run" }).click();
    await sent(4);
    assert.deepEqual(controls[3], { kind: "stop", attempt: "A-2", row: "A2" });
    v.controls = live;
    await p.waitForFunction(() => document.querySelector('[aria-label="Pause after A1"]:not([disabled])'));
    await p
      .getByRole("button", { name: "Actions for A1", exact: true })
      .click();
    await p.getByRole("menuitem", { name: "Skip row" }).waitFor();
    await p.getByRole("menuitem", { name: "Your verdict" }).click();
    await p.getByRole("combobox", { name: "Verdict" }).click();
    await p.getByRole("option", { name: "BUG" }).click();
    await p.getByRole("textbox", { name: "Remark" }).fill("The page was blank");
    await p.getByLabel("Picture file").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
    await p.getByText("shot.png", { exact: true }).waitFor();
    // On a phone the form fits the screen and Save stays in reach.
    const form = await p.getByRole("dialog").boundingBox();
    assert(form.x >= 0 && form.x + form.width <= width + 1, "the verdict form fits the width");
    await p.getByRole("button", { name: "Save verdict" }).scrollIntoViewIfNeeded();
    assert(await p.getByRole("button", { name: "Save verdict" }).isVisible());
    await p.getByRole("button", { name: "Save verdict" }).click();
    await p.getByRole("dialog").waitFor({ state: "detached" });
    assert.deepEqual(uploads, [{ row: "A1", run: "run:example" }]);
    assert.deepEqual(verdicts, [{ run: "run:example", row: "A1", verdict: "BUG", remark: "The page was blank", pictures: ["A1-0123456789abcdef.png"] }]);
    // The row's own button says it carries your verdict, after its step text.
    await p.getByRole("button", { name: /^A1\b.+, reviewed, now BUG$/ }).waitFor();
    // Change verdict starts from the current remark and pictures, and keeps the pictures unless removed.
    await p.getByRole("button", { name: "Actions for A1", exact: true }).click();
    await p.getByRole("menuitem", { name: "Change verdict" }).click();
    const remarkBox = p.getByRole("textbox", { name: "Remark" });
    assert.equal(await remarkBox.inputValue(), "The page was blank");
    assert.equal(await remarkBox.getAttribute("maxlength"), "2000");
    await p.getByRole("button", { name: "Remove Your picture 1" }).waitFor();
    await remarkBox.fill("Still blank after a reload");
    await p.getByRole("button", { name: "Save verdict" }).click();
    await p.getByRole("dialog").waitFor({ state: "detached" });
    assert.deepEqual(verdicts[1], { run: "run:example", row: "A1", verdict: "BUG", remark: "Still blank after a reload", pictures: ["A1-0123456789abcdef.png"] });
    // Withdrawing starts with an empty remark of its own.
    await p.getByRole("button", { name: "Actions for A1", exact: true }).click();
    await p.getByRole("menuitem", { name: "Withdraw verdict" }).click();
    assert.equal(await p.getByRole("textbox", { name: "Remark" }).inputValue(), "");
    await p.getByRole("button", { name: "Cancel" }).click();
    await p.getByRole("dialog").waitFor({ state: "detached" });
    await p.getByRole("button", { name: "For later (2)", exact: true }).click();
    await p.getByText("Still blank after a reload").first().waitFor();
    await p.getByText("Not in this checklist").waitFor();
    assert.equal(await p.getByRole("button", { name: "Open Z9" }).count(), 0);
    await p.getByRole("button", { name: "Open A1" }).waitFor();
    // The open button sits whole inside its table, at every width.
    const fits = await p.evaluate(() => {
      const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Open A1");
      const t = b.closest("table").getBoundingClientRect(), r = b.getBoundingClientRect();
      return r.left >= t.left && r.right <= t.right + 1 && b.scrollWidth <= b.clientWidth + 1;
    });
    assert.equal(fits, true, "the Open A1 button is not cut off");
    await p.getByRole("button", { name: "Switch to light mode" }).click();
    await p.getByRole("button", { name: "Switch to dark mode" }).waitFor();
    const runLayout = await headerLayout();
    assert.deepEqual(runLayout.bar, [0, width]);
    assert.deepEqual(runLayout.bar, runLayout.menu);
    assert(Math.abs(runLayout.tabs[0][1] - runLayout.tabs[1][1]) < 1);
    assert(runLayout.controls[2][1] > 0);
    // A run that has ended shows no pause or stop buttons at all.
    v.state = "finished";
    await p.reload();
    await p.getByText("For later", { exact: false }).first().waitFor();
    assert.equal(await p.getByRole("button", { name: "Stop", exact: true }).count(), 0);
    assert.equal(await p.getByRole("button", { name: /^Pause after/ }).count(), 0);
    // The badges wrap inside the page instead of running off its edge.
    const over = await p.evaluate(() => [...document.querySelectorAll(".scorebar .state")].some((e) => e.getBoundingClientRect().right > innerWidth));
    assert.equal(over, false);
    // On a run that is not running, an open row replays its events from the run folder, page by page.
    const trigger = p.locator("#item-A1 button[aria-expanded]").first();
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await p.getByText("Replay first page").waitFor();
    await p.getByRole("button", { name: "Show more" }).click();
    await p.getByText("Replay second page").waitFor();
    assert.equal(await p.getByRole("button", { name: "Show more" }).count(), 0);
    // Your picture opens only on a tap.
    assert.equal(await p.locator('img[alt="Your picture 1 for A1"]').count(), 0);
    await p.getByRole("button", { name: "Your picture 1" }).click();
    await p.locator('img[alt="Your picture 1 for A1"]').waitFor();
    await p.keyboard.press("Escape");
    // A row held by a verdict's chain, with none of its own, says so on its own button.
    const judged = v.rows[0];
    v.rows[0] = { ...judged, review: null, blockedByReview: true };
    await p.reload();
    await p.getByRole("button", { name: /^A1\b.+, blocked by your verdict$/ }).waitFor();
    v.rows[0] = judged;
    v.state = "running";
    // Compare: the first run against its baseline, then against another run, with the rows that differ.
    await p.goto(base + "/?compare&a=example");
    // Against the baseline the pair counts the matched rows only, and a skipped row keeps its penalty.
    await p.getByText("Skipped · PASS written after the skip, not counted · Counts as FAIL").waitFor();
    await p.getByRole("cell", { name: "-7 (stops at A1)", exact: true }).waitFor();
    await p.getByRole("cell", { name: "9", exact: true }).waitFor();
    await p.getByText("Both numbers count the same 2 of 3 rows", { exact: false }).waitFor();
    await p.getByText("Counting stops at A1", { exact: false }).first().waitFor();
    await p.getByText("Whole run:", { exact: false }).waitFor();
    assert.deepEqual(compares.at(-1), ["example", "baseline"]);
    await p.getByRole("combobox", { name: "Second run" }).click();
    await p.getByRole("option", { name: /^codex/ }).click();
    await p.getByText("PASS · CLI").waitFor();
    await p.getByText("FAIL · UI").waitFor();
    await p.getByRole("cell", { name: "Skipped", exact: true }).waitFor();
    await p.getByRole("cell", { name: "1 (stops at A1)", exact: true }).waitFor();
    assert.deepEqual(compares.at(-1), ["example", "other"]);
    assert.match(p.url(), /[?&]b=other/);
    assert.equal(await p.getByText("These runs use different checklists", { exact: false }).count(), 0);
    await p.goto(base + "/?checklists&new");
    await p.locator("header").getByText("Local", { exact: true }).waitFor();
    assert.deepEqual(await headerLayout(), runLayout);
    assert.equal(await p.locator("html").getAttribute("class"), "");
    await p.getByLabel("Checklist name", { exact: true }).fill("Local test");
    await p.getByLabel("Section name", { exact: true }).fill("Install");
    await p.getByLabel("Step", { exact: true }).fill("Start");
    await p.getByLabel("Pass when", { exact: true }).fill("Ready");
    await p.getByRole("button", { name: "Add row", exact: true }).click();
    await p.getByRole("button", { name: "Actions for row A2" }).click();
    await p.getByRole("menuitem", { name: "Remove row" }).click();
    const editorAction = async (name) => {
      await p.getByRole("button", { name: "Editor actions" }).click();
      await p.getByRole("menuitem", { name, exact: true }).click();
    };
    await editorAction("Save");
    await p.getByRole("heading", { name: "Local test" }).waitFor();
    const action = async (name) => {
      await p.getByRole("button", { name: "Checklist actions" }).click();
      await p.getByRole("menuitem", { name, exact: true }).click();
    };
    const draftUrl = p.url();
    await action("Edit checklist");
    await p.getByLabel("Step", { exact: true }).fill("Updated step");
    await editorAction("Save");
    await p.getByText("Updated step", { exact: true }).waitFor();
    assert.equal(p.url(), draftUrl);
    await action("Edit checklist");
    await p.getByLabel("Step", { exact: true }).fill("Separate step");
    await editorAction("Duplicate");
    const dialog = p.getByRole("dialog");
    const nameField = dialog.getByLabel("New checklist name");
    assert.equal(await nameField.inputValue(), "Local test copy");
    await nameField.fill(" LOCAL  test ");
    await dialog.getByRole("button", { name: "Duplicate", exact: true }).click();
    await dialog.getByRole("alert").waitFor();
    await nameField.fill("Separate draft");
    await dialog.getByRole("button", { name: "Duplicate", exact: true }).click();
    await p.getByText("Separate step", { exact: true }).waitFor();
    assert.notEqual(p.url(), draftUrl);
    await p.goto(draftUrl);
    await p.getByText("Updated step", { exact: true }).waitFor();
    await p.goto(base + "/?checklists&open=openldr-ce");
    await action("Edit checklist");
    await editorAction("Save");
    await p.getByRole("alert").filter({ hasText: "already uses that name" }).waitFor();
    await p.getByLabel("Checklist name", { exact: true }).fill("My reference edits");
    await editorAction("Save");
    await p.getByRole("heading", { name: "My reference edits" }).waitFor();
    assert(!p.url().endsWith("open=openldr-ce"));
    await action("Run checklist");
    const bounds = async (label) =>
      p.getByRole("combobox", { name: label, exact: true }).boundingBox();
    const checklist = await bounds("Checklist"), model = await bounds("Model"),
      effort = await bounds("Preferred effort");
    assert(Math.abs(model.width - effort.width) < 1);
    assert.equal(model.x, checklist.x);
    assert(Math.abs(effort.x + effort.width - checklist.x - checklist.width) < 1);
    const panel = await p.locator(".run-setup").boundingBox();
    assert(Math.abs(panel.x * 2 + panel.width - width) < 2);
    assert.equal(await p.locator("main").getByRole("link", { name: "Runs" }).count(), 0);
    // The Start screen: pick section C, see its setup rows, start it reusing the install.
    await p.goto(base + "/");
    await p.getByRole("link", { name: "Start a run" }).click();
    await p.getByRole("heading", { name: "Start a run" }).waitFor();
    await p.getByText("broken cannot be used: settings.json is not valid JSON").waitFor();
    await p.getByRole("combobox", { name: "Checklist" }).click();
    assert.equal(await p.getByRole("option", { name: "broken" }).count(), 0);
    await p.keyboard.press("Escape");
    assert(p.url().endsWith("/?start"));
    // Whole checklist: Reuse is not offered, with its reason; Clean shows what it would remove.
    assert(await p.getByRole("radio", { name: /Reuse/ }).isDisabled());
    await p.getByText("Reuse needs some rows.").waitFor();
    await p.getByText("To start clean, these will be removed:").waitFor();
    await p.getByText("Containers and volumes of compose project site in /home/u/cu-test/site").waitFor();
    await p.getByText("~/cu-test", { exact: true }).waitFor();
    await p.getByText("Containers and volumes of compose project site in /home/u/cu-test/site (volumes: site_db-data, site_logs)").waitFor();
    assert(await p.getByRole("button", { name: "Start run" }).isDisabled());
    if (process.env.TI_SHOTS) await p.screenshot({ path: process.env.TI_SHOTS + "/start-clean-" + width + ".png", fullPage: true });
    // Another checklist: the first one's list and token are gone at once, while its own preview is slow.
    await p.getByRole("combobox", { name: "Checklist" }).click();
    await p.getByRole("option", { name: "Smoke copy" }).click();
    await p.waitForTimeout(400);
    assert.equal(await p.getByText("~/cu-test", { exact: true }).count(), 0, "the first checklist's list is gone");
    assert.equal(await p.getByRole("button", { name: "Remove and start clean" }).count(), 0);
    await p.getByText("/fixture/second", { exact: true }).waitFor();
    // An empty or malformed model holds both actions back, and says why.
    await p.getByLabel("Model", { exact: true }).fill("");
    await p.getByText("Give a model ID").waitFor();
    assert(await p.getByRole("button", { name: "Remove and start clean" }).isDisabled());
    await p.getByLabel("Model", { exact: true }).fill("--bad");
    assert(await p.getByRole("button", { name: "Remove and start clean" }).isDisabled());
    // With a good model again, the dialog lists only the second checklist's plan.
    await p.getByLabel("Model", { exact: true }).fill("claude-sonnet-5-5");
    await p.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "Remove and start clean" && !b.disabled));
    await p.getByRole("button", { name: "Remove and start clean" }).click();
    const second = p.getByRole("dialog");
    await second.getByText("/fixture/second", { exact: true }).waitFor();
    assert.equal(await second.getByText("~/cu-test", { exact: true }).count(), 0);
    await second.getByRole("button", { name: "Cancel" }).click();
    // Only the desktop app in the way: the page says it is not removed and offers no removal.
    await p.getByRole("combobox", { name: "Checklist" }).click();
    await p.getByRole("option", { name: "Desktop app left" }).click();
    await p.getByText("Not removed: " + APP).waitFor();
    if (process.env.TI_SHOTS) await p.screenshot({ path: process.env.TI_SHOTS + "/start-app-" + width + ".png", fullPage: true });
    assert.equal(await p.getByRole("button", { name: "Remove and start clean" }).count(), 0);
    assert(await p.getByRole("button", { name: "Start run" }).isDisabled());
    // An install to remove, but a lock port held elsewhere: the list and the reason show, and no Remove.
    await p.getByRole("combobox", { name: "Checklist" }).click();
    await p.getByRole("option", { name: "Port held elsewhere" }).click();
    await p.getByText("Not removed: " + PORT).waitFor();
    await p.getByText("To start clean, these will be removed:").waitFor();
    if (process.env.TI_SHOTS) await p.screenshot({ path: process.env.TI_SHOTS + "/start-port-" + width + ".png", fullPage: true });
    assert.equal(await p.getByRole("button", { name: "Remove and start clean" }).count(), 0);
    assert(await p.getByRole("button", { name: "Start run" }).isDisabled());
    // The kit run blocks the start too: the reason shows, and no Remove.
    await p.getByRole("combobox", { name: "Checklist" }).click();
    await p.getByRole("option", { name: "Kit run going" }).click();
    await p.getByText(KIT).waitFor();
    assert.equal(await p.getByRole("button", { name: "Remove and start clean" }).count(), 0);
    await p.goto(base + "/?start");
    await p.getByText("To start clean, these will be removed:").waitFor();
    // Remove and start clean: the first confirm meets a changed install, the second removes and starts.
    await p.getByRole("button", { name: "Remove and start clean" }).click();
    const before = previews.length;
    await p.getByRole("dialog").getByRole("button", { name: "Remove and start" }).click();
    await p.getByText("The install changed since you opened this. Check the list again.").waitFor();
    for (let i = 0; i < 40 && previews.length <= before; i++) await p.waitForTimeout(50);
    assert(previews.length > before, "the preview is fetched again after a 409");
    await p.getByRole("button", { name: "Remove and start clean" }).click();
    await p.getByRole("dialog").getByRole("button", { name: "Remove and start" }).click();
    await p.waitForURL(/\?run=example$/);
    assert.deepEqual(removes.map((r) => r.token), ["tok1", "tok1"]);
    assert.deepEqual(removes.map((r) => [r.agent, r.model]), [["claude", "claude-sonnet-5-5"], ["claude", "claude-sonnet-5-5"]]);
    assert.deepEqual(starts.at(-1), { checklist: "openldr-ce", agent: "claude", model: "claude-sonnet-5-5", rows: null, install: "clean" });
    // Some rows: section C brings its setup rows; Reuse then starts just C.
    await p.goto(base + "/?start");
    await p.getByRole("radio", { name: "Some rows" }).click();
    await p.getByRole("button", { name: "C. Users", exact: true }).click();
    await p.getByText("Your rows (2)").waitFor();
    await p.getByText("Setup (3)").waitFor();
    assert.equal((await p.locator(".setup-rows").textContent()).replace(/\s+/g, " ").trim().endsWith("A1 A2 B1"), true);
    assert(Number(await p.locator(".setup-rows").evaluate((e) => getComputedStyle(e).opacity)) < 1);
    await p.getByRole("radio", { name: /Reuse/ }).click();
    await p.getByText(/each setup row is checked first/).waitFor();
    if (process.env.TI_SHOTS) await p.screenshot({ path: process.env.TI_SHOTS + "/start-rows-" + width + ".png", fullPage: true });
    const startButton = p.getByRole("button", { name: "Start run" });
    await p.waitForFunction(() => !document.querySelector(".start-run")?.disabled);
    await startButton.click();
    // While the start waits, the screen says why it can take minutes.
    await p.getByText("Starting. Copying the checkout can take up to 5 minutes.").waitFor();
    if (process.env.TI_SHOTS) await p.screenshot({ path: process.env.TI_SHOTS + "/start-waiting-" + width + ".png", fullPage: true });
    await p.waitForURL(/\?run=example$/);
    assert.deepEqual(starts.at(-1), { checklist: "openldr-ce", agent: "claude", model: "claude-sonnet-5-5", rows: "C", install: "reuse" });
    // Single rows of an opened section; a blocker shows its text and holds Start back.
    await p.goto(base + "/?start");
    await p.getByRole("radio", { name: "Some rows" }).click();
    await p.getByRole("button", { name: "Rows of C" }).click();
    await p.getByRole("checkbox", { name: /C2/ }).click();
    await p.getByText("Your rows (1)").waitFor();
    await p.getByRole("button", { name: "B. Account", exact: true }).click();
    await p.getByText("Not started: the kit run is going: kit run 2026-12-09T09:00:00 is going").waitFor();
    assert(await p.getByRole("button", { name: "Start run" }).isDisabled());
    assert.equal(previews.at(-1).rows, "B, C2");
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the Start screen fits the width");
    // A partial run: its scope under the title, the chosen rows by section, then Setup, then the fold.
    await p.goto(base + "/?run=partial");
    await p.getByText("Partial run · 1 row · 1 setup row · reuse").waitFor();
    await p.getByText("1 of 1 row scored").waitFor();
    await p.getByText("Verdicts are off for this run: it has no operator folder to keep them in.").waitFor();
    const a2 = p.getByRole("button", { name: "Actions for A2" });
    if (await a2.count()) {
      await a2.click();
      assert.equal(await p.getByRole("menuitem", { name: "Your verdict" }).count(), 0);
      await p.keyboard.press("Escape");
    }
    const triggers = await p.locator(".section-body > [data-slot=accordion-item] > h3 button, .section-body > div > h3 button").allTextContents();
    assert.deepEqual(triggers.map((t) => t.replace(/\s+/g, " ").trim()), ["A. Install1 / 1 scored", "Setup1 / 1 scored", "Not in this run (1)1 row"]);
    for (const name of [/^Setup/, /^Not in this run/]) {
      const b = p.getByRole("button", { name });
      if ((await b.getAttribute("aria-expanded")) !== "true") await b.click();
    }
    assert.equal(await p.locator("#item-A1.setup").count(), 1);
    assert.equal(await p.locator("#item-B1.out").count(), 1);
    assert.equal(await p.locator("#item-A2.setup, #item-A2.out").count(), 0);
    assert(Number(await p.locator("#item-A1 .row-title").evaluate((e) => getComputedStyle(e).opacity)) < 1);
    if (process.env.TI_SHOTS) await p.screenshot({ path: process.env.TI_SHOTS + "/partial-" + width + ".png", fullPage: true });
    assert.deepEqual(errors, []);
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await p.close();
    console.log("Passed at " + width + "px");
  }
} finally {
  await browser.close();
}
