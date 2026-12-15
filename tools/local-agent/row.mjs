// One checklist row: one conversation with the model, from the row's text to its score.
// The help given here is general. None of it names a page, a command or a value of any row.
import { createHash } from 'node:crypto';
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
const STABLE_READ = 'This check returned the same observation three times. If you expect it to change, look for a way to wait for that change. Otherwise try a different check or finish.';
const SAME_CYCLE = 'The same sequence of tools and results has repeated three times. Try a different way to verify the row, or finish with the score the observations support.';
const proofText = (passWhen) => `Before PASS: the row passes when: ${passWhen} Use a concrete observation to explain how each part holds. In finish, cite the evidence ref and quote its result. If you need an observation, use a tool to check. Finish with the score the results support.`;
const PICTURE_PROOF = ' This row requires a picture. Cite the evidence ref of a picture you received and describe the visible detail that decides the score.';

const textOf = (value) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const DISAVOWAL = /\b(?:(?:cannot|could not|can't|couldn't|did not|didn't|was unable to|unable to) (?:yet )?(?:verify|confirm|check|complete|finish|determine|tell)|(?:no|without) (?:evidence|proof)|(?:uncertain|unsure|inconclusive|unverified)|(?:row|test|check|criterion|condition) (?:failed|did not pass|didn't pass|was not met|wasn't met))\b/i;
const COMMON = new Set('about after again also and are because before being can could course does each from had has have here into is it just more only over same should some such than that the their them then there these they this those very was were what when where which will with would you your'.split(' '));
const terms = (text) => new Set([...text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)]
  .map(([word]) => word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word)
  .filter((word) => word.length >= 2 && !COMMON.has(word)));
const concrete = (text) => text.length >= 8 && terms(text).size >= 2;
const overlap = (left, right) => {
  const words = terms(right);
  return [...terms(left)].filter((word) => words.has(word)).length;
};
function disavows(note, passWhen) {
  if (DISAVOWAL.test(note)) return true;
  if (/\b(?:no|not|never|without|absent|hidden|missing|denied|disabled|blocked|rejected|forbidden|unavailable)\b/i.test(passWhen)) return false;
  const negated = /\b(?:did not|does not|didn't|doesn't|has not|hasn't|never) ([^.!?,;]+)/ig;
  return [...note.matchAll(negated)].some(([, claim]) => overlap(passWhen, claim) >= 2);
}
const READ_COMMAND = /^(?:[^\s]+\/)?(?:cat|head|tail|stat|ls|wc|grep|rg|readlink|realpath)(?:\s|$)/;
const PRODUCT_READ = /^(?:get|list|ls|show|inspect|find|search|check|status|count|query|read)$/i;
const READ_TOOLS = new Set(['look', 'open_page', 'screen_look', 'see_page']);
const HELP_TOOLS = new Set(['read_guide', 'remember', 'openldr_search', 'openldr_describe']);
const toolLines = (res) => (res.text ?? '').split(/\r?\n/).map(textOf);
const reportLine = (line) => /[\p{L}\p{N}]/u.test(line) &&
  !/^(?:\[(?:exit code|stopped after|\.\.\.)|Done:|Already done:|Not run:|The picture|A picture|A screenshot|### |[-*] Page (?:URL|Title):|No page is open)/i.test(line);

function productObservation(call, res) {
  if (res.error || res.refused || !res.via) return [];
  const shell = call.name === 'shell' && READ_COMMAND.test(call.args.command) && !/[;&|><`\n]|\$\(/.test(call.args.command);
  const cli = call.name === 'openldr_run' && PRODUCT_READ.test(String(call.args.path ?? '').trim().split(/\s+/).at(-1));
  if (!shell && !cli && !READ_TOOLS.has(call.name)) return [];
  // Links to an image and the fact that it was captured do not describe its contents.
  return toolLines(res).filter((line) => reportLine(line) && concrete(line));
}

function verifyReferences(refs, note, passWhen, observations, requiresPicture) {
  if (!Array.isArray(refs) || !refs.length || !concrete(note)) return null;
  const evidence = [];
  let imageCited = false;
  for (const claim of refs) {
    const observation = textOf(claim?.observation);
    const result = observations.get(claim?.ref);
    const literal = result?.lines.some((line) => line.includes(observation));
    const image = result?.picture && terms(observation).size >= 4 && !disavows(observation, passWhen);
    if (!concrete(observation) || !(literal || image) || overlap(note, observation) < 2) return null;
    imageCited ||= image;
    evidence.push({ ref: claim.ref, observation });
  }
  const explains = /\b(?:because|means|so|therefore|confirms?|indicates?|proves?)\b/i.test(note) && overlap(passWhen, note) >= 2;
  const criterion = explains || evidence.some(({ observation }) => overlap(passWhen, observation));
  const rest = evidence.reduce((remaining, { observation }) => remaining.replaceAll(observation.toLowerCase(), ''), note.toLowerCase());
  return (!requiresPicture || imageCited) && criterion && !disavows(rest, passWhen) ? evidence : null;
}

function verifyProse(note, passWhen, observations) {
  if (!concrete(note)) return null;
  for (const [ref, { lines }] of observations) {
    for (const observation of lines) {
      if (!note.toLowerCase().includes(observation.toLowerCase())) continue;
      const evidence = verifyReferences([{ ref, observation }], note, passWhen, observations);
      if (evidence) return evidence;
    }
  }
  return null;
}

function explainsObservation(note, results) {
  const words = terms(note);
  if (words.size < 4) return false;
  const describesPicture = /\b(?:shows?|showed|display(?:s|ed)?|appears?|visible|pictured|saw)\b/i.test(note);
  return results.some(({ words: seen, picture }) => {
    if (picture && describesPicture) return true;
    if (!seen.size) return false;
    return [...seen].filter((word) => words.has(word)).length >= Math.min(2, seen.size);
  });
}

function firstMessage({ id, step, passWhen, sectionNote, notes, files, proof }) {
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
    ...(proof ? ['For PASS, explain how your observations satisfy the row. Cite the evidence refs and quote the observations in finish.'] : []),
  ].join('\n');
}

const REMOVED = { role: 'user', content: '[The earlier steps were removed to save room. Your notes and the latest steps are below.]' };
// A picture is counted by what it costs the model (about 300 tokens), not by the length of its bytes.
const PICTURE_CHARS = 1200;
const OLD_PICTURE = '[an earlier picture was removed to save room]';
const TRUNCATED = '\n[older result removed to save room]';
const isPicture = (m) => Array.isArray(m.content);
const sizeOf = (list) => list.reduce((n, m) => n + (isPicture(m) ? PICTURE_CHARS : m.content.length) +
  (m.tool_calls?.[0]?.function.arguments.length ?? 0), 0);

function compact(messages, latestObservation, repeats, maxChars = DEFAULT_CHARS) {
  if (sizeOf(messages) <= maxChars) return;
  if (latestObservation?.reused) {
    const { message, fullContent } = latestObservation;
    message.content = fullContent;
    const original = repeats.get(message);
    original.message = message;
    original.fullContent = fullContent;
    repeats.delete(message);
    latestObservation.reused = false;
  }
  const last = messages.findLast((m) => m.role === 'tool');
  const picture = messages.findLast(isPicture);
  for (const m of messages) {
    if (m.role !== 'tool' || m === last || m === latestObservation?.message) continue;
    if (m.content.length > OLD_RESULT + TRUNCATED.length && !m.content.endsWith(TRUNCATED)) m.content = m.content.slice(0, OLD_RESULT) + TRUNCATED;
  }

  if (sizeOf(messages) > maxChars) {
    const groups = [];
    for (const msg of messages.slice(2)) {
      if (msg === REMOVED) continue;
      if (msg.role === 'assistant') groups.push([]);
      groups.at(-1).push(msg);
    }
    const hadMarker = messages[2] === REMOVED;
    let size = sizeOf(messages) + (hadMarker ? 0 : REMOVED.content.length);
    const tail = groups.filter((group, i) => {
      if (size <= maxChars * 0.8 || i === groups.length - 1 || group.includes(last) ||
        group.includes(latestObservation?.message) || group.includes(picture)) return true;
      size -= sizeOf(group);
      return false;
    }).flat();
    if (tail.length < messages.length - (hadMarker ? 3 : 2)) messages.splice(2, messages.length - 2, REMOVED, ...tail);
  }
  removeStaleReferences(messages, latestObservation, repeats);
}

function removeStaleReferences(messages, latestObservation, repeats) {
  for (const m of messages) {
    const earlier = repeats.get(m);
    if (m !== latestObservation?.message && earlier &&
      (!messages.includes(earlier.message) || earlier.message.content !== earlier.fullContent)) {
      m.content = '[an earlier identical result was removed to save room]';
    }
  }
}

const WAIT_READS = new Set(['look', 'see_page', 'screen_look', 'wait']);
const isWait = (call) => WAIT_READS.has(call.name) || call.name === 'shell' && /\b(?:sleep|watch)\b/.test(call.args.command);
const CYCLE_LIMIT = 4;
const callKey = ({ name, args }) => `${name} ${JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b))))}`;
const digest = (...text) => createHash('sha256').update(text.join('\0')).digest('hex');
function repeatedCycle(recent) {
  for (let width = 2; width <= CYCLE_LIMIT && 3 * width <= recent.length; width += 1) {
    const parts = recent.slice(-3 * width);
    if (new Set(parts.slice(-width).map((part) => part.name)).size < 2) continue;
    if (parts.every((part, i) => part.value === parts[i % width].value)) {
      // The same cycle starting at the next tool should not trigger a second hint.
      return parts.slice(0, width).map((part) => part.value).sort().join(' ');
    }
  }
  return null;
}

// tool: what runs a tool call. Tests pass a stand-in.
export async function runRow({ id, step, passWhen, rules, sectionNote = '', files = '', model, ctx, help, limits, emit, now = Date.now, tool = runTool }) {
  ctx.rowId = id;
  const requiresPicture = ctx.requiresPicture?.has(id) === true;
  const proof = help.proof || requiresPicture;
  const tools = toolDefs({ servers: ctx.servers, stage: ctx.stage, screen: Boolean(ctx.screen), pictures: ctx.pictures !== false });
  // Stage b has the tools a NEEDS-STAGE-B row was waiting for, so that score is gone there.
  const scores = ctx.stage === 'b' ? SCORES.filter((x) => x !== 'NEEDS-STAGE-B') : SCORES;
  const messages = [
    { role: 'system', content: rules },
    { role: 'user', content: firstMessage({ id, step, passWhen, sectionNote, notes: ctx.journal.text(), files, proof }) +
      (requiresPicture ? `\n${PICTURE_PROOF.trim()}` : '') },
  ];
  const began = now();
  const steps = [];
  const counts = { steps: 0, refused: 0, repeats: 0, cycles: 0, pushed: 0, proofAsked: 0, tokensIn: 0, tokensOut: 0, modelMs: 0 };
  let pending = null;
  const vias = [];
  const observations = new Map();
  const proofResults = [];
  const reusable = new Map();
  const repeatedFrom = new WeakMap();
  const lastResults = new Map();
  const recent = [];
  const warned = new Set();
  let lastKey = null;
  let lastPicture = null;
  let latestObservation = null;
  const worked = new Set();
  const changing = new Set();
  let sameKey = 0;
  const changedPage = new Set();

  const done = (score, note, evidence = []) => ({ score, note, via: [...new Set(vias)].join(', '), steps, evidence, counts: { ...counts, rowMs: now() - began } });
  const answer = (call, content) => {
    const msg = { role: 'tool', tool_call_id: call.id, content };
    messages.push(msg);
    return msg;
  };

  for (;;) {
    if (counts.steps >= limits.steps) return done('FAIL: ran out of steps', '');
    if (now() - began > limits.minutes * 60000) return done('FAIL: ran out of time', '');

    let r;
    try {
      compact(messages, latestObservation, repeatedFrom, limits.chars);
      r = await ask({ ...model, messages, tools });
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
    const stats = { ms: r.ms, promptTokens: r.promptTokens, outTokens: r.outTokens, ...(r.timings ? { timings: r.timings } : {}) };
    const record = (s) => steps.push({ ...s, model: stats });
    emit.said(r.text);

    if (!r.call) {
      const said = textOf(r.text);
      const evidence = !requiresPicture && pending?.allowNotes && !disavows(pending.note, passWhen) && verifyProse(said, passWhen, observations);
      if (evidence) {
        record({ name: '(no tool)', args: {}, text: r.text, error: false, ms: r.ms });
        const note = `${pending.note} (proof given as text: ${said.slice(0, 300)})`.trim();
        return done('PASS', note, evidence);
      }
      messages.push({ role: 'assistant', content: r.text || '' }, { role: 'user', content: USE_A_TOOL });
      record({ name: '(no tool)', args: {}, text: r.text, error: true, ms: r.ms });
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
      record({ name: call.name, args: {}, text: 'arguments not readable', error: true, ms: r.ms });
      continue;
    }

    if (call.name === 'finish') {
      const score = String(call.args.score ?? '').trim().toUpperCase();
      const note = textOf(call.args.note);
      record({ name: 'finish', args: call.args, text: '', error: false, ms: r.ms });
      if (!scores.includes(score)) {
        answer(call, ctx.stage === 'b' ? 'The score must be PASS, FAIL or BUG.' : 'The score must be PASS, FAIL, BUG or NEEDS-STAGE-B.');
        continue;
      }
      if (score === 'NEEDS-STAGE-B') return done(`NEEDS-STAGE-B: ${note}`, note);
      if (score !== 'PASS' && !pending && help.noEarlyGiveUp && counts.pushed === 0 && counts.steps <= EARLY) {
        counts.pushed += 1;
        answer(call, GAVE_UP);
        continue;
      }
      if (score === 'PASS' && proof) {
        const cited = Object.hasOwn(call.args, 'evidence');
        const retryWithNote = !requiresPicture && !cited && pending?.allowNotes && !disavows(note, passWhen);
        const evidence = cited ? verifyReferences(call.args.evidence, note, passWhen, observations, requiresPicture)
          : retryWithNote && (verifyProse(note, passWhen, observations) ?? (explainsObservation(note, proofResults) ? [] : null));
        if (evidence) return done('PASS', note, evidence);
        counts.proofAsked += 1;
        pending = { note, allowNotes: !cited && pending?.allowNotes !== false };
        answer(call, proofText(passWhen) + (requiresPicture ? PICTURE_PROOF : ''));
        continue;
      }
      return done(score === 'PASS' ? 'PASS' : `${score}: ${note || 'no reason given'}`, note);
    }

    const key = callKey(call);
    sameKey = key === lastKey ? sameKey + 1 : 1;
    lastKey = key;
    // A call that worked is never told it does not work (row F1), but its third repeat is not sent
    // either, or Gemma types the same thing until the step limit (row A4).
    // A click that changed the page each time is a switch going on and off (row D10 asks for on, off,
    // on), so it is sent again.
    if (help.repeatStop && sameKey >= 3 && !changedPage.has(key) && !changing.has(key) && !isWait(call)) {
      const said = worked.has(key) ? WORKED_REPEAT : NO_CHANGE;
      counts.repeats += 1;
      answer(call, said);
      record({ name: call.name, args: call.args, text: said, error: !worked.has(key), notRun: true, ms: r.ms });
      continue;
    }

    const t0 = now();
    const res = await tool(call, ctx);
    emit.tool(res);
    if (res.refused) counts.refused += 1;
    if (res.via) vias.push(res.via);
    const text = res.text ?? '';
    const signature = digest(key, text, res.full ?? '', res.picture?.url ?? '', String(res.error), String(res.refused));
    let hint = '';
    // A tool that acts (not notes or guides) and returns the same text a third time has changed nothing.
    if (/^(Done|Already done):/.test(res.text ?? '')) worked.add(key);
    const pageChanged = /^Done:[^\n]*\n(?:New on the page|The page changed)/.test(text);
    if (pageChanged) changedPage.add(key); else changedPage.delete(key);
    if (help.repeatStop) {
      const before = lastResults.get(call.name) ?? [];
      const previousCall = before.findLast((item) => item.key === key);
      if (!worked.has(key) && previousCall && previousCall.signature !== signature) changing.add(key); else changing.delete(key);
      const sameWaiting = isWait(call) && before.length === 2 && before.every((item) => item.signature === signature) && !previousCall?.warned;
      const sameAction = !isWait(call) && sameKey < 3 && !worked.has(key) && before.length === 2 && before.every((item) => item.text === text);
      if (res.via && (sameWaiting || sameAction)) {
        counts.repeats += 1;
        hint += `\n\n${sameWaiting ? STABLE_READ : SAME_RESULT}`;
      }
      const warnedRead = sameWaiting || previousCall?.signature === signature && previousCall?.warned;
      lastResults.set(call.name, [...before.slice(-1), { key, signature, text, warned: warnedRead }]);
      if (pageChanged) recent.length = 0;
      recent.push({ name: call.name, value: signature });
      if (recent.length > 3 * CYCLE_LIMIT) recent.shift();
      const cycle = repeatedCycle(recent);
      if (cycle && !warned.has(cycle)) {
        warned.add(cycle);
        counts.cycles += 1;
        hint += `\n\n${SAME_CYCLE}`;
      }
    }
    const picture = ctx.pictures !== false && res.picture;
    if (proof && res.via && !res.error && !res.refused && !HELP_TOOLS.has(call.name)) {
      const words = terms(toolLines(res).filter(reportLine).join(' '));
      if (picture || words.size) {
        proofResults.push({ words, picture: Boolean(picture) });
        if (pending) pending.allowNotes = true;
      }
    }
    const citePicture = proof && picture && !res.error && !res.refused;
    const lines = proof ? productObservation(call, res) : [];
    const earlier = reusable.get(key);
    const reused = earlier?.signature === signature && earlier.message.content === earlier.fullContent && messages.includes(earlier.message);
    const stepNumber = steps.length + 1;
    const ref = reused ? earlier.ref : lines.length || citePicture ? `E${stepNumber}` : null;
    if (ref && !reused) observations.set(ref, { lines, picture: Boolean(citePicture) });
    const fullContent = ref ? `Evidence ref: ${ref}${citePicture ? ' (picture below)' : ''}\n${text}` : text;
    const content = reused ? `Same observation as ${earlier.ref ?? `tool step ${earlier.stepNumber}`}.` : fullContent;
    latestObservation = { message: answer(call, content + hint), fullContent: fullContent + hint, signature, stepNumber, ref, reused };
    if (reused) repeatedFrom.set(latestObservation.message, earlier);
    if (!reused && !res.picture && text.length > OLD_RESULT) {
      reusable.set(key, latestObservation);
    }
    if (picture) {
      const previous = messages.indexOf(lastPicture);
      if (previous >= 0) messages[previous] = { role: 'user', content: OLD_PICTURE };
      lastPicture = { role: 'user', content: [{ type: 'text', text: 'The picture:' }, { type: 'image_url', image_url: { url: picture.url } }] };
      messages.push(lastPicture);
    }
    record({ name: call.name, args: call.args, text: res.full ?? text, error: res.error, refused: res.refused, ms: now() - t0,
      ...(reused ? { sameAs: earlier.stepNumber } : ref ? { ref } : {}) });
  }
}
