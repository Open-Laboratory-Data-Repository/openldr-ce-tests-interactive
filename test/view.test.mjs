import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowLabel, clock, coverageLine, banners, createSelection, openSections, liveCurrent } from '../web/view.mjs';
import { feedTag, feedClock, whenStarted } from '../web/view.mjs';

test('spoken labels', () => {
  assert.equal(rowLabel('C2', 'pass'), 'C2, passed');
  assert.equal(rowLabel('C3', 'open'), 'C3, open');
  assert.equal(rowLabel('C4', 'todo'), 'C4, to do');
  assert.equal(rowLabel('B3', 'bug'), 'B3, bug');
  assert.equal(rowLabel('A8', 'fail'), 'A8, failed');
  assert.equal(rowLabel('X1', 'blocked'), 'X1, blocked');
  assert.equal(rowLabel('E1', 'given'), 'E1, given');
  assert.equal(rowLabel('J1', 'ended'), 'J1, ended, score not written yet');
  assert.equal(rowLabel('J2', 'interrupted'), 'J2, interrupted');
  assert.equal(rowLabel('Q1', 'unknown'), 'Q1, unknown score');
  assert.equal(rowLabel('Q2', 'something new'), 'Q2, unknown score');
});

test('clock', () => {
  assert.equal(clock(372000), '6:12');
  assert.equal(clock(5400000), '1:30:00');
  assert.equal(clock(0), '0:00');
  assert.equal(clock(-5), '0:00');
});

test('coverage', () => {
  assert.equal(coverageLine({ label: 'Dec 4 Claude', score: 2, covers: 2, total: 3 }), 'Dec 4 Claude: 2, compares 2 of 3 rows');
});

test('banners for missing, stopped, finished and past the limit', () => {
  assert.deepEqual(banners({ state: 'missing', current: null }), ['No kit run found yet. The page updates when one starts.']);
  assert.deepEqual(banners({ state: 'stopped', stoppedAt: 'preflight: no release', current: null }), ['The run stopped: preflight: no release']);
  assert.deepEqual(banners({ state: 'stopped', stoppedAt: '', current: null }), ['The run stopped.']);
  assert.deepEqual(banners({ state: 'finished', current: null }), ['The run finished.']);
  assert.deepEqual(banners({ state: 'running', current: { id: 'C3', overLimit: true, limitMs: 900000 } }), ['C3 is past its 15 minute limit.']);
  assert.deepEqual(banners({ state: 'running', current: { id: 'C3', overLimit: false, limitMs: 900000 } }), []);
});

test('a selection token goes stale when another is taken or the dialog closes', () => {
  const sel = createSelection();
  const first = sel.take();
  assert.equal(sel.current(first), true);
  const second = sel.take();
  assert.equal(sel.current(first), false);
  assert.equal(sel.current(second), true);
  sel.drop();
  assert.equal(sel.current(second), false);
});

const SECTIONS = ['A', 'B', 'C', 'D', 'E'].map((letter) => ({ letter, ids: [`${letter}1`, `${letter}2`] }));

test('the open sections are the one holding the row and its neighbours', () => {
  assert.deepEqual([...openSections(SECTIONS, 'C2')], ['B', 'C', 'D']);
  assert.deepEqual([...openSections(SECTIONS, 'A1')], ['A', 'B']);
  assert.deepEqual([...openSections(SECTIONS, 'E1')], ['D', 'E']);
  assert.deepEqual([...openSections(SECTIONS, null)], ['A', 'B']);
  assert.deepEqual([...openSections(SECTIONS, 'Z9')], ['A', 'B']);
});

test('the page moves the clock on from the time the view arrived', () => {
  const c = { id: 'C3', elapsedMs: 60000, limitMs: 900000, overLimit: false };
  assert.deepEqual(liveCurrent(c, 5000), { ...c, elapsedMs: 65000, overLimit: false });
  assert.equal(liveCurrent(c, 840001).overLimit, true);
  assert.equal(liveCurrent(c, 840000).overLimit, false);
  assert.equal(liveCurrent(c, -10).elapsedMs, 60000);
  assert.equal(liveCurrent(null, 5000), null);
  assert.equal(c.elapsedMs, 60000);
});

test('banners show a run folder\'s own banner and its stop reason', () => {
  assert.deepEqual(banners({ state: 'paused', banner: 'The run is paused: the kit run is going: x', current: null }), ['The run is paused: the kit run is going: x']);
  assert.deepEqual(banners({ state: 'stopped', stoppedAt: '', stopReason: 'root row A1', banner: null, current: null }), ['The run stopped: root row A1']);
});

test('a feed line names its kind for the page', () => {
  assert.equal(feedTag('tool'), 'Tool');
  assert.equal(feedTag('result'), 'Result');
  assert.equal(feedTag('say'), 'Agent');
  assert.equal(feedTag('verdict'), 'Score');
  assert.equal(feedTag('odd'), 'odd');
});

test('feed times are local: a UTC event time is moved to this computer\'s clock, a local stamp is kept', () => {
  const d = new Date('2026-12-08T10:00:45.000Z');
  const two = (n) => String(n).padStart(2, '0');
  assert.equal(feedClock('2026-12-08T10:00:45.000Z'), `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`);
  assert.equal(feedClock('2026-12-08T13:00:31'), '13:00:31');
  assert.equal(feedClock('garbage'), '');
});

test('a start time is shown as a local date and minute, and free text stays as written', () => {
  const d = new Date('2026-12-08T10:05:00.000Z');
  const two = (n) => String(n).padStart(2, '0');
  assert.equal(whenStarted('2026-12-08T10:05:00.000Z'), `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`);
  assert.equal(whenStarted('2026-12-08 12:16 EAT'), '2026-12-08 12:16 EAT');
  assert.equal(whenStarted(''), '');
});
import { checklistParts, visibleFeed } from '../web/view.mjs';

test('checklist emphasis and code stay text, including HTML inside a span', () => {
  assert.deepEqual(checklistParts('**root** Run `<img>`.'), [
    { tag: 'strong', text: 'root' }, { text: ' Run ' }, { tag: 'code', text: '<img>' }, { text: '.' },
  ]);
  assert.deepEqual(checklistParts('Unclosed **marker'), [{ text: 'Unclosed **marker' }]);
});

test('a hidden event does not displace useful feed entries', () => {
  const text = 'The agent sent something this page does not show.';
  const say = { kind: 'say', text };
  const tool = { kind: 'tool', label: 'Run check' };
  assert.deepEqual(visibleFeed([{ kind: 'system', text }, say, tool], 2), [say, tool]);
});

import { addSection, blankChecklist, removeRefs, validate, markdown } from '../web/ui/drafts.mjs';

test('draft sections append after the highest allocated ID, including after Z', () => {
  let draft = blankChecklist();
  for(let i=0;i<27;i++) draft=addSection(draft);
  assert.deepEqual(draft.sections.slice(-3).map(s=>s.letter),['Z','AA','AB']);
  draft.sections.pop();
  const next=addSection(draft).sections.at(-1);
  assert.equal(next.letter,'AC');
  assert.equal(next.rows[0].id,'AC1');
});

test('draft removal clears dependencies without renumbering surviving rows',()=>{
 const draft=addSection(blankChecklist());
 draft.name='Install';draft.sections.forEach(s=>{s.title='Test';s.rows[0].step='Run';s.rows[0].pass='Ready'});
 draft.sections[1].rows[0].needs='A1';
 assert.equal(validate(draft),'');
 assert.equal(removeRefs(draft.sections,new Set(['A1']))[1].rows[0].needs,'');
 assert.equal(draft.sections[1].rows[0].needs,'A1');
 draft.sections[0].rows[0].needs='B1';
 assert.match(validate(draft),/earlier row IDs/);
});

test('export keeps root markers, dependencies and escaped pipes',()=>{
 const draft=blankChecklist(),s=draft.sections[0],r=s.rows[0];
 draft.name='Sample';s.title='Check';Object.assign(r,{root:true,step:'Read A | B',pass:'Ready'});
 assert.ok(markdown(draft).includes('| A1 | **root** Read A \\| B | Ready |  |'));
});

import { noteHint, requestLabel, markLabel } from '../web/view.mjs';

test('noteHint says what a note does for each agent', () => {
  assert.equal(noteHint('claude'), 'Marks this row as helped.');
  assert.equal(noteHint('codex'), 'Codex gets it before the next row. It marks that row as helped.');
});

test('requestLabel maps each status to its words', () => {
  assert.equal(requestLabel({ kind: 'skip', row: 'A2', status: 'requested' }), 'Skip A2: requested');
  assert.equal(requestLabel({ kind: 'pause', row: 'A1', status: 'waiting' }), 'Pause after A1: waiting for the row to end');
  assert.equal(requestLabel({ kind: 'note', row: 'A1', status: 'taking' }), 'Note for A1: being applied');
  assert.equal(requestLabel({ kind: 'note', row: 'A1', status: 'delivered' }), 'Note for A1: delivered');
  assert.equal(requestLabel({ kind: 'note', row: 'A1', status: 'not delivered' }), 'Note for A1: not delivered');
  assert.equal(requestLabel({ kind: 'note', row: 'A1', status: 'uncertain' }), 'Note for A1: may not have reached the agent');
  assert.equal(requestLabel({ kind: 'stop', row: 'A1', status: 'applied' }), 'Stop: applied');
  assert.equal(requestLabel({ kind: 'resume', row: 'A1', status: 'refused', reason: 'the run is not paused' }), 'Resume: refused, the run is not paused');
});

test('markLabel names a skipped and a helped row', () => {
  assert.equal(markLabel({ kind: 'skip' }), 'Skipped by the operator');
  assert.equal(markLabel({ kind: 'helped' }), 'Helped by the operator');
});

test('the coverage line puts the unattended number beside the baseline', () => {
  assert.equal(coverageLine({ label: 'Dec 4 Claude', score: 2, unattended: 0, covers: 2, total: 4 }), 'Dec 4 Claude: 2, this run unattended 0, compares 2 of 4 rows');
});

import { rowShown, reviewedLine, reviewSpoken } from '../web/view.mjs';

test('a skipped row shows as skipped, and a verdict written after the skip shows as history', () => {
  assert.deepEqual(rowShown({ state: 'pass', score: 'PASS' }, { kind: 'skip' }), { state: 'skipped', late: 'PASS' });
  assert.deepEqual(rowShown({ state: 'todo', score: '' }, { kind: 'skip' }), { state: 'skipped', late: '' });
  assert.deepEqual(rowShown({ state: 'pass', score: 'PASS' }, { kind: 'helped' }), { state: 'pass', late: '' });
  assert.deepEqual(rowShown({ state: 'fail', score: 'FAIL' }, undefined), { state: 'fail', late: '' });
});

test('a request the ended run never took reads as not taken', () => {
  assert.equal(requestLabel({ kind: 'pause', row: 'A1', status: 'not taken' }), 'Pause after A1: not taken, the run had ended');
});

test('rowLabel speaks the operator verdict and the chain', () => {
  assert.equal(rowLabel('C2', 'pass', { verdict: 'FAIL' }), 'C2, passed, reviewed, now FAIL');
  assert.equal(rowLabel('C3', 'pass', null, true), 'C3, passed, blocked by your verdict');
  assert.equal(rowLabel('C4', 'pass'), 'C4, passed');
});

test('reviewedLine counts reviewed and blocked rows', () => {
  assert.equal(reviewedLine({ reviewedRows: 0, blockedReviewed: [] }), 'No verdicts from you yet');
  assert.equal(reviewedLine({ reviewedRows: 1, blockedReviewed: [] }), '1 row reviewed');
  assert.equal(reviewedLine({ reviewedRows: 2, blockedReviewed: ['A3'] }), '2 rows reviewed · 1 blocked by your verdicts');
  assert.equal(reviewedLine({}), 'No verdicts from you yet');
});

test('the review status a row trigger speaks', () => {
  assert.equal(reviewSpoken({ verdict: 'BUG' }, false), 'reviewed, now BUG');
  assert.equal(reviewSpoken(null, true), 'blocked by your verdict');
  assert.equal(reviewSpoken({ verdict: 'FAIL' }, true), 'reviewed, now FAIL');
  assert.equal(reviewSpoken(null, false), '');
});

import { scopeLine, rowGroups } from '../web/view.mjs';

test('scopeLine names a partial run and is empty for a whole run', () => {
  assert.equal(scopeLine({ scope: { chosen: 5, setup: 8, install: 'reuse' } }), 'Partial run · 5 rows · 8 setup rows · reuse');
  assert.equal(scopeLine({ scope: { chosen: 1, setup: 1, install: 'clean' } }), 'Partial run · 1 row · 1 setup row · clean');
  assert.equal(scopeLine({ scope: null }), '');
});

test('rowGroups keeps sections for a whole run and adds Setup and Not in this run for a partial one', () => {
  const sections = [{ letter: 'A', title: 'Root', ids: ['A1', 'A2'] }, { letter: 'B', title: 'Next', ids: ['B1', 'B2'] }];
  const rows = (scopes) => Object.entries(scopes).map(([id, scope]) => ({ id, scope }));
  assert.deepEqual(rowGroups({ scope: null, sections, rows: rows({ A1: null, A2: null, B1: null, B2: null }) }), sections.map((s) => ({ ...s, kind: 'section' })));
  assert.deepEqual(rowGroups({ scope: { chosen: 1, setup: 2, install: 'clean' }, sections, rows: rows({ A1: 'setup', A2: 'out', B1: 'setup', B2: 'chosen' }) }), [
    { letter: 'B', title: 'Next', ids: ['B2'], kind: 'section' },
    { letter: 'setup', title: 'Setup', ids: ['A1', 'B1'], kind: 'setup' },
    { letter: 'out', title: 'Not in this run (1)', ids: ['A2'], kind: 'out' },
  ]);
});
