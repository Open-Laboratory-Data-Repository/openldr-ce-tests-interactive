// Two runs side by side, or a run and its baseline column: their scores, and only the rows that differ.
import { scoreKind } from './results.mjs';

const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const kindOf = (score) => scoreKind(score ?? '');
const viaOf = (via) => String(via ?? '').trim();

// A side as the page shows it: who ran it and its whole-run scores, without its rows.
function sideOf(v) {
  return {
    id: v.id,
    label: v.label ?? '',
    title: v.title ?? '',
    agent: v.agent ?? '',
    model: v.model ?? '',
    startedAt: v.startedAt ?? '',
    state: v.state ?? '',
    scores: v.scores ? { agent: v.scores.agent, unattended: v.scores.unattended, reviewed: v.scores.reviewed, scored: v.scores.scored, total: v.scores.total, cutoff: v.scores.cutoff ?? null } : null,
  };
}

// A run's row as one side of a difference. A skipped row's score is a verdict written after the skip: it is
// history, not counted. counts is the verdict the unattended score gives it ('' past the cutoff), against
// the baseline only.
function rowSide(v, r, withCounts) {
  return {
    score: r?.score ?? '',
    via: r?.via ?? '',
    skipped: Boolean(r && v.scores?.skipped?.includes(r.id)),
    helped: Boolean(r && v.scores?.helped?.includes(r.id)),
    counts: withCounts ? r?.unattended ?? '' : null,
  };
}

// Rows in a's order, then rows only b has. A skipped row is its own kind: it differs from any verdict, and
// sits outside the scored coverage. Otherwise a row differs when its verdict kind differs (PASS and
// "pass, ok" are the same verdict) or its Via differs. covers counts rows scored on both sides.
// A partial run takes part only with its chosen rows: its setup and out-of-scope rows, and rows it does not
// have, add neither coverage nor a difference. total counts only rows both sides take part in. A whole run
// takes part with every row, and with rows it lacks, so two whole runs still list one-sided rows.
const takesPart = (v, r) => (r ? !r.scope || r.scope === 'chosen' : !v.scope);
export function compareRuns(a, b) {
  const byA = new Map(a.rows.map((r) => [r.id, r]));
  const byB = new Map(b.rows.map((r) => [r.id, r]));
  const ids = [...a.rows.map((r) => r.id), ...b.rows.map((r) => r.id).filter((id) => !byA.has(id))]
    .filter((id) => takesPart(a, byA.get(id)) && takesPart(b, byB.get(id)));
  const kind = (v, r) => (r && v.scores?.skipped?.includes(r.id) ? 'skipped' : kindOf(r?.score));
  const rows = [];
  let covers = 0;
  for (const id of ids) {
    const x = byA.get(id);
    const y = byB.get(id);
    const kx = kind(a, x);
    const ky = kind(b, y);
    if (SCORED.includes(kx) && SCORED.includes(ky)) covers += 1;
    const viaDiffers = kx !== 'skipped' && ky !== 'skipped' && viaOf(x?.via) !== viaOf(y?.via);
    if (kx === ky && !viaDiffers) continue;
    rows.push({ id, step: x?.step ?? y?.step ?? '', a: rowSide(a, x, false), b: rowSide(b, y, false) });
  }
  return { a: sideOf(a), b: sideOf(b), pair: null, rows, covers, total: ids.length };
}

// Run v against its baseline column. Both numbers count one set of rows: those whose wording matches and
// that have a baseline verdict, among the rows the agent scored or the operator marked (row.compared). Only
// rows in that set are listed, compared by the verdict the unattended score gives them, so a skipped or
// helped row keeps its penalty. The baseline records no Via.
export function compareWithBaseline(v) {
  const b = v.scores?.baseline ?? {};
  const rows = [];
  for (const r of v.rows) {
    if (!r.compared) continue;
    if ((r.unattended || 'empty') === kindOf(r.baseline)) continue;
    rows.push({
      id: r.id,
      step: r.step,
      a: rowSide(v, r, true),
      b: { score: r.baseline ?? '', via: '', skipped: false, helped: false, counts: null },
    });
  }
  return {
    a: sideOf(v),
    b: { id: 'baseline', label: b.label ?? 'Baseline', title: v.title ?? '', agent: '', model: '', startedAt: '', state: '', scores: null },
    pair: { unattended: b.unattended ?? null, baseline: b.score ?? null, covers: b.covers ?? 0, total: b.total ?? v.rows.length, cutoff: v.scores?.cutoff ?? null },
    rows,
    covers: b.covers ?? 0,
    total: b.total ?? v.rows.length,
  };
}
