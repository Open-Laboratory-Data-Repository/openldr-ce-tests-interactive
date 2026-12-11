// Click proof: the browser tool's own log of each call, split by checklist row. Read only.
// tools/cu-browser runs @playwright/mcp with --save-session, so each browser writes
// {{RUN}}/browser/session-<ms>/session.md and {{RUN}}/browser-2/session-<ms>/session.md, one per agent
// session. The tool writes these, not the agent. The log has no times, so the agent marks each row with
// a snapshot saved as <row>-start.md (brief section 7); a row's calls are those after its marker.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readRegular } from './run-view.mjs';
import { cleanText } from './clean.mjs';

const BROWSERS = [['browser', 'cu-browser'], ['browser-2', 'cu-browser-2']];
const MARKER = /^([A-Z][0-9]+)-start\.md$/;
const CLICKS = new Set(['browser_click', 'browser_select_option']);
// Calls whose code or arguments hold what was typed or sent: their code is never shown.
const HIDDEN_CODE = new Set(['browser_type', 'browser_fill_form', 'browser_file_upload', 'browser_evaluate', 'browser_run_code']);

// The JSON in the fenced block after a "- Args" or "- Result" line, or undefined when it is not there.
function fenced(text, label) {
  const at = text.indexOf(`\n- ${label}\n\`\`\`json\n`);
  if (at < 0) return undefined;
  const from = at + label.length + 12;
  const end = text.indexOf('\n```', from);
  if (end < 0) return undefined;
  try { return JSON.parse(text.slice(from, end)); } catch { return undefined; }
}

// Each call in a session.md. A block that does not parse (the browser still writing, or a damaged file)
// ends the reading: the calls before it are kept and cut is true.
export function parseSession(text) {
  const calls = [];
  const blocks = String(text).split('### Tool call: ').slice(1);
  for (const block of blocks) {
    const nl = block.indexOf('\n');
    const tool = (nl < 0 ? block : block.slice(0, nl)).trim();
    const args = fenced(`\n${block.slice(nl + 1)}`, 'Args');
    const result = fenced(`\n${block.slice(nl + 1)}`, 'Result');
    if (!tool || args === undefined || result === undefined) return { calls, cut: true };
    calls.push({
      tool,
      args: args ?? {},
      code: typeof result?.code === 'string' ? result.code : null,
      page: typeof result?.page === 'string' ? result.page : null,
    });
  }
  return { calls, cut: false };
}

export function markerRow(call) {
  if (call?.tool !== 'browser_snapshot') return null;
  return MARKER.exec(String(call.args?.filename ?? ''))?.[1] ?? null;
}

// Parsed logs, by path, while the file's size and mtime stay the same: the page asks for the view every
// few seconds, and a long run's log can be tens of megabytes.
const cache = new Map();

function sessionFolders(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  const num = (n) => Number(n.slice('session-'.length));
  return names.filter((n) => n.startsWith('session-'))
    .sort((a, b) => (Number.isFinite(num(a)) && Number.isFinite(num(b)) ? num(a) - num(b) : a.localeCompare(b)));
}

function readLog(path, read, problems, label) {
  let st;
  try { st = statSync(path); } catch { return null; }
  const hit = cache.get(path);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    if (hit.cut) problems.push(`${label}: the last call is cut off or damaged`);
    return hit.calls;
  }
  let text;
  try { text = read(path); } catch { problems.push(`${label}: could not be read`); return null; }
  const { calls, cut } = parseSession(text);
  cache.set(path, { size: st.size, mtimeMs: st.mtimeMs, calls, cut });
  if (cut) problems.push(`${label}: the last call is cut off or damaged`);
  return calls;
}

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const locatorName = (code) => /\{\s*name:\s*'((?:[^'\\]|\\.)*)'/.exec(code ?? '')?.[1] ?? '';

function shown(browser, call) {
  const firstTwo = (call.page ?? '').split('\n').slice(0, 2).join('\n');
  return {
    browser,
    tool: call.tool,
    element: cleanText(typeof call.args.element === 'string' ? call.args.element : ''),
    code: HIDDEN_CODE.has(call.tool) ? '' : cleanText(call.code ?? ''),
    page: cleanText(firstTwo),
  };
}

// dir: the run folder. ids: the checklist rows. expected: the settings' clicks, row -> button names.
// rows holds a row with a marker or with expected names, and only when the run has a browser log.
export function rowClicks(dir, ids, expected = {}, read = readRegular) {
  const problems = [];
  const known = new Set(ids);
  const found = new Map();
  let hasLog = false;
  for (const [folder, browser] of BROWSERS) {
    let row = null;
    for (const name of sessionFolders(join(dir, folder))) {
      const label = `${folder}/${name}/session.md`;
      const calls = readLog(join(dir, folder, name, 'session.md'), read, problems, label);
      if (calls === null) continue;
      hasLog = true;
      for (const call of calls) {
        const marked = markerRow(call);
        if (marked) {
          row = known.has(marked) ? marked : null;
          if (row && !found.has(row)) found.set(row, []);
          continue;
        }
        if (row) found.get(row).push({ call, shown: shown(browser, call) });
      }
    }
  }
  const rows = new Map();
  if (!hasLog) return { hasLog, rows, problems };
  for (const id of ids) {
    const entries = found.get(id);
    const names = Array.isArray(expected[id]) ? expected[id] : [];
    if (!entries && names.length === 0) continue;
    const clicks = (entries ?? []).filter((e) => CLICKS.has(e.call.tool));
    const hit = (want) => clicks.some((e) => same(String(e.call.args.element ?? ''), want) || same(locatorName(e.call.code), want));
    rows.set(id, {
      calls: (entries ?? []).map((e) => e.shown),
      clicked: clicks.length > 0,
      notClicked: names.filter((want) => !hit(want)),
    });
  }
  return { hasLog, rows, problems };
}
