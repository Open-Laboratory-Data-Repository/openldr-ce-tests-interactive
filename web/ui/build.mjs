// Commit the compiled assets so "ti serve" still works offline without npm install.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { parseChecklist } from "../../src/checklist.mjs";
import { cleanText } from "../../src/clean.mjs";
const templates = ["openldr-ce", "smoke"].map((key) => {
  const base = "../../checklists/" + key + "/";
  const settings = JSON.parse(readFileSync(base + "settings.json"));
  const { sections, rows } = parseChecklist(
    readFileSync(base + "checklist.md", "utf8"),
  );
  return {
    key,
    name: cleanText(settings.name),
    sections: sections.map((s) => ({
      letter: s.letter,
      title: cleanText(s.title),
      rows: s.ids.map((id) => {
        const r = rows.get(id);
        return {
          id,
          step: cleanText(r.step.replace(/\*\*root\*\*/g, "").trim()),
          pass: cleanText(r.passWhen),
          root: r.root,
          needs: r.needs.join(", "),
        };
      }),
    })),
  };
});
const result = await build({
  metafile: true,
  plugins: [
    {
      name: "external-scroll-lock-css",
      setup(b) {
        b.onResolve({ filter: /^react-remove-scroll-bar$/ }, () => ({
          path: fileURLToPath(new URL("./scroll-lock.jsx", import.meta.url)),
        }));
      },
    },
  ],
  entryPoints: ["main.jsx"],
  outfile: "../app.js",
  bundle: true,
  minify: true,
  legalComments: "inline",
  jsx: "automatic",
  define: {
    "process.env.NODE_ENV": '"production"',
    __TEMPLATES__: JSON.stringify(templates),
  },
});
execFileSync(
  "node_modules/.bin/tailwindcss",
  ["-i", "styles.css", "-o", "../app.css", "--minify"],
  { stdio: "inherit" },
);

// Distribute the license text for dependencies that contributed bundled code.
const packages = new Set(["tailwindcss"]);
for (const path of Object.keys(result.metafile.outputs["../app.js"].inputs)) {
  const match = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path);
  if (match) packages.add(match[1]);
}
const notices = new Map();
for (const name of [...packages].sort()) {
  const root = "node_modules/" + name;
  const license = readdirSync(root).find((n) =>
    /^licen[sc]e(?:\.(?:md|txt))?$/i.test(n),
  );
  if (!license) continue;
  const content = readFileSync(root + "/" + license, "utf8").replaceAll("\r", "").trim();
  notices.set(content, [...(notices.get(content) || []), name]);
}
writeFileSync(
  "THIRD-PARTY-NOTICES.txt",
  [...notices]
    .map(([content, names]) => names.join(", ") + "\n\n" + content)
    .join("\n\n----------\n\n") + "\n",
);
