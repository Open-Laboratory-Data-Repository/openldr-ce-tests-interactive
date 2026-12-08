import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync, appendFileSync, mkdirSync, symlinkSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PICTURE_NAME, REMARK_MAX, pictureKind, savePicture, checkReview, appendReview, readReviews, currentReviews, pictureFile,
} from '../src/reviews.mjs';
import { NOTE_MAX } from '../src/control.mjs';
import { tmp } from './helpers.mjs';

// Small generated pictures: only the signature matters to the checks.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(16, 3)]);
const ids = ['A1', 'A2', 'A3'];

test('pictureKind accepts the three types by signature and refuses a mismatch', () => {
  assert.equal(pictureKind('image/png', PNG), 'png');
  assert.equal(pictureKind('image/jpeg', JPEG), 'jpg');
  assert.equal(pictureKind('image/webp', WEBP), 'webp');
  assert.equal(pictureKind('image/png', JPEG), null);
  assert.equal(pictureKind('image/gif', PNG), null);
  assert.equal(pictureKind('image/webp', Buffer.from('RIFF')), null);
  assert.equal(pictureKind('', PNG), null);
});

test('checkReview refuses an unknown row, a bad verdict, an empty or long remark, four pictures, and a picture of another row or not uploaded', () => {
  const have = new Set(['A1-0123456789abcdef.png', 'A1-0123456789abcde0.png', 'A1-0123456789abcde1.png', 'A1-0123456789abcde2.png', 'A2-0123456789abcdef.png']);
  const opts = { ids, hasPicture: (n) => have.has(n) };
  const ok = { row: 'A1', verdict: 'FAIL', remark: 'wrong page', pictures: [] };
  assert.equal(checkReview(ok, opts).ok, true);
  assert.deepEqual(checkReview({ ...ok, remark: '  wrong page  ' }, opts).review, { row: 'A1', verdict: 'FAIL', remark: 'wrong page', pictures: [] });
  for (const bad of [
    { ...ok, row: 'Z9' },
    { ...ok, row: '../A1' },
    { ...ok, verdict: 'pass' },
    { ...ok, verdict: 'BLOCKED' },
    { ...ok, remark: '   ' },
    { ...ok, remark: 'x'.repeat(2001) },
    { ...ok, pictures: ['A1-0123456789abcdef.png', 'A1-0123456789abcde0.png', 'A1-0123456789abcde1.png', 'A1-0123456789abcde2.png'] },
    { ...ok, pictures: ['A2-0123456789abcdef.png'] },
    { ...ok, pictures: ['A1-fedcba9876543210.png'] },
    { ...ok, pictures: ['../review.jsonl'] },
    { ...ok, pictures: 'A1-0123456789abcdef.png' },
    null,
    [],
  ]) assert.equal(checkReview(bad, opts).ok, false, JSON.stringify(bad));
  assert.equal(checkReview({ ...ok, remark: '界'.repeat(2000) }, opts).ok, true);
  assert.equal(checkReview({ ...ok, pictures: ['A1-0123456789abcdef.png', 'A1-0123456789abcde0.png', 'A1-0123456789abcde1.png'] }, opts).ok, true);
  assert.equal(checkReview({ row: 'A1', verdict: null, remark: 'x', pictures: [] }, opts).ok, true);
  assert.equal(checkReview({ row: 'A1', verdict: null, remark: 'x', pictures: ['A1-0123456789abcdef.png'] }, opts).ok, false);
});

test('appendReview and readReviews keep entries in order, with server who and t', () => {
  const dir = join(tmp(), 'op', 'run');
  const a = appendReview(dir, { row: 'A1', verdict: 'FAIL', remark: 'one', pictures: [], who: 'forged', t: 'forged' }, { who: 'local' });
  appendReview(dir, { row: 'A2', verdict: 'PASS', remark: 'two', pictures: [] }, { who: 'local' });
  const all = readReviews(dir);
  assert.deepEqual(all.map((e) => e.remark), ['one', 'two']);
  assert.equal(all[0].who, 'local');
  assert.notEqual(all[0].t, 'forged');
  assert.match(all[0].t, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(a.id, /^r-[0-9a-f]{8}$/);
  assert.equal(statSync(join(dir, 'review.jsonl')).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('readReviews of a missing folder is empty', () => {
  assert.deepEqual(readReviews(join(tmp(), 'none')), []);
});

test('a torn last line is skipped and the earlier entries stay', () => {
  const dir = tmp();
  appendReview(dir, { row: 'A1', verdict: 'FAIL', remark: 'one', pictures: [] }, { who: 'local' });
  appendReview(dir, { row: 'A2', verdict: 'BUG', remark: 'two', pictures: [] }, { who: 'local' });
  appendFileSync(join(dir, 'review.jsonl'), '{"row":"A1","verd');
  assert.equal(readReviews(dir).length, 2);
  // The next save starts a new line, so it is not lost to the torn one.
  appendReview(dir, { row: 'A3', verdict: 'PASS', remark: 'three', pictures: [] }, { who: 'local' });
  assert.deepEqual(readReviews(dir).map((e) => e.row), ['A1', 'A2', 'A3']);
});

test('currentReviews takes the newest entry per row and drops a withdrawn row', () => {
  const dir = tmp();
  appendReview(dir, { row: 'A1', verdict: 'FAIL', remark: 'one', pictures: [] }, { who: 'local' });
  appendReview(dir, { row: 'A1', verdict: 'BUG', remark: 'changed', pictures: [] }, { who: 'local' });
  appendReview(dir, { row: 'A2', verdict: 'PASS', remark: 'two', pictures: [] }, { who: 'local' });
  appendReview(dir, { row: 'A2', verdict: null, remark: 'take it back', pictures: [] }, { who: 'local' });
  const cur = currentReviews(readReviews(dir));
  assert.deepEqual([...cur.keys()], ['A1']);
  assert.equal(cur.get('A1').verdict, 'BUG');
});

test('savePicture names the file by row and keeps it private', () => {
  const dir = tmp();
  const name = savePicture(dir, 'A1', 'png', PNG);
  assert.match(name, PICTURE_NAME);
  assert.ok(name.startsWith('A1-'));
  assert.equal(statSync(join(dir, 'review', name)).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'review')).mode & 0o777, 0o700);
});

test('pictureFile serves only a named picture and refuses escaping names', () => {
  const dir = tmp();
  const named = savePicture(dir, 'A1', 'png', PNG);
  const unnamed = savePicture(dir, 'A1', 'jpg', JPEG);
  appendReview(dir, { row: 'A1', verdict: 'FAIL', remark: 'see picture', pictures: [named] }, { who: 'local' });
  const entries = readReviews(dir);
  const got = pictureFile(dir, named, entries);
  assert.deepEqual(got.bytes, PNG);
  assert.equal(got.contentType, 'image/png');
  assert.equal(pictureFile(dir, unnamed, entries), null);
  for (const bad of ['../review.jsonl', `${named}/..`, named.replace('.png', '.gif'), '', 'review.jsonl']) {
    assert.equal(pictureFile(dir, bad, entries), null, bad);
  }
});

test('a review folder that is a link is refused', () => {
  const dir = tmp();
  const elsewhere = tmp();
  mkdirSync(join(elsewhere, 'pics'));
  symlinkSync(join(elsewhere, 'pics'), join(dir, 'review'));
  assert.throws(() => savePicture(dir, 'A1', 'png', PNG));
  assert.deepEqual(readdirSync(join(elsewhere, 'pics')), []);
  const name = 'A1-0123456789abcdef.png';
  writeFileSync(join(elsewhere, 'pics', name), PNG);
  assert.equal(pictureFile(dir, name, [{ row: 'A1', verdict: 'FAIL', remark: 'x', pictures: [name], who: 'local', t: 't', id: 'r-1' }]), null);
});

test('a review file that is a link is refused on write', () => {
  const dir = tmp();
  const target = join(tmp(), 'other.jsonl');
  writeFileSync(target, '');
  symlinkSync(target, join(dir, 'review.jsonl'));
  assert.throws(() => appendReview(dir, { row: 'A1', verdict: 'FAIL', remark: 'x', pictures: [] }, { who: 'local' }));
});

test('a remark has the same limit as a note', () => {
  assert.equal(REMARK_MAX, NOTE_MAX);
});
