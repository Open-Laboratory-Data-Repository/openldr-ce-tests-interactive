// Reads a checklist file: "## <letter>. <title>" sections holding "| ID | Step | Pass when | Needs | ... |" tables.
import { cells, unescapeCell } from './table.mjs';

const ROW = /^\|\s*([A-Z][0-9]+)\s*\|/;
const SECTION = /^## ([A-Z])\. (.+)$/;
const ID = /^[A-Z][0-9]+$/;

export function parseChecklist(md) {
  const sections = [];
  const rows = new Map();
  let current = null;
  let header = null;
  let baselineNames = null;
  for (const line of md.split('\n')) {
    const h = line.match(SECTION);
    if (h) {
      current = { letter: h[1], title: h[2].trim(), ids: [] };
      sections.push(current);
      header = null;
      continue;
    }
    if (line.startsWith('## ')) { current = null; continue; }
    if (!current || !line.startsWith('|')) continue;
    const c = cells(line);
    if (c[0] === 'ID') {
      header = c;
      if (!baselineNames && c.includes('Needs')) baselineNames = c.slice(c.indexOf('Needs') + 1);
      continue;
    }
    const m = line.match(ROW);
    if (!m || !header) continue;
    const at = (name) => unescapeCell(c[header.indexOf(name)] ?? '');
    const baseline = {};
    if (header.includes('Needs')) for (const name of header.slice(header.indexOf('Needs') + 1)) baseline[name] = at(name);
    // Section Y names its step column "Goal".
    const step = header.includes('Step') ? at('Step') : at('Goal');
    rows.set(m[1], {
      id: m[1],
      section: current.letter,
      step,
      passWhen: at('Pass when'),
      needs: at('Needs').split(/[\s,]+/).filter((x) => ID.test(x)),
      root: step.includes('**root**'),
      baseline,
    });
    current.ids.push(m[1]);
  }
  const kept = sections.filter((s) => s.ids.length > 0);
  const ids = kept.flatMap((s) => s.ids);
  return {
    sections: kept,
    rows,
    ids,
    roots: ids.filter((id) => rows.get(id).root),
    baselineNames: baselineNames ?? [],
  };
}
