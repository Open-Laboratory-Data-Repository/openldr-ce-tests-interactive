// What one try of a section needs: its prompt, its wall-clock limit and its MCP config. A port of the
// kit's section.mjs (openldr_ce cc5160760, docs/testing/cli-run), reading the run folder's pinned copies.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseChecklist } from './checklist.mjs';
import { unscoredIds } from './results.mjs';
import { fill } from './run-folder.mjs';
import { expandHome } from './paths.mjs';

// The section's text from the checklist, its tables cut to ID, Step (or Goal), Pass when and Needs.
export function sectionRows(md, letter) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## ${letter}. `));
  if (start < 0) return '';
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    if (!line.startsWith('|')) { out.push(line); continue; }
    const cells = line.trim().split(/(?<!\\)\|/).slice(1, 5);
    out.push(`|${cells.join('|')}|`);
  }
  return out.join('\n').trim();
}

// template: the run's pinned section-prompt.md. checklistMd: the run's checklist copy (no earlier scores).
// notes: the run settings' start, resume and resumeExtra notes. tried: an earlier try of this section began.
// skippedRows: rows the operator skipped, left out of the rows to do. skipped: the row skipped just now, and
// note: the operator's note for this try; each adds one line after the section note.
// scope: a partial run's { chosen, setup, install } as arrays (the run record's field), or null for a whole run.
// Only its rows are to do; its setup rows are named, with the reuse rule when the install is reused. reuseNote
// replaces the start note of the run's first section when the install is reused.
export function sectionPrompt({ dir, template, checklistMd, notes = {}, letter, resultsMd, tried, skippedRows = [], skipped, note: operatorNote, scope = null, reuseNote = '', repair = [] }) {
  const checklist = parseChecklist(checklistMd);
  const section = checklist.sections.find((s) => s.letter === letter);
  if (!section) throw new Error(`no section ${letter} in the checklist`);
  const inScope = scope ? new Set([...scope.chosen, ...(scope.setup ?? [])]) : null;
  const rowsHere = inScope ? section.ids.filter((id) => inScope.has(id)) : section.ids;
  // repair: results problems in rows an earlier try scored. The agent fixes their lines; they are not rows to score.
  const todo = unscoredIds(resultsMd, rowsHere).filter((id) => !skippedRows.includes(id));
  const repairOnly = repair.length > 0 && todo.length === 0;
  const resumed = todo.length > 0 && (todo.length < rowsHere.length || tried);
  const reuse = scope?.install === 'reuse';
  const firstSection = inScope ? checklist.ids.find((id) => inScope.has(id)) : null;
  const runStartsHere = Boolean(firstSection) && checklist.rows.get(firstSection).section === letter;
  const startNote = reuse ? (runStartsHere ? reuseNote : '') : (notes.start?.[letter] ?? '');
  // Under reuse the section A extras (the preflight) do not apply; the reuse note stands in for them.
  const resumeExtra = reuse ? (runStartsHere && reuseNote ? `\n\n${reuseNote}` : '') : (notes.resumeExtra?.[letter] ?? '');
  const setupHere = todo.filter((id) => (scope?.setup ?? []).includes(id));
  const setupLine = !setupHere.length ? ''
    : reuse
      ? `Setup rows: ${setupHere.join(', ')}. For each, first check its "Pass when" without doing the step. If it holds, write GIVEN with what you checked. If not, do the row as written and score it.`
      : `Setup rows: ${setupHere.join(', ')}. They are not scored for this run's scope; do them as written.`;
  const extra = [
    setupLine,
    ...(skipped ? [`The operator skipped ${skipped}. Leave it and go on with the next row.`] : []),
    ...(operatorNote ? [`A note from the operator: ${operatorNote}`] : []),
  ];
  const repairLine = repair.length
    ? `The results file has problems in rows you scored: ${repair.join('; ')}. Fix each line: one line of five cells ending with " |", keeping a valid score; rewrite an unknown score from what you saw, starting with PASS, FAIL, BUG or BLOCKED. Do not redo a row's work to fix its line. ${repairOnly ? 'Then stop: there are no rows to score.' : 'Fix them before you score the rows listed above.'}`
    : '';
  // A repair-only try does no row's work, so it gets none of the start, resume or setup notes.
  const note = repairOnly ? repairLine : [resumed
    ? fill(notes.resume ?? '', { FIRST: todo[0] }) + resumeExtra
    : startNote, ...extra, repairLine].filter(Boolean).join('\n\n');
  const values = {
    RUN: dir,
    RESULTS: join(dir, 'results.md'),
    CHECKLIST: join(dir, 'checklist.md'),
    SECTION: `${section.letter}. ${section.title}`,
    ROWS_TO_DO: repairOnly ? 'none; only fix the results lines named below' : todo.join(', '),
    SECTION_NOTE: note,
    ROWS: sectionRows(checklistMd, letter),
  };
  return fill(template, values).replace(/\n{3,}/g, '\n\n');
}

// The section's limit: each open row's own limit, or the default.
// rowMinutes: a floor for every row, for a tester that is slow by design (the local tester).
export function sectionMinutes(timeLimits, todo, rowMinutes = null) {
  return todo.reduce((sum, id) => {
    const own = Object.hasOwn(timeLimits, id) ? timeLimits[id] : timeLimits.default;
    return sum + (rowMinutes === null ? own : Math.max(own, rowMinutes));
  }, 0);
}

// The run's MCP servers, filled with the run's values. A server marked ifExists is left out while its
// command is missing (the kit added an openldr server only once that install existed).
// screen: on a watched run (ti run --watch), the operator's display variables. A server with "watch"
// in the settings then gets those variables and its own watch env, so its browser shows a window.
export function mcpConfig(run, values, exists = existsSync, screen = null) {
  const mcpServers = {};
  for (const [name, s] of Object.entries(run.mcpServers ?? {})) {
    const command = expandHome(fill(s.command, values));
    if (s.ifExists && !exists(command)) continue;
    const server = { command, args: (s.args ?? []).map((a) => fill(String(a), values)) };
    if (s.env) server.env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, fill(String(v), values)]));
    if (screen && s.watch) server.env = { ...server.env, ...Object.fromEntries(Object.entries(s.watch).map(([k, v]) => [k, fill(String(v), values)])), ...screen };
    mcpServers[name] = server;
  }
  return { mcpServers };
}
