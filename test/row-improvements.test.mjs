import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runRow } from '../tools/local-agent/row.mjs';
import { stepsFile } from '../tools/local-agent/main.mjs';

const invoke = (name, args = {}) => ({ name, args });
const finish = (score, note, evidence) => invoke('finish', { score, note, ...(evidence === undefined ? {} : { evidence }) });
const read = invoke('look');
const search = invoke('openldr_search', { query: 'orders' });
const observation = 'Indexed 60 orders';
const report = (text, more = {}) => ({ text, full: text, via: 'browser', ...more });
const help = { proof: true, repeatStop: true };
const toolTexts = (request) => request.messages.filter((m) => m.role === 'tool').map((m) => m.content);

async function run(t, script, options = {}) {
  const requests = [];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const current = script[requests.length];
    assert.ok(current, 'unexpected model request');
    requests.push(JSON.parse(init.body));
    const tool = current.name
      ? { id: `call_${requests.length}`, type: 'function', function: { name: current.name, arguments: JSON.stringify(current.args) } }
      : null;
    return Response.json({
      choices: [{ message: { content: current.content, ...(tool ? { tool_calls: [tool] } : {}) } }],
      usage: { prompt_tokens: 20, completion_tokens: 5 }, ...(current.timings ? { timings: current.timings } : {}),
    });
  });
  const out = await runRow({
    id: 'A2', step: 'Index the orders.', passWhen: 'The list shows 60 indexed orders.', rules: 'Score only observed results.',
    model: { model: 'stand-in', url: 'https://example.invalid', tries: 1 },
    ctx: { servers: {}, journal: { text: () => '' }, ...options.ctx }, help: { ...help, ...options.help },
    limits: { minutes: 1, steps: script.length, ...options.limits },
    emit: { said() {}, tool() {} },
    tool: async (call) => {
      calls.push(call);
      return options.tool?.(call, calls.length) ?? report(observation);
    },
  });
  return { out, requests, calls };
}

test('a grounded PASS can finish in one call after the observation', async (t) => {
  const evidence = [{ ref: 'E1', observation }];
  const { out, requests } = await run(t, [read, finish('PASS', 'The list showed that it Indexed 60 orders.', evidence)]);
  assert.equal(out.score, 'PASS');
  assert.equal(out.counts.proofAsked, 0);
  assert.match(toolTexts(requests[1]).at(-1), /Evidence ref: E1/);
  assert.deepEqual(out.evidence, evidence);
  assert.equal(out.steps[0].ref, 'E1');
});

test('a finish may describe how its literal observation supports an indirect criterion', async (t) => {
  const evidence = [{ ref: 'E1', observation: 'No results found' }];
  const { out } = await run(t, [read, finish('PASS', 'The order is hidden because the filtered list says No results found.', evidence)], {
    tool: () => report('No results found'),
  });
  assert.equal(out.score, 'PASS');
  assert.deepEqual(out.evidence, evidence);
});

test('a tentative PASS does not stand when its follow-up is empty or contradicts the score', async (t) => {
  for (const content of ['', 'Done.', 'It did not index 60 orders. The list is empty.']) {
    await t.test(JSON.stringify(content), async (t) => {
      const { out, requests } = await run(t, [read, finish('PASS', observation), { content }, finish('FAIL', 'The list is empty.')]);
      assert.equal(out.score, 'FAIL: The list is empty.');
      assert.match(requests[3].messages.at(-1).content, /Use a tool/);
    });
  }
});

test('literal proof prose corroborated by a product observation can complete an outstanding proof request', async (t) => {
  const { out } = await run(t, [read, finish('PASS', observation), { content: 'The list displayed Indexed 60 orders.' }]);
  assert.equal(out.score, 'PASS');
  assert.match(out.note, /proof given as text/);
  assert.deepEqual(out.evidence, [{ ref: 'E1', observation }]);
});

test('repeating the tentative note in prose without any tool observation never confirms a PASS', async (t) => {
  const { out } = await run(t, [finish('PASS', observation), { content: 'The list displayed Indexed 60 orders.' }]);
  assert.match(out.score, /^FAIL/);
  assert.notEqual(out.note, observation);
});

test('invalid explicit evidence stays unproved across multiple finish calls', async (t) => {
  const { out, requests } = await run(t, [
    read,
    finish('PASS', 'The list showed 60 indexed orders.', [{ ref: 'E99', observation }]),
    finish('PASS', '', [{ ref: 'E1', observation }]),
    finish('PASS', 'The list showed 60 indexed orders.', [{ ref: 'E1', observation: 'It indexed 61 orders instead' }]),
    finish('PASS', 'It never indexed any orders.', [{ ref: 'E1', observation }]),
    finish('PASS', ''),
    finish('BUG', 'The list is empty.'),
  ]);
  assert.equal(out.score, 'BUG: The list is empty.');
  for (const request of requests.slice(2)) assert.match(toolTexts(request).at(-1), /Before PASS/);
});

test('a guide, write acknowledgement, or tool error cannot be used as product evidence', async (t) => {
  const { out, requests } = await run(t, [
    invoke('read_guide'), invoke('click', { ref: 'e1' }), read,
    finish('PASS', observation, [{ ref: 'E1', observation }]), finish('FAIL', 'Could not confirm the count.'),
  ], {
    tool: (call) => call.name === 'look' ? report(observation, { error: true })
      : report(call.name === 'click' ? `Done: ${observation}` : observation),
  });
  assert.equal(out.score, 'FAIL: Could not confirm the count.');
  assert.doesNotMatch(toolTexts(requests.at(-1)).join('\n').split('Before PASS')[0], /Evidence ref:/);
});

test('cross-tool cycles are flagged once without preventing later calls from running', async (t) => {
  const script = [...Array.from({ length: 5 }, () => [read, search]).flat(), finish('FAIL', 'The order list was never available.')];
  const { out, requests, calls } = await run(t, script, { tool: (call) => report(call.name === 'look' ? 'Waiting for data' : 'Found command: list') });
  assert.equal(calls.length, 10);
  assert.equal(out.counts.cycles, 1);
  assert.match(toolTexts(requests.at(-1)).join('\n'), /same sequence of tools and results/i);
});

test('changing snapshots and actions can run through repeated sequences', async (t) => {
  const click = invoke('click', { ref: 'e1' });
  const script = [...Array.from({ length: 4 }, () => [read, click]).flat(), read, read, read, finish('FAIL', 'No completed result yet.')];
  const { out, calls } = await run(t, script, {
    tool: (call, step) => report(call.name === 'look' ? `Listed ${step} of 60 orders` : 'Done: clicked Refresh.'),
  });
  assert.equal(calls.length, 11);
  assert.equal(out.counts.cycles, 0);
  assert.equal(out.counts.repeats, 0);
});

test('long observations remain an identical prefix until the compaction checkpoint', async (t) => {
  const script = [...Array.from({ length: 9 }, (_, i) => invoke('look', { browser: i })), finish('FAIL', 'No complete result yet.')];
  const { requests } = await run(t, script, {
    limits: { chars: 3400 },
    tool: (_, i) => report(`Result ${i} ${'x'.repeat(660)} end of result ${i}`),
  });
  assert.deepEqual(requests[2].messages.slice(0, requests[1].messages.length), requests[1].messages);
  assert.deepEqual(requests[3].messages.slice(0, requests[2].messages.length), requests[2].messages);
  assert.ok(requests.some((r) => r.messages[2]?.content.includes('earlier steps were removed')));
  requests.slice(1).forEach((request, i) => {
    assert.match(toolTexts(request).at(-1), new RegExp(`end of result ${i + 1}$`));
    assert.ok(request.messages.reduce((n, m) => n + m.content.length, 0) <= 3400);
  });
});

test('Kasi model timings are recorded for each response in the steps evidence', async (t) => {
  const timings = { cache_n: 0, prompt_n: 16, prompt_ms: 101.25, predicted_n: 7, predicted_ms: 22.5, extra: 'ignored' };
  const { out } = await run(t, [
    { ...read, timings }, { content: 'I should confirm the result.' },
    { ...finish('FAIL', 'The list is empty.'), timings: { ...timings, cache_n: 14, prompt_n: 2 } },
  ]);
  assert.deepEqual(out.steps[0].model.timings, { cache_n: 0, prompt_n: 16, prompt_ms: 101.25, predicted_n: 7, predicted_ms: 22.5 });
  assert.equal(out.steps[1].model.promptTokens, 20);
  assert.equal(out.steps[1].model.timings, undefined);
  assert.equal(out.steps[2].model.timings.cache_n, 14);
  const md = stepsFile('A2', out);
  assert.match(md, /0 cached tokens.*101\.25 ms prefill.*22\.5 ms decode/);
  assert.match(md, /14 cached tokens/);
});

test('a concrete challenged finish can use actual setup output or a visual negative', async (t) => {
  await t.test('setup', async (t) => {
    const note = 'The installer reported that the database migrated and the health check returned 200.';
    const { out } = await run(t, [invoke('shell', { command: './install.sh' }), finish('PASS', note), finish('PASS', note)], {
      tool: () => report('Migrated database. Checking readiness: HTTP 200', { via: 'shell' }),
    });
    assert.equal(out.score, 'PASS');
    assert.equal(out.counts.proofAsked, 1);
  });
  await t.test('visual negative', async (t) => {
    const note = 'The toolbar showed Search and Refresh; the prohibited edit button is not visible in either view.';
    const { out } = await run(t, [invoke('see_page'), finish('PASS', note), finish('PASS', note)], {
      tool: () => report('A picture follows.', { picture: { url: 'data:image/png;base64,ZmFrZQ==' } }),
    });
    assert.equal(out.score, 'PASS');
    assert.equal(out.counts.proofAsked, 1);
  });
});

test('an explicit second PASS cannot disavow its proof or be empty', async (t) => {
  const { out } = await run(t, [
    read, finish('PASS', observation), finish('PASS', 'I could not verify that 60 orders were indexed.'),
    finish('PASS', 'It did not index the expected 60 orders.'), finish('PASS', 'It passed.'),
    finish('PASS', ''), finish('FAIL', 'The row could not be verified.'),
  ]);
  assert.equal(out.score, 'FAIL: The row could not be verified.');
});

test('identical long results reuse the current full observation and changing results get new refs', async (t) => {
  const one = `First view ${'x'.repeat(450)} end of first`;
  const two = `Updated view ${'y'.repeat(450)} end of updated`;
  const { out, requests } = await run(t, [read, read, read, read, finish('FAIL', 'The expected count never appeared.')], {
    tool: (_, n) => report(n < 3 ? one : two),
  });
  assert.match(toolTexts(requests[1]).at(-1), /Evidence ref: E1/);
  assert.match(toolTexts(requests[2]).at(-1), /same observation.*E1/i);
  assert.doesNotMatch(toolTexts(requests[2]).at(-1), /end of first/);
  assert.match(toolTexts(requests[3]).at(-1), /Evidence ref: E3.*end of updated/s);
  assert.match(toolTexts(requests[4]).at(-1), /same observation.*E3/i);
  assert.equal(out.steps[1].text, one);
  assert.equal(out.steps[3].text, two);
});

test('compaction keeps a usable full observation after identical results and many proof requests', async (t) => {
  const full = `Order list ${'x'.repeat(750)} end of list`;
  const rejected = () => finish('PASS', 'a claim that has no concrete observation ' + 'a'.repeat(240), [{ ref: 'E99', observation }]);
  const script = [read, read, ...Array.from({ length: 12 }, rejected), finish('FAIL', 'No confirmation.')];
  const { requests, out } = await run(t, script, { limits: { chars: 2300 }, tool: () => report(full) });
  assert.match(toolTexts(requests[2]).at(-1), /same observation.*E1/i);
  assert.match(JSON.stringify(requests.at(-1).messages), /earlier steps were removed/);
  assert.ok(toolTexts(requests.at(-1)).some((text) => text.includes(full)), 'the current observation remains usable');
  for (const request of requests) assert.ok(request.messages.reduce((n, m) => n + m.content.length, 0) <= 2300);
  assert.equal(out.score, 'FAIL: No confirmation.');
});

test('a picture-required row accepts a concrete reference to an image actually presented', async (t) => {
  const note = 'The order list shows 60 bars in the pictured chart.';
  const image = { url: 'data:image/png;base64,ZmFrZQ==' };
  const citation = [{ ref: 'E2', observation: 'The order list shows 60 bars in the pictured chart.' }];
  const { out, requests } = await run(t, [
    read, invoke('see_page'),
    finish('PASS', 'The list showed 60 indexed orders.', [{ ref: 'E1', observation }]),
    finish('PASS', note), finish('PASS', note, citation),
  ], {
    ctx: { requiresPicture: new Set(['A2']) },
    tool: (call) => call.name === 'see_page' ? report('A picture of the page follows.', { picture: image }) : report(observation),
  });
  assert.equal(out.score, 'PASS');
  assert.equal(out.counts.proofAsked, 2);
  assert.match(toolTexts(requests[2]).at(-1), /Evidence ref: E2.*picture/i);
  assert.deepEqual(out.evidence, citation);
});

test('a text-only run cannot satisfy a picture-required row by disabling the proof helper', async (t) => {
  const { out } = await run(t, [read, finish('PASS', observation, [{ ref: 'E1', observation }]), finish('FAIL', 'The chart required a picture.')], {
    ctx: { requiresPicture: new Set(['A2']), pictures: false }, help: { proof: false },
  });
  assert.equal(out.score, 'FAIL: The chart required a picture.');
});

test('a compacted observation receives a new full reference when read again', async (t) => {
  const original = `Original orders ${'x'.repeat(760)} end of original`;
  const updated = `Alternate orders ${'y'.repeat(760)} end of alternate`;
  const other = invoke('look', { browser: '2' });
  const { requests, out } = await run(t, [read, read, other, read, finish('FAIL', 'No observed result satisfied the row.')], {
    limits: { chars: 1750 },
    tool: (call) => report(call.args.browser ? updated : original),
  });
  assert.match(toolTexts(requests[2]).at(-1), /same observation.*E1/i);
  assert.ok(toolTexts(requests[3]).every((text) => !text.includes('Same observation as E1')));
  assert.match(toolTexts(requests[4]).at(-1), /Evidence ref: E4.*end of original/s);
  assert.equal(out.steps[1].text, original);
});

test('an unchanged poll gives a neutral hint and can still become ready on a later read', async (t) => {
  const { calls, requests, out } = await run(t, [
    read, read, read, read, finish('PASS', 'The ready view shows Indexed 60 orders.', [{ ref: 'E4', observation }]),
  ], {
    tool: (_, n) => report(n === 4 ? observation : 'Waiting for the orders to be indexed'),
  });
  assert.equal(calls.length, 4);
  assert.equal(out.score, 'PASS');
  assert.match(toolTexts(requests[3]).at(-1), /same observation three times/);
  assert.doesNotMatch(toolTexts(requests[3]).at(-1), /does not work/);
});

test('one-token observed setup output can support a concrete challenged finish', async (t) => {
  const note = 'The command reported root as the current Unix user.';
  const { out } = await run(t, [invoke('shell', { command: 'whoami' }), finish('PASS', note), finish('PASS', note)], {
    tool: () => report('root\n[exit code 0]', { via: 'shell' }),
  });
  assert.equal(out.score, 'PASS');
});

test('quoting unrelated tool output does not finish the row in one call', async (t) => {
  const title = 'System maintenance dashboard';
  const { out } = await run(t, [
    read, finish('PASS', 'The order list showed the System maintenance dashboard.', [{ ref: 'E1', observation: title }]),
    finish('FAIL', 'The expected list was unavailable.'),
  ], { tool: () => report(title) });
  assert.equal(out.score, 'FAIL: The expected list was unavailable.');
  assert.equal(out.counts.proofAsked, 1);
});

test('a challenged finish requires a note tied to the actual observation', async (t) => {
  const note = 'Everything looks fine now.';
  const { out } = await run(t, [
    read, finish('PASS', note), finish('PASS', note), finish('FAIL', 'The expected count was unavailable.'),
  ], { tool: () => report('System maintenance dashboard') });
  assert.equal(out.score, 'FAIL: The expected count was unavailable.');
});
