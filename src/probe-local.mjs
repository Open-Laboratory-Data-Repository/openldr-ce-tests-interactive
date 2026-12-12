// The probe for the local tester: does the address answer, does it list the model, and can the model
// make one correct tool call? The other testers' probe checks what a command-line agent loads; a served
// model loads nothing, so this is the whole check.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expandHome } from './paths.mjs';
import { modelsUrl } from './engine.mjs';
import { ask } from '../tools/local-agent/model.mjs';

const QUESTION = 'Use the add tool to add 17 and 25.';
const ADD = {
  type: 'function',
  function: {
    name: 'add',
    description: 'Add two numbers.',
    parameters: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
  },
};

// One setup: the model, the address, and the model file as it is now.
export function localFingerprint(a) {
  const file = a.modelFile ? expandHome(a.modelFile) : null;
  let fileMark = null;
  if (file) {
    try { const st = statSync(file); fileMark = `${st.size}:${st.mtimeMs}`; } catch { fileMark = 'missing'; }
  }
  return createHash('sha256').update(JSON.stringify([a.model, a.url, file, fileMark])).digest('hex');
}

const recordPath = (stateDir) => join(expandHome(stateDir), 'probe-local.json');

// Null when the probe passed for exactly this setup, or the text of what stops a run.
export function probeLocalOk(a, stateDir) {
  let p = null;
  try { p = JSON.parse(readFileSync(recordPath(stateDir), 'utf8')); } catch { /* no record */ }
  return p?.pass === true && p.fingerprint === localFingerprint(a)
    ? null
    : 'the local configuration check has not passed for this setup. Run ti probe local first.';
}

export async function probeLocal(a, { stateDir, now = new Date(), retryMs, timeoutMs = 300000 } = {}) {
  const reasons = [];
  const keyPath = a.keyFile ? expandHome(a.keyFile) : null;
  const key = keyPath && existsSync(keyPath) ? readFileSync(keyPath, 'utf8').trim() : '';
  try {
    const res = await fetch(modelsUrl(a.url), { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(15000) });
    const ids = res.ok ? ((await res.json()).data ?? []).map((m) => m.id) : [];
    if (!res.ok) reasons.push(`the address answered ${res.status} for its model list`);
    else if (!ids.includes(a.model)) reasons.push(`the address does not list "${a.model}" (it lists: ${ids.join(', ') || 'nothing'})`);
  } catch (e) {
    reasons.push(`the address ${modelsUrl(a.url)} did not answer (${e.cause?.code ?? e.name})`);
  }
  if (reasons.length === 0) {
    try {
      const r = await ask({
        url: a.url, key, model: a.model, tools: [ADD], thinkTokens: a.thinkTokens ?? 0, timeoutMs, tries: 1, ...(retryMs !== undefined ? { retryMs } : {}),
        messages: [{ role: 'user', content: QUESTION }],
      });
      const got = r.call?.name === 'add' ? [Number(r.call.args.a), Number(r.call.args.b)].sort((x, y) => x - y) : null;
      if (!r.call) reasons.push('the model did not call the tool: it answered in text');
      else if (!got || got[0] !== 17 || got[1] !== 25) reasons.push(`the model's tool call was not add with 17 and 25: it was ${r.call.name} ${JSON.stringify(r.call.args)}`);
    } catch (e) {
      reasons.push(`the model did not answer the tool question: ${e.message}`);
    }
  }
  const pass = reasons.length === 0;
  const fingerprint = localFingerprint(a);
  mkdirSync(expandHome(stateDir), { recursive: true, mode: 0o700 });
  writeFileSync(recordPath(stateDir), `${JSON.stringify({ pass, fingerprint, at: now.toISOString() })}\n`, { mode: 0o600 });
  return { pass, reasons, fingerprint };
}
