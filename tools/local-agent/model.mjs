// One chat request to a model served at an OpenAI-style address.

// The address does not answer: refused, timed out, or a server fault. Not the model's wrong answer.
export class ModelDown extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelDown';
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TIMINGS = ['cache_n', 'prompt_n', 'prompt_ms', 'prompt_per_token_ms', 'prompt_per_second',
  'predicted_n', 'predicted_ms', 'predicted_per_token_ms', 'predicted_per_second', 'draft_n', 'draft_n_accepted'];

function modelTimings(data) {
  const values = { ...data.timings, cache_n: data.timings?.cache_n ?? data.usage?.prompt_tokens_details?.cached_tokens };
  const present = TIMINGS.filter((name) => Number.isFinite(values[name]) && values[name] >= 0);
  return present.length ? Object.fromEntries(present.map((name) => [name, values[name]])) : undefined;
}

function parseCall(raw) {
  if (!raw?.function?.name) return { call: null, badArgs: false };
  let args = {};
  let badArgs = false;
  const text = raw.function.arguments;
  if (text && typeof text === 'object' && !Array.isArray(text)) {
    args = text;
  } else {
    try {
      const parsed = JSON.parse(text === undefined || text === '' ? '{}' : text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
      else badArgs = true;
    } catch {
      badArgs = true;
    }
  }
  return { call: { id: raw.id ?? 'call_0', name: raw.function.name, args }, badArgs };
}

async function once({ url, key, body, timeoutMs }) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ModelDown(`the model's address did not answer: ${e.cause?.code ?? e.name}`);
  }
  if (res.status >= 500) throw new ModelDown(`the model's address answered ${res.status}`);
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`the model's address refused the request (${res.status}): ${text.slice(0, 300)}`), { status: res.status });
  try {
    return JSON.parse(text);
  } catch {
    throw new ModelDown('the model\'s address answered something that is not JSON');
  }
}

export async function ask({ url, key, model, messages, tools, thinkTokens = 0, timeoutMs = 900000, retryMs = 20000, tries = 3 }) {
  const body = { model, messages, temperature: 0, max_tokens: 700 + thinkTokens };
  if (tools?.length) body.tools = tools;
  if (thinkTokens > 0) {
    body.chat_template_kwargs = { enable_thinking: true };
    body.reasoning_budget_tokens = thinkTokens;
  }
  const began = Date.now();
  let last;
  for (let n = 0; n < tries; n += 1) {
    if (n > 0) await sleep(retryMs);
    try {
      const data = await once({ url, key, body, timeoutMs });
      const msg = data.choices?.[0]?.message ?? {};
      const { call, badArgs } = parseCall(msg.tool_calls?.[0]);
      return {
        call,
        badArgs,
        text: typeof msg.content === 'string' ? msg.content : '',
        promptTokens: data.usage?.prompt_tokens ?? 0,
        outTokens: data.usage?.completion_tokens ?? 0,
        timings: modelTimings(data),
        ms: Date.now() - began,
      };
    } catch (e) {
      if (!(e instanceof ModelDown)) throw e;
      last = e;
    }
  }
  throw last;
}
