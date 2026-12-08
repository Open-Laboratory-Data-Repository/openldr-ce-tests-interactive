// A partial run's scope: the rows the operator chose, and the setup rows they need. Setup rows are every row
// a chosen row or a root row needs, through Needs to the end, plus every root row. The checklist reader
// already refuses a Needs entry that names no row, a later row or a loop, so the walk needs no such checks.

// "B, C2" -> the rows of section B and row C2, in checklist order. IDs and letters are case-sensitive.
export function parseRows(text, checklist) {
  const words = String(text ?? '').split(',').map((w) => w.trim()).filter(Boolean);
  if (!words.length) return { ok: false, error: 'Name at least one section or row.' };
  const picked = new Set();
  for (const w of words) {
    const section = checklist.sections.find((s) => s.letter === w);
    if (section) section.ids.forEach((id) => picked.add(id));
    else if (checklist.rows.has(w)) picked.add(w);
    else return { ok: false, error: `${w} is not a section or row of this checklist.` };
  }
  return { ok: true, chosen: checklist.ids.filter((id) => picked.has(id)) };
}

export function resolveScope(checklist, chosen) {
  const mine = new Set(chosen);
  const needed = new Set(checklist.roots);
  const stack = [...mine, ...checklist.roots];
  while (stack.length) {
    for (const n of checklist.rows.get(stack.pop())?.needs ?? []) {
      if (!needed.has(n)) { needed.add(n); stack.push(n); }
    }
  }
  return {
    chosen: checklist.ids.filter((id) => mine.has(id)),
    setup: checklist.ids.filter((id) => needed.has(id) && !mine.has(id)),
  };
}

// The run record's scope as sets, or null for a whole run.
export function scopeOf(record) {
  const s = record?.scope;
  if (!s || !Array.isArray(s.chosen)) return null;
  return { chosen: new Set(s.chosen), setup: new Set(s.setup ?? []), install: s.install === 'reuse' ? 'reuse' : 'clean' };
}
