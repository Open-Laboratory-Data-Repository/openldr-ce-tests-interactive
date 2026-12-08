// The run's three scores from the verdicts in results.md and the operator's marks.
//
// Agent: PASS +1, FAIL -1, BUG and BLOCKED 0. A skipped row is outside it.
// Unattended: what the agent would have scored alone. A helped or skipped row is a FAIL. A row that needs
// one, directly or through other rows, is BLOCKED, unless the agent failed it: then it stays FAIL. A row's
// own mark wins over BLOCKED. A helped or skipped root row ends the count: later rows add nothing.
// Reviewed: the agent score with the operator's verdicts in place of the agent's, on any row, skipped ones
// too. A chain starts where the operator turned a row into FAIL (the agent had not failed it): a row with no
// operator verdict that needs it, directly or through other rows, is BLOCKED if the agent scored it PASS,
// BUG or GIVEN. An agent FAIL there stays FAIL, so blocking never raises the score. A row with the
// operator's own verdict keeps it and is not chained unless it starts a chain.
// The baseline comparison counts one set of rows for both numbers: rows whose wording matches and that
// have a baseline verdict, among those the agent scored or the operator marked. A marked row keeps its
// penalty there, so a skip never improves the comparison.

import { scoreKind } from './results.mjs';

const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const POINTS = { pass: 1, fail: -1 };

// baseline(id): the baseline verdict text for a row whose wording matches, '' otherwise.
// counted: for a partial run, the chosen rows. Counts, totals, the three scores and the comparison cover only
// them. The chains here still walk every row, so an operator mark or verdict on a setup row still blocks the
// chosen rows below it. A setup row the agent scores FAIL or BUG blocks them as in a whole run: the tester
// writes BLOCKED by that row, as the checklist says; these scores keep the verdicts as written. null: all.
export function computeScores({ ids, rows, scores, marks = [], baseline = () => '', reviews = new Map(), counted = null }) {
  const known = new Set(ids);
  const isCounted = (id) => !counted || counted.has(id);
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
    if (isCounted(id) && !skip.has(id) && SCORED.includes(k)) { counts[k] += 1; scored += 1; }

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
  for (const [id, k] of unattendedKind) if (isCounted(id)) unattended += points(k);

  const reviewedOf = {};
  const blockedReviewed = [];
  const chained = new Set();
  for (const id of ids) {
    const own = reviews.get(id);
    const k = kindOf(id);
    if (own) {
      reviewedOf[id] = own;
      if (own === 'fail' && k !== 'fail') chained.add(id);
      continue;
    }
    const below = (rows.get(id)?.needs ?? []).some((n) => chained.has(n));
    if (below) chained.add(id);
    if (skip.has(id) || !SCORED.includes(k)) continue;
    if (below && ['pass', 'bug', 'given'].includes(k)) { reviewedOf[id] = 'blocked'; blockedReviewed.push(id); }
    else reviewedOf[id] = k;
  }
  let reviewed = 0;
  const reviewedCounted = Object.keys(reviewedOf).filter(isCounted);
  for (const id of reviewedCounted) reviewed += points(reviewedOf[id]);

  const compared = [];
  let comparedUnattended = 0;
  let comparedBaseline = 0;
  for (const id of ids) {
    if (!isCounted(id)) continue;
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
    reviewed,
    reviewedScored: reviewedCounted.length,
    reviewedOf,
    blockedReviewed,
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
    total: counted ? ids.filter(isCounted).length : ids.length,
  };
}
