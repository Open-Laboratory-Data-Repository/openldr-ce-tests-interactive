// The desktop app's screen, through the checklist's own kit (vscreen): a picture of the screen, the
// words on it with their places, and clicks, typing and keys. Only the kit is ever run from here.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { decodePng, fitForModel } from './picture.mjs';

const MAX_WORDS = 150;
const MIN_CONF = 40;
const BUTTONS = { left: 'click', right: 'rclick', double: 'dclick' };

function runProgram(file, args, { cwd, env, timeoutMs = 60000 }) {
  return new Promise((done) => {
    execFile(file, args, { cwd, env, timeout: timeoutMs, maxBuffer: 20_000_000 }, (err, stdout, stderr) => {
      done({ out: String(stdout ?? ''), err: String(stderr ?? ''), code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, missing: err?.code === 'ENOENT' });
    });
  });
}

// Words from tesseract's TSV: one entry a word, with its box, in reading order.
function readWords(tsv) {
  const words = [];
  for (const row of tsv.split('\n').slice(1)) {
    const c = row.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = c.slice(11).join('\t').trim();
    if (!text || Number(c[10]) < MIN_CONF) continue;
    const [left, top, width, height] = [c[6], c[7], c[8], c[9]].map(Number);
    words.push({ text, left, top, right: left + width, bottom: top + height, line: `${c[2]}.${c[3]}.${c[4]}`, n: Number(c[5]) });
  }
  return words;
}
const middle = (boxes) => {
  const left = Math.min(...boxes.map((b) => b.left));
  const right = Math.max(...boxes.map((b) => b.right));
  const top = Math.min(...boxes.map((b) => b.top));
  const bottom = Math.max(...boxes.map((b) => b.bottom));
  return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) };
};
function linesOf(words) {
  const lines = new Map();
  for (const w of words) lines.set(w.line, [...(lines.get(w.line) ?? []), w]);
  return [...lines.values()]
    .map((l) => l.sort((a, b) => a.left - b.left))
    .sort((a, b) => a[0].top - b[0].top || a[0].left - b[0].left);
}
const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export function createScreen({ kit, tesseract = 'tesseract', cwd, env = {}, settleMs = 800, pictures = true }) {
  const fullEnv = { ...process.env, ...env };
  const call = (args) => runProgram(kit, args, { cwd, env: fullEnv });
  const said = (r) => (r.out + r.err).trim();
  const fail = (text) => ({ text, error: true });
  let last = null; // { width, height, lines } of the newest look

  async function look() {
    const shot = await call(['shot']);
    if (shot.code !== 0) return fail(said(shot) || 'The screen gave no picture.');
    const file = shot.out.trim().split('\n').at(-1);
    let decoded;
    try { decoded = decodePng(readFileSync(file)); } catch (e) { return fail(`The picture of the screen could not be read (${e.message}).`); }
    const head = `The screen is ${decoded.width} x ${decoded.height}. Places are in screen pixels from the top left, as (x, y).`;
    const read = await runProgram(tesseract, [file, 'stdout', '--psm', '11', 'tsv'], { cwd, env: fullEnv });
    const picture = pictures ? fitForModel(decoded) : undefined;
    if (read.missing || read.code !== 0) {
      last = { width: decoded.width, height: decoded.height, lines: null };
      const why = read.missing ? 'tesseract is not installed' : 'tesseract failed';
      const hint = pictures ? 'Use the picture and screen_click_at.' : 'A text-only model cannot inspect the screen until words can be read.';
      return { text: `${head}\nThe word list is missing: ${why}. ${hint}`, error: !pictures, picture, file };
    }
    const all = readWords(read.out);
    const lines = linesOf(all.slice(0, MAX_WORDS));
    last = { width: decoded.width, height: decoded.height, lines };
    const listed = lines.map((l) => l.map((w) => { const m = middle([w]); return `${w.text} (${m.x}, ${m.y})`; }).join('  '));
    const more = all.length > MAX_WORDS ? `\n${all.length - MAX_WORDS} more words were left out.` : '';
    return { text: `${head}\nWords on the screen:\n${listed.join('\n') || '(none read)'}${more}`, error: false, picture, file };
  }

  // The screen after an action, a moment later.
  async function after(prefix) {
    if (settleMs) await new Promise((d) => setTimeout(d, settleMs));
    const l = await look();
    return { ...l, text: `${prefix}\n\n${l.text}` };
  }

  async function click(x, y, button, what) {
    const verb = BUTTONS[button ?? 'left'];
    if (!verb) return fail('"button" is left, right or double.');
    const r = await call([verb, String(x), String(y)]);
    if (r.code !== 0) return fail(said(r) || 'The click failed.');
    return after(`Clicked ${what}at (${x}, ${y}).`);
  }

  return {
    look,
    async clickText(text, { button } = {}) {
      if (!last) return fail('Call screen_look first.');
      if (!last.lines) {
        return fail(pictures ? 'There is no word list. Use screen_click_at with a place from the picture.' : 'There is no word list. Call screen_look to try reading it again.');
      }
      const want = String(text ?? '').trim().split(/\s+/).map(plain).filter(Boolean);
      if (!want.length) return fail('screen_click_text needs "text": a word or words from the list.');
      const hits = [];
      for (const line of last.lines) {
        for (let i = 0; i + want.length <= line.length; i += 1) {
          if (want.every((w, k) => plain(line[i + k].text) === w)) hits.push(middle(line.slice(i, i + want.length)));
        }
      }
      if (!hits.length) {
        const hint = pictures ? ', or use screen_click_at with a place from the picture' : '';
        return fail(`"${text}" is not among the words read from the screen. Call screen_look again${hint}.`);
      }
      if (hits.length > 1) return fail(`"${text}" is on the screen ${hits.length} times: ${hits.map((h) => `(${h.x}, ${h.y})`).join(', ')}. Use screen_click_at with the one you mean.`);
      return click(hits[0].x, hits[0].y, button, `"${text}" `);
    },
    async clickAt(x, y, { button } = {}) {
      if (!last) return fail('Call screen_look first.');
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= last.width || y >= last.height) {
        return fail(`The screen is ${last.width} x ${last.height}. "x" and "y" are whole numbers inside it.`);
      }
      return click(x, y, button, '');
    },
    async type(text) {
      if (typeof text !== 'string' || !text) return fail('screen_type needs "text".');
      const r = await call(['type', text]);
      if (r.code !== 0) return fail(said(r) || 'Typing failed.');
      return after('Typed.');
    },
    async key(name) {
      if (typeof name !== 'string' || !/^[A-Za-z0-9_+]+$/.test(name)) return fail('screen_key needs "key": one key or a combination, such as Return, Escape or ctrl+a.');
      const r = await call(['key', name]);
      if (r.code !== 0) return fail(said(r) || 'The key press failed.');
      return after(`Pressed ${name}.`);
    },
    async start() {
      const r = await call(['start']);
      return { text: said(r) || 'Started.', error: r.code !== 0 };
    },
    // One program and its words. Never a shell line: the kit is the only thing run from here.
    async run(command) {
      if (typeof command !== 'string' || !command.trim() || /[;|&$`<>\n\r]/.test(command)) return fail('screen_run needs "command": one program and its words, with no ; | & $ < > in it.');
      const r = await call(['run', ...command.trim().split(/\s+/)]);
      if (r.code !== 0) return fail(said(r) || 'The program did not start.');
      return { text: `${said(r) || 'Started.'}\nIts window may take some seconds. Call screen_look to see it.`, error: false };
    },
    async stop() {
      const r = await call(['stop']);
      return { text: said(r) || 'Stopped.', error: r.code !== 0 };
    },
  };
}
