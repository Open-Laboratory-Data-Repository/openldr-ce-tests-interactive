// The run's three scores from the verdicts in results.md and the operator's marks.
//
// Agent: PASS +1, FAIL -1, BUG and BLOCKED 0. A skipped row is outside it.
// Unattended: what the agent would have scored alone. A helped or skipped row is a FAIL. A row that needs
// one, directly or through other rows, is BLOCKED, unless the agent failed it: then it stays FAIL. A row's
// own mark wins over BLOCKED. A helped or skipped root row ends the count: later rows add nothing.
// Reviewed: the agent score until operator verdicts exist.
// The baseline comparison counts one set of rows for both numbers: rows whose wording matches and that
// have a baseline verdict, among those the agent scored or the operator marked. A marked row keeps its
// penalty there, so a skip never improves the comparison.

import { scoreKind } from './results.mjs';

const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const POINTS = { pass: 1, fail: -1 };

// baseline(id): the baseline verdict text for a row whose wording matches, '' otherwise.
export function computeScores({ ids, rows, scores, marks = [], baseline = () => '' }) {
  const known = new Set(ids);
  const skip = new Set();
  const help = new Set();
  for (const m of marks) {
    if (!known.has(m?.row)) continue;
    if (m.kind === 'skip') skip.add(m.row);
    else if (m.kind === 'helped') help.add(m.row);
  }
  const marked = (id) => skip.has(id) || help.has(id);
  const kindOf = (id) => (scores.has(id) ? scoreKind(scores.get(id).score) : 'empty');

  const counts = { pass: 0, fail: 0, bug: 0, blocked: 0, given: 0 };
  let scored = 0;
  const unattendedKind = new Map();
  const tainted = new Set();
  const blockedUnattended = [];
  let cutoff = null;
  for (const id of ids) {
    const k = kindOf(id);
    if (!skip.has(id) && SCORED.includes(k)) { counts[k] += 1; scored += 1; }

    const needsMarked = (rows.get(id)?.needs ?? []).some((n) => tainted.has(n));
    if (marked(id) || needsMarked) tainted.add(id);
    if (cutoff) continue;
    if (marked(id)) unattendedKind.set(id, 'fail');
    // BLOCKED replaces only a better verdict: a row the agent failed stays FAIL (the operator's ruling), so
    // blocking below a skip or help never raises the score. The root cutoff is a separate rule and can.
    else if (needsMarked && k === 'fail') unattendedKind.set(id, 'fail');
    else if (needsMarked) { unattendedKind.set(id, 'blocked'); blockedUnattended.push(id); }
    else if (SCORED.includes(k)) unattendedKind.set(id, k);
    if (marked(id) && rows.get(id)?.root) cutoff = id;
  }

  const points = (k) => POINTS[k] ?? 0;
  const agent = counts.pass - counts.fail;
  let unattended = 0;
  for (const k of unattendedKind.values()) unattended += points(k);

  const compared = [];
  let comparedUnattended = 0;
  let comparedBaseline = 0;
  for (const id of ids) {
    const b = scoreKind(baseline(id) ?? '');
    if (!SCORED.includes(b)) continue;
    if (!marked(id) && !SCORED.includes(kindOf(id))) continue;
    compared.push(id);
    comparedUnattended += points(unattendedKind.get(id));
    comparedBaseline += points(b);
  }

  return {
    agent,
    unattended,
    reviewed: agent,
    counts,
    skipped: ids.filter((id) => skip.has(id)),
    helped: ids.filter((id) => help.has(id) && !skip.has(id)),
    blockedUnattended,
    unattendedOf: Object.fromEntries(unattendedKind),
    cutoff,
    compared,
    comparedUnattended,
    comparedBaseline,
    scored,
    total: ids.length,
  };
}
