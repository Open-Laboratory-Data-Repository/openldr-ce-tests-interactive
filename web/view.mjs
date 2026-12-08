// Small pure helpers for the page, shared with the tests.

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
};

// What a screen reader says for a row square.
export function rowLabel(id, state) {
  return `${id}, ${SPOKEN[state] ?? 'unknown score'}`;
}

export function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function coverageLine(baseline) {
  return `${baseline.label}: ${baseline.score}, compares ${baseline.covers} of ${baseline.total} rows`;
}

// The lines shown above the page when something needs the operator's eye.
export function banners(view) {
  const out = [];
  if (view.state === 'missing') out.push('No kit run found yet. The page updates when one starts.');
  if (view.state === 'stopped') out.push(view.stoppedAt ? `The run stopped: ${view.stoppedAt}` : 'The run stopped.');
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
