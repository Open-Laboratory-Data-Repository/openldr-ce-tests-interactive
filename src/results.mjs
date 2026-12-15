// The kit's results rules (openldr_ce docs/testing/cli-run/results.mjs at cc5160760), ported.
// A results row is "| ID | baseline | score | Via | Note |".
import { readFileSync, writeFileSync } from 'node:fs';
import { cells, unescapeCell, line } from './table.mjs';

const ROW = /^\|\s*([A-Z][0-9]+)\s*\|/;
const KINDS = ['PASS', 'FAIL', 'BUG', 'BLOCKED', 'GIVEN'];

// A score as the tester may write it: in backticks, in bold, in any case.
export function scoreKind(score) {
  const s = score.replace(/[`*]/g, '').trim().toUpperCase();
  if (s === '') return 'empty';
  for (const k of KINDS) if (new RegExp(`^${k}\\b`).test(s)) return k.toLowerCase();
  return 'unknown';
}

// A line is finished when it ends with a pipe that is not escaped; one still being written may not.
const finished = (text) => /(?<!\\)\|\s*$/.test(text);

function rowLines(md) {
  const lines = new Map();
  for (const text of md.split('\n')) {
    const m = text.match(ROW);
    if (m) {
      if (!lines.has(m[1])) lines.set(m[1], []);
      lines.get(m[1]).push({ cells: cells(text), finished: finished(text) });
    }
  }
  return lines;
}

// What is wrong with one row's lines, or null when they make one usable score.
function shapeProblem(found) {
  if (found.length === 0) return 'no line';
  if (found.length > 1) return `${found.length} lines`;
  const { cells: c, finished: done } = found[0];
  if (!done) return 'line not finished';
  if (c.length !== 5) return `${c.length} cells, expected 5`;
  return null;
}

// Scores only from rows with one finished, five-cell line.
export function readScores(md) {
  const scores = new Map();
  for (const [id, found] of rowLines(md)) {
    if (shapeProblem(found)) continue;
    const c = found[0].cells;
    scores.set(id, { score: unescapeCell(c[2]), via: unescapeCell(c[3]), note: unescapeCell(c[4]) });
  }
  return scores;
}

// Everything wrong with the results tables, one line each, in checklist order. The text itself stays in
// the results file: it may hold anything.
export function problems(md, ids) {
  const lines = rowLines(md);
  const out = [];
  for (const id of ids) {
    const found = lines.get(id) ?? [];
    const shape = shapeProblem(found);
    if (shape) { out.push(`${id}: ${shape}`); continue; }
    if (scoreKind(found[0].cells[2]) === 'unknown') out.push(`${id}: unknown score`);
  }
  const known = new Set(ids);
  for (const id of lines.keys()) if (!known.has(id)) out.push(`${id}: not a checklist row`);
  return out;
}

// Rows whose lines a bad edit removed or doubled, put back from the last good copy of the file. On
// 2026-12-11 an agent's sed read \| as "or" and turned all 337 lines into one line repeated, so every
// score was gone and the run stopped. The good copy is the skeleton; every row with one current line
// keeps it, valid or not, because a line the agent wrote badly is the agent's to fix. The "Where a run
// is" values come from the current file when it still has them. Null when no row was lost or doubled,
// or when the good copy cannot supply the row.
export function restoreLostRows(md, good, ids) {
  const now = rowLines(md);
  const lost = ids.filter((id) => (now.get(id) ?? []).length !== 1);
  if (lost.length === 0) return null;
  const was = rowLines(good);
  if (lost.some((id) => (was.get(id) ?? []).length !== 1)) return null;
  const keep = new Map();
  const where = new Map();
  for (const text of md.split('\n')) {
    const m = text.match(ROW);
    if (m && now.get(m[1])?.length === 1) keep.set(m[1], text);
    for (const k of WHERE) {
      if (text.startsWith(`| ${k} |`) && finished(text)) where.set(k, where.has(k) ? null : text);
    }
  }
  const out = good.split('\n').map((text) => {
    const m = text.match(ROW);
    if (m) return keep.get(m[1]) ?? text;
    const k = WHERE.find((w) => text.startsWith(`| ${w} |`));
    return (k && where.get(k)) || text;
  });
  return { md: out.join('\n'), restored: lost };
}

// The "Where a run is" block: label to value.
export function whereRunIs(md) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## Where a run is');
  const out = {};
  if (start < 0) return out;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  const block = (end < 0 ? rest : rest.slice(0, end)).join('\n');
  for (const text of block.split('\n')) {
    if (!text.startsWith('|') || ROW.test(text)) continue;
    const c = cells(text);
    if (c.length < 2 || c[0] === '' || /^-+$/.test(c[0])) continue;
    out[unescapeCell(c[0])] = unescapeCell(c[1]);
  }
  return out;
}

// Lines that may hold a password, key or token. A heuristic, not a guarantee.
export const secretPatterns = [
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{16,}(?![A-Za-z0-9])/, // long mixed run
  /\b(sk|pk|ghp|gho|xox[bpa])[-_][A-Za-z0-9_-]{10,}/, // prefixed keys and tokens
  /\b(password|passwd|secret|token|api[ _-]?key|client secret)\b\s*(is|was|:|=)\s*\S*[0-9!@#$%^&*][^\s|]*/i,
];

export function secretLines(text) {
  return text.split('\n').flatMap((l, i) => {
    const hit = secretPatterns.some((re) => {
      const m = l.match(re);
      // A git commit ID (7 to 40 hex) is not a secret.
      return m && !/^[0-9a-f]{7,40}$/.test(m[0]);
    });
    return hit ? [i + 1] : [];
  });
}

const WHERE = ['Model (exact ID)', 'Started (date, time)', 'Releases', 'Install kind and settings',
  'Preflight', 'Last row done', 'Stopped at (if stopped)', 'Total score', 'PASS / FAIL / BUG / BLOCKED counts'];
const STOPPED = 'Stopped at (if stopped)';

// A new results file: the "Where a run is" block, then one table per section with every score empty.
// The baseline cell stays empty during the run: its notes say how each row was solved.
export function buildResults(checklist) {
  const out = ['# Checklist run through the CLI', '', '## Where a run is', '', '| | Value |', '|---|---|',
    ...WHERE.map((k) => `| ${k} | |`), ''];
  for (const s of checklist.sections) {
    out.push(`## ${s.letter}. ${s.title}`, '', '| ID | Dec 4 Claude | CLI run | Via | Note |',
      '|----|--------------|---------|-----|------|');
    for (const id of s.ids) out.push(`| ${id} | | | | |`);
    out.push('');
  }
  return out.join('\n');
}

// The checklist's one line that points at the earlier goal audit, which names how rows were solved.
const AUDIT_POINTER = /^They come from the goal audit\b.*goal-audit-[0-9-]+\.md/;

// Drops the baseline columns from every table whose header has them, and the pointer to the earlier goal
// audit. The columns are learned from each table's header line only, then applied to all its lines, so a
// data cell that reads "Claude" changes nothing.
export function stripChecklist(md, columns = ['Claude', 'Codex']) {
  let drop = null;
  return md.split('\n').filter((text) => !AUDIT_POINTER.test(text)).map((text) => {
    if (!text.startsWith('|')) { drop = null; return text; }
    const c = cells(text);
    if (drop === null) drop = c.map((x, i) => (columns.includes(x) ? i : -1)).filter((i) => i >= 0);
    if (drop.length === 0) return text;
    return line(c.filter((_, i) => !drop.includes(i)));
  }).join('\n');
}

// Rows whose line is there with an empty score. A row whose line is broken or gone is a problem, not a gap.
export function unscoredIds(md, ids) {
  const scores = readScores(md);
  return ids.filter((id) => scores.has(id) && scoreKind(scores.get(id).score) === 'empty');
}

// The first root row scored FAIL or BUG, or null.
export function rootStop(md, rootIds) {
  const scores = readScores(md);
  return rootIds.find((id) => ['fail', 'bug'].includes(scoreKind(scores.get(id)?.score ?? ''))) ?? null;
}

// A blocked row carries the first unsuccessful prerequisite's original cause.
export function blockedBy(row, scores) {
  for (const need of row.needs) {
    const score = scores.get(need)?.score ?? '';
    const kind = scoreKind(score);
    if (!['fail', 'bug', 'blocked'].includes(kind)) continue;
    const clean = score.replace(/[`*]/g, '').trim();
    if (kind === 'blocked' && /^BLOCKED by \S+ \(.*\)$/i.test(clean)) return clean;
    const why = clean.replace(/^(FAIL|BUG|BLOCKED)\b:?\s*/i, '') || kind.toUpperCase();
    return `BLOCKED by ${need} (${why})`;
  }
  return null;
}

// Read from the "Where a run is" block only, so a row note cannot fake it.
export function stoppedAt(md) {
  return whereRunIs(md)[STOPPED] ?? '';
}

// Fills Stopped at in the results file itself. The runner calls it only once the agent has ended, so no
// one else is writing the file.
export function writeStoppedAt(resultsPath, text) {
  writeFileSync(resultsPath, setStoppedAt(readFileSync(resultsPath, 'utf8'), text));
}

// Fills the Stopped at line of the "Where a run is" block and changes nothing else.
export function setStoppedAt(md, text) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## Where a run is');
  if (start < 0) throw new Error('the results file has no Where a run is block');
  const value = String(text).replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').trim();
  for (let i = start + 1; i < lines.length && !lines[i].startsWith('## '); i += 1) {
    const c = lines[i].startsWith('|') ? cells(lines[i]) : [];
    if (c[0] === STOPPED) { lines[i] = line([STOPPED, value]); return lines.join('\n'); }
  }
  throw new Error('the results file has no Stopped at line');
}

// A cell's text as one table cell: no line breaks, pipes escaped.
const cellText = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').trim();

// Writes one row's score, and its Via and Note when given, and changes nothing else. For a tester that
// is a program: an agent edits the file itself. The row must have exactly one five-cell line.
export function setRowScore(md, id, { score, via, note }) {
  const lines = md.split('\n');
  const found = lines.flatMap((text, i) => (text.match(ROW)?.[1] === id ? [i] : []));
  if (found.length !== 1) throw new Error(`the results file has ${found.length} lines for ${id}`);
  const c = cells(lines[found[0]]);
  if (c.length !== 5) throw new Error(`the results line for ${id} has ${c.length} cells, expected 5`);
  c[2] = cellText(score);
  if (via !== undefined) c[3] = cellText(via);
  if (note !== undefined) c[4] = cellText(note);
  lines[found[0]] = line(c);
  return lines.join('\n');
}

// Fills one line of the "Where a run is" block and changes nothing else.
export function setWhere(md, key, value) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## Where a run is');
  if (start < 0) throw new Error('the results file has no Where a run is block');
  for (let i = start + 1; i < lines.length && !lines[i].startsWith('## '); i += 1) {
    const c = lines[i].startsWith('|') ? cells(lines[i]) : [];
    if (c[0] === key) { lines[i] = line([key, cellText(value)]); return lines.join('\n'); }
  }
  throw new Error(`the results file has no "${key}" line`);
}
