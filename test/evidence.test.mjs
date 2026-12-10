import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, symlinkSync, statSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { resolveEvidence, evidenceDecision, rowOf } from '../src/evidence.mjs';
import { createReleases, stateOverlapsKit } from '../src/releases.mjs';
import { tmp } from './helpers.mjs';

const base = tmp();
const root = join(base, 'evidence');
mkdirSync(root);
writeFileSync(join(base, 'outside.txt'), 'secret');
writeFileSync(join(root, 'C3-x.png'), 'png bytes');
writeFileSync(join(root, 'A1-host.txt'), 'host ok');
writeFileSync(join(root, 'A1-run.sh'), 'echo');
mkdirSync(join(root, 'A1-dir.txt'));
symlinkSync(join(base, 'outside.txt'), join(root, 'link.txt'));
symlinkSync(join(root, 'A1-host.txt'), join(root, 'A1-inner.txt'));

test('names that leave the folder give null', () => {
  for (const n of ['../x.txt', '%2e%2e', '/etc/passwd', 'a/b.txt', 'link.txt', '../outside.txt', '', '.hidden.txt'])
    assert.equal(resolveEvidence(root, n), null, n);
});

test('only regular files with a known extension resolve', () => {
  assert.equal(resolveEvidence(root, 'A1-run.sh'), null);
  assert.equal(resolveEvidence(root, 'A1-dir.txt'), null);
  assert.equal(resolveEvidence(root, 'A1-none.txt'), null);
  assert.equal(resolveEvidence(join(base, 'no-such-folder'), 'A1-host.txt'), null);
});

test('a resolved file carries its type and content version', () => {
  const t = resolveEvidence(root, 'A1-host.txt');
  assert.equal(t.name, 'A1-host.txt');
  assert.equal(t.type, 'text');
  assert.equal(t.contentType, 'text/plain; charset=utf-8');
  assert.equal(t.size, 7);
  assert.equal(t.bytes.toString(), 'host ok');
  assert.equal(t.version, createHash('sha256').update('host ok').digest('hex'));
  const i = resolveEvidence(root, 'C3-x.png');
  assert.equal(i.type, 'image');
  assert.equal(i.contentType, 'image/png');
});

test('a release binds to the file version', () => {
  const r = { runId: 'kit', name: 'C3-x.png', version: 'v1' };
  assert.equal(evidenceDecision({ mode: 'held', heldRows: ['C3'], row: 'C3', name: 'C3-x.png', version: 'v1', releases: [r] }), 'serve');
  assert.equal(evidenceDecision({ mode: 'held', heldRows: ['C3'], row: 'C3', name: 'C3-x.png', version: 'v2', releases: [r] }), 'held');
  assert.equal(evidenceDecision({ mode: 'held', heldRows: [], row: 'C3', name: 'C3-x.png', version: 'v2', releases: [] }), 'serve');
  assert.equal(evidenceDecision({ mode: 'strict', heldRows: [], row: 'A1', name: 'A1-a.png', version: 'v9', releases: [] }), 'approval');
  assert.equal(evidenceDecision({ mode: 'strict', heldRows: [], row: 'C3', name: 'C3-x.png', version: 'v1', releases: [r] }), 'serve');
  assert.equal(evidenceDecision({ mode: 'open', heldRows: ['C3'], row: 'C3', name: 'C3-x.png', version: 'v2', releases: [] }), 'serve');
});

test('a release for one file does not free another with the same content', () => {
  const r = { runId: 'kit', name: 'C3-x.png', version: 'v1' };
  assert.equal(evidenceDecision({ mode: 'held', heldRows: ['C3'], row: 'C3', name: 'C3-y.png', version: 'v1', releases: [r] }), 'held');
  assert.equal(evidenceDecision({ mode: 'strict', heldRows: [], row: 'C3', name: 'C3-y.png', version: 'v1', releases: [r] }), 'approval');
});

test('an unknown mode never serves', () => {
  assert.equal(evidenceDecision({ mode: 'opn', heldRows: [], row: 'A1', name: 'A1-a.png', version: 'v1', releases: [] }), 'approval');
});

test('rowOf reads the leading row ID', () => {
  assert.equal(rowOf('C3-x.png'), 'C3');
  assert.equal(rowOf('Y12.txt'), 'Y12');
  assert.equal(rowOf('notes.txt'), null);
});

test('releases are kept in the state folder', () => {
  const dir = join(tmp(), 'state');
  const rel = createReleases(dir);
  const added = rel.add({ runId: 'kit', name: 'C3-x.png', version: 'v1', who: 'local' });
  assert.equal(typeof added.t, 'string');
  assert.equal(rel.list('kit')[0].version, 'v1');
  assert.deepEqual(rel.list('other'), []);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, 'releases.jsonl')).mode & 0o777, 0o600);
  appendFileSync(join(dir, 'releases.jsonl'), '{"torn\n');
  assert.equal(createReleases(dir).list('kit').length, 1);
});

test('a link is refused even when its target is inside the folder', () => {
  assert.equal(resolveEvidence(root, 'A1-inner.txt'), null);
});

test('a file over the size limit is refused', () => {
  assert.equal(resolveEvidence(root, 'A1-host.txt', { maxBytes: 6 }), null);
  assert.equal(resolveEvidence(root, 'A1-host.txt', { maxBytes: 7 }).bytes.toString(), 'host ok');
});

test('an unknown mode needs approval even with a matching release', () => {
  const r = { runId: 'kit', name: 'A1-a.png', version: 'v1' };
  assert.equal(evidenceDecision({ mode: 'opn', heldRows: [], row: 'A1', name: 'A1-a.png', version: 'v1', releases: [r] }), 'approval');
});

test('only complete release records are listed', () => {
  const dir = join(tmp(), 'state');
  const rel = createReleases(dir);
  rel.add({ runId: 'kit', name: 'C3-x.png', version: 'v1', who: 'local' });
  appendFileSync(join(dir, 'releases.jsonl'), 'null\n7\n{"runId":"kit","name":5,"version":"v1","who":"x","t":"y"}\n{"runId":"kit"}\n');
  assert.deepEqual(createReleases(dir).list('kit').map((r) => r.name), ['C3-x.png']);
});

test('a state folder equal to or inside the kit folder is caught, through links too', () => {
  const d = tmp();
  const kit = join(d, 'kit');
  mkdirSync(join(kit, 'evidence'), { recursive: true });
  symlinkSync(kit, join(d, 'kit-link'));
  assert.equal(stateOverlapsKit(kit, kit), true);
  assert.equal(stateOverlapsKit(join(kit, 'state'), kit), true);
  assert.equal(stateOverlapsKit(join(kit, 'evidence', 'a', 'b'), kit), true);
  assert.equal(stateOverlapsKit(join(d, 'kit-link'), kit), true);
  assert.equal(stateOverlapsKit(join(d, 'kit-link', 'state'), kit), true);
  assert.equal(stateOverlapsKit(join(kit, '..', 'kit', 'state'), kit), true);
  assert.equal(stateOverlapsKit(join(d, 'state'), kit), false);
  assert.equal(stateOverlapsKit(join(d, 'kit2'), kit), false);
  assert.equal(stateOverlapsKit(d, kit), false);
});


// A file that grew while it was read is still being written: said so, not "not found".
test('a file that grows while it is read is reported as still being written', () => {
  const root = tmp();
  writeFileSync(join(root, 'A1-shot.png'), 'abcdef');
  const real = (fd) => statSync(join(root, 'A1-shot.png'));
  const smaller = () => ({ ...real(), size: 3, isFile: () => true });
  assert.deepEqual(resolveEvidence(root, 'A1-shot.png', { fstat: smaller }), { growing: true, name: 'A1-shot.png' });
  assert.equal(resolveEvidence(root, 'A1-shot.png').size, 6);
});
