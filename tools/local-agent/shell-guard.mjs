// Decides whether one shell command from the model may run.
// This stops accidents. It is not a security boundary: a determined command can get round it.
import { homedir } from 'node:os';
import { resolve, basename } from 'node:path';

const NEVER = new Set(['sudo', 'su', 'doas', 'pkill', 'killall', 'shutdown', 'reboot', 'poweroff', 'halt', 'dd', 'eval']);
const GIT_NEVER = new Set(['push', 'reset', 'clean']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const WRAPPERS = new Set(['env', 'nohup', 'time', 'nice', 'command', 'exec']);
const PATH_BOUND = new Set(['rm', 'mv', 'rmdir', 'shred', 'truncate']);
const DOCKER_NEVER = new Set(['rm', 'rmi', 'stop', 'kill', 'volume', 'network', 'system', 'container', 'image', 'builder', 'prune']);
const COMPOSE_ENDS = new Set(['down', 'rm', 'stop', 'kill']);
const COMPOSE_VALUE_FLAGS = new Set(['-f', '--file', '-p', '--project-name', '--project-directory', '--env-file', '--profile']);

const no = (why) => ({ ok: false, why });
const yes = { ok: true };

// Splits a command line into simple commands, each a list of words with the quotes removed.
// Text inside $( ) and backticks is returned apart, to be checked as a command of its own.
function parse(command) {
  const parts = [];
  const inner = [];
  let words = [];
  let word = '';
  let has = false;
  let quote = null;
  const endWord = () => { if (has) words.push(word); word = ''; has = false; };
  const endPart = () => { endWord(); if (words.length) parts.push(words); words = []; };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null; else word += c;
      continue;
    }
    if (c === '\\' && i + 1 < command.length) { word += command[i + 1]; has = true; i += 1; continue; }
    if (c === '`') {
      const end = command.indexOf('`', i + 1);
      if (end < 0) return { error: 'an unclosed backtick' };
      inner.push(command.slice(i + 1, end));
      word += '$SUB'; has = true; i = end;
      continue;
    }
    if (c === '$' && command[i + 1] === '(') {
      let depth = 1;
      let j = i + 2;
      for (; j < command.length && depth > 0; j += 1) {
        if (command[j] === '(') depth += 1;
        else if (command[j] === ')') depth -= 1;
      }
      if (depth > 0) return { error: 'an unclosed $(' };
      inner.push(command.slice(i + 2, j - 1));
      word += '$SUB'; has = true; i = j - 1;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null; else word += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === '\n' || c === ';') { endPart(); continue; }
    if (c === '&' || c === '|') {
      if (command[i + 1] === c) i += 1;
      endPart();
      continue;
    }
    if ((c === '(' || c === ')' || c === '{' || c === '}') && !has) continue;
    word += c; has = true;
  }
  if (quote) return { error: 'an unclosed quote' };
  endPart();
  return { parts, inner };
}

function inside(path, folders, cwd) {
  if (/[$]/.test(path)) return false;
  let p = path;
  if (p === '~') p = homedir();
  else if (p.startsWith('~/')) p = homedir() + p.slice(1);
  if (!p.startsWith('/')) {
    if (!cwd) return false;
    p = resolve(cwd, p);
  }
  p = resolve(p);
  return folders.some((f) => {
    const root = resolve(f);
    return p === root || p.startsWith(`${root}/`);
  });
}

function toAbsolute(path, cwd) {
  if (/[$]/.test(path)) return null;
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return homedir() + path.slice(1);
  if (path.startsWith('/')) return resolve(path);
  return cwd ? resolve(cwd, path) : null;
}

function checkDocker(args, folders, cwd) {
  const first = args.find((a) => !a.startsWith('-'));
  if (!first) return yes;
  if (first !== 'compose') {
    return DOCKER_NEVER.has(first) ? no(`"docker ${first}" can remove or stop what this run did not make`) : yes;
  }
  const rest = args.slice(args.indexOf('compose') + 1);
  let named = false;
  let dir = cwd;
  let sub = null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '-p' || a === '--project-name' || a.startsWith('--project-name=')) named = true;
    if (a === '--project-directory') dir = toAbsolute(rest[i + 1] ?? '', cwd);
    if (COMPOSE_VALUE_FLAGS.has(a)) { i += 1; continue; }
    if (a.startsWith('-')) continue;
    sub = a;
    break;
  }
  if (!sub || !COMPOSE_ENDS.has(sub)) return yes;
  if (named) return no(`"docker compose ${sub}" with a project name can reach another install`);
  if (!dir || !inside(dir, folders, null)) return no(`"docker compose ${sub}" is allowed only from a folder this run owns. Use cd with the full path first`);
  return yes;
}

function checkWords(all, folders, state) {
  let words = all;
  for (;;) {
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words = words.slice(1);
    if (!words.length) return yes;
    const name = basename(words[0]);
    if (WRAPPERS.has(name)) { words = words.slice(1); continue; }
    if (name === 'timeout') { words = words.slice(1).filter((w, i) => !(i === 0 && /^[\d.]+[smhd]?$/.test(w))); continue; }
    break;
  }
  const cmd = basename(words[0]);
  const args = words.slice(1);
  if (NEVER.has(cmd)) return no(`"${cmd}" is not allowed`);
  if (cmd.startsWith('mkfs')) return no('"mkfs" is not allowed');
  if (cmd === 'git' && GIT_NEVER.has(args.find((a) => !a.startsWith('-')) ?? '')) return no(`"git ${args.find((a) => !a.startsWith('-'))}" is not allowed`);
  if (SHELLS.has(cmd)) {
    const at = args.indexOf('-c');
    const lc = at < 0 ? args.findIndex((a) => /^-[a-z]*c$/.test(a)) : at;
    if (lc >= 0 && args[lc + 1] !== undefined) return check(args[lc + 1], folders, state);
    return yes;
  }
  if (cmd === 'xargs') {
    const rest = args.filter((a) => !a.startsWith('-'));
    if (!rest.length) return yes;
    const run = basename(rest[0]);
    if (PATH_BOUND.has(run) || run === 'docker' || run === 'chmod' || run === 'chown') return no(`"xargs ${run}" is not allowed: its targets cannot be checked`);
    return checkWords(rest, folders, state);
  }
  if (cmd === 'cd') {
    state.cwd = args[0] ? toAbsolute(args[0], state.cwd) : homedir();
    return yes;
  }
  if (PATH_BOUND.has(cmd) || ((cmd === 'chmod' || cmd === 'chown') && args.some((a) => /^-[a-zA-Z]*R|^--recursive$/.test(a)))) {
    let paths = args.filter((a) => !a.startsWith('-'));
    if (cmd === 'chmod' || cmd === 'chown' || cmd === 'truncate') paths = paths.slice(cmd === 'truncate' ? 0 : 1);
    if (!paths.length) return no(`"${cmd}" needs a full path inside a folder this run owns`);
    for (const p of paths) {
      if (!inside(p, folders, state.cwd && inside(state.cwd, folders, null) ? state.cwd : null)) {
        return no(`"${cmd} ${p}" is outside the folders this run owns. Give the full path`);
      }
    }
    return yes;
  }
  if (cmd === 'docker') return checkDocker(args, folders, state.cwd);
  return yes;
}

function check(command, folders, state) {
  const parsed = parse(command);
  if (parsed.error) return no(`the command has ${parsed.error}`);
  for (const text of parsed.inner) {
    const r = check(text, folders, { cwd: state.cwd });
    if (!r.ok) return r;
  }
  for (const words of parsed.parts) {
    const r = checkWords(words, folders, state);
    if (!r.ok) return r;
  }
  return yes;
}

export function allowed(command, { folders = [] } = {}) {
  if (typeof command !== 'string' || !command.trim()) return no('the command is empty');
  return check(command, folders, { cwd: null });
}
