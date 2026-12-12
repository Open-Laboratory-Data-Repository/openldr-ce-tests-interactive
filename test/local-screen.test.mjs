import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, existsSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createScreen } from '../tools/local-agent/screen.mjs';
import { tmp } from './helpers.mjs';

const kit = fileURLToPath(new URL('./fixtures/fake-vscreen.mjs', import.meta.url));
const tess = fileURLToPath(new URL('./fixtures/fake-tesseract.mjs', import.meta.url));
chmodSync(kit, 0o755);
chmodSync(tess, 0o755);

function screen({ tesseract = tess, env = {} } = {}) {
  const dir = tmp();
  const log = join(dir, 'kit.log');
  const s = createScreen({ kit, tesseract, cwd: dir, env: { FAKE_VSCREEN_LOG: log, ...env }, settleMs: 0 });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { s, calls };
}

test('look returns the picture and the words with their places', async () => {
  const { s, calls } = screen();
  const r = await s.look();
  assert.equal(r.error, false, r.text);
  assert.deepEqual([r.picture.width, r.picture.height], [96, 48]);
  assert.match(r.text, /^The screen is 96 x 48\./);
  assert.match(r.text, /^Sign \(20, 14\) {2}in \(39, 14\)$/m);
  assert.match(r.text, /^Cancel \(70, 34\)$/m);
  assert.match(r.text, /^Cancel \(20, 44\)$/m);
  assert.doesNotMatch(r.text, /junk/);
  assert.deepEqual(calls(), [['shot']]);
});

test('a word found once is clicked at its middle, and the screen after it comes back', async () => {
  const { s, calls } = screen();
  await s.look();
  const r = await s.clickText('sign in');
  assert.equal(r.error, false, r.text);
  assert.deepEqual(calls(), [['shot'], ['click', '27', '14'], ['shot']]);
  assert.match(r.text, /^Clicked "sign in" at \(27, 14\)\./);
  assert.ok(r.picture);
  const one = await s.clickText('Sign', { button: 'right' });
  assert.deepEqual(calls().at(-2), ['rclick', '20', '14']);
  assert.equal(one.error, false);
});

test('a word that is there twice is not clicked: both places are listed', async () => {
  const { s, calls } = screen();
  await s.look();
  const r = await s.clickText('Cancel');
  assert.equal(r.error, true);
  assert.match(r.text, /"Cancel" is on the screen 2 times: \(70, 34\), \(20, 44\)\. Use screen_click_at with the one you mean\./);
  assert.deepEqual(calls(), [['shot']]);
});

test('a word that is not there is not clicked', async () => {
  const { s, calls } = screen();
  await s.look();
  const r = await s.clickText('Nowhere');
  assert.equal(r.error, true);
  assert.match(r.text, /"Nowhere" is not among the words read from the screen\. Call screen_look again/);
  assert.deepEqual(calls(), [['shot']]);
  const early = await screen().s.clickText('Sign');
  assert.match(early.text, /Call screen_look first/);
});

test('with no tesseract, look still gives the picture and says the word list is missing', async () => {
  const { s, calls } = screen({ tesseract: '/nonexistent/tesseract' });
  const r = await s.look();
  assert.equal(r.error, false);
  assert.ok(r.picture);
  assert.match(r.text, /The word list is missing: tesseract is not installed\. Use the picture and screen_click_at\./);
  const c = await s.clickText('Sign');
  assert.equal(c.error, true);
  assert.match(c.text, /There is no word list\. Use screen_click_at/);
  assert.deepEqual(calls(), [['shot']]);
});

test('a click by position is checked against the screen, and the button is chosen', async () => {
  const { s, calls } = screen();
  await s.look();
  for (const [x, y] of [[200, 10], [10, 48], [-1, 5], [1.5, 2], ['a', 2]]) {
    const r = await s.clickAt(x, y);
    assert.equal(r.error, true, `${x},${y}`);
    assert.match(r.text, /The screen is 96 x 48/);
  }
  assert.deepEqual(calls(), [['shot']]);
  await s.clickAt(50, 20);
  await s.clickAt(50, 20, { button: 'right' });
  await s.clickAt(50, 20, { button: 'double' });
  assert.deepEqual(calls().filter((c) => c[0] !== 'shot'), [['click', '50', '20'], ['rclick', '50', '20'], ['dclick', '50', '20']]);
  const bad = await s.clickAt(50, 20, { button: 'middle' });
  assert.equal(bad.error, true);
});

test('typing and keys go to the kit as given; a key name is checked', async () => {
  const { s, calls } = screen();
  await s.type('hello world; rm -rf /');
  await s.key('ctrl+shift+l');
  assert.deepEqual(calls().filter((c) => c[0] !== 'shot'), [['type', 'hello world; rm -rf /'], ['key', 'ctrl+shift+l']]);
  const bad = await s.key('Return; reboot');
  assert.equal(bad.error, true);
  assert.equal(calls().filter((c) => c[0] === 'key').length, 1);
});

test('run starts one program through the kit and refuses a shell line', async () => {
  const { s, calls } = screen();
  const r = await s.run('openldr-desktop --flag value');
  assert.equal(r.error, false, r.text);
  assert.deepEqual(calls()[0], ['run', 'openldr-desktop', '--flag', 'value']);
  for (const line of ['a; rm -rf x', 'a | b', 'a && b', 'a $(b)', 'a `b`', 'a > f', 'a\nb', '']) {
    const bad = await s.run(line);
    assert.equal(bad.error, true, line);
  }
  assert.equal(calls().filter((c) => c[0] === 'run').length, 1);
});

test('start and stop go to the kit, and a kit that fails gives its own words back', async () => {
  const { s, calls } = screen();
  assert.match((await s.start()).text, /started on :99/);
  await s.stop();
  assert.deepEqual(calls().map((c) => c[0]), ['start', 'stop']);
  const broken = screen({ env: { FAKE_VSCREEN_FAIL: '1' } });
  const r = await broken.s.look();
  assert.equal(r.error, true);
  assert.match(r.text, /the screen is not running \(vscreen start\)/);
  assert.equal(r.picture, undefined);
});

test('a screen full of words is cut to 150, and the cut is said', async () => {
  const { s } = screen({ env: { FAKE_TESS_MANY: '1' } });
  const r = await s.look();
  assert.equal((r.text.match(/^w\d+ \(/gm) ?? []).length, 150);
  assert.match(r.text, /50 more words were left out/);
});
