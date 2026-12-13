// Decides whether one shell command from the model may run.
// This stops accidents. It is not a security boundary: a determined command can get round it.
import { homedir } from 'node:os';
import { resolve, basename } from 'node:path';

const NEVER = new Set(['sudo', 'su', 'doas', 'pkill', 'killall', 'shutdown', 'reboot', 'poweroff', 'halt', 'dd', 'eval', 'pushd', 'popd']);
const GIT_NEVER = new Set(['push', 'reset', 'clean']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const WRAPPERS = new Set(['env', 'nohup', 'time', 'nice', 'command', 'exec', 'setsid', 'stdbuf', 'ionice', 'timeout']);
// The flags of a wrapper that take a value as the next word.
const WRAPPER_VALUES = {
  env: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'],
  nice: ['-n', '--adjustment'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
  ionice: ['-c', '-n', '-p', '--class', '--classdata'],
};
const PATH_BOUND = new Set(['rm', 'mv', 'rmdir', 'shred', 'truncate', 'unlink']);
// The last path is written: it must be inside.
const WRITES_LAST = new Set(['cp', 'install', 'ln']);
const UNCHECKED_RUNNERS = new Set([...PATH_BOUND, ...WRITES_LAST, 'tee', 'sed', 'docker', 'docker-compose', 'chmod', 'chown', 'kill', 'bash', 'sh', 'zsh', 'dash']);
const XARGS_VALUES = new Set(['-n', '-I', '-L', '-P', '-d', '-s', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--replace']);
const GIT_VALUES = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const DOCKER_VALUES = new Set(['--context', '-c', '-H', '--host', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey']);
const DOCKER_NEVER = new Set(['rm', 'rmi', 'stop', 'kill', 'restart', 'pause', 'volume', 'network', 'system', 'container', 'image', 'builder', 'prune']);
const COMPOSE_ENDS = new Set(['down', 'rm', 'stop', 'kill', 'restart', 'pause']);
const DEVICES = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty']);
const COMPOSE_VALUE_FLAGS = new Set(['-f', '--file', '-p', '--project-name', '--project-directory', '--env-file', '--profile']);

const no = (why) => ({ ok: false, why });
const yes = { ok: true };

// Splits a command line into simple commands, each a list of words with the quotes removed.
// Text inside $( ) and backticks is returned apart, to be checked as a command of its own.
function parse(command) {
  const parts = [];
  const inner = [];
  // A part is a list of words. It also carries what it redirects its output to, and whether it is in a pipe.
  const fresh = (piped = false) => Object.assign([], { redirs: [], piped });
  let words = fresh();
  let word = '';
  let has = false;
  let quote = null;
  let redir = false;
  let input = false;
  const endWord = () => {
    if (has) {
      if (redir) words.redirs.push(word);
      else if (!input) words.push(word);
      redir = false; input = false;
    }
    word = ''; has = false;
  };
  const endPart = (pipe = false) => {
    endWord();
    if (pipe) words.piped = true;
    if (words.length || words.redirs.length) parts.push(words);
    words = fresh(pipe);
  };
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
    if (c === '>') {
      // "2>" is a file number, not a word. ">&1" and ">&-" name no file.
      if (has && /^[0-9]+$/.test(word)) { word = ''; has = false; } else endWord();
      if (command[i + 1] === '>' || command[i + 1] === '|') i += 1;
      if (command[i + 1] === '&') {
        i += 1;
        if (/[0-9-]/.test(command[i + 1] ?? '')) { while (/[0-9-]/.test(command[i + 1] ?? '')) i += 1; continue; }
      }
      redir = true; input = false;
      continue;
    }
    if (c === '<') {
      if (has && /^[0-9]+$/.test(word)) { word = ''; has = false; } else endWord();
      while (command[i + 1] === '<' || command[i + 1] === '-') i += 1;
      input = true; redir = false;
      continue;
    }
    if (c === '&' && command[i + 1] === '>') continue;
    if (c === '&' || c === '|') {
      const double = command[i + 1] === c;
      if (double) i += 1;
      endPart(c === '|' && !double);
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

// The first word that is not a flag or a flag's value, and where it is.
function firstPlain(args, valueFlags) {
  for (let i = 0; i < args.length; i += 1) {
    if (valueFlags.has(args[i])) { i += 1; continue; }
    if (args[i].startsWith('-')) continue;
    return { word: args[i], at: i };
  }
  return { word: null, at: -1 };
}

function checkDocker(args, folders, cwd) {
  const { word: first, at } = firstPlain(args, DOCKER_VALUES);
  if (!first) return yes;
  if (first !== 'compose') {
    return DOCKER_NEVER.has(first) ? no(`"docker ${first}" can remove or stop what this run did not make`) : yes;
  }
  return checkCompose(args.slice(at + 1), folders, cwd);
}

function checkCompose(rest, folders, cwd) {
  const files = [];
  let named = false;
  let dir = cwd;
  let sub = null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '-p' || a === '--project-name' || a.startsWith('--project-name=')) named = true;
    if (a === '--project-directory') dir = toAbsolute(rest[i + 1] ?? '', cwd);
    if (a === '-f' || a === '--file') files.push(rest[i + 1] ?? '');
    if (a.startsWith('--file=')) files.push(a.slice(7));
    if (COMPOSE_VALUE_FLAGS.has(a)) { i += 1; continue; }
    if (a.startsWith('-')) continue;
    sub = a;
    break;
  }
  if (!sub || !COMPOSE_ENDS.has(sub)) return yes;
  if (named) return no(`"docker compose ${sub}" with a project name can reach another install`);
  if (!dir || !inside(dir, folders, null)) return no(`"docker compose ${sub}" is allowed only from a folder this run owns. Use cd with the full path first`);
  for (const file of files) {
    if (!inside(file, folders, dir)) return no(`"docker compose ${sub}" with a file outside the folders this run owns can reach another install`);
  }
  return yes;
}

// Every path must be inside a folder the run owns. A relative path is read from the shell's folder.
function allInside(cmd, paths, folders, state) {
  if (!paths.length) return no(`"${cmd}" needs a full path inside a folder this run owns`);
  for (const p of paths) {
    if (DEVICES.has(p)) continue;
    if (/[{*?\[]/.test(p) && !inside(p.replace(/[*?]+$/, ''), folders, state.cwd)) return no(`"${cmd} ${p}" has a pattern that cannot be checked. Give the full path`);
    if (p.includes('{')) return no(`"${cmd} ${p}" has a pattern that cannot be checked. Give the full path`);
    if (!inside(p, folders, state.cwd)) return no(`"${cmd} ${p}" is outside the folders this run owns. Give the full path`);
  }
  return yes;
}

// A command whose targets come from somewhere the guard cannot read (xargs, find -exec).
function checkHanded(by, rest, folders, state) {
  if (!rest.length) return yes;
  const run = basename(rest[0]);
  if (UNCHECKED_RUNNERS.has(run)) return no(`"${by} ${run}" is not allowed: its targets cannot be checked`);
  return checkWords(Object.assign(rest, { redirs: [], piped: false }), folders, state);
}

function checkWords(all, folders, state) {
  for (const target of all.redirs ?? []) {
    if (DEVICES.has(target)) continue;
    if (!inside(target, folders, state.cwd)) return no(`writing to "${target}" is outside the folders this run owns. Write inside the run's evidence folder: give the full path, such as ${folders[0]}/${basename(target)}`);
  }
  let words = [...all];
  for (;;) {
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words = words.slice(1);
    if (!words.length) return yes;
    const name = basename(words[0]);
    if (!WRAPPERS.has(name)) break;
    words = words.slice(1);
    const takes = WRAPPER_VALUES[name] ?? [];
    while (words.length && words[0].startsWith('-')) words = words.slice(takes.includes(words[0]) ? 2 : 1);
    if (name === 'timeout' && /^[\d.]+[smhd]?$/.test(words[0] ?? '')) words = words.slice(1);
  }
  const cmd = basename(words[0]);
  const args = words.slice(1);
  const plain = args.filter((a) => !a.startsWith('-'));
  if (NEVER.has(cmd)) return no(`"${cmd}" is not allowed`);
  if (cmd.startsWith('mkfs')) return no('"mkfs" is not allowed');
  if (cmd === 'kill') {
    const pids = [];
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === '-s' || a === '-n') { i += 1; continue; }
      if (/^-([0-9]{1,2}|[A-Za-z][A-Za-z0-9+]*)$/.test(a)) continue;
      if (!/^[1-9][0-9]*$/.test(a) || a === '1') return no(`"kill ${a}" is not allowed: give the process ID of a process you started, as a plain number`);
      pids.push(a);
    }
    return pids.length ? yes : no('"kill" needs the process ID of a process you started, as a plain number');
  }
  if (cmd === 'git') {
    const sub = firstPlain(args, GIT_VALUES).word ?? '';
    if (GIT_NEVER.has(sub)) return no(`"git ${sub}" is not allowed`);
  }
  if (SHELLS.has(cmd)) {
    const at = args.indexOf('-c');
    const lc = at < 0 ? args.findIndex((a) => /^-[a-z]*c$/.test(a)) : at;
    if (lc >= 0 && args[lc + 1] !== undefined) return check(args[lc + 1], folders, state);
    if (!plain.length) return no(`"${cmd}" with no script file would run commands that cannot be checked. Give the command itself`);
    return yes;
  }
  if (cmd === 'xargs') {
    const rest = [];
    for (let i = 0; i < args.length; i += 1) {
      if (!rest.length && XARGS_VALUES.has(args[i])) { i += 1; continue; }
      if (!rest.length && args[i].startsWith('-')) continue;
      rest.push(args[i]);
    }
    return checkHanded('xargs', rest, folders, state);
  }
  if (cmd === 'find') {
    if (args.includes('-delete')) return no('"find -delete" is not allowed: its targets cannot be checked');
    for (let i = 0; i < args.length; i += 1) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[i])) continue;
      const end = args.findIndex((a, k) => k > i && (a === ';' || a === '+'));
      const r = checkHanded(`find ${args[i]}`, args.slice(i + 1, end < 0 ? args.length : end), folders, state);
      if (!r.ok) return r;
    }
    return yes;
  }
  if (cmd === 'cd') {
    if (all.piped) return no('"cd" inside a pipe is not allowed: put cd on its own, then the command');
    state.cwd = args[0] && args[0] !== '-' ? toAbsolute(args[0], state.cwd) : args[0] === '-' ? null : homedir();
    return yes;
  }
  if (PATH_BOUND.has(cmd)) {
    const paths = cmd === 'truncate' ? args.filter((a, i) => !a.startsWith('-') && !['-s', '--size', '-r', '--reference'].includes(args[i - 1])) : plain;
    return allInside(cmd, paths, folders, state);
  }
  if ((cmd === 'chmod' || cmd === 'chown') && args.some((a) => /^-[a-zA-Z]*R|^--recursive$/.test(a))) return allInside(cmd, plain.slice(1), folders, state);
  if (WRITES_LAST.has(cmd)) {
    const t = args.findIndex((a) => a === '-t' || a === '--target-directory');
    return allInside(cmd, t >= 0 ? [args[t + 1] ?? ''] : plain.slice(-1), folders, state);
  }
  if (cmd === 'tee') return plain.length ? allInside(cmd, plain, folders, state) : yes;
  if (cmd === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) {
    const scripted = args.some((a) => a === '-e' || a === '-f' || a.startsWith('--expression') || a.startsWith('--file'));
    const files = args.filter((a, i) => !a.startsWith('-') && !['-e', '-f'].includes(args[i - 1]));
    return allInside('sed -i', scripted ? files : files.slice(1), folders, state);
  }
  if (cmd === 'docker') return checkDocker(args, folders, state.cwd);
  if (cmd === 'docker-compose') return checkCompose(args, folders, state.cwd);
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

// cwd: the folder the shell starts in, so a relative path can be checked.
export function allowed(command, { folders = [], cwd = null } = {}) {
  if (typeof command !== 'string' || !command.trim()) return no('the command is empty');
  return check(command, folders, { cwd: cwd ? resolve(cwd) : null });
}
