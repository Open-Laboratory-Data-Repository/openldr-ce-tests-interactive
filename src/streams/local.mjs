// The local tester: a program of this repo that runs a section with a model served at an OpenAI-style
// address. It prints Codex-shaped lines, so its stream is read with mapCodex.
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fill } from '../run-folder.mjs';
import { expandHome } from '../paths.mjs';

const MAIN = fileURLToPath(new URL('../../tools/local-agent/main.mjs', import.meta.url));

export const DEFAULTS = { stage: 'a', thinkTokens: 600, rowMinutes: 60, maxSteps: 80 };
const HELP = { noEarlyGiveUp: true, repeatStop: true, proof: true };

// The section prompt goes to its stdin, as for the other testers. Its rows come from the settings file.
export function command({ node = process.execPath } = {}) {
  return { bin: node, args: [MAIN] };
}

// What the program needs for one section, written by the runner as local-<section>.json in the run folder.
// a: the checklist's run.agents.local. model: the run's model when it differs from a.model.
export function localSettings({ a, model, dir, values, mcpServers, todo, roots, lockFolders = [], sectionNote = '' }) {
  return {
    url: a.url,
    keyFile: a.keyFile ?? null,
    model: model ?? a.model,
    stage: a.stage ?? DEFAULTS.stage,
    // A model that reads text only (pictures: false) gets no picture tools.
    ...(a.pictures === false ? { pictures: false } : {}),
    ...(a.requiresPicture?.length ? { requiresPicture: a.requiresPicture } : {}),
    thinkTokens: a.thinkTokens ?? DEFAULTS.thinkTokens,
    rowMinutes: a.rowMinutes ?? DEFAULTS.rowMinutes,
    maxSteps: a.maxSteps ?? DEFAULTS.maxSteps,
    help: { ...HELP, ...a.help },
    mcpServers,
    // What the model's shell may change: the run's evidence and checkout, and the checklist's own folders.
    // Never the run folder itself, which holds the scores and the log.
    folders: [join(dir, 'evidence'), join(dir, 'checkout'), ...lockFolders.map(expandHome)],
    guides: (a.guides ?? []).map((g) => expandHome(fill(g, values))),
    checkout: values.CHECKOUT ?? null,
    // Stage b: the checklist's kit for a desktop app's screen, and the program that reads words off a picture.
    ...(a.kit ? { kit: expandHome(fill(a.kit, values)) } : {}),
    ...(a.tesseract ? { tesseract: expandHome(a.tesseract) } : {}),
    ...(Array.isArray(a.uploadFolders) && a.uploadFolders.length ? { uploadFolders: a.uploadFolders.map(expandHome) } : {}),
    rootIds: roots,
    rows: todo,
    sectionNote,
    preflight: a.preflight === true,
    context: a.context ?? [],
    // Plain facts about this computer that a row does not say, such as which address Studio is on.
    facts: Array.isArray(a.facts) ? a.facts.map((f) => fill(String(f), values)) : [],
  };
}
