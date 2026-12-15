// A small MCP client over stdio: one JSON-RPC object per line.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

class Stopped extends Error {}
class Late extends Error {}

function connect({ command, args, env }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (e) {
      reject(new Error(`could not start ${command}: ${e.message}`));
      return;
    }
    const waiting = new Map();
    let nextId = 1;
    const conn = { child, dead: false, why: '' };
    const end = (why) => {
      if (conn.dead) return;
      conn.dead = true;
      conn.why = why;
      for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new Stopped(why)); }
      waiting.clear();
    };
    conn.exited = new Promise((done) => child.once('close', done));
    child.once('error', (e) => { end(e.message); reject(new Error(`could not start ${command}: ${e.message}`)); });
    child.once('exit', (code, signal) => end(signal ? `ended by ${signal}` : `exit code ${code}`));
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const w = waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id);
      clearTimeout(w.timer);
      w.resolve(msg);
    });
    conn.request = (method, params, timeoutMs) => new Promise((res, rej) => {
      if (conn.dead) { rej(new Stopped(conn.why)); return; }
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => { waiting.delete(id); rej(new Late(`no answer in ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      waiting.set(id, { resolve: res, reject: rej, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    conn.notify = (method) => { if (!conn.dead) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`); };
    child.once('spawn', () => {
      conn.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ti-local', version: '1' } }, 120000)
        .then(() => { conn.notify('notifications/initialized'); resolve(conn); })
        .catch((e) => { child.kill('SIGKILL'); reject(new Error(`could not start ${command}: ${e.message}`)); });
    });
  });
}

async function shut(conn) {
  if (!conn || conn.child.exitCode !== null || conn.child.signalCode !== null) return;
  conn.child.stdin.end();
  const gone = await Promise.race([conn.exited.then(() => true), new Promise((d) => setTimeout(() => d(false), 2000))]);
  if (gone) return;
  conn.child.kill('SIGTERM');
  const gone2 = await Promise.race([conn.exited.then(() => true), new Promise((d) => setTimeout(() => d(false), 3000))]);
  if (!gone2) { conn.child.kill('SIGKILL'); await conn.exited; }
}

export async function startMcp({ command, args = [], env = {} }) {
  const spec = { command, args, env };
  let conn = await connect(spec);

  async function attempt(name, toolArgs, timeoutMs) {
    const msg = await conn.request('tools/call', { name, arguments: toolArgs }, timeoutMs);
    if (msg.error) return { text: msg.error.message ?? 'the tool failed', error: true };
    const content = msg.result?.content ?? [];
    const parts = content.filter((p) => p.type === 'text').map((p) => p.text);
    // Pictures (a screenshot) come back beside the text, as the server sent them: base64 and a type.
    const images = content.filter((p) => p.type === 'image' && typeof p.data === 'string').map((p) => ({ mimeType: p.mimeType ?? '', data: p.data }));
    const { structuredContent } = msg.result ?? {};
    return {
      text: parts.join('\n'), error: Boolean(msg.result?.isError), images,
      ...(structuredContent !== undefined ? { structuredContent, textParts: parts } : {}),
    };
  }

  return {
    get pid() { return conn.child.pid; },
    async tools() {
      const msg = await conn.request('tools/list', {}, 60000);
      return msg.result?.tools ?? [];
    },
    // Never throws for a server fault: the model gets a text it can read.
    async call(name, toolArgs = {}, { timeoutMs = 600000 } = {}) {
      // A server found dead before the call is started again, once. A call the server died in is never
      // sent again: it may already have done its work.
      try {
        if (conn.dead) conn = await connect(spec);
      } catch (e) {
        return { text: `the tool's server stopped: ${e.message}`, error: true };
      }
      try {
        return await attempt(name, toolArgs, timeoutMs);
      } catch (e) {
        if (e instanceof Late) return { text: `the tool gave ${e.message}`, error: true };
        if (!(e instanceof Stopped)) return { text: `the tool's server stopped: ${e.message}`, error: true };
        try { conn = await connect(spec); } catch { /* the next call says so */ }
        return { text: `the tool's server stopped during this call (${e.message}). The call was not sent again. Check what it did before you repeat it.`, error: true };
      }
    },
    // Stop the server and start it again, so it reads the sign-in saved on disk now.
    async restart() {
      await shut(conn);
      conn = await connect(spec);
    },
    close() { return shut(conn); },
  };
}
