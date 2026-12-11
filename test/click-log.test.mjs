// Click proof: the browser tool's own log, read and split by row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseSession, markerRow, rowClicks } from '../src/click-log.mjs';

const fixture = readFileSync(fileURLToPath(new URL('./fixtures/click-log/session.md', import.meta.url)), 'utf8');

const block = (tool, args, result = {}) =>
  `### Tool call: ${tool}\n- Args\n\`\`\`json\n${JSON.stringify(args, null, 2)}\n\`\`\`\n- Result\n\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\`\n\n`;
const marker = (row) => block('browser_snapshot', { filename: `${row}-start.md` }, { page: '- Page URL: http://x/\n- Page Title: X' });
const click = (name, url = 'http://x/') => block('browser_click', { element: name, target: 'e1' }, {
  code: `await page.getByRole('button', { name: '${name}' }).click();`,
  page: `- Page URL: ${url}\n- Page Title: X\n- Console: 0 errors, 0 warnings`,
});
const nav = (url) => block('browser_navigate', { url }, { code: `await page.goto('${url}');`, page: `- Page URL: ${url}\n- Page Title: X` });

function runDir(sessions) {
  const dir = mkdtempSync(join(tmpdir(), 'click-log-'));
  for (const [browser, name, text] of sessions) {
    mkdirSync(join(dir, browser, name), { recursive: true });
    writeFileSync(join(dir, browser, name, 'session.md'), text);
  }
  return dir;
}

test('parseSession reads each call', () => {
  const { calls, cut } = parseSession(fixture);
  assert.equal(cut, false);
  assert.deepEqual(calls.map((c) => c.tool), ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_click', 'browser_close']);
  assert.equal(calls[3].code, "await page.getByRole('button', { name: 'Save as dataset' }).click();");
  assert.equal(calls[3].args.element, 'Save as dataset');
});

test('parseSession keeps calls before a cut block', () => {
  const at = fixture.lastIndexOf('### Tool call: browser_click');
  const { calls, cut } = parseSession(fixture.slice(0, at + 60));
  assert.equal(cut, true);
  assert.deepEqual(calls.map((c) => c.tool), ['browser_navigate', 'browser_snapshot', 'browser_click']);
});

test('markerRow reads the row from the snapshot file name', () => {
  assert.equal(markerRow({ tool: 'browser_snapshot', args: { filename: 'A2-start.md' } }), 'A2');
  assert.equal(markerRow({ tool: 'browser_snapshot', args: { filename: 'notes.md' } }), null);
  assert.equal(markerRow({ tool: 'browser_click', args: { filename: 'A2-start.md' } }), null);
});

test('rowClicks splits calls by marker', () => {
  const dir = runDir([['browser', 'session-1', marker('A1') + nav('http://x/a1') + click('One') + marker('A2') + click('Two')]]);
  const r = rowClicks(dir, ['A1', 'A2', 'A3']);
  assert.equal(r.hasLog, true);
  assert.deepEqual(r.rows.get('A1').calls.map((c) => c.element), ['', 'One']);
  assert.deepEqual(r.rows.get('A2').calls.map((c) => c.element), ['Two']);
  assert.equal(r.rows.get('A2').calls[0].browser, 'cu-browser');
  assert.equal(r.rows.get('A2').calls[0].tool, 'browser_click');
  assert.equal(r.rows.get('A2').calls[0].page, '- Page URL: http://x/');
  assert.equal(r.rows.has('A3'), false);
});

test('a resumed session continues the last marked row', () => {
  const dir = runDir([
    ['browser', 'session-1', marker('A1') + click('One') + marker('A2')],
    ['browser', 'session-2', click('After resume')],
  ]);
  assert.deepEqual(rowClicks(dir, ['A1', 'A2']).rows.get('A2').calls.map((c) => c.element), ['After resume']);
});

test('session folders are read in time order, not text order', () => {
  const dir = runDir([
    ['browser', 'session-900', marker('A1') + click('First')],
    ['browser', 'session-1000', click('Second') + marker('A2') + click('Third')],
  ]);
  const r = rowClicks(dir, ['A1', 'A2']);
  assert.deepEqual(r.rows.get('A1').calls.map((c) => c.element), ['First', 'Second']);
  assert.deepEqual(r.rows.get('A2').calls.map((c) => c.element), ['Third']);
});

test('calls before the first marker belong to no row', () => {
  const dir = runDir([['browser', 'session-1', click('Early') + marker('A1') + click('One')]]);
  assert.deepEqual(rowClicks(dir, ['A1']).rows.get('A1').calls.map((c) => c.element), ['One']);
});

test('the second browser is read on its own', () => {
  const dir = runDir([
    ['browser', 'session-1', marker('A1') + click('One') + marker('A2') + click('Two')],
    ['browser-2', 'session-1', marker('A2') + click('Other PC')],
  ]);
  const calls = rowClicks(dir, ['A1', 'A2']).rows.get('A2').calls;
  assert.deepEqual(calls.map((c) => [c.browser, c.element]), [['cu-browser', 'Two'], ['cu-browser-2', 'Other PC']]);
});

test('no click recorded', () => {
  const dir = runDir([['browser', 'session-1', marker('A1') + nav('http://x/') + marker('A2') + click('Two')]]);
  const r = rowClicks(dir, ['A1', 'A2']);
  assert.equal(r.rows.get('A1').clicked, false);
  assert.equal(r.rows.get('A2').clicked, true);
});

test('expected names', () => {
  const renamed = block('browser_click', { element: 'the save button', target: 'e2' }, { code: "await page.getByRole('menuitem', { name: 'Save as dataset' }).click();" });
  const dir = runDir([['browser', 'session-1', marker('A2') + renamed + click('  open  ')]]);
  const r = rowClicks(dir, ['A2', 'A3'], { A2: ['Save as dataset', 'Open', 'Delete'], A3: ['Run'] });
  assert.deepEqual(r.rows.get('A2').notClicked, ['Delete']);
  assert.deepEqual(r.rows.get('A3'), { calls: [], clicked: false, notClicked: ['Run'] });
});

test('no log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'click-log-'));
  mkdirSync(join(dir, 'browser'));
  const r = rowClicks(dir, ['A1'], { A1: ['Run'] });
  assert.equal(r.hasLog, false);
  assert.equal(r.rows.size, 0);
  assert.deepEqual(r.problems, []);
});

test('typed text never shows', () => {
  const typed = block('browser_type', { element: 'Password', target: 'e3', text: 'S3cret!pw' }, { code: "await page.getByRole('textbox', { name: 'Password' }).fill('S3cret!pw');" });
  const form = block('browser_fill_form', { fields: [{ name: 'Token', type: 'textbox', ref: 'e4', value: 'tok-998877' }] }, { code: "await page.getByRole('textbox', { name: 'Token' }).fill('tok-998877');" });
  const upload = block('browser_file_upload', { paths: ['/home/someone/secret.zip'] }, { code: "await fileChooser.setFiles(['/home/someone/secret.zip'])" });
  const dir = runDir([['browser', 'session-1', marker('A1') + typed + form + upload]]);
  const r = rowClicks(dir, ['A1']);
  const all = JSON.stringify([...r.rows]);
  for (const secret of ['S3cret!pw', 'tok-998877', 'secret.zip']) assert.ok(!all.includes(secret), secret);
  assert.deepEqual(r.rows.get('A1').calls.map((c) => c.code), ['', '', '']);
  assert.equal(r.rows.get('A1').calls[0].element, 'Password');
});

test('a cut log adds one problem', () => {
  const dir = runDir([['browser', 'session-1', marker('A1') + click('One') + '### Tool call: browser_click\n- Args\n```json\n{"elem']]);
  const r = rowClicks(dir, ['A1']);
  assert.deepEqual(r.rows.get('A1').calls.map((c) => c.element), ['One']);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /browser\/session-1\/session\.md/);
});

test('the log is read once while unchanged', () => {
  const dir = runDir([['browser', 'session-1', marker('A1') + click('One')]]);
  let reads = 0;
  const read = (p) => { reads += 1; return readFileSync(p, 'utf8'); };
  rowClicks(dir, ['A1'], {}, read);
  rowClicks(dir, ['A1'], {}, read);
  assert.equal(reads, 1);
  appendFileSync(join(dir, 'browser', 'session-1', 'session.md'), click('Two'));
  assert.deepEqual(rowClicks(dir, ['A1'], {}, read).rows.get('A1').calls.map((c) => c.element), ['One', 'Two']);
  assert.equal(reads, 2);
});

test('a browser folder or session folder that is a link is not read', () => {
  const outside = runDir([['browser', 'session-1', marker('A1') + click('Secret', 'http://x/')]]);
  const dir = mkdtempSync(join(tmpdir(), 'click-log-'));
  symlinkSync(join(outside, 'browser'), join(dir, 'browser'));
  mkdirSync(join(dir, 'browser-2'));
  symlinkSync(join(outside, 'browser', 'session-1'), join(dir, 'browser-2', 'session-1'));
  const r = rowClicks(dir, ['A1']);
  assert.equal(r.hasLog, false);
  assert.equal(r.rows.size, 0);
});

test('a URL shown for a call keeps no query or fragment', () => {
  const dir = runDir([['browser', 'session-1', marker('A1')
    + block('browser_navigate', { url: 'http://x/reset?abc123#zz9' }, { code: "await page.goto('http://x/reset?abc123#zz9');", page: '- Page URL: http://x/reset?abc123#zz9\n- Page Title: Reset' })]]);
  const shown = JSON.stringify(rowClicks(dir, ['A1']).rows.get('A1'));
  assert.doesNotMatch(shown, /abc123|zz9/);
  assert.match(shown, /http:\/\/x\/reset/);
});

test('a click with no element name shows the name from its Playwright line', () => {
  const dir = runDir([['browser', 'session-1', marker('A1')
    + block('browser_click', { target: 'f2e9' }, { code: "await page.getByRole('button', { name: 'Sign in' }).click();", page: '- Page URL: http://x/' })]]);
  assert.equal(rowClicks(dir, ['A1']).rows.get('A1').calls[0].element, 'Sign in');
});

test('a page title never reaches the view, since it can repeat typed text', () => {
  const dir = runDir([['browser', 'session-1', marker('A1')
    + block('browser_type', { element: 'Search', target: 'e2', text: 'Sample Orchard' }, { code: "await page.getByRole('textbox', { name: 'Search' }).fill('Sample Orchard');", page: '- Page URL: http://x/find\n- Page Title: Results for Sample Orchard' })
    + block('browser_click', { target: 'e3' }, { code: "await page.getByRole('button', { name: 'Go' }).click();", page: '- Page URL: http://x/find\n- Page Title: Results for Sample Orchard' })]]);
  const shown = JSON.stringify(rowClicks(dir, ['A1']).rows.get('A1'));
  assert.doesNotMatch(shown, /Orchard/);
  assert.match(shown, /http:\/\/x\/find/);
});
