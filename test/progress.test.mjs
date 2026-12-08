import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProgress } from '../src/progress.mjs';

const log = [
  '2026-12-08T12:38:48 START C1', '2026-12-08T12:39:04 END C1 PASS',
  '2026-12-08T12:39:04 START C2', '2026-12-08T12:45:00 WAIT C2 page load (curl 200)',
  '2026-12-08T12:46:00 START C3', '',
].join('\n');

test('the latest START with no END is open', () => {
  const p = parseProgress(log);
  assert.deepEqual(p.open, { id: 'C3', startedAt: '2026-12-08T12:46:00' });
  assert.equal(p.rows.get('C1').verdict, 'PASS');
  assert.equal(p.rows.get('C1').endedAt, '2026-12-08T12:39:04');
  assert.equal(p.rows.get('C2').waits, 1);
});

test('a row left without END is listed', () => assert.deepEqual(parseProgress(log).noEnd, ['C2']));

test('RUN-END is kept', () => assert.equal(parseProgress('2026-12-08T20:00:00 RUN-END 170').runEnd, '170'));

test('nothing is open after the last END', () => {
  assert.equal(parseProgress('2026-12-08T12:38:48 START C1\n2026-12-08T12:39:04 END C1 BUG: x').open, null);
  assert.equal(parseProgress('2026-12-08T12:38:48 START C1\n2026-12-08T12:39:04 END C1 BUG: x').rows.get('C1').verdict, 'BUG: x');
});

test('a row started again after its END starts a new entry', () => {
  const p = parseProgress([
    '2026-12-08T10:00:00 START E1', '2026-12-08T10:01:00 END E1 FAIL: x',
    '2026-12-08T11:00:00 START E1',
  ].join('\n'));
  assert.deepEqual(p.rows.get('E1'), { startedAt: '2026-12-08T11:00:00', endedAt: null, verdict: null, waits: 0 });
  assert.deepEqual(p.open, { id: 'E1', startedAt: '2026-12-08T11:00:00' });
});

test('other lines are kept, blank lines dropped', () => {
  const p = parseProgress('free text here\n\n2026-12-08T10:00:00 START A1\n');
  assert.deepEqual(p.lines.map((l) => l.type), ['OTHER', 'START']);
  assert.equal(p.lines[0].text, 'free text here');
});

test('a late END takes the row off the no-END list and keeps the later row open', () => {
  const p = parseProgress([
    '2026-12-08T10:00:00 START A6', '2026-12-08T10:05:00 START A7',
    '2026-12-08T10:09:00 END A6 PASS',
  ].join('\n'));
  assert.deepEqual(p.noEnd, []);
  assert.deepEqual(p.open, { id: 'A7', startedAt: '2026-12-08T10:05:00' });
});

test('a torn END changes nothing and stays as other text', () => {
  const p = parseProgress('2026-12-08T10:00:00 START C1\n2026-12-08T10:01:00 END C1 PA');
  assert.deepEqual(p.open, { id: 'C1', startedAt: '2026-12-08T10:00:00' });
  assert.equal(p.rows.get('C1').endedAt, null);
  assert.equal(p.lines.at(-1).type, 'OTHER');
  assert.equal(parseProgress('2026-12-08T10:00:00 START C1\n2026-12-08T10:01:00 END C1').open.id, 'C1');
});

test('RUN-END needs a whole-number total', () => {
  assert.equal(parseProgress('2026-12-08T20:00:00 RUN-END').runEnd, null);
  assert.equal(parseProgress('2026-12-08T20:00:00 RUN-END unknown').runEnd, null);
  assert.equal(parseProgress('2026-12-08T20:00:00 RUN-END -3').runEnd, '-3');
});
