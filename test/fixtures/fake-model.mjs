// A stand-in for a model served at an OpenAI-style address. It answers from a script, in order.
// A script entry is one of:
//   { call: { name, args } }   a tool call
//   { text }                   plain text, no tool call
//   { rawArgs, name? }         a tool call whose arguments are this exact text
//   { status }                 an HTTP error with that status
//   { hang: true }             no answer at all
//   (body) => entry            a function of the request, giving one of the above
import { createServer } from 'node:http';

function message(entry, n) {
  if (entry.text !== undefined) return { role: 'assistant', content: entry.text };
  const fn = entry.call
    ? { name: entry.call.name, arguments: JSON.stringify(entry.call.args ?? {}) }
    : { name: entry.name ?? 'shell', arguments: entry.rawArgs };
  return { role: 'assistant', content: null, tool_calls: [{ id: `call_${n}`, type: 'function', function: fn }] };
}

export async function fakeModel(script = [], { models = ['x'] } = {}) {
  const requests = [];
  const headers = [];
  const left = [...script];
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end('not found');
      return;
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push(body);
      headers.push(req.headers);
      let entry = left.shift();
      if (typeof entry === 'function') entry = entry(body);
      if (!entry) { res.writeHead(500).end('the fake model has no more answers'); return; }
      if (entry.hang) return;
      if (entry.status) { res.writeHead(entry.status).end('fake error'); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ index: 0, message: message(entry, requests.length), finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/v1/chat/completions`,
    port,
    requests,
    headers,
    left,
    close() {
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    },
  };
}
