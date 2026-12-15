// The tools the model may call, and running one call.
// Stage A: a shell, OpenLDR's own MCP tools, one test browser read as an element list, the guides,
// notes, and finish. No tool text names a page, a command or a value of any checklist row.
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, basename, isAbsolute, sep } from 'node:path';
import { homedir } from 'node:os';
import { allowed } from './shell-guard.mjs';
import { decodePng, fitForModel } from './picture.mjs';

const BROWSER = 'cu-browser';
const BROWSER_2 = 'cu-browser-2';
const fn = (name, description, properties = {}, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});
const str = (description) => ({ type: 'string', description });

// A password that a row other than this one replaced, from the kept notes: { row, now }, or null.
// The row that changed it may type the old one, to check that it is refused.
function oldPassword(ctx, typed) {
  let found = null;
  for (const line of ctx.journal?.kept?.() ?? []) {
    const m = /^row (\S+) typed the new password "(.*)" into textbox "New password"(?: on \S+)?\..*its password from before \("(.*)"\) no longer works/.exec(line);
    if (!m) continue;
    if (m[3] === typed && m[1] !== ctx.rowId) found = { row: m[1], now: m[2] };
    if (m[2] === typed) found = null;
  }
  return found;
}

// The http(s) origin of the page a browser last showed, or null.
function pageOrigin(state) {
  const url = /^- Page URL: (\S+)/m.exec(state?.lastPage ?? '')?.[1];
  try { return url && /^https?:/.test(url) ? new URL(url).origin : null; } catch { return null; }
}

// A password typed on another install and never on this one, where a row changed the password:
// { row, now, elsewhere }, or null. Another account's password, used nowhere else, is let through.
function otherInstallPassword(ctx, typed, origin) {
  if (!origin) return null;
  let change = null;
  const seen = new Set();
  for (const line of ctx.journal?.all?.() ?? []) {
    const c = /^row (\S+) typed the new password "(.*)" into textbox "New password" on (\S+)\./.exec(line);
    if (c && c[3] === origin) change = { row: c[1], now: c[2] };
    if (c && c[2] === typed) seen.add(c[3]);
    const p = /^typed "(.*)" into textbox "(?:Current |New )?[Pp]assword"[^"]* on (\S+?)(?: \(second browser\))?$/.exec(line);
    if (p && p[1] === typed) seen.add(p[2]);
  }
  if (!change || change.now === typed || seen.has(origin) || !seen.size) return null;
  return { ...change, elsewhere: [...seen][0] };
}

// What openldr mcp says when the sign-in it started with has ended.
const ENDED = /This AI connection still holds the sign-in from when it started, and OpenLDR no longer takes it\./;
const openldrServers = (servers) => Object.keys(servers).filter((n) => n.startsWith('openldr-'));

// stage 'b' adds what stage 'a' lacks: a picture of the page, and the second browser.
// pictures: false is a model that reads text only: it gets no picture of the page.
export function toolDefs({ servers = {}, stage = 'a', screen = false, pictures = true } = {}) {
  const b = stage === 'b';
  const defs = [
    fn('shell', 'Run one shell command on this computer and get its output and exit code.', { command: str('The command line.') }, ['command']),
  ];
  const installs = openldrServers(servers);
  if (installs.length) {
    const which = installs.length > 1 ? { install: { type: 'string', enum: installs, description: 'Which install to use.' } } : {};
    const need = installs.length > 1 ? ['install'] : [];
    defs.push(
      fn('openldr_search', "Find commands of an install's own command line using words from the task. Results may give full arguments and options for the first match.", { query: str('Words to look for.'), ...which }, ['query', ...need]),
      fn('openldr_describe', 'Show the full arguments and options of the selected command when search lists only a summary for it.', { path: str('The command path, as openldr_search gave it.'), ...which }, ['path', ...need]),
      fn('openldr_run', 'Run one command of an install, as the signed-in account. Returns its exit code and output.', {
        path: str('The command path.'),
        args: { type: 'array', items: { type: 'string' }, description: 'The words after the path.' },
        confirm: { type: 'boolean', description: 'True for a command that removes data or access, when the step asks for it.' },
        ...which,
      }, ['path', ...need]),
    );
  }
  if (servers[BROWSER]) {
    const ref = str('The ref of the element, from the last page you were shown, such as e12.');
    const which = b && servers[BROWSER_2] ? { browser: { type: 'string', enum: ['1', '2'], description: 'Which test browser. 1 is yours. 2 is a second person on a second computer. Leave out for 1.' } } : {};
    defs.push(
      fn('open_page', 'Open an address in the test browser. Returns the page as a list of elements, each with a ref.', { url: str('The full address.'), ...which }, ['url']),
      fn('click', 'Click one element. Returns the page after the click.', { ref, ...which }, ['ref']),
      fn('type_text', 'Type into one field. Returns the page after it.', { ref, text: str('The text to type.'), submit: { type: 'boolean', description: 'Press Enter after typing.' }, ...which }, ['ref', 'text']),
      fn('press_key', 'Press one key, such as Enter, Escape or Tab. Returns the page after it.', { key: str('The key name.'), ...which }, ['key']),
      fn('select', 'Choose in a dropdown. Returns the page after it.', { ref, values: { type: 'array', items: { type: 'string' }, description: 'The options to choose.' }, ...which }, ['ref', 'values']),
      fn('look', 'Show the page as it is now, as a list of elements.', { ...which }),
    );
    if (b) defs.push(fn('set_size', 'Set the test browser window to a size, such as 375 by 812 for a phone or 1280 by 800 for a computer. Returns the page after it.', {
      width: { type: 'integer', description: 'Width in pixels.' }, height: { type: 'integer', description: 'Height in pixels.' }, ...which,
    }, ['width', 'height']));
    if (b) defs.push(fn('upload', 'Give the page one or more files, after you clicked its upload or browse button. Returns the page after it.', {
      paths: { type: 'array', items: { type: 'string' }, description: 'The files. A file in the checkout may be named from the checkout root.' },
      ...which,
    }, ['paths']));
    if (b && pictures) defs.push(fn('see_page', 'Take a picture of the page as it looks now. Only for what the list of elements cannot show, such as a colour, a chart or a logo.', { ...which }));
  }
  if (b && screen) {
    const button = { type: 'string', enum: ['left', 'right', 'double'], description: 'Which click. Leave out for a left click.' };
    defs.push(
      fn('screen_start', 'Start the screen that a desktop app runs on. Do this once, before the app.'),
      fn('screen_run', 'Start one program on that screen.', { command: str('The program and its words, as a guide gives them.') }, ['command']),
      fn('screen_look', pictures ? 'Show a picture of the current screen and the words read from it with their positions.' : 'Show the words read from the current screen with their positions.'),
      fn('screen_click_text', 'Click a word or words from the list screen_look gave. Returns the screen after it.', { text: str('The words, as the list shows them.'), button }, ['text']),
      fn('screen_click_at', 'Click a place on the screen, for what has no words, such as an icon. Returns the screen after it.', { x: { type: 'integer', description: 'Pixels from the left.' }, y: { type: 'integer', description: 'Pixels from the top.' }, button }, ['x', 'y']),
      fn('screen_type', 'Type text where the cursor is on that screen. Click into the field first.', { text: str('The text to type.') }, ['text']),
      fn('screen_key', 'Press a key or a combination on that screen, such as Return, Escape, Tab or ctrl+a.', { key: str('The key name.') }, ['key']),
      fn('screen_stop', 'Stop the screen and what was started on it.'),
    );
  }
  defs.push(
    fn('read_guide', 'Read the product guides. With no name: the list of guides. With a name: that guide. With find: only the parts that hold that word.', { name: str('A guide from the list.'), find: str('A word to look for.') }),
    fn('remember', 'Keep one fact for the rows that come later, such as a password you set or an address.', { fact: str('The fact, in one line.') }, ['fact']),
    fn('finish', 'End this row with its score.', {
      score: b
        ? { type: 'string', enum: ['PASS', 'FAIL', 'BUG'], description: 'PASS: every part of "Pass when" holds. FAIL: you could not do the step. BUG: the product did something wrong.' }
        : { type: 'string', enum: ['PASS', 'FAIL', 'BUG', 'NEEDS-STAGE-B'], description: 'PASS: every part of "Pass when" holds. FAIL: you could not do the step. BUG: the product did something wrong. NEEDS-STAGE-B: the step needs a picture of the screen, a file upload, a second browser or a desktop app window.' },
      note: str('One or two lines: what you saw that decides the score.'),
      evidence: {
        type: 'array', description: 'For PASS, cite the tool observations that show each part of "Pass when".',
        items: {
          type: 'object',
          properties: {
            ref: str('The evidence reference, such as E1, from a tool result.'),
            observation: str('Quote the observation verbatim for a text reference. For a picture reference, describe what you saw in the image.'),
          },
          required: ['ref', 'observation'],
        },
      },
    }, ['score', 'note']),
  );
  return defs;
}

const result = (over) => ({ text: '', full: '', error: false, refused: false, via: '', server: null, tool: '', toolArgs: {}, ...over });
const fault = (text, over = {}) => result({ text, full: text, error: true, ...over });

function capped(text, cap) {
  if (text.length <= cap) return text;
  return `${text.slice(0, cap)}\n[${text.length - cap} characters cut. The whole result is in the evidence file.]`;
}

const HEAD = 1200;
const TAIL = 2200;
function headTail(text) {
  if (text.length <= HEAD + TAIL) return text;
  return `${text.slice(0, HEAD)}\n[... ${text.length - HEAD - TAIL} characters cut ...]\n${text.slice(-TAIL)}`;
}

// Not a login shell: the operator's profile would print into every result. Their own programs folder is added by hand.
const shellPath = () => [join(homedir(), '.local/bin'), process.env.PATH ?? ''].join(':');

const isProgram = (file) => { try { return statSync(file).isFile() && (statSync(file).mode & 0o111) !== 0; } catch { return false; } };
const real = (file) => { try { return realpathSync(file); } catch { return file; } };

// A bare program name that an install of this run has (in one of the run's folders, or one folder
// below), but that the shell would find somewhere else first. The other program is not the one under
// test, so the command is not run. Returns null, or { word, found, own }.
function otherProgram(command, { folders, path }) {
  const dirs = path.split(':').filter(Boolean);
  for (const part of command.split(/&&|\|\||[;|&\n]/)) {
    const words = part.trim().split(/\s+/);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    const word = words[0] ?? '';
    if (!/^[\w.-]+$/.test(word)) continue;
    let own = null;
    for (const folder of folders) {
      const below = (() => { try { return readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(folder, d.name)); } catch { return []; } })();
      own = [folder, ...below].map((d) => join(d, word)).find(isProgram) ?? null;
      if (own) break;
    }
    if (!own) continue;
    const found = dirs.map((d) => join(d, word)).find(isProgram);
    if (found && real(found) !== real(own)) return { word, found, own };
  }
  return null;
}

function runShell(command, { cwd, shellSecs, path }) {
  return new Promise((done) => {
    const env = { ...process.env, PATH: path };
    const child = spawn('bash', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let late = false;
    const take = (c) => { if (out.length < 5_000_000) out += c; };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    // The whole process group, by the ID this call started.
    const timer = setTimeout(() => { late = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } }, shellSecs * 1000);
    child.on('error', (e) => { clearTimeout(timer); done({ out: `could not start the shell: ${e.message}`, code: 127, late }); });
    child.on('close', (code) => { clearTimeout(timer); done({ out, code: code ?? 137, late }); });
  });
}

/** The first file named `name` in the checkout, three folders deep at most, skipping node_modules and .git. */
function findInCheckout(root, name) {
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    const hit = entries.find((e) => e.isFile() && e.name === name);
    if (hit) return join(dir, hit.name);
    if (depth >= 3) return null;
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const found = walk(join(dir, e.name), depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(root, 0);
}

async function shell(args, ctx) {
  const command = args.command;
  if (typeof command !== 'string' || !command.trim()) return fault('shell needs a "command" text.', { tool: 'shell' });
  const base = { tool: 'shell', toolArgs: { command }, via: /(^|\/)openldr$/.test(command.trim().split(/\s+/)[0]) ? 'CLI' : 'shell' };
  const ok = allowed(command, { folders: ctx.folders ?? [], cwd: ctx.cwd });
  if (!ok.ok) return result({ ...base, text: `Not run: ${ok.why}.`, full: `Not run: ${ok.why}.`, error: true, refused: true, via: '' });
  const path = ctx.path ?? shellPath();
  const other = otherProgram(command, { folders: ctx.folders ?? [], path });
  if (other) {
    const why = `Not run: "${other.word}" typed like this would start another program on this computer (${other.found}), not the one under test. The install's own is ${other.own}. Type that full path.`;
    return result({ ...base, text: why, full: why, error: true, refused: true, via: '' });
  }
  const shellSecs = ctx.shellSecs ?? 900;
  const { out: raw, code, late } = await runShell(command, { cwd: ctx.cwd, shellSecs, path });
  const out = explainPlaceholders(raw);
  if (code === 0) keepTemporaryPassword(ctx, out);
  let tail = late ? `\n[stopped after ${shellSecs} s]` : `\n[exit code ${code}]`;
  // "install.sh: command not found", tried three times the same way (row R0). The checkout holds it.
  const missing = code === 127 ? /(?:^|\n)(?:bash: (?:line \d+: )?)?([^\s:/]+): command not found/.exec(out)?.[1] : null;
  const there = missing && ctx.checkout ? findInCheckout(ctx.checkout, missing) : null;
  if (there) tail += `\n${missing} is not on the path. The checkout has ${there}: type that full path.`;
  return result({ ...base, text: headTail(out) + tail, full: out + tail, error: late || code !== 0, exitCode: code });
}

// Row C2: C1 made tech1 and the CLI printed its temporary password once. The notes did not hold it,
// and Gemma signed in as tech1 with root's password. So a printed temporary password is kept.
function keepTemporaryPassword(ctx, text) {
  let out = text ?? '';
  try { const j = JSON.parse(out); if (typeof j?.stdout === 'string') out = j.stdout; } catch { /* plain text */ }
  const m = /created (\S+) \([^)]*\)\s*\ntemporary password: (\S+)/.exec(out);
  if (m) ctx.journal?.add(`row ${ctx.rowId} made the account "${m[1]}" with the temporary password "${m[2]}". Sign in as ${m[1]} with that; the account must set a new one at first sign-in.`, { keep: true });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

const runData = (data) => Number.isInteger(data?.exitCode) && typeof data.stdout === 'string' && typeof data.stderr === 'string';

function commandResult(reply) {
  const structured = reply.structuredContent;
  if (typeof structured?.refused === 'string') return { text: structured.refused || reply.text, error: true, refused: true };
  const data = runData(structured) ? structured : parseJson(reply.text);
  if (!runData(data)) return reply;
  const { stdout, stderr, exitCode, truncated } = data;
  const text = [`[exit code ${exitCode}]`];
  if (truncated) text.push('[OpenLDR truncated the command output.]');
  if (stdout) text.push(`stdout:\n${stdout.trimEnd()}`);
  if (stderr) text.push(`stderr:\n${stderr.trimEnd()}`);
  // Structured replies carry the same result in a text block for older clients.
  for (const part of reply.textParts ?? []) {
    if (!runData(parseJson(part))) text.push(part);
  }
  return { text: text.join('\n'), stdout, stderr, exitCode, error: Boolean(reply.error) || exitCode !== 0 };
}

const hasCommandDetails = (command) => typeof command?.path === 'string'
  && Array.isArray(command.arguments) && Array.isArray(command.options);

function searchText(reply) {
  const { matches, bestMatch } = reply.structuredContent ?? {};
  if (reply.error || !Array.isArray(matches)) return reply.text;
  const complete = hasCommandDetails(bestMatch);
  const text = [matches.length ? `Matching commands:\n${JSON.stringify(matches)}` : 'No matching commands.'];
  if (complete) text.push(`Full details for ${bestMatch.path}:\n${JSON.stringify(bestMatch)}`);
  for (const [i, part] of (reply.textParts ?? (reply.text || '').split('\n')).entries()) {
    if (!part) continue;
    const parsed = parseJson(part);
    if (i === 0 && Array.isArray(parsed)) continue;
    if (complete && hasCommandDetails(parsed) && parsed.path === bestMatch.path) continue;
    text.push(part);
  }
  return text.join('\n\n');
}

async function openldr(name, args, ctx) {
  const tool = { openldr_search: 'search_commands', openldr_describe: 'describe_command', openldr_run: 'run_command' }[name];
  const installs = openldrServers(ctx.servers);
  if (!installs.length) return fault('No install answers yet. Use the shell.', { tool });
  const { install, ...toolArgs } = args;
  const server = install ?? (installs.length === 1 ? installs[0] : null);
  if (!server || !ctx.servers[server]) return fault(`Say which install to use with "install": ${installs.join(' or ')}.`, { tool });
  const call = () => ctx.servers[server].call(tool, toolArgs);
  const base = { via: 'MCP', server, tool, toolArgs };
  let r = await call();
  if (name !== 'openldr_run') {
    const text = name === 'openldr_search' ? searchText(r) : r.text;
    return result({ ...base, text: capped(text, ctx.cap ?? 30000), full: text, error: r.error });
  }
  r = commandResult(r);
  const stale = (reply) => reply.error && ENDED.test(reply.stderr ?? reply.text);
  let said = '';
  // openldr mcp keeps the sign-in it started with. When that has ended (row C1: B1 changed the
  // password), it says to restart the AI app, which a small model cannot do. The refused call ran
  // nothing, so the tester starts the server again and sends it once more.
  // The server sends it as an ordinary result with exit code 1 inside, not as an error (row D10).
  if (stale(r) && ctx.servers[server].restart) {
    try {
      await ctx.servers[server].restart();
      r = commandResult(await call());
      if (!stale(r)) said = 'The tester reconnected the OpenLDR tools to use the new sign-in.\n';
    } catch (e) {
      r = { text: `the tool's server did not start again: ${e.message}`, error: true };
    }
    if (stale(r)) {
      const cli = ctx.openldrPaths?.[server] ?? 'openldr';
      r = { ...r, text: `The OpenLDR sign-in on this computer has ended, for example because a password changed. Sign in again in the shell: printf '%s\\n' 'THE-PASSWORD' | ${cli} login --username THE-ACCOUNT --password-stdin . Then call openldr_run again.` };
    }
  }
  if (!r.error) keepTemporaryPassword(ctx, r.stdout ?? r.text);
  const text = said + r.text;
  const { error, refused = false, exitCode } = r;
  return result({ ...base, text: capped(text, ctx.cap ?? 30000), full: text, error, refused, ...(exitCode !== undefined ? { exitCode } : {}) });
}

const ACTIONS = {
  open_page: (a) => ['browser_navigate', { url: a.url }, 'url'],
  click: (a) => ['browser_click', { target: a.ref }, 'ref'],
  type_text: (a) => ['browser_type', { target: a.ref, text: a.text, ...(a.submit ? { submit: true } : {}) }, 'ref'],
  press_key: (a) => ['browser_press_key', { key: a.key }, 'key'],
  select: (a) => ['browser_select_option', { target: a.ref, values: a.values }, 'ref'],
  look: () => ['browser_snapshot', {}, null],
  set_size: (a) => ['browser_resize', { width: Number(a.width), height: Number(a.height) }, 'width'],
};

// The line of the last shown page that holds this ref, without the ref itself.
function elementName(page, ref) {
  const line = (page ?? '').split('\n').find((l) => l.includes(`[ref=${ref}]`));
  return line ? line.replace(/^\s*-\s*/, '').replace(/\s*\[ref=[^\]]+\]/, '').replace(/:$/, '').trim() : `element ${ref}`;
}

// Which browser a call is for, and what the program remembers about that browser.
// { server, serverName, state, second } or { fault }.
function pickBrowser(args, ctx, tool) {
  const want = args.browser === undefined || args.browser === '' ? '1' : String(args.browser);
  const all = ctx.state ?? (ctx.state = {});
  if (want === '1') {
    if (!ctx.servers[BROWSER]) return { fault: fault('There is no browser in this run.', { tool }) };
    return { server: ctx.servers[BROWSER], serverName: BROWSER, state: all, second: false };
  }
  if (ctx.stage !== 'b' || !ctx.servers[BROWSER_2]) return { fault: fault('This run has one browser. Leave "browser" out.', { tool }) };
  if (want !== '2') return { fault: fault('"browser" is "1" or "2".', { tool }) };
  return { server: ctx.servers[BROWSER_2], serverName: BROWSER_2, state: all.second ?? (all.second = {}), second: true };
}

// The first call to a browser in a row saves a named snapshot: the run page finds the row's clicks after it.
async function markRow({ server, state }, ctx) {
  const first = Boolean(ctx.rowId) && state.markedRow !== ctx.rowId;
  if (first) {
    state.markedRow = ctx.rowId;
    state.startPage = null;
    state.pictures = 0;
    // The same file name in both browsers: each has its own folder, and the click log reads this name only.
    await server.call('browser_snapshot', { filename: `${ctx.rowId}-start.md` });
  }
  return first;
}

async function seePage(args, ctx) {
  const tool = 'browser_take_screenshot';
  if (ctx.stage !== 'b' || ctx.pictures === false) return fault('There is no tool named see_page.', { tool: 'see_page' });
  const picked = pickBrowser(args, ctx, tool);
  if (picked.fault) return picked.fault;
  await markRow(picked, ctx);
  const r = await picked.server.call(tool, { type: 'png' });
  const base = { via: 'browser', server: picked.serverName, tool, toolArgs: {} };
  if (r.error) return fault(r.text || 'The browser gave no picture.', base);
  let png = null;
  const sent = (r.images ?? []).find((i) => i.mimeType === 'image/png') ?? (r.images ?? [])[0];
  if (sent) png = Buffer.from(sent.data, 'base64');
  else {
    // Some browsers save the picture and only say where.
    const named = /(\/[^\s)"'\]]+\.png)/.exec(r.text ?? '');
    if (named && existsSync(named[1])) png = readFileSync(named[1]);
  }
  let picture;
  try {
    if (!png) throw new Error('the browser sent no picture');
    picture = fitForModel(decodePng(png));
  } catch (e) {
    return fault(`The picture could not be read (${e.message}). Use look for the list of elements.`, base);
  }
  picked.state.pictures = (picked.state.pictures ?? 0) + 1;
  let kept = '';
  if (ctx.evidenceDir && ctx.rowId) {
    const file = join(ctx.evidenceDir, `${ctx.rowId}-page${picked.second ? '-2' : ''}-${picked.state.pictures}.png`);
    try { mkdirSync(ctx.evidenceDir, { recursive: true }); writeFileSync(file, png); kept = ` It is kept as ${file}.`; } catch { /* the picture still goes to the model */ }
  }
  const text = 'A picture of the page follows.';
  return result({ ...base, text, full: `${text}${kept}`, picture });
}

// What the model is shown of a page. Parts hidden from a reader (aria-hidden) are left out. With a
// dialog open, only the dialog is shown: the rest of the page cannot be used until it is closed, and
// on a large page the dialog's own elements were lost behind it. The refs are unchanged.
export function trimPage(text) {
  const lines = text.split('\n');
  const open = lines.indexOf('```yaml');
  if (open < 0) return text;
  let close = lines.indexOf('```', open + 1);
  if (close < 0) close = lines.length;
  const indent = (l) => l.length - l.trimStart().length;
  const under = (list, i) => { let n = i; while (n + 1 < list.length && list[n + 1].trim() && indent(list[n + 1]) > indent(list[i])) n += 1; return n; };
  const body = lines.slice(open + 1, close);
  const tree = [];
  for (let i = 0; i < body.length; i += 1) {
    if (/^\s*- [^"]*\[aria-hidden(=[^\]]*)?\]/.test(body[i])) { i = under(body, i); continue; }
    tree.push(body[i]);
  }
  const dialogs = [];
  // Messages beside a dialog (a toast, an alert) stay: a failed save says so there, not in the dialog.
  const messages = [];
  for (let i = 0; i < tree.length; i += 1) {
    const end = under(tree, i);
    if (/^\s*- (dialog|alertdialog)\b/.test(tree[i])) {
      if (end > i) dialogs.push(...tree.slice(i, end + 1).map((l) => l.slice(indent(tree[i]))));
      i = end;
    } else if (/^\s*- (region|alert|status|log)\b/.test(tree[i])) {
      if (end > i || /: \S/.test(tree[i])) messages.push(...tree.slice(i, end + 1).map((l) => l.slice(indent(tree[i]))));
      i = end;
    }
  }
  if (dialogs.length) dialogs.push(...messages);
  return [
    ...lines.slice(0, open),
    ...(dialogs.length ? ['A dialog is open. Only the dialog is shown: (close it to see the rest of the page)'] : []),
    '```yaml',
    ...(dialogs.length ? dialogs : tree),
    ...lines.slice(close),
  ].join('\n');
}

// The page after an action, as the model sees it (trimmed) and as the evidence keeps it (whole).
const pageLines = (text) => text.split('\n')
  .filter((line) => /^\s*- /.test(line))
  .map((line) => line.trimEnd().replace(/ \[(?:ref=[^\]]*|active|cursor=[^\]]*)\]/g, ''));

function whatIsNew(before, after, fallback) {
  if (before == null) return fallback;
  const previous = pageLines(trimPage(before));
  const current = pageLines(after);
  if (previous.length === current.length && current.every((line, i) => previous[i] === line)) {
    return ' Nothing on the page changed.\n\n';
  }
  const old = new Set(previous);
  const fresh = [...new Set(current)].filter((line) => !old.has(line));
  if (!fresh.length) return ' Do not repeat it; go on from the page below.\nThe page changed: items were removed or reordered.\n\n';
  const shown = fresh.slice(0, 6).map((line) => `  ${line.trimStart().slice(0, 160)}`).join('\n');
  return ` Do not repeat it; go on from the page below.\nNew on the page (${fresh.length} line${fresh.length === 1 ? '' : 's'}):\n${shown}\n\n`;
}

function otherSite(asked, landed) {
  try {
    const port = (u) => u.port || (u.protocol === 'https:' ? '443' : '80');
    const a = new URL(/^[a-z]+:\/\//i.test(asked) ? asked : `http://${asked}`);
    const b = new URL(landed);
    if (a.hostname !== b.hostname) return true;
    // http to https on the same host is normal only when the https port is the default one.
    return port(a) !== port(b) && !(a.protocol === 'http:' && b.protocol === 'https:' && port(a) === '80');
  } catch { return false; }
}

// A page whose only words say it is still starting. The checklist's product shows these while it loads.
// Studio may be in any language ("A iniciar sessão…" in Portuguese, rows C11, C12, D5, D6, D10), so the
// test is the shape, not the words: a short line ending in "…" and nothing on the page to act on.
const BUSY_LINE = /^\s*- (?:paragraph|generic|status)(?: \[ref=[^\]]+\])?: [^\n]{1,40}…\s*$/m;
const ACTIONABLE = /^\s*- (?:button|link|textbox|combobox|checkbox|radio|switch|tab|menuitem|heading)\b/m;
const BUSY = { test: (text) => BUSY_LINE.test(text) && !ACTIONABLE.test(text) };

async function pageResult(picked, ctx, { said = '', error = false, first = false, done = false, tool, toolArgs }) {
  let page = await picked.server.call('browser_snapshot', {});
  // Studio shows only "Signing in…" or "Loading…" while it starts, and a small model read that first
  // look as Studio stuck (rows E3, G2 and G6). So such a page is read again, a few times, first.
  for (let i = 0; i < 5 && !page.error && BUSY.test(page.text); i++) {
    await new Promise((done) => setTimeout(done, ctx.busyWaitMs ?? 2000));
    page = await picked.server.call('browser_snapshot', {});
  }
  const before = picked.state.lastPage;
  const view = trimPage(page.text);
  if (!page.error) picked.state.lastPage = page.text;
  // A small model does not compare two pages by itself: it clicked "Français", got a French page and
  // clicked again. So an action's result says what is new, or that nothing is.
  if (done && !error && !page.error) said = said.replace(/ Do not repeat it; go on from the page below\.\n\n$/, (m) => whatIsNew(before, view, m));
  // A new section starts with an empty browser, and the model then looks at it again and again.
  if (/^- Page URL: about:blank\s*$/m.test(page.text)) said += 'No page is open in this browser yet. Open the site with open_page before anything else.\n\n';
  // A gateway that drops the port sends the browser to another program's site (rows D9, E9, I1), and
  // the model then reads that empty page as OpenLDR.
  const landed = /^- Page URL: (\S+)/m.exec(page.text)?.[1];
  if (tool === 'browser_navigate' && toolArgs?.url && landed && otherSite(toolArgs.url, landed)) {
    said += `You opened ${toolArgs.url} but the browser ended on ${landed}, a different host or port. That is probably not the site you meant. Open the address with the port the checklist gives for https.\n\n`;
  }
  const text = capped(said + view, ctx.cap ?? 30000);
  if (first) picked.state.startPage = text;
  return result({ text, full: said + page.text, error: error || page.error, via: 'browser', server: picked.serverName, tool, toolArgs });
}

async function upload(args, ctx) {
  const tool = 'browser_file_upload';
  if (ctx.stage !== 'b') return fault('There is no tool named upload.', { tool: 'upload' });
  const picked = pickBrowser(args, ctx, tool);
  if (picked.fault) return picked.fault;
  const paths = Array.isArray(args.paths) ? args.paths.filter((p) => typeof p === 'string' && p.trim()) : [];
  if (!paths.length) return fault('upload needs "paths": a list of files.', { tool });
  // Only the product's own test files and what this run made: never a file of the person whose computer this is.
  const more = ctx.uploadFolders ?? [];
  const roots = [ctx.checkout, ctx.evidenceDir, ...more].filter(Boolean).map(real);
  const where = `A file to upload must be in the checkout (${ctx.checkout ?? 'this run has none'}) or in the evidence folder (${ctx.evidenceDir ?? 'this run has none'})${more.length ? `, or in ${more.join(' or ')}` : ''}.`;
  const files = [];
  for (const p of paths) {
    const given = p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
    const tries = isAbsolute(given) ? [given] : [ctx.checkout, ctx.evidenceDir, ctx.cwd].filter(Boolean).map((d) => join(d, given));
    const found = tries.find((f) => { try { return statSync(f).isFile(); } catch { return false; } });
    const file = found ? real(found) : null;
    if (!file || !roots.some((root) => file.startsWith(root + sep))) return fault(`Not sent: ${p}. ${where}`, { tool });
    files.push(file);
  }
  const first = await markRow(picked, ctx);
  const r = await picked.server.call(tool, { paths: files });
  // The browser takes a file only while a file chooser is open, and says so in words a small model
  // does not act on. In row D2 Gemma uploaded once, was not told it worked, and uploaded again.
  const said = !r.error ? `Done: uploaded ${files.map((f) => basename(f)).join(', ')}. The file chooser is closed; do not upload again. Look at the page to see whether it took the file.\n\n`
    : /related modal state/.test(r.text) ? `Not done. No file chooser is open. To upload, first click the button that chooses a file, then call upload.\n\nThe page now:\n`
      : `Not done. ${r.text}\n\nThe page now:\n`;
  return pageResult(picked, ctx, { said, error: r.error, first, tool, toolArgs: { paths: files } });
}

const CHOOSER = /\[File chooser\]/;
const CHOOSER_OPEN = 'A file chooser is open. Call upload with the file now; nothing else works until you do.';

async function browser(name, args, ctx) {
  const [tool, toolArgs, needs] = ACTIONS[name](args);
  const picked = pickBrowser(args, ctx, tool);
  if (picked.fault) return picked.fault;
  const { server, state } = picked;
  if (needs && (args[needs] === undefined || args[needs] === '')) return fault(`${name} needs "${needs}".`, { tool });
  if (name === 'type_text' && typeof args.text !== 'string') return fault('type_text needs "text".', { tool });
  const first = await markRow(picked, ctx);
  let said = '';
  let error = false;
  if (name !== 'look') {
    const on = args.ref ? elementName(state.lastPage, args.ref) : null;
    const typedInto = name === 'type_text' ? on : null;
    // The browser waits on a disabled element until it times out, and a small model reads the timeout
    // as a fault in the product (row M5). So the click is not sent, and the result says why.
    const line = args.ref ? (state.lastPage ?? '').split('\n').find((l) => l.includes(`[ref=${args.ref}]`)) : null;
    if ((name === 'click' || name === 'type_text' || name === 'select') && line && /\[disabled\]/.test(line)) {
      const label = /^\s*-\s*(\w+)(?: "([^"]*)")?/.exec(line);
      const what = label ? `The ${label[1]}${label[2] ? ` "${label[2]}"` : ''}` : 'That element';
      return pageResult(picked, ctx, { said: `Not done. ${what} is disabled: the page needs something chosen or filled in first. A disabled button is not a fault.\n\nThe page now:\n`, error: true, first, tool, toolArgs });
    }
    // A click on a box that only holds buttons does nothing, and a small model then reads that as a
    // fault (row O1). So the click is not sent, and the result names what inside it can be clicked.
    if (name === 'click' && line && /^\s*- (generic|group|list|region)\b/.test(line)) {
      const lines = (state.lastPage ?? '').split('\n');
      const at = lines.indexOf(line);
      const depth = line.search(/\S/);
      const inside = [];
      for (let i = at + 1; i < lines.length && lines[i].search(/\S/) > depth; i++) {
        const m = /^\s*- (button|link|checkbox|menuitem|tab|radio|combobox|textbox)(?: "([^"]*)")?.*\[ref=([^\]]+)\]/.exec(lines[i]);
        if (m) inside.push(`${m[1]}${m[2] ? ` "${m[2].slice(0, 60)}"` : ''} [ref=${m[3]}]`);
      }
      if (inside.length) {
        return pageResult(picked, ctx, { said: `Not done. That is a group, not something to click. Inside it: ${inside.slice(0, 6).join(', ')}. Click one of those.\n\nThe page now:\n`, error: true, first, tool, toolArgs });
      }
    }
    // The notes held the old password many times and the new one once, and Gemma typed the old one
    // until the account locked (rows D1 to D7). So after a row changed it, the old one is not sent.
    if (name === 'type_text' && line && /^\s*- textbox "Password"/.test(line)) {
      const stale = oldPassword(ctx, args.text);
      if (stale) return pageResult(picked, ctx, { said: `Not typed: "${args.text}" is the password from before row ${stale.row} changed it. The account now uses "${stale.now}". Type that instead.\n\nThe page now:\n`, error: true, first, tool, toolArgs });
      // Rows T1, Y1 and U2 typed Central's password (8445) into the Site's Studio (8444).
      const origin = pageOrigin(state);
      const away = otherInstallPassword(ctx, args.text, origin);
      if (away) return pageResult(picked, ctx, { said: `Not typed: "${args.text}" is a password used on ${away.elsewhere}, a different install. On ${origin} the account row ${away.row} changed uses "${away.now}". Type that instead if you sign in as that account.\n\nThe page now:\n`, error: true, first, tool, toolArgs });
    }
    // Rows L1 and G1: Gemma clicked Sign in with the boxes empty, then looked at the same page until
    // the repeat stop. So that click is not sent, and the result names the empty box.
    if (name === 'click' && line && /^\s*- button "Sign in"/.test(line) && /^\s*- heading "Sign in to /m.test(state.lastPage ?? '')) {
      const empty = (state.lastPage ?? '').split('\n').map((l) => /^\s*- textbox "([^"]*(?:[Uu]sername|[Ee]mail|[Pp]assword)[^"]*)"(?: \[[^\]]+\])*? \[ref=([^\]]+)\](?: \[[^\]]+\])*\s*$/.exec(l)).find(Boolean);
      if (empty) return pageResult(picked, ctx, { said: `Not done. textbox "${empty[1]}" [ref=${empty[2]}] is empty. Type into it first, then click Sign in.\n\nThe page now:\n`, error: true, first, tool, toolArgs });
    }
    // Row A4: Gemma typed "root" into Username 70 times while Password sat empty below it. Text the box
    // already holds is not typed again, and the result names the next empty box.
    if (name === 'type_text' && line && /^\s*- textbox\b/.test(line) && line.trimEnd().endsWith(`]: ${args.text}`)) {
      const lines = (state.lastPage ?? '').split('\n');
      const next = lines.slice(lines.indexOf(line) + 1).find((l) => /^\s*- textbox\b.*\[ref=[^\]]+\]\s*$/.test(l));
      const box = /- (textbox(?: "[^"]*")?)/.exec(line)?.[1] ?? 'textbox';
      const tail = next ? ` The next empty box is ${/- (textbox(?: "[^"]*")?)/.exec(next)[1]} [ref=${/\[ref=([^\]]+)\]/.exec(next)[1]}].` : '';
      return pageResult(picked, ctx, { said: `Already done: ${box} already holds "${args.text}". Do not type it again.${tail}\n\nThe page now:\n`, error: false, first, tool, toolArgs });
    }
    // A small model often does an action twice. When the first click redrew the element, the second
    // fails with "Ref not found", and the model reads that as the action failing (rows B3 and B4).
    // So a repeat of the last click, on a ref no longer on the page, is not sent.
    const last = state.lastDone;
    if (last && last.name === name && name === 'click' && last.ref === args.ref && !(state.lastPage ?? '').includes(`[ref=${args.ref}]`)) {
      return pageResult(picked, ctx, { said: `Already done: your last step clicked ${last.on}, and it worked. The page changed, so that element is gone. Do not click it again; go on from the page below.\n\n`, error: false, first, tool, toolArgs });
    }
    // Row D6: Gemma opened Studio's styled list, then sent select to it. The browser said the ref was
    // gone, while the option sat on the page with its own ref. So an option shown on the page is clicked.
    // Rows F1 and I1: a styled list that is closed is not a native one, and the browser refuses select
    // on it. So it is clicked open first, and the option is then clicked.
    if (name === 'select' && Array.isArray(args.values) && args.values.length === 1) {
      const findOpt = (text) => (text ?? '').split('\n').map((l) => /^\s*- option "([^"]*)".*\[ref=([^\]]+)\]/.exec(l)).find((m) => m && m[1] === String(args.values[0]));
      let opt = findOpt(state.lastPage);
      if (!opt && line && /^\s*- combobox\b/.test(line)) {
        const opened = await server.call('browser_click', { target: args.ref });
        if (!opened.error) {
          const now = await server.call('browser_snapshot', {});
          if (!now.error) { state.lastPage = now.text; opt = findOpt(now.text); }
        }
      }
      if (opt) {
        state.lastDone = null;
        const r = await server.call('browser_click', { target: opt[2] });
        const chose = r.error ? `Not done. ${r.text}\n\nThe page now:\n` : `Done: chose option "${opt[1]}" by clicking it in the open list. Do not repeat it; go on from the page below.\n\n`;
        return pageResult(picked, ctx, { said: chose, error: r.error, first, done: true, tool: 'browser_click', toolArgs: { target: opt[2] } });
      }
    }
    state.lastDone = null;
    const r = await server.call(tool, toolArgs);
    error = r.error;
    if (CHOOSER.test(r.text)) {
      // A file chooser is open. The page cannot be read until a file is given, so say only that.
      const text = r.error ? `Not done. ${CHOOSER_OPEN}` : `Done: clicked ${on}. ${CHOOSER_OPEN}`;
      return result({ text, full: `${text}\n\n${r.text}`, error: false, via: 'browser', server: picked.serverName, tool, toolArgs });
    }
    if (r.error) said = `Not done. ${r.text}\n\nThe page now:\n`;
    else {
      if (name === 'click') state.lastDone = { name, ref: args.ref, on };
      // A password note names the install it was typed on, so a later row can tell installs apart.
      const at = typedInto && /^textbox "(?:Current |New )?[Pp]assword"/.test(typedInto) && pageOrigin(state) ? ` on ${pageOrigin(state)}` : '';
      if (typedInto) ctx.journal?.add(`typed "${args.text}" into ${typedInto}${at}${picked.second ? ' (second browser)' : ''}`);
      // A changed password must outlast the newest notes, or a later row signs in with the old one,
      // fails, and locks the account (rows B5 and B6).
      if (typedInto && /^textbox "Current password"/i.test(typedInto)) state.currentPassword = args.text;
      if (typedInto && /^textbox "New password"/i.test(typedInto)) {
        const before = state.currentPassword ? ` ("${state.currentPassword}")` : '';
        ctx.journal?.add(`row ${ctx.rowId} typed the new password "${args.text}" into textbox "New password"${at}. Once it was saved, the account that was signed in uses "${args.text}", and its password from before${before} no longer works.`, { keep: true });
      }
      // A result that is only the new page does not say the action happened, and a small model then
      // does it again. So the result opens with what was done.
      const what = { open_page: `opened ${args.url}`, click: `clicked ${on}`, type_text: `typed into ${on}`, set_size: `set the browser to ${args.width} x ${args.height}`, press_key: `pressed ${args.key}`, select: `chose in ${on}` }[name];
      said = `Done: ${what}. Do not repeat it; go on from the page below.\n\n`;
    }
  }
  return pageResult(picked, ctx, { said, error, first, done: name !== 'look', tool, toolArgs });
}

function guideFiles(guides) {
  const out = [];
  const walk = (root, dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (out.length >= 400) return;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(root, path);
      else if (/\.(md|mdx|txt)$/.test(name)) out.push({ name: relative(root, path), path });
    }
  };
  for (const g of guides ?? []) {
    if (!existsSync(g)) continue;
    if (statSync(g).isDirectory()) walk(g, g);
    else out.push({ name: basename(g), path: g });
  }
  return out;
}

// Keep fenced examples together and recognize headings even without surrounding blank lines.
function guideBlocks(text) {
  const blocks = [];
  const pending = [];
  const flush = () => {
    if (pending.length) blocks.push({ text: pending.splice(0).join('\n').trim() });
  };
  let fence = '';
  for (const line of text.split(/\r?\n/)) {
    const edge = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      pending.push(line);
      if (edge && edge[1].startsWith(fence) && !edge[2].trim()) {
        fence = '';
        flush();
      }
    } else if (edge) {
      flush();
      fence = edge[1];
      pending.push(line);
    } else if (/^ {0,3}#{1,6}\s/.test(line)) {
      flush();
      blocks.push({ text: line.trim(), heading: true });
    } else if (!line.trim()) {
      flush();
    } else {
      pending.push(line);
    }
  }
  flush();
  return blocks;
}

// The paragraphs and examples that hold the word, each under the heading it sits below.
function partsWith(text, word) {
  const want = word.toLowerCase();
  const out = [];
  let heading = '';
  let shown = null;
  for (const { text: p, heading: isHeading } of guideBlocks(text)) {
    if (isHeading) {
      heading = p;
      if (p.toLowerCase().includes(want)) { out.push(p); shown = heading; }
      continue;
    }
    if (!p.toLowerCase().includes(want)) continue;
    if (heading && shown !== heading) { out.push(heading); shown = heading; }
    out.push(p);
  }
  return out.join('\n\n');
}

// Row A2 with Bonsai 27B: the raw web guide holds placeholders such as {{install:run}} that the web page fills
// with a command, and the model searched for their definition for 60 steps. So each one says what it is.
const PLACEHOLDER = /\{\{install:[a-z0-9-]+\}\}/g;
const explainPlaceholders = (text) => (typeof text === 'string' ? text.replace(PLACEHOLDER, (m) => `${m} (the web page puts a command here for the reader's system; the step you are doing gives the command, so use that)`) : text);

function readGuide(args, ctx) {
  const files = guideFiles(ctx.guides);
  const base = { tool: 'read_guide', toolArgs: args };
  const cap = ctx.cap ?? 30000;
  if (!files.length) return fault('This run has no guides.', base);
  if (!args.name) {
    if (!args.find) return result({ ...base, text: capped(files.map((f) => f.name).join('\n'), cap), full: files.map((f) => f.name).join('\n') });
    const hits = files.flatMap((f) => {
      const part = partsWith(readFileSync(f.path, 'utf8'), args.find);
      return part ? [`=== ${f.name} ===\n${part}`] : [];
    });
    const full = explainPlaceholders(hits.length ? hits.join('\n\n') : `No guide holds "${args.find}".`);
    return result({ ...base, text: capped(full, cap), full });
  }
  const file = files.find((f) => f.name === args.name) ?? files.find((f) => basename(f.name) === basename(args.name));
  if (!file) return fault(`No guide named "${args.name}". Call read_guide with no name for the list.`, base);
  const whole = readFileSync(file.path, 'utf8');
  const full = explainPlaceholders(args.find ? (partsWith(whole, args.find) || `"${args.find}" is not in ${file.name}.`) : whole);
  return result({ ...base, text: capped(full, cap), full });
}

const whole = (v) => (typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : v);

async function screenTool(name, args, ctx) {
  const base = { tool: name, toolArgs: args };
  if (ctx.stage !== 'b' || !ctx.screen) return fault('There is no desktop screen in this run.', base);
  const s = ctx.screen;
  if (name === 'screen_run' && typeof args.command === 'string') {
    // The kit starts whatever program it is given, so the command passes the shell's own guard first.
    const ok = allowed(args.command, { folders: ctx.folders ?? [], cwd: ctx.cwd });
    if (!ok.ok) return result({ ...base, text: `Not run: ${ok.why}.`, full: `Not run: ${ok.why}.`, error: true, refused: true });
  }
  const r = await ({
    screen_start: () => s.start(),
    screen_run: () => s.run(args.command),
    screen_look: () => s.look(),
    screen_click_text: () => s.clickText(args.text, { button: args.button }),
    screen_click_at: () => s.clickAt(whole(args.x), whole(args.y), { button: args.button }),
    screen_type: () => s.type(args.text),
    screen_key: () => s.key(args.key),
    screen_stop: () => s.stop(),
  })[name]();
  const text = capped(r.text, ctx.cap ?? 30000);
  return result({ ...base, text, full: r.file ? `${r.text}\n[the picture is ${r.file}]` : r.text, error: r.error, via: 'vscreen', ...(r.picture && ctx.pictures !== false ? { picture: r.picture } : {}) });
}
const SCREEN_NAMES = ['screen_start', 'screen_run', 'screen_look', 'screen_click_text', 'screen_click_at', 'screen_type', 'screen_key', 'screen_stop'];

// Runs one tool call. Never throws for a fault of the tool or of the model's arguments.
export async function runTool(call, ctx) {
  const args = call.args && typeof call.args === 'object' ? call.args : {};
  try {
    if (call.name === 'shell') return await shell(args, ctx);
    if (call.name.startsWith('openldr_') && ['openldr_search', 'openldr_describe', 'openldr_run'].includes(call.name)) return await openldr(call.name, args, ctx);
    if (Object.hasOwn(ACTIONS, call.name)) return await browser(call.name, args, ctx);
    if (call.name === 'see_page') return await seePage(args, ctx);
    if (call.name === 'upload') return await upload(args, ctx);
    if (SCREEN_NAMES.includes(call.name)) return await screenTool(call.name, args, ctx);
    if (call.name === 'read_guide') return readGuide(args, ctx);
    if (call.name === 'remember') {
      if (typeof args.fact !== 'string' || !args.fact.trim()) return fault('remember needs a "fact" text.', { tool: 'remember' });
      ctx.journal.add(args.fact);
      return result({ text: 'Noted.', full: 'Noted.', tool: 'remember', toolArgs: args });
    }
    return fault(`There is no tool named "${call.name}".`, { tool: String(call.name) });
  } catch (e) {
    return fault(`The tool failed: ${e.message}`, { tool: String(call.name), toolArgs: args });
  }
}
