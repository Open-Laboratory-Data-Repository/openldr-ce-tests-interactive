// One checklist row: one conversation with the model, from the row's text to its score.
// The help given here is general. None of it names a page, a command or a value of any row.
import { ask } from './model.mjs';
import { toolDefs, runTool } from './tools.mjs';

const OLD_RESULT = 350;
// About 15,000 tokens of conversation, which leaves room in a 32,768-token context for the tools and the answer.
const DEFAULT_CHARS = 60000;
const EARLY = 8;
const SCORES = ['PASS', 'FAIL', 'BUG', 'NEEDS-STAGE-B'];

const USE_A_TOOL = 'Use a tool. If the row is done, call finish.';
const GAVE_UP = 'Not accepted yet: you gave up after very few tries. Read the guide for this step, then try again another way. You may score FAIL or BUG only after that.';
const NO_CHANGE = 'Not run: this did not change anything three times. It does not work. Think about why and do something different, or read your notes.';
const WORKED_REPEAT = 'Not run: you already did this and it worked. Doing it again changes nothing. Go on to the next step of the row.';
const SAME_RESULT = 'This gave the same result again: it did not change anything three times. It does not work. Think about why and do something different, or read your notes.';
const proofText = (passWhen) => `Before PASS: the row passes when: ${passWhen} Say which result you saw that shows each part holds. Then call finish again with the score you now think is right.`;

function firstMessage({ id, step, passWhen, sectionNote, notes, files }) {
  return [
    `Row ${id}`,
    `Step: ${step}`,
    `Pass when: ${passWhen}`,
    ...(files ? ['', files] : []),
    ...(sectionNote ? ['', `Note for this section: ${sectionNote}`] : []),
    '',
    'Your notes from earlier rows:',
    notes,
    '',
    'Do the step with the tools. Then call finish with the score.',
  ].join('\n');
}

// Every tool result but the newest is cut: the model has read it, and the room is needed.
// When the whole still passes maxChars, the oldest steps go, and a line says so. The rules and the row stay.
const REMOVED = { role: 'user', content: '[The earlier steps were removed to save room. Your notes and the latest steps are below.]' };
// A picture is counted by what it costs the model (about 300 tokens), not by the length of its bytes.
const PICTURE_CHARS = 1200;
const OLD_PICTURE = '[an earlier picture was removed to save room]';
const isPicture = (m) => Array.isArray(m.content);
const sizeOf = (list) => list.reduce((n, m) => n + (isPicture(m) ? PICTURE_CHARS : (m.content ?? '').length), 0);
function forModel(messages, maxChars = DEFAULT_CHARS) {
  const last = messages.findLastIndex((m) => m.role === 'tool');
  const lastPicture = messages.findLastIndex(isPicture);
  const cut = messages.map((m, i) => {
    // Only the newest picture stays: the engine has room for one, and the page has changed since.
    if (isPicture(m)) return i === lastPicture ? m : { role: 'user', content: OLD_PICTURE };
    return m.role === 'tool' && i !== last && m.content.length > OLD_RESULT
      ? { ...m, content: `${m.content.slice(0, OLD_RESULT)}\n[older result removed to save room]` }
      : m;
  });
  if (sizeOf(cut) <= maxChars) return cut;
  const head = cut.slice(0, 2);
  let tail = cut.slice(2);
  while (tail.length > 2 && sizeOf(head) + sizeOf(tail) + REMOVED.content.length > maxChars) {
    // Drop one whole step: an assistant message and the answers that follow it.
    let n = 1;
    while (n < tail.length && tail[n].role !== 'assistant') n += 1;
    if (n >= tail.length) break;
    tail = tail.slice(n);
  }
  return [...head, REMOVED, ...tail];
}

// tool: what runs a tool call. Tests pass a stand-in.
export async function runRow({ id, step, passWhen, rules, sectionNote = '', files = '', model, ctx, help, limits, emit, now = Date.now, tool = runTool }) {
  ctx.rowId = id;
  const tools = toolDefs({ servers: ctx.servers, stage: ctx.stage, screen: Boolean(ctx.screen), pictures: ctx.pictures !== false });
  // Stage b has the tools a NEEDS-STAGE-B row was waiting for, so that score is gone there.
  const scores = ctx.stage === 'b' ? SCORES.filter((x) => x !== 'NEEDS-STAGE-B') : SCORES;
  const messages = [
    { role: 'system', content: rules },
    { role: 'user', content: firstMessage({ id, step, passWhen, sectionNote, notes: ctx.journal.text(), files }) },
  ];
  const began = now();
  const steps = [];
  const counts = { steps: 0, refused: 0, repeats: 0, pushed: 0, proofAsked: 0, tokensIn: 0, tokensOut: 0, modelMs: 0 };
  // A PASS waiting for its proof, once the proof question was asked.
  let pending = null;
  const vias = [];
  const lastResults = new Map();
  let lastKey = null;
  const worked = new Set();
  let sameKey = 0;
  const changedPage = new Set();

  const done = (score, note) => ({ score, note, via: [...new Set(vias)].join(', '), steps, counts: { ...counts, rowMs: now() - began } });
  const answer = (call, content) => messages.push({ role: 'tool', tool_call_id: call.id, content });

  for (;;) {
    if (counts.steps >= limits.steps) return done('FAIL: ran out of steps', '');
    if (now() - began > limits.minutes * 60000) return done('FAIL: ran out of time', '');

    let r;
    try {
      r = await ask({ ...model, messages: forModel(messages, limits.chars), tools });
    } catch (e) {
      // The address is up but will not take this request (too long, or malformed). The row ends; the run goes on.
      if (e.status === 400 || e.status === 413 || e.status === 422) return done(`FAIL: ${String(e.message).split('\n')[0].slice(0, 200)}`, '');
      throw e;
    }
    counts.steps += 1;
    // Tokens and model time per row, for comparing models (Bonsai against Gemma, 2026-12-14).
    counts.tokensIn += r.promptTokens ?? 0;
    counts.tokensOut += r.outTokens ?? 0;
    counts.modelMs += r.ms ?? 0;
    emit.said(r.text);

    if (!r.call && pending) {
      // The proof was asked for and came back as words, not as a second finish. A small model then
      // believes the row is over and says so until the steps run out (row F13). The words are the
      // proof; the first PASS stands, with them added to its note.
      steps.push({ name: '(no tool)', args: {}, text: r.text, error: false, ms: r.ms });
      const said = String(r.text ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim().slice(0, 300);
      const note = said ? `${pending.note} (proof given as text: ${said})` : pending.note;
      return done('PASS', note);
    }
    if (!r.call) {
      messages.push({ role: 'assistant', content: r.text || '' }, { role: 'user', content: USE_A_TOOL });
      steps.push({ name: '(no tool)', args: {}, text: r.text, error: true, ms: r.ms });
      continue;
    }
    const { call } = r;
    messages.push({
      role: 'assistant',
      content: r.text || '',
      tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }],
    });
    if (r.badArgs) {
      answer(call, `The arguments were not readable. ${USE_A_TOOL}`);
      steps.push({ name: call.name, args: {}, text: 'arguments not readable', error: true, ms: r.ms });
      continue;
    }

    if (call.name === 'finish') {
      const score = String(call.args.score ?? '').trim().toUpperCase();
      const note = String(call.args.note ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
      steps.push({ name: 'finish', args: call.args, text: '', error: false, ms: r.ms });
      if (!scores.includes(score)) {
        answer(call, ctx.stage === 'b' ? 'The score must be PASS, FAIL or BUG.' : 'The score must be PASS, FAIL, BUG or NEEDS-STAGE-B.');
        continue;
      }
      if (score === 'NEEDS-STAGE-B') return done(`NEEDS-STAGE-B: ${note}`, note);
      if (counts.proofAsked === 0) {
        if (score !== 'PASS' && help.noEarlyGiveUp && counts.pushed === 0 && counts.steps <= EARLY) {
          counts.pushed += 1;
          answer(call, GAVE_UP);
          continue;
        }
        if (score === 'PASS' && help.proof) {
          counts.proofAsked += 1;
          pending = { note };
          answer(call, proofText(passWhen));
          continue;
        }
      }
      pending = null;
      return done(score === 'PASS' ? 'PASS' : `${score}: ${note || 'no reason given'}`, note);
    }

    const key = `${call.name} ${JSON.stringify(call.args)}`;
    sameKey = key === lastKey ? sameKey + 1 : 1;
    lastKey = key;
    // A call that worked is never told it does not work (row F1), but its third repeat is not sent
    // either, or Gemma types the same thing until the step limit (row A4).
    // A click that changed the page each time is a switch going on and off (row D10 asks for on, off,
    // on), so it is sent again.
    if (help.repeatStop && sameKey >= 3 && !changedPage.has(key)) {
      const said = worked.has(key) ? WORKED_REPEAT : NO_CHANGE;
      counts.repeats += 1;
      answer(call, said);
      steps.push({ name: call.name, args: call.args, text: said, error: !worked.has(key), notRun: true, ms: r.ms });
      continue;
    }

    const t0 = now();
    const res = await tool(call, ctx);
    emit.tool(res);
    if (res.refused) counts.refused += 1;
    if (res.via) vias.push(res.via);
    let text = res.text;
    // A tool that acts (not notes or guides) and returns the same text a third time has changed nothing.
    if (/^(Done|Already done):/.test(res.text ?? '')) worked.add(key);
    if (/^Done:[^\n]*\nNew on the page/.test(res.text ?? '')) changedPage.add(key); else changedPage.delete(key);
    if (help.repeatStop && res.via && sameKey < 3 && !worked.has(key)) {
      const before = lastResults.get(call.name) ?? [];
      if (before.length === 2 && before[0] === res.text && before[1] === res.text) {
        counts.repeats += 1;
        text = `${res.text}\n\n${SAME_RESULT}`;
      }
      lastResults.set(call.name, [...before, res.text].slice(-2));
    }
    answer(call, text);
    if (res.picture) messages.push({ role: 'user', content: [{ type: 'text', text: 'The picture:' }, { type: 'image_url', image_url: { url: res.picture.url } }] });
    steps.push({ name: call.name, args: call.args, text: res.full, error: res.error, refused: res.refused, ms: now() - t0 });
  }
}
