import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChecklist } from '../src/checklist.mjs';
import { parseRows, resolveScope, scopeOf } from '../src/scope.mjs';

const HEAD = '| ID | Step | Pass when | Needs | Base |\n|----|------|-----------|-------|------|';
const c = parseChecklist([
  '## A. Install (root)', '', HEAD,
  '| A1 | Prepare. **root** | Ready. | | PASS |',
  '| A2 | Install. **root** | Installed. | A1 | PASS |',
  '', '## B. Account', '', HEAD,
  '| B1 | Sign in. | In. | A2 | PASS |',
  '| B2 | Change it. | Changed. | B1 | PASS |',
  '', '## C. Users', '', HEAD,
  '| C1 | Add a user. | Listed. | B2 | PASS |',
  '| C2 | List users. | Shown. | A2 | PASS |',
].join('\n'));

test('parseRows takes section letters and row IDs', () => {
  assert.deepEqual(parseRows('B', c), { ok: true, chosen: ['B1', 'B2'] });
  assert.deepEqual(parseRows(' C2 , A1 ', c), { ok: true, chosen: ['A1', 'C2'] });
  assert.equal(parseRows('C1, a2', c).ok, false);
  const z = parseRows('Z', c);
  assert.equal(z.ok, false);
  assert.match(z.error, /Z/);
  assert.equal(parseRows('', c).ok, false);
  assert.equal(parseRows(' , ', c).ok, false);
});

test('resolveScope adds every needed row and the roots, in checklist order', () => {
  assert.deepEqual(resolveScope(c, ['C1']), { chosen: ['C1'], setup: ['A1', 'A2', 'B1', 'B2'] });
  assert.deepEqual(resolveScope(c, ['C2']), { chosen: ['C2'], setup: ['A1', 'A2'] });
});

test('a chosen row that is also needed or a root stays chosen, once', () => {
  assert.deepEqual(resolveScope(c, ['A2', 'C2']), { chosen: ['A2', 'C2'], setup: ['A1'] });
  assert.deepEqual(resolveScope(c, ['B2', 'B1']).chosen, ['B1', 'B2']);
  assert.deepEqual(resolveScope(c, c.ids), { chosen: c.ids, setup: [] });
});

test('scopeOf reads a run record', () => {
  assert.equal(scopeOf({}), null);
  assert.equal(scopeOf(null), null);
  const s = scopeOf({ scope: { chosen: ['C1'], setup: ['A1'], install: 'reuse' } });
  assert.equal(s.chosen.has('C1'), true);
  assert.equal(s.setup.has('A1'), true);
  assert.equal(s.install, 'reuse');
});
