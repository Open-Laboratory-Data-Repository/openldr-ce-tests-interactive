import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ask, ModelDown } from '../tools/local-agent/model.mjs';
import { fakeModel } from './fixtures/fake-model.mjs';

const base = { key: 'k', model: 'x', messages: [{ role: 'user', content: 'hi' }], tools: [], thinkTokens: 600, retryMs: 0 };

test('a tool call comes back parsed', async (t) => {
  const m = await fakeModel([{ call: { name: 'shell', args: { command: 'ls' } } }]);
  t.after(() => m.close());
  const r = await ask({ ...base, url: m.url });
  assert.equal(r.call.name, 'shell');
  assert.deepEqual(r.call.args, { command: 'ls' });
  assert.equal(r.badArgs, false);
  assert.equal(r.promptTokens, 10);
  assert.equal(r.outTokens, 5);
  const sent = m.requests[0];
  assert.equal(sent.model, 'x');
  assert.equal(sent.temperature, 0);
  assert.deepEqual(sent.chat_template_kwargs, { enable_thinking: true });
  assert.equal(sent.reasoning_budget_tokens, 600);
  assert.equal(sent.max_tokens, 1300);
  assert.equal(m.headers[0].authorization, 'Bearer k');
});

test('text without a call', async (t) => {
  const m = await fakeModel([{ text: 'hello' }]);
  t.after(() => m.close());
  const r = await ask({ ...base, url: m.url });
  assert.equal(r.call, null);
  assert.equal(r.text, 'hello');
});

test('arguments that are not JSON', async (t) => {
  const m = await fakeModel([{ rawArgs: 'not json' }]);
  t.after(() => m.close());
  const r = await ask({ ...base, url: m.url });
  assert.equal(r.call.name, 'shell');
  assert.deepEqual(r.call.args, {});
  assert.equal(r.badArgs, true);
});

test('arguments that are JSON but not an object count as bad', async (t) => {
  const m = await fakeModel([{ rawArgs: '"ls"' }]);
  t.after(() => m.close());
  const r = await ask({ ...base, url: m.url });
  assert.deepEqual(r.call.args, {});
  assert.equal(r.badArgs, true);
});

test('a dead address throws ModelDown after three tries', async (t) => {
  const m = await fakeModel([{ status: 503 }, { status: 503 }, { status: 503 }]);
  t.after(() => m.close());
  await assert.rejects(ask({ ...base, url: m.url }), ModelDown);
  assert.equal(m.requests.length, 3);
});

test('one bad answer then a good one is not ModelDown', async (t) => {
  const m = await fakeModel([{ status: 503 }, { text: 'back' }]);
  t.after(() => m.close());
  const r = await ask({ ...base, url: m.url });
  assert.equal(r.text, 'back');
});

test('an address that never answers throws ModelDown', async (t) => {
  const m = await fakeModel([{ hang: true }, { hang: true }, { hang: true }]);
  t.after(() => m.close());
  await assert.rejects(ask({ ...base, url: m.url, timeoutMs: 60 }), ModelDown);
});

test('a refused connection throws ModelDown', async () => {
  const m = await fakeModel([]);
  await m.close();
  await assert.rejects(ask({ ...base, url: m.url }), ModelDown);
});

test('a request the server rejects is an error, not ModelDown', async (t) => {
  const m = await fakeModel([{ status: 400 }]);
  t.after(() => m.close());
  await assert.rejects(ask({ ...base, url: m.url }), (e) => !(e instanceof ModelDown) && /400/.test(e.message));
  assert.equal(m.requests.length, 1);
});

test('thinkTokens 0 sends no thinking fields', async (t) => {
  const m = await fakeModel([{ text: 'ok' }]);
  t.after(() => m.close());
  await ask({ ...base, url: m.url, thinkTokens: 0 });
  assert.equal('chat_template_kwargs' in m.requests[0], false);
  assert.equal('reasoning_budget_tokens' in m.requests[0], false);
  assert.equal(m.requests[0].max_tokens, 700);
});

test('no key sends no Authorization header', async (t) => {
  const m = await fakeModel([{ text: 'ok' }]);
  t.after(() => m.close());
  await ask({ ...base, url: m.url, key: '' });
  assert.equal(m.headers[0].authorization, undefined);
});
