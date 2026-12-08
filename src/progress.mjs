import { scoreKind } from './results.mjs';

// Reads a tester's progress log, one event per line (TESTER-BRIEF.md, section 4):
//   <time> START <row>
//   <time> WAIT <row> <what> (<how checked>)
//   <time> END <row> <verdict>
//   <time> RUN-END <total>
const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\s+(START|WAIT|END|RUN-END)(?:\s+(.*))?$/;
const ID = /^[A-Z][0-9]+$/;
const VERDICTS = ['pass', 'fail', 'bug', 'blocked', 'given'];

export function parseProgress(text) {
  const lines = [];
  const rows = new Map();
  const noEnd = [];
  let open = null;
  let runEnd = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const m = line.match(LINE);
    if (!m) { lines.push({ t: '', type: 'OTHER', row: null, text: line }); continue; }
    const [, t, type, rest = ''] = m;
    // A line still being written (an END without a known verdict, a RUN-END without a total) changes nothing.
    if (type === 'RUN-END') {
      if (!/^-?\d+$/.test(rest.trim())) { lines.push({ t: '', type: 'OTHER', row: null, text: line }); continue; }
      runEnd = rest.trim();
      lines.push({ t, type, row: null, text: runEnd });
      continue;
    }
    const [row, ...words] = rest.split(/\s+/);
    if (!ID.test(row ?? '')) { lines.push({ t, type: 'OTHER', row: null, text: line }); continue; }
    const after = words.join(' ');
    if (type === 'END' && !VERDICTS.includes(scoreKind(after))) {
      lines.push({ t: '', type: 'OTHER', row: null, text: line });
      continue;
    }
    lines.push({ t, type, row, text: after });
    if (type === 'START') {
      if (open && open.id !== row) noEnd.push(open.id);
      rows.set(row, { startedAt: t, endedAt: null, verdict: null, waits: 0 });
      open = { id: row, startedAt: t };
    } else if (type === 'WAIT') {
      if (rows.has(row)) rows.get(row).waits += 1;
    } else {
      const entry = rows.get(row) ?? { startedAt: null, endedAt: null, verdict: null, waits: 0 };
      entry.endedAt = t;
      entry.verdict = after;
      rows.set(row, entry);
      if (open?.id === row) open = null;
    }
  }
  const ended = (id) => rows.get(id)?.endedAt;
  return { lines, rows, open, noEnd: [...new Set(noEnd)].filter((id) => !ended(id)), runEnd };
}
