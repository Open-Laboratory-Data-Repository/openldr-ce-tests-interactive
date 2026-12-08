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
