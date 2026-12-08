// The page server: the run view, its live stream and its evidence. Read only, except for releases.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadChecklistFolder } from './checklist.mjs';
import { loadKitRun, kitAlive, evidenceName, kitRunIdentity } from './kit-run.mjs';
import { resolveEvidence, evidenceDecision, rowOf } from './evidence.mjs';
import { createReleases, stateOverlapsKit } from './releases.mjs';
import { cleanText } from './clean.mjs';
import { originAllowed, tailnetIdentity, serveTailnet } from './access.mjs';

const WEB = new URL('../web/', import.meta.url);
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/view.mjs': ['view.mjs', 'text/javascript; charset=utf-8'],
};
const MODES = ['open', 'held', 'strict'];
const BODY_MAX = 4096;
const PING_MS = 15000;
const SECURITY = {
  'content-security-policy': "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
const JSON_TYPE = 'application/json; charset=utf-8';

function send(res, status, body, type = JSON_TYPE, extra = {}) {
  res.writeHead(status, { ...SECURITY, 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(type === JSON_TYPE ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_MAX) { reject(Object.assign(new Error('too large'), { status: 413 })); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createServer({ kitDir, folder, stateDir, evidenceMode, identify, allowedOrigins, pollMs = 2000, alive }) {
  // Checked before the state folder is made or its mode changed: the kit folder is never written.
  if (stateOverlapsKit(stateDir, kitDir)) throw new Error('--state must be outside --kit, which is read only');
  const releases = createReleases(stateDir);
  const mode = evidenceMode ?? folder.settings.evidence;
  const origins = () => (typeof allowedOrigins === 'function' ? allowedOrigins() : allowedOrigins);
  const ids = folder.checklist.ids;
  const evidenceDir = join(kitDir, 'evidence');
  const view = () => loadKitRun({ dir: kitDir, folder, alive: alive ?? kitAlive({ dir: kitDir }) });
  // The page gets the view without the folder path on this computer.
  const full = () => {
    const { dir: _dir, ...rest } = view();
    return { ...rest, evidenceMode: mode };
  };

  // The file behind a reference, checked once: its bytes, hash and type come from one read.
  const evidenceFile = (ref) => {
    const name = evidenceName(kitDir, ref, ids);
    const file = name && resolveEvidence(evidenceDir, name);
    return file ? { ...file, row: rowOf(name) } : null;
  };

  function evidence(res, ref) {
    const file = evidenceFile(ref);
    if (!file) return send(res, 404, { error: 'no such evidence' });
    const run = kitRunIdentity(kitDir);
    const decision = evidenceDecision({
      mode, heldRows: folder.settings.heldRows, row: file.row, name: file.name, version: file.version,
      releases: run ? releases.list(run) : [],
    });
    // The card names the run and the version the operator is shown; a release must repeat both.
    if (decision !== 'serve') return send(res, 423, { decision, ref, row: file.row, size: file.size, version: file.version, run });
    if (file.type === 'text') return send(res, 200, cleanText(file.bytes.toString('utf8')), file.contentType);
    return send(res, 200, file.bytes, file.contentType);
  }

  async function release(req, res, ref, who) {
    if (!originAllowed(req.headers.origin, origins())) return send(res, 403, { error: 'wrong origin' });
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'send JSON' });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) {
      return send(res, e.status ?? 400, { error: e.status ? 'body too large' : 'bad JSON' }, JSON_TYPE, { connection: 'close' });
    }
    if (typeof body?.version !== 'string' || typeof body?.run !== 'string') return send(res, 400, { error: 'version and run needed' });
    const file = evidenceFile(ref);
    if (!file) return send(res, 404, { error: 'no such evidence' });
    // The identity and the version checked here are the ones stored. Any mismatch is one plain conflict:
    // the page fetches the card again and the operator confirms what it then shows.
    const run = kitRunIdentity(kitDir);
    if (!run || body.run !== run || body.version !== file.version) return send(res, 409, { error: 'conflict' });
    releases.add({ runId: run, name: file.name, version: file.version, who: String(who) });
    res.writeHead(204, SECURITY);
    return res.end();
  }

  function stream(req, res) {
    res.writeHead(200, { ...SECURITY, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    // A slow reader never piles up snapshots: while the socket is full nothing is written, and the next
    // poll after it drains sends the newest view.
    let last = '';
    let blocked = false;
    const write = (chunk) => {
      if (blocked || res.writableEnded) return false;
      if (!res.write(chunk)) { blocked = true; res.once('drain', () => { blocked = false; }); }
      return true;
    };
    // The open row's clock moves on every poll, so it is left out of the comparison: the page runs
    // the clock itself from the last view, and a new view goes out only when the run changes.
    const push = () => {
      if (blocked) return;
      let v;
      let key;
      try {
        v = full();
        key = JSON.stringify(v.current ? { ...v, current: { ...v.current, elapsedMs: 0, overLimit: false } } : v);
      } catch { return; }
      if (key === last) return;
      if (write(`event: run\ndata: ${JSON.stringify(v)}\n\n`)) last = key;
    };
    push();
    const poll = setInterval(push, pollMs);
    const ping = setInterval(() => write(': ping\n\n'), PING_MS);
    res.on('close', () => { clearInterval(poll); clearInterval(ping); });
  }

  async function handle(req, res) {
    // The Host check stops a page on another site reaching this one by pointing its name at us.
    if (!origins().includes(`http://${req.headers.host}`)) return send(res, 403, { error: 'wrong host' });
    const who = await identify(req.socket);
    if (!who) return send(res, 403, { error: 'not allowed' });
    const path = new URL(req.url, 'http://x').pathname;
    if (req.method === 'GET') {
      if (STATIC[path]) {
        const [file, type] = STATIC[path];
        let body;
        try { body = readFileSync(new URL(file, WEB)); } catch { return send(res, 404, { error: 'not found' }); }
        return send(res, 200, body, type);
      }
      if (path === '/api/runs') {
        const v = view();
        return send(res, 200, [{ id: v.id, title: v.title, state: v.state, scored: v.scores.scored, total: v.scores.total, unattended: v.scores.unattended }]);
      }
      if (path === '/api/runs/kit') return send(res, 200, full());
      if (path === '/api/runs/kit/stream') return stream(req, res);
      const m = /^\/api\/runs\/kit\/evidence\/([^/]+)$/.exec(path);
      if (m) return evidence(res, m[1]);
    }
    if (req.method === 'POST') {
      const m = /^\/api\/runs\/kit\/evidence\/([^/]+)\/release$/.exec(path);
      if (m) return release(req, res, m[1], who);
    }
    return send(res, 404, { error: 'not found' });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'server error' });
      else res.end();
    });
  });
}

// The first line printed names the kit folder, so a mistyped --kit shows at once.
export function startupLine(port, kitDir) {
  return `ti: on this computer at http://127.0.0.1:${port}, reading ${kitDir}${existsSync(kitDir) ? '' : ' (not there yet)'}`;
}

// Loopback is the operator; the Tailscale address serves only the same Tailscale person.
export async function serve({ port = 7090, kitDir, checklistDir, stateDir, evidenceMode }) {
  if (evidenceMode !== undefined && !MODES.includes(evidenceMode)) throw new Error(`--evidence must be one of ${MODES.join(', ')}`);
  const folder = loadChecklistFolder(checklistDir);
  const common = { kitDir, folder, stateDir, evidenceMode };
  const local = createServer({ ...common, identify: async () => 'local', allowedOrigins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`] });
  await new Promise((resolve, reject) => { local.once('error', reject); local.listen(port, '127.0.0.1', resolve); });
  console.log(startupLine(port, kitDir));
  serveTailnet(port, (address) => createServer({ ...common, identify: (s) => tailnetIdentity(s), allowedOrigins: [`http://${address}:${port}`] }),
    (origin) => { if (origin) console.log(`ti: on Tailscale at ${origin}`); });
}
