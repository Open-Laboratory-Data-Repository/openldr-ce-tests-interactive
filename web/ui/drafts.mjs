export const blankRow = (id) => ({
  id,
  step: "",
  pass: "",
  needs: "",
  root: false,
});
export const blankChecklist = () => ({
  name: "",
  sections: [{ letter: "A", title: "", rows: [blankRow("A1")] }],
});
export const rowCount = (c) =>
  c.sections.reduce((n, s) => n + s.rows.length, 0);
export const idsOf = (text) =>
  text
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
export function addSection(c) {
  const ordinal = (s) =>
    [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const lastSection =
    Math.max(c.lastSection || 0, ...c.sections.map((s) => ordinal(s.letter))) +
    1;
  let n = lastSection,
    letter = "";
  while (n) {
    n--;
    letter = String.fromCharCode(65 + (n % 26)) + letter;
    n = Math.floor(n / 26);
  }
  return {
    ...c,
    lastSection,
    sections: [
      ...c.sections,
      { letter, title: "", rows: [blankRow(letter + "1")] },
    ],
  };
}
export function removeRefs(sections, ids) {
  return sections.map((s) => ({
    ...s,
    rows: s.rows
      .filter((r) => !ids.has(r.id))
      .map((r) => ({
        ...r,
        needs: idsOf(r.needs)
          .filter((id) => !ids.has(id))
          .join(", "),
      })),
  }));
}
export function validate(c) {
  if (!c.name.trim()) return "Give the checklist a name.";
  const seen = new Set();
  for (const s of c.sections) {
    if (!s.title.trim()) return "Name section " + s.letter + ".";
    for (const r of s.rows) {
      if (!r.step.trim() || !r.pass.trim())
        return "Add a step and pass criteria for " + r.id + ".";
      if (idsOf(r.needs).some((id) => !seen.has(id)))
        return "Needs for " + r.id + " must use earlier row IDs.";
      seen.add(r.id);
    }
  }
  return "";
}
export function markdown(c) {
  const cell = (s) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  return [
    "# " + cell(c.name),
    "",
    ...c.sections.flatMap((s) => [
      "## " + s.letter + ". " + cell(s.title),
      "",
      "| ID | Step | Pass when | Needs |",
      "| --- | --- | --- | --- |",
      ...s.rows.map(
        (r) =>
          "| " +
          [r.id, (r.root ? "**root** " : "") + r.step, r.pass, r.needs]
            .map(cell)
            .join(" | ") +
          " |",
      ),
      "",
    ]),
  ].join("\n");
}
