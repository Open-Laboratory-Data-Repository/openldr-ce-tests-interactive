// The page server: the run view, its live stream and its evidence. Read only, except for controls,
// releases and the operator's own verdicts.
import http from 'node:http';
import { readFileSync, existsSync, realpathSync, readdirSync, openSync, closeSync, readlinkSync, mkdirSync, constants } from 'node:fs';
import { join } from 'node:path';
import { loadChecklistFolder } from './checklist.mjs';
import { loadKitRun, kitAlive, evidenceName, kitRunIdentity } from './kit-run.mjs';
import { loadRunFolder, toolDetail, runSummary, withEvidence, readRegular, rowEvents, withDir } from './run-view.mjs';
import { PICTURE_MAX, REVIEW_BODY_MAX, pictureKind, pictureTypeAllowed, savePicture, hasPicture, checkReview, appendReview, readReviews, pictureFile } from './reviews.mjs';
import { parseChecklist } from './checklist.mjs';
import { resolveEvidence, evidenceDecision, rowOf } from './evidence.mjs';
import { createReleases, stateOverlapsKit } from './releases.mjs';
import { cleanText } from './clean.mjs';
import { originAllowed, tailnetIdentity, serveTailnet } from './access.mjs';
import { checkRequest, appendRequest, NOTE_MAX } from './control.mjs';
import { compareRuns, compareWithBaseline } from './compare.mjs';
import { createStarter } from './start.mjs';
import { expandRoots, realDeps } from './commands.mjs';
import { removalDeps, removalPlan, removeInstall } from './removal.mjs';

const WEB = new URL('../web/', import.meta.url);
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/view.mjs': ['view.mjs', 'text/javascript; charset=utf-8'],
};
const MODES = ['open', 'held', 'strict'];
const BODY_MAX = 4096;
// A control body fits the longest valid note in any script: a UTF-16 unit takes at most 6 bytes in JSON
// (\uXXXX), plus the other fields. checkRequest still limits the note itself to NOTE_MAX characters.
const CONTROL_BODY_MAX = NOTE_MAX * 6 + 1024;
const PING_MS = 15000;
const SECURITY = {
  'content-security-policy': "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
// Radix Select inserts this one fixed viewport stylesheet. Trust its exact
// bytes only on the HTML document. Script, image and API policies stay intact.
const PAGE_HEADERS = {
  'content-security-policy': SECURITY['content-security-policy'] +
    "; style-src-elem 'self' 'sha256-441zG27rExd4/il+NvIqyL8zFx5XmyNQtE381kSkUJk='",
};
const JSON_TYPE = 'application/json; charset=utf-8';
const RUN_ID = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}-[a-z0-9-]+$/;

function send(res, status, body, type = JSON_TYPE, extra = {}) {
  res.writeHead(status, { ...SECURITY, 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(type === JSON_TYPE ? JSON.stringify(body) : body);
}

function readBody(req, max = BODY_MAX) {
  return readBytes(req, max).then((b) => b.toString('utf8'));
}

function readBytes(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createServer({ kitDir, folder, stateDir, runsRoot, operatorRoot, evidenceMode, identify, allowedOrigins, pollMs = 2000, alive, runAlive, starter = null, resolve = resolveEvidence }) {
  // Checked before the state folder is made or its mode changed: the kit folder is never written.
  if (stateOverlapsKit(stateDir, kitDir)) throw new Error('--state must be outside --kit, which is read only');
  const releases = createReleases(stateDir);
  const origins = () => (typeof allowedOrigins === 'function' ? allowedOrigins() : allowedOrigins);

  // The kit run, as stage 1 served it.
  const kitIds = folder.checklist.ids;
  // The kit folder is read only, so the kit run's verdicts live in the state folder, one folder per kit run.
  const kitReviewDir = (run = kitRunIdentity(kitDir)) => (run ? join(stateDir, 'reviews', `kit-${run.slice(4)}`) : null);
  const kitHandle = {
    id: 'kit',
    ids: () => kitIds,
    reviewDirOf: kitReviewDir,
    view: () => loadKitRun({ dir: kitDir, folder, alive: alive ?? kitAlive({ dir: kitDir }), reviewDirFor: kitReviewDir }),
    mode: evidenceMode ?? folder.settings.evidence,
    heldRows: folder.settings.heldRows,
    identity: () => kitRunIdentity(kitDir),
    evidenceFile: (ref) => {
      const name = evidenceName(kitDir, ref, kitIds);
      const file = name && withEvidence(kitDir, (root) => resolve(root, name, { anchored: true }));
      return file ? { ...file, row: rowOf(name) } : null;
    },
    tool: () => null,
  };

  // A run folder: its id is checked by shape, and it must be a real folder directly in the runs root.
  // Every read opens it again without following a link, checks the kernel's own path for the open folder,
  // and reads through that descriptor (/proc/self/fd/N), so a folder renamed or swapped for a link after
  // the check is never read, even by an open stream's next snapshot.
  function inRun(id, fn) {
    if (!runsRoot || !RUN_ID.test(id)) return null;
    let fd;
    let want;
    try {
      want = join(realpathSync(runsRoot), id);
      fd = openSync(want, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch { return null; }
    try {
      let at;
      try { at = readlinkSync(`/proc/self/fd/${fd}`); } catch { return null; }
      if (at !== want) return null;
      return fn(`/proc/self/fd/${fd}`);
    } finally { closeSync(fd); }
  }
  const gone = () => { throw Object.assign(new Error('the run folder is gone'), { status: 404 }); };
  function folderHandle(id) {
    const fixed = inRun(id, (dir) => {
      try {
        return {
          settings: JSON.parse(readRegular(join(dir, 'settings.json'))),
          ids: parseChecklist(readRegular(join(dir, 'checklist.md'))).ids,
        };
      } catch { return null; }
    });
    if (!fixed) return null;
    const { settings, ids } = fixed;
    const preparing = () => inRun(id, (dir) => {
      try { return JSON.parse(readRegular(join(dir, 'run.json')))?.state === 'preparing'; } catch { return false; }
    }) ?? true;
    const live = runAlive ? { alive: runAlive } : {};
    return {
      id,
      ids: () => ids,
      // The run's verdicts live in its operator folder, beside the full checklist: never in the run folder,
      // which is the agent's own.
      // A run whose setup has not finished (run.json says preparing) has none yet, even if its folder exists.
      reviewDirOf: () => (operatorRoot && existsSync(join(operatorRoot, id)) && !preparing() ? join(operatorRoot, id) : null),
      view: () => inRun(id, (dir) => loadRunFolder({ dir, id, operatorDir: join(operatorRoot ?? '', id), ...live })) ?? gone(),
      summary: () => inRun(id, (dir) => runSummary({ dir, id, ...live })) ?? gone(),
      mode: evidenceMode ?? settings.evidence,
      heldRows: Array.isArray(settings.heldRows) ? settings.heldRows : [],
      // A release is bound to this run folder: another folder never shares its id.
      identity: () => `run:${id}`,
      evidenceFile: (ref) => inRun(id, (dir) => {
        const name = evidenceName(dir, ref, ids);
        const file = name && withEvidence(dir, (root) => resolve(root, name, { anchored: true }));
        return file ? { ...file, row: rowOf(name) } : null;
      }),
      tool: (eventId) => inRun(id, (dir) => toolDetail(dir, eventId)),
      rowEvents: (row, from) => inRun(id, (dir) => rowEvents(dir, row, { from })),
    };
  }
  const handleOf = (id) => (id === 'kit' ? kitHandle : folderHandle(id));

  // The page gets the view without the folder path on this computer.
  const full = (h) => {
    const { dir: _dir, ...rest } = h.view();
    // The view's reviewRun names the run a verdict form opened now belongs to; a save must repeat it. A run with
    // nowhere to keep a verdict offers none, and says why.
    if (rest.reviewRun && !h.reviewDirOf(rest.reviewRun)) {
      return { ...rest, reviewRun: null, reviewOff: 'Verdicts are off for this run: it has no operator folder to keep them in.', evidenceMode: h.mode };
    }
    return { ...rest, evidenceMode: h.mode };
  };

  function evidence(res, h, ref) {
    const file = h.evidenceFile(ref);
    if (!file) return send(res, 404, { error: 'no such evidence' });
    if (file.growing) return send(res, 409, { error: 'still being written' });
    const run = h.identity();
    const decision = evidenceDecision({
      mode: h.mode, heldRows: h.heldRows, row: file.row, name: file.name, version: file.version,
      releases: run ? releases.list(run) : [],
    });
    // The card names the run and the version the operator is shown; a release must repeat both.
    if (decision !== 'serve') return send(res, 423, { decision, ref, row: file.row, size: file.size, version: file.version, run });
    if (file.type === 'text') return send(res, 200, cleanText(file.bytes.toString('utf8')), file.contentType);
    return send(res, 200, file.bytes, file.contentType);
  }

  async function release(req, res, h, ref, who) {
    if (!originAllowed(req.headers.origin, origins())) return send(res, 403, { error: 'wrong origin' });
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'send JSON' });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) {
      return send(res, e.status ?? 400, { error: e.status ? 'body too large' : 'bad JSON' }, JSON_TYPE, { connection: 'close' });
    }
    if (typeof body?.version !== 'string' || typeof body?.run !== 'string') return send(res, 400, { error: 'version and run needed' });
    const file = h.evidenceFile(ref);
    if (!file) return send(res, 404, { error: 'no such evidence' });
    // The identity and the version checked here are the ones stored. Any mismatch is one plain conflict:
    // the page fetches the card again and the operator confirms what it then shows.
    const run = h.identity();
    if (!run || body.run !== run || body.version !== file.version) return send(res, 409, { error: 'conflict' });
    releases.add({ runId: run, name: file.name, version: file.version, who: String(who) });
    res.writeHead(204, SECURITY);
    return res.end();
  }

  // A control from the page: checked, then one line in the run's control/requests.jsonl, written through
  // the anchored run folder. The runner decides what it does; the page sees the outcome in the view.
  async function control(req, res, id, who) {
    if (!originAllowed(req.headers.origin, origins())) return send(res, 403, { error: 'wrong origin' });
    if (id === 'kit') return send(res, 409, { error: 'the kit run takes no controls' });
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'send JSON' });
    let body;
    try { body = JSON.parse(await readBody(req, CONTROL_BODY_MAX)); } catch (e) {
      return send(res, 400, { error: e.status ? 'body too large' : 'bad JSON' }, JSON_TYPE, { connection: 'close' });
    }
    const checked = checkRequest(body);
    if (!checked.ok) return send(res, 400, { error: checked.reason });
    if (!folderHandle(id)) return send(res, 404, { error: 'not found' });
    // The checks and the append read and write the same pinned folder, opened once.
    const live = runAlive ? { alive: runAlive } : {};
    const out = inRun(id, (dir) => {
      const v = loadRunFolder({ dir, id, operatorDir: join(operatorRoot ?? '', id), ...live });
      if (!v.runnerAlive) return [409, { error: 'the runner of this run is not running' }];
      if (!v.controls.canControl) return [409, { error: `the run is ${v.state}` }];
      if (checked.request.kind === 'resume' && v.state !== 'paused') return [409, { error: 'the run is not paused' }];
      return [202, { id: appendRequest(dir, checked.request, { who: String(who) }) }];
    });
    if (!out) return send(res, 404, { error: 'not found' });
    return send(res, out[0], out[1]);
  }

  // A verdict or picture belongs to the run the page showed when the form opened: run is that identity.
  // A kit folder that started a new run since then is a conflict, so an old draft never lands on the new
  // run. The folder comes from the checked identity, never from a second look.
  const NO_REVIEWS = [409, { error: 'this run cannot take verdicts yet' }];
  const NEW_RUN = [409, { error: 'the run changed since you opened this. Open the row again' }];
  function reviewTarget(h, run) {
    const now = h.identity();
    if (!now) return { refuse: NO_REVIEWS };
    if (typeof run !== 'string' || run !== now) return { refuse: NEW_RUN };
    const dir = h.reviewDirOf(run);
    return dir ? { dir } : { refuse: NO_REVIEWS };
  }
  // fn with the review folder held open, made first when missing. The checks and the write in fn use the
  // same open folder.
  function inReviews(dir, fn) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return withDir(dir, fn);
  }

  // A picture for a verdict: raw bytes of one of three image types, checked by their first bytes.
  async function uploadPicture(req, res, h, row, run) {
    if (!originAllowed(req.headers.origin, origins())) return send(res, 403, { error: 'wrong origin' });
    if (!h.ids().includes(row)) return send(res, 400, { error: 'unknown row' }, JSON_TYPE, { connection: 'close' });
    const target = reviewTarget(h, run);
    if (target.refuse) return send(res, ...target.refuse, JSON_TYPE, { connection: 'close' });
    // A wrong declared type is refused before the upload is read; the first bytes are checked after.
    if (!pictureTypeAllowed(req.headers['content-type'])) return send(res, 415, { error: 'send a PNG, JPEG or WebP picture' }, JSON_TYPE, { connection: 'close' });
    let bytes;
    try { bytes = await readBytes(req, PICTURE_MAX); } catch (e) {
      return send(res, e.status ?? 400, { error: e.status ? 'the picture is over 10 MB' : 'bad upload' }, JSON_TYPE, { connection: 'close' });
    }
    const kind = pictureKind(req.headers['content-type'], bytes);
    if (!kind) return send(res, 415, { error: 'send a PNG, JPEG or WebP picture' });
    // The kit folder may have started a new run while the picture was arriving.
    if (h.identity() !== run) return send(res, ...NEW_RUN);
    return send(res, 201, { name: inReviews(target.dir, (d) => savePicture(d, row, kind, bytes)) });
  }

  // A verdict or a withdrawal: one line in the run's review.jsonl, with the server's who and time.
  async function saveReview(req, res, h, who) {
    if (!originAllowed(req.headers.origin, origins())) return send(res, 403, { error: 'wrong origin' });
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'send JSON' });
    let body;
    try { body = JSON.parse(await readBody(req, REVIEW_BODY_MAX)); } catch (e) {
      return send(res, 400, { error: e.status ? 'body too large' : 'bad JSON' }, JSON_TYPE, { connection: 'close' });
    }
    const target = reviewTarget(h, body?.run);
    if (target.refuse) return send(res, ...target.refuse);
    const out = inReviews(target.dir, (d) => {
      const checked = checkReview(body, { ids: h.ids(), hasPicture: (n) => hasPicture(d, n) });
      if (!checked.ok) return [400, { error: checked.reason }];
      return [201, appendReview(d, checked.review, { who: String(who) })];
    });
    return send(res, out[0], out[1]);
  }

  // A picture named by a verdict of this run. Anything else is 404, and nothing is made.
  function servePicture(res, h, name) {
    const dir = h.reviewDirOf();
    let file = null;
    if (dir) {
      try { file = withDir(dir, (d) => pictureFile(d, name, readReviews(d))); } catch { file = null; }
    }
    if (!file) return send(res, 404, { error: 'no such picture' });
    return send(res, 200, file.bytes, file.contentType);
  }

  // The kit run first, then the run folders, newest first (their ids start with the date and time).
  // A folder's entry comes from its summary, which never reads the event log.
  function list() {
    const out = [];
    const k = kitHandle.view();
    out.push({ id: 'kit', title: k.title, agent: 'kit', state: k.state, scored: k.scores.scored, total: k.scores.total, unattended: k.scores.unattended, startedAt: k.startedAt });
    let names = [];
    try { names = runsRoot ? readdirSync(runsRoot) : []; } catch { names = []; }
    for (const id of names.filter((n) => RUN_ID.test(n)).sort().reverse()) {
      const h = folderHandle(id);
      if (!h) continue;
      try { out.push(h.summary()); } catch { continue; }
    }
    return out;
  }

  function stream(req, res, h) {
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
        v = full(h);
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

  // Starting a run and clearing an install: the page's own origin only, a small JSON body, who asked.
  async function startRoute(req, res, what, who) {
    if (!originAllowed(req.headers.origin, origins())) return send(res, 403, { error: 'wrong origin' });
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'send JSON' });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, e.status ?? 400, { error: 'bad request' }, JSON_TYPE, { connection: 'close' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'bad request' });
    const r = what === 'start' ? await starter.start(body, who) : await starter[what](body);
    return send(res, r.status, r.body);
  }

  async function handle(req, res) {
    // The Host check stops a page on another site reaching this one by pointing its name at us.
    // A browser shows this answer as it is, so it says which address to open. A name for this computer, such as
    // its MagicDNS name, is refused too: only the listed addresses are allowed.
    if (!origins().includes(`http://${req.headers.host}`)) {
      return send(res, 403, `This page opens only at ${origins()[0]}. Open that address instead. A name for this computer, such as its MagicDNS name, is refused so that other websites cannot reach this page.\n`, 'text/plain; charset=utf-8');
    }
    const who = await identify(req.socket);
    if (!who) return send(res, 403, { error: 'not allowed' });
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    if (req.method === 'GET') {
      if (STATIC[path]) {
        const [file, type] = STATIC[path];
        let body;
        try { body = readFileSync(new URL(file, WEB)); } catch { return send(res, 404, { error: 'not found' }); }
        return send(res, 200, body, type, path === '/' ? PAGE_HEADERS : {});
      }
      if (path === '/api/runs') return send(res, 200, list());
      if (path === '/api/checklists') return send(res, 200, starter ? starter.list() : []);
      // Two runs side by side, or a run and its own baseline column.
      if (path === '/api/compare') {
        const aId = url.searchParams.get('a') ?? '';
        const bId = url.searchParams.get('b') ?? '';
        if (!aId || !bId) return send(res, 400, { error: 'name two runs' });
        const viewOf = (rid) => {
          const h = handleOf(rid);
          if (!h) return null;
          try { return h.view(); } catch (e) { if (e.status === 404) return null; throw e; }
        };
        const a = viewOf(aId);
        if (!a) return send(res, 404, { error: 'not found' });
        if (bId === 'baseline') return send(res, 200, compareWithBaseline(a));
        const b = viewOf(bId);
        if (!b) return send(res, 404, { error: 'not found' });
        return send(res, 200, compareRuns(a, b));
      }
      // Replay: one row's events, a page at a time. The kit run keeps no event log.
      const re = /^\/api\/runs\/([^/]+)\/rows\/([^/]+)\/events$/.exec(path);
      if (re) {
        const fromText = url.searchParams.get('from') ?? '0';
        if (!/^[A-Z][0-9]+$/.test(re[2]) || !/^[0-9]{1,15}$/.test(fromText)) return send(res, 400, { error: 'bad row or offset' });
        const h = re[1] === 'kit' ? null : folderHandle(re[1]);
        if (!h) return send(res, 404, { error: 'not found' });
        const r = h.rowEvents(re[2], Number(fromText));
        return r ? send(res, 200, r) : send(res, 404, { error: 'not found' });
      }
      const pic = /^\/api\/runs\/([^/]+)\/review\/pictures\/([^/]+)$/.exec(path);
      if (pic) {
        const h = handleOf(pic[1]);
        return h ? servePicture(res, h, pic[2]) : send(res, 404, { error: 'not found' });
      }
      const m = /^\/api\/runs\/([^/]+)(?:\/(stream)|\/evidence\/([^/]+)|\/tools\/([^/]+))?$/.exec(path);
      if (m) {
        const h = handleOf(m[1]);
        if (!h) return send(res, 404, { error: 'not found' });
        if (m[2]) return stream(req, res, h);
        if (m[3]) return evidence(res, h, m[3]);
        if (m[4]) {
          const d = h.tool(m[4]);
          return d ? send(res, 200, d) : send(res, 404, { error: 'no such tool call' });
        }
        let v;
        try { v = full(h); } catch (e) {
          if (e.status === 404) return send(res, 404, { error: 'not found' });
          throw e;
        }
        return send(res, 200, v);
      }
    }
    if (req.method === 'POST') {
      const st = /^\/api\/start(?:\/(preview|remove))?$/.exec(path);
      if (st && starter) return startRoute(req, res, st[1] ?? 'start', who);
      const c = /^\/api\/runs\/([^/]+)\/control$/.exec(path);
      if (c) return control(req, res, c[1], who);
      const r = /^\/api\/runs\/([^/]+)\/review(\/pictures)?$/.exec(path);
      if (r) {
        const h = handleOf(r[1]);
        if (!h) return send(res, 404, { error: 'not found' }, JSON_TYPE, { connection: 'close' });
        return r[2] ? uploadPicture(req, res, h, url.searchParams.get('row') ?? '', url.searchParams.get('run')) : saveReview(req, res, h, who);
      }
      const m = /^\/api\/runs\/([^/]+)\/evidence\/([^/]+)\/release$/.exec(path);
      const h = m && handleOf(m[1]);
      if (h) return release(req, res, h, m[2], who);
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
// One starter serves both listeners, so a start or a removal from either holds the other off.
export async function serve({ port = 7090, kitDir, checklistDir, checklistsDir, stateDir, evidenceMode, runsRoot, operatorRoot }) {
  if (evidenceMode !== undefined && !MODES.includes(evidenceMode)) throw new Error(`--evidence must be one of ${MODES.join(', ')}`);
  const folder = loadChecklistFolder(checklistDir);
  const rdeps = removalDeps(stateDir);
  const starter = checklistsDir ? createStarter({
    checklistsDir,
    stateDir,
    kitDir,
    roots: expandRoots({ runs: runsRoot, operator: operatorRoot }),
    deps: realDeps({ kitDir }),
    removal: { plan: (env) => removalPlan(env, rdeps), remove: (env, token) => removeInstall(env, token, rdeps) },
  }) : null;
  const common = { kitDir, folder, stateDir, evidenceMode, runsRoot, operatorRoot, starter };
  const local = createServer({ ...common, identify: async () => 'local', allowedOrigins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`] });
  await new Promise((resolve, reject) => { local.once('error', reject); local.listen(port, '127.0.0.1', resolve); });
  console.log(startupLine(port, kitDir));
  serveTailnet(port, (address) => createServer({ ...common, identify: (s) => tailnetIdentity(s), allowedOrigins: [`http://${address}:${port}`] }),
    (origin) => { if (origin) console.log(`ti: on Tailscale at ${origin}`); });
}
