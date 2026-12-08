// Optional browser checks against a running ti serve. All API responses except
// the static page and bundle are intercepted. No real run or release is changed.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const base = process.env.TI_UI_ORIGIN || "http://127.0.0.1:7091";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
});
const row = {
  id: "A1",
  section: "A",
  step: "**root** Check `status`.",
  passWhen: "Service responds.",
  state: "open",
  score: "",
  note: "",
  via: "",
  evidence: [{ ref: "A1-ref", label: "Text evidence 1" }],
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
    baseline: { score: 0, covers: 0, total: 1, label: "Reference" },
  },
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
try {
  for (const width of [390, 1440]) {
    const p = await browser.newPage({ viewport: { width, height: 900 } }),
      errors = [],
      requests = [];
    let releases = 0,
      version = "v1";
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
      if (path.endsWith("/release")) {
        assert.deepEqual(req.postDataJSON(), { run: "fixture-run", version });
        releases++;
        if (releases === 1) version = "v2";
        return route.fulfill({ status: releases === 1 ? 409 : 204 });
      }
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
          body: "event: run\ndata: " + JSON.stringify(v) + "\n\n",
        });
      if (path === "/api/runs/example") return route.fulfill({ json: v });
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
    await p
      .getByRole("button", { name: "Actions for A1", exact: true })
      .click();
    await p.getByRole("menuitem", { name: "Add note" }).click();
    await p.getByRole("textbox", { name: "Review note" }).fill("Review later");
    await p.getByRole("button", { name: "Save note" }).click();
    await p
      .getByRole("button", { name: "Review notes (1)", exact: true })
      .click();
    await p.getByText("Review later").waitFor();
    await p.getByRole("button", { name: "Switch to light mode" }).click();
    await p.getByRole("button", { name: "Switch to dark mode" }).waitFor();
    const runLayout = await headerLayout();
    assert.deepEqual(runLayout.bar, [0, width]);
    assert.deepEqual(runLayout.bar, runLayout.menu);
    assert(Math.abs(runLayout.tabs[0][1] - runLayout.tabs[1][1]) < 1);
    assert(runLayout.controls[2][1] > 0);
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
