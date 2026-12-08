import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { fixtureFolder } from './helpers.mjs';

const openldr = fileURLToPath(new URL('../checklists/openldr-ce', import.meta.url));

test('the OpenLDR checklist has 197 rows and roots A1 to A5', () => {
  const { checklist, settings } = loadChecklistFolder(openldr);
  assert.equal(checklist.ids.length, 197);
  assert.equal(new Set(checklist.ids).size, 197);
  assert.deepEqual(checklist.roots, ['A1', 'A2', 'A3', 'A4', 'A5']);
  assert.equal(checklist.sections.at(-1).letter, 'U');
  assert.equal(settings.timeLimits.E9, 90);
  assert.equal(settings.evidence, 'open');
  assert.equal(checklist.rows.get('A1').baseline.Claude, 'PASS');
});

test('every held row and time limit names a real row', () => {
  const { checklist, settings } = loadChecklistFolder(openldr);
  for (const id of settings.heldRows) assert.ok(checklist.rows.has(id), id);
  for (const id of Object.keys(settings.timeLimits).filter((k) => k !== 'default')) assert.ok(checklist.rows.has(id), id);
});

test('loadChecklistFolder refuses an unknown evidence mode', () => {
  assert.throws(() => loadChecklistFolder(fixtureFolder({ evidence: 'shown' })), /settings\.json.*evidence/);
});

test('loadChecklistFolder refuses a missing key', () => {
  assert.throws(() => loadChecklistFolder(fixtureFolder({ baseline: undefined })), /settings\.json.*baseline/);
});

const bad = [
  ['heldRows is not a list', { heldRows: 'A2' }, /heldRows/],
  ['heldRows names no row', { heldRows: ['A2', 'Q7'] }, /heldRows.*Q7/],
  ['the default time limit is not a positive number', { timeLimits: { default: 0 } }, /timeLimits.*default/],
  ['a time limit names no row', { timeLimits: { default: 15, E9: 90 } }, /timeLimits.*E9/],
  ['a time limit is not a number', { timeLimits: { default: 15, A1: '90' } }, /timeLimits.*A1/],
  ['the name is empty', { name: '' }, /name/],
  ['the baseline column is not in the checklist', { baseline: { column: 'Gemini', label: 'x' } }, /baseline.*Gemini/],
  ['the baseline label is empty', { baseline: { column: 'Claude', label: '' } }, /baseline.*label/],
];
for (const [what, overrides, message] of bad) {
  test(`loadChecklistFolder refuses settings where ${what}`, () => {
    assert.throws(() => loadChecklistFolder(fixtureFolder(overrides)), message);
  });
}
