// Markdown table lines, as the checklist and results files write them.

// Splits a table line on pipes that are not escaped, trims each cell and drops the outer empty cells.
// An escaped pipe stays in its cell as "\|".
export function cells(line) {
  const parts = line.trim().split(/(?<!\\)\|/).map((c) => c.trim());
  return parts.slice(1, parts.at(-1) === '' ? -1 : undefined);
}

export function unescapeCell(text) {
  return text.replace(/\\\|/g, '|');
}

// Writes cells back as a table line, an empty cell as "| |".
export function line(c) {
  return `|${c.map((x) => (x === '' ? ' ' : ` ${x} `)).join('|')}|`;
}
