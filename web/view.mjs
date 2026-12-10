// Small pure helpers for the page, shared with the tests.

// How long ti run may take to check and clone before it prints its run folder. The server's start limit and
// the page's wait text both read it, so they cannot disagree.
export const CLONE_MS = 300000;
export const CLONE_MINUTES = CLONE_MS / 60000;

const SPOKEN = {
  pass: 'passed',
  fail: 'failed',
  bug: 'bug',
  blocked: 'blocked',
  given: 'given',
  todo: 'to do',
  open: 'open',
  ended: 'ended, score not written yet',
  interrupted: 'interrupted',
  out: 'not in this run',
};

// What the operator's own verdict adds to a row, as spoken text. Empty when it adds nothing.
export function reviewSpoken(review = null, blocked = false) {
  return review?.verdict ? `reviewed, now ${review.verdict}` : blocked ? 'blocked by your verdict' : '';
}

export function rowLabel(id, state, review = null, blocked = false) {
  const own = reviewSpoken(review, blocked);
  return `${id}, ${SPOKEN[state] ?? 'unknown score'}${own ? `, ${own}` : ''}`;
}

// The line under the Reviewed score.
export function reviewedLine(scores) {
  const n = scores?.reviewedRows ?? 0;
  const m = scores?.blockedReviewed?.length ?? 0;
  if (!n) return 'No verdicts from you yet';
  return `${n} row${n === 1 ? '' : 's'} reviewed${m ? ` · ${m} blocked by your verdicts` : ''}`;
}

export function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function coverageLine(baseline) {
  const run = Number.isFinite(baseline.unattended) ? `, this run unattended ${baseline.unattended}` : '';
  return `${baseline.label}: ${baseline.score}${run}, compares ${baseline.covers} of ${baseline.total} rows`;
}

// What a note sent to the agent does. Claude reads it at once; Codex gets it when it asks for the next row.
export function noteHint(agent) {
  return agent === 'codex' ? 'Codex gets it before the next row. It marks that row as helped.' : 'Marks this row as helped.';
}

const STATUS_WORDS = {
  requested: 'requested',
  taking: 'being applied',
  waiting: 'waiting for the row to end',
  applied: 'applied',
  delivered: 'delivered',
  'not delivered': 'not delivered',
  uncertain: 'may not have reached the agent',
  refused: 'refused',
  'not taken': 'not taken, the run had ended',
};

// One request from the page, as the operator reads it: what was asked and where it stands. A completed
// write to the agent's input shows as delivered; that is not the agent's own acknowledgement.
export function requestLabel(r) {
  const what = { pause: `Pause after ${r.row}`, resume: 'Resume', stop: 'Stop', skip: `Skip ${r.row}`, note: `Note for ${r.row}` }[r.kind] ?? r.kind;
  const words = STATUS_WORDS[r.status] ?? r.status;
  return `${what}: ${words}${r.status === 'refused' && r.reason ? `, ${r.reason}` : ''}`;
}

export function markLabel(m) {
  return m.kind === 'skip' ? 'Skipped by the operator' : 'Helped by the operator';
}

// The lines shown above the page when something needs the operator's eye.
export function banners(view) {
  const out = [];
  if (view.state === 'missing') out.push('No kit run found yet. The page updates when one starts.');
  // A run folder's own banner (paused, failed, runner gone) comes first; it already says the state.
  if (view.banner) out.push(view.banner);
  else if (view.state === 'stopped') {
    const why = view.stoppedAt || view.stopReason;
    out.push(why ? `The run stopped: ${why}` : 'The run stopped.');
  }
  if (view.state === 'finished') out.push('The run finished.');
  if (view.current?.overLimit) out.push(`${view.current.id} is past its ${Math.round(view.current.limitMs / 60000)} minute limit.`);
  return out;
}

// One live selection at a time. An answer that arrives for an older one is dropped.
export function createSelection() {
  let live = 0;
  return {
    take: () => ++live,
    current: (token) => token === live,
    drop: () => { live += 1; },
  };
}

// The sections shown open: the one holding the given row, and the one on each side.
// With no such row, the first two.
export function openSections(sections, id) {
  let at = sections.findIndex((s) => s.ids.includes(id));
  if (at < 0) at = 0;
  return new Set(sections.slice(Math.max(0, at - 1), at + 2).map((s) => s.letter));
}

// The open row as it stands now: the view's clock moved on by the time since the view arrived.
export function liveCurrent(current, sinceMs) {
  if (!current) return null;
  const elapsedMs = current.elapsedMs + Math.max(0, sinceMs);
  return { ...current, elapsedMs, overLimit: elapsedMs > current.limitMs };
}

const FEED_TAGS = { log: 'Log', system: 'Runner', say: 'Agent', tool: 'Tool', result: 'Result', verdict: 'Score' };

// The tag a feed line shows for its kind.
export function feedTag(kind) {
  return FEED_TAGS[kind] ?? kind;
}

const two = (n) => String(n).padStart(2, '0');
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

// A feed time as this computer's clock. Run folder events carry UTC times; the kit's log lines carry
// local stamps already.
export function feedClock(t) {
  const s = String(t ?? '');
  if (UTC_TIME.test(s)) {
    const d = new Date(s);
    return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  }
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s) ? s.slice(11, 19) : '';
}

// When a run started, as a local date and minute. The kit writes its own free text, which stays as it is.
export function whenStarted(t) {
  const s = String(t ?? '');
  if (!UTC_TIME.test(s)) return s;
  const d = new Date(s);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
// Only checklist emphasis and inline code are interpreted. All content stays text.
export function checklistParts(text = '') {
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(/\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*/g)) {
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push(match[1] === undefined ? { tag: 'strong', text: match[2] } : { tag: 'code', text: match[1] });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}

export function visibleFeed(feed, limit) {
  return feed.filter(e => !(e.kind === 'system' && e.text === 'The agent sent something this page does not show.')).slice(0, limit);
}

// How a row shows beside the operator's mark. A skipped row is out of the score, so it shows as skipped;
// a verdict the agent wrote anyway is kept as history (late), not as the row's state.
export function rowShown(row, mark) {
  if (mark?.kind !== 'skip') return { state: row.state, late: '' };
  return { state: 'skipped', late: row.score || '' };
}

const rowsWord = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

// The line under a partial run's title; empty for a whole run.
export function scopeLine(view) {
  const sc = view?.scope;
  if (!sc) return '';
  return ['Partial run', rowsWord(sc.chosen, 'row'), rowsWord(sc.setup, 'setup row'), sc.install].join(' · ');
}

// The groups the run page lists rows in. A whole run: its sections. A partial run: its sections with only the
// chosen rows, then a Setup group, then a "Not in this run" fold; empty groups are left out.
export function rowGroups(view) {
  if (!view.scope) return view.sections.map((s) => ({ ...s, kind: 'section' }));
  const scopeOf = new Map(view.rows.map((r) => [r.id, r.scope]));
  const of = (kind) => view.sections.flatMap((s) => s.ids).filter((id) => scopeOf.get(id) === kind);
  const setup = of('setup');
  const out = of('out');
  return [
    ...view.sections.map((s) => ({ ...s, ids: s.ids.filter((id) => scopeOf.get(id) === 'chosen'), kind: 'section' })).filter((s) => s.ids.length),
    ...(setup.length ? [{ letter: 'setup', title: 'Setup', ids: setup, kind: 'setup' }] : []),
    ...(out.length ? [{ letter: 'out', title: `Not in this run (${out.length})`, ids: out, kind: 'out' }] : []),
  ];
}
