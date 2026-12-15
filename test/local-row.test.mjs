import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runRow } from '../tools/local-agent/row.mjs';
import { emitter } from '../tools/local-agent/emit.mjs';
import { createJournal } from '../tools/local-agent/journal.mjs';
import { ModelDown } from '../tools/local-agent/model.mjs';
import { mapLine } from '../src/events.mjs';
import { fakeModel } from './fixtures/fake-model.mjs';
import { tmp } from './helpers.mjs';

const sh = (command) => ({ call: { name: 'shell', args: { command } } });
const fin = (score, note = 'because') => ({ call: { name: 'finish', args: { score, note } } });
const allOff = { noEarlyGiveUp: false, repeatStop: false, proof: false };

async function row(t, script, { help = allOff, limits = { minutes: 60, steps: 80 }, sectionNote = '', seed, now, tool, stage } = {}) {
  const m = await fakeModel(script);
  t.after(() => m.close());
  const dir = tmp();
  const journal = createJournal(join(dir, 'notes.txt'));
  if (seed) journal.add(seed);
  const lines = [];
  const out = await runRow({
    id: 'A2', step: 'Run the thing.', passWhen: 'The thing ran.', rules: 'You are the tester.', sectionNote,
    model: { url: m.url, key: 'k', model: 'x', thinkTokens: 0, retryMs: 0 },
    ctx: { servers: {}, folders: [dir], guides: [], journal, cwd: dir, state: {}, ...(stage ? { stage } : {}) },
    help, limits, emit: emitter((s) => lines.push(s)), now, ...(tool ? { tool } : {}),
  });
  return { out, m, lines, journal };
}
const toolTexts = (body) => body.messages.filter((x) => x.role === 'tool').map((x) => x.content);

test('the first request holds the rules, the row and the notes', async (t) => {
  const { m, out } = await row(t, [fin('PASS')], { sectionNote: 'This run reuses an install.', seed: 'the port is 8444' });
  const [system, user] = m.requests[0].messages;
  assert.deepEqual(system, { role: 'system', content: 'You are the tester.' });
  assert.equal(user.role, 'user');
  for (const part of ['A2', 'Run the thing.', 'The thing ran.', 'This run reuses an install.', 'the port is 8444']) assert.ok(user.content.includes(part), part);
  assert.ok(m.requests[0].tools.some((d) => d.function.name === 'finish'));
  assert.equal(out.score, 'PASS');
  assert.equal(out.note, 'because');
});

test('a tool runs and its result goes back to the model', async (t) => {
  const { m, out } = await row(t, [sh('echo hello'), fin('PASS', 'it printed hello')]);
  assert.match(toolTexts(m.requests[1])[0], /hello\n\n?\[exit code 0\]/);
  assert.equal(m.requests[1].messages.at(-2).tool_calls[0].function.name, 'shell');
  assert.equal(out.via, 'shell');
  assert.equal(out.counts.steps, 2);
  assert.equal(out.steps[0].name, 'shell');
  assert.match(out.steps[0].text, /hello/);
});

test('older tool results are cut when the row runs low on room, the newest is whole', async (t) => {
  const long = 'printf "%0600d" 7';
  const { m } = await row(t, [sh(long), sh(`${long}; echo second`), fin('PASS')], {
    limits: { minutes: 60, steps: 80, chars: 1380 },
  });
  const texts = toolTexts(m.requests[2]);
  assert.ok(texts[0].length < 400, String(texts[0].length));
  assert.match(texts[0], /older result removed to save room/);
  assert.ok(texts[1].length > 600);
});

test('a row adds up its model tokens and model time', async (t) => {
  // The Bonsai comparison on 2026-12-14 asks for tokens and time per row. The fake answers 10 in, 5 out.
  const { out } = await row(t, [sh('echo a'), fin('PASS')]);
  assert.equal(out.counts.tokensIn, 20);
  assert.equal(out.counts.tokensOut, 10);
  assert.equal(typeof out.counts.modelMs, 'number');
});

test('text with no tool call is answered with "Use a tool" and counts as a step', async (t) => {
  const { m, out } = await row(t, [{ text: 'I think it works' }, { rawArgs: 'x' }, fin('PASS')]);
  assert.equal(m.requests[1].messages.at(-1).content, 'Use a tool. If the row is done, call finish.');
  assert.match(m.requests[2].messages.at(-1).content, /Use a tool/);
  assert.equal(out.score, 'PASS');
  assert.equal(out.counts.steps, 3);
});

test('an early FAIL is refused once, then stands', async (t) => {
  const { m, out } = await row(t, [fin('FAIL', 'cannot'), sh('echo again'), fin('FAIL', 'still cannot')], { help: { ...allOff, noEarlyGiveUp: true } });
  assert.match(toolTexts(m.requests[1])[0], /^Not accepted yet: you gave up after very few tries\./);
  assert.equal(out.counts.pushed, 1);
  assert.equal(out.score, 'FAIL: still cannot');
});

test('a FAIL after eight steps is not refused', async (t) => {
  const script = [...Array.from({ length: 8 }, (_, i) => sh(`echo ${i}`)), fin('BUG', 'the page broke')];
  const { out } = await row(t, script, { help: { ...allOff, noEarlyGiveUp: true } });
  assert.equal(out.counts.pushed, 0);
  assert.equal(out.score, 'BUG: the page broke');
});

test('the third identical call in a row is not run', async (t) => {
  const { m, out } = await row(t, [sh('echo same'), sh('echo same'), sh('echo same'), fin('PASS')], { help: { ...allOff, repeatStop: true } });
  assert.match(toolTexts(m.requests[3]).at(-1), /^Not run: this did not change anything three times\./);
  assert.equal(out.counts.repeats, 1);
  assert.equal(out.steps.filter((s) => s.notRun).length, 1);
});

test('a call that worked is never told it does not work, however often it repeats', async (t) => {
  // Row F1: the menu opened (Done), the repeat was answered "Already done", and the third same click
  // was told "It does not work". Gemma scored a working menu FAIL and blocked ten rows.
  const click = { call: { name: 'click', args: { ref: 'e335' } } };
  let n = 0;
  const tool = async () => {
    n += 1;
    const text = n === 1 ? 'Done: clicked button "Actions". Do not repeat it.' : 'Already done: your last step clicked button "Actions", and it worked.';
    return { text, full: text, via: 'browser' };
  };
  const { m } = await row(t, [click, click, click, click, fin('PASS')], { help: { ...allOff, repeatStop: true }, tool });
  // The third and fourth are not sent (row A4), but are never told they do not work.
  assert.equal(n, 2);
  for (const text of toolTexts(m.requests[4])) assert.doesNotMatch(text, /does not work/);
});

test('a call that worked, repeated a third time, is not sent and is told to go on', async (t) => {
  // Row A4 on 2026-12-14: with no stop for a call that worked, Gemma typed "root" 70 times.
  const type = { call: { name: 'type_text', args: { ref: 'e2', text: 'root' } } };
  let n = 0;
  const tool = async () => { n += 1; const text = 'Done: typed into textbox "Username". Do not repeat it.'; return { text, full: text, via: 'browser' }; };
  const { m, out } = await row(t, [type, type, type, type, fin('PASS')], { help: { ...allOff, repeatStop: true }, tool });
  assert.equal(n, 2);
  const told = toolTexts(m.requests[3]).at(-1);
  assert.match(told, /^Not run: you already did this and it worked\. Doing it again changes nothing\./);
  assert.doesNotMatch(told, /does not work/);
  assert.equal(out.counts.repeats, 2);
});

test('a click that changes the page each time, like a switch, is sent a third time', async (t) => {
  // Row D10 asks for on, off, then on again. Each click changed the page, but the third was not sent.
  const click = { call: { name: 'click', args: { ref: 'e50' } } };
  let n = 0;
  const tool = async () => {
    n += 1;
    const text = `Done: clicked switch "Raw SQL". Do not repeat it; go on from the page below.\nNew on the page (1 line):\n  - switch "Raw SQL"${n % 2 ? ' [checked]' : ''}`;
    return { text, full: text, via: 'browser' };
  };
  await row(t, [click, click, click, fin('PASS')], { help: { ...allOff, repeatStop: true }, tool });
  assert.equal(n, 3);
});

test('the same result a third time from different calls is flagged too', async (t) => {
  const { m, out } = await row(t, [sh('echo same'), sh('echo  same'), sh('echo   same'), fin('PASS')], { help: { ...allOff, repeatStop: true } });
  assert.match(toolTexts(m.requests[3]).at(-1), /did not change anything three times/);
  assert.equal(out.counts.repeats, 1);
});

test('with the repeat stop off, the same call runs every time', async (t) => {
  const { out } = await row(t, [sh('echo same'), sh('echo same'), sh('echo same'), fin('PASS')]);
  assert.equal(out.counts.repeats, 0);
});

test('the first PASS gets the proof question, the second finish stands', async (t) => {
  const { m, out } = await row(t, [fin('PASS'), fin('BUG', 'on a second look it is wrong')], { help: { ...allOff, proof: true } });
  assert.match(toolTexts(m.requests[1])[0], /^Before PASS: the row passes when: The thing ran\./);
  assert.equal(out.counts.proofAsked, 1);
  assert.equal(out.score, 'BUG: on a second look it is wrong');
});

test('a PASS whose proof comes back as text, with no second finish, still stands', async (t) => {
  // Row F13 on 2026-12-13: Gemma gave its proof in words, then said the row was done, 74 times.
  const { out } = await row(t, [{ call: { name: 'look', args: {} } }, fin('PASS', 'it printed The thing ran'), { text: 'The page showed The thing ran.' }, { text: 'I have already called finish.' }], {
    help: { ...allOff, proof: true },
    tool: async () => ({ text: 'The thing ran', full: 'The thing ran', via: 'browser' }),
  });
  assert.equal(out.score, 'PASS');
  assert.ok(out.counts.steps <= 3, `took ${out.counts.steps} steps`);
});

test('a reply with no tool before any finish still gets "use a tool"', async (t) => {
  const { out, m } = await row(t, [{ text: 'thinking' }, fin('FAIL', 'no')], { help: { ...allOff, proof: true } });
  assert.equal(out.score, 'FAIL: no');
  assert.match(JSON.stringify(m.requests[1].messages.at(-1)), /Use a tool\. If the row is done, call finish\./);
});

test('NEEDS-STAGE-B is accepted at once', async (t) => {
  const { out, m } = await row(t, [fin('NEEDS-STAGE-B', 'a picture of the screen')], { help: { noEarlyGiveUp: true, repeatStop: true, proof: true } });
  assert.equal(out.score, 'NEEDS-STAGE-B: a picture of the screen');
  assert.equal(m.requests.length, 1);
});

test('a score that is not one of the four is sent back', async (t) => {
  const { out, m } = await row(t, [fin('DONE'), fin('PASS')]);
  assert.match(toolTexts(m.requests[1])[0], /PASS, FAIL, BUG or NEEDS-STAGE-B/);
  assert.equal(out.score, 'PASS');
});

test('the row ends when it runs out of steps', async (t) => {
  const { out } = await row(t, [sh('echo 1'), sh('echo 2'), sh('echo 3')], { limits: { minutes: 60, steps: 2 } });
  assert.equal(out.score, 'FAIL: ran out of steps');
});

test('the row ends when it runs out of time', async (t) => {
  let clock = 0;
  const { out } = await row(t, [sh('echo 1'), sh('echo 2')], { limits: { minutes: 1, steps: 80 }, now: () => { clock += 40000; return clock; } });
  assert.equal(out.score, 'FAIL: ran out of time');
});

test('a dead model address rejects the row and scores nothing', async (t) => {
  await assert.rejects(row(t, [sh('echo 1'), { status: 503 }, { status: 503 }, { status: 503 }]), ModelDown);
});

test('every printed line is one the page can read', async (t) => {
  const { lines } = await row(t, [{ text: 'thinking aloud' }, sh('echo hi'), { call: { name: 'remember', args: { fact: 'x' } } }, sh('exit 2'), fin('PASS')]);
  assert.ok(lines.length >= 4);
  const events = lines.flatMap((l) => mapLine('codex', l));
  assert.deepEqual(events.filter((e) => e.kind === 'unknown'), []);
  assert.ok(events.some((e) => e.kind === 'say' && e.text === 'thinking aloud'));
  const results = events.filter((e) => e.kind === 'result');
  assert.ok(results.some((e) => /hi/.test(e.text) && e.error === false));
  assert.ok(results.some((e) => e.error === true));
  for (const l of lines) assert.ok(l.endsWith('\n') && !l.slice(0, -1).includes('\n'));
});

test('a request the address refuses as too long ends the row as a FAIL, not the run', async (t) => {
  const { out } = await row(t, [sh('echo one'), { status: 400 }]);
  assert.match(out.score, /^FAIL: the model's address refused the request \(400\)/);
  assert.equal(out.counts.steps, 1);
});

test('a refused key still ends the program', async (t) => {
  await assert.rejects(row(t, [{ status: 401 }]), /refused the request \(401\)/);
});

test('a long row stays inside the room the model has', async (t) => {
  const big = 'printf "%03000d" 7';
  const script = [...Array.from({ length: 12 }, (_, i) => sh(`${big}; echo ${i}`)), fin('PASS')];
  const { m, out } = await row(t, script, { limits: { minutes: 60, steps: 80, chars: 6000 } });
  assert.equal(out.score, 'PASS');
  for (const body of m.requests) {
    const size = body.messages.reduce((n, x) => n + (x.content ?? '').length, 0);
    assert.ok(size <= 6000 + 3200, `request of ${size} characters`);
    assert.equal(body.messages[0].role, 'system');
    assert.match(body.messages[1].content, /Run the thing/);
    assert.notEqual(body.messages[2]?.role, 'tool');
  }
  assert.match(JSON.stringify(m.requests.at(-1).messages), /earlier steps were removed/);
});

// A stand-in tool that returns a picture, as the page and screen tools of stage B do.
const picture = (side, fill) => ({ width: side, height: side, url: `data:image/x-rgb;w=${side};h=${side};base64,${Buffer.alloc(side * side * 3, fill).toString('base64')}` });
const see = { call: { name: 'see_page', args: {} } };
const picTool = (side = 48) => {
  let n = 0;
  return async (call) => {
    if (call.name !== 'see_page') return { text: 'ok', full: 'ok', error: false, via: 'shell' };
    n += 1;
    return { text: 'A picture of the page follows.', full: 'A picture of the page follows.', error: false, via: 'browser', picture: picture(side, n) };
  };
};
const REMOVED_STEPS = /earlier steps were removed to save room/;

test('a picture from a tool goes to the model right after the tool result', async (t) => {
  const { m, out } = await row(t, [see, fin('PASS')], { tool: picTool() });
  const msgs = m.requests[1].messages;
  assert.equal(msgs.at(-2).role, 'tool');
  assert.equal(msgs.at(-2).content, 'A picture of the page follows.');
  assert.deepEqual(msgs.at(-1), { role: 'user', content: [{ type: 'text', text: 'The picture:' }, { type: 'image_url', image_url: { url: picture(48, 1).url } }] });
  assert.equal(out.score, 'PASS');
});

test('only the newest picture stays in the conversation', async (t) => {
  const { m } = await row(t, [see, see, fin('PASS')], { tool: picTool() });
  const users = m.requests[2].messages.filter((x) => x.role === 'user');
  assert.equal(users.at(-2).content, '[an earlier picture was removed to save room]');
  assert.equal(users.at(-1).content[1].image_url.url, picture(48, 2).url);
  assert.equal(JSON.stringify(m.requests[2]).includes(picture(48, 1).url), false);
});

test('a picture counts as 1,200 characters of the conversation, not as its bytes', async (t) => {
  // 480 x 480 is 921,600 characters of base64: far past the limit if it were counted as text.
  const { m } = await row(t, [see, see, fin('PASS')], { tool: picTool(480) });
  assert.doesNotMatch(JSON.stringify(m.requests[2].messages.map((x) => (typeof x.content === 'string' ? x.content : ''))), REMOVED_STEPS);
  // And it is not free either: with room for 1,000 characters, a picture pushes the oldest step out.
  const tight = await row(t, [see, see, fin('PASS')], { tool: picTool(), limits: { minutes: 60, steps: 80, chars: 1000 } });
  assert.match(JSON.stringify(tight.m.requests[2].messages), REMOVED_STEPS);
  const roomy = await row(t, [see, see, fin('PASS')], { tool: async () => ({ text: 'ok', full: 'ok', error: false, via: 'browser' }), limits: { minutes: 60, steps: 80, chars: 1000 } });
  assert.doesNotMatch(JSON.stringify(roomy.m.requests[2].messages), REMOVED_STEPS);
});

test('in stage b there is no NEEDS-STAGE-B score: it is sent back, and the row goes on', async (t) => {
  const { m, out } = await row(t, [fin('NEEDS-STAGE-B', 'needs a picture'), fin('FAIL', 'could not')], { stage: 'b' });
  assert.equal(toolTexts(m.requests[1])[0], 'The score must be PASS, FAIL or BUG.');
  assert.equal(out.score, 'FAIL: could not');
  assert.deepEqual(m.requests[0].tools.find((d) => d.function.name === 'finish').function.parameters.properties.score.enum, ['PASS', 'FAIL', 'BUG']);
});
