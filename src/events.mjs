// Maps each agent's stream into events for the run record, and cleans them (see the design, "The safe
// view"). The mapping is a whitelist written from the recorded samples in test/fixtures/streams: a known
// field passes, anything else at any level keeps only its name, size and kind.
import { appendFileSync } from 'node:fs';
import { cleanText } from './clean.mjs';
import { secretLines } from './results.mjs';

const MAX_LINE = 1024 * 1024;
const RESULT_MAX = 2000;
const STDERR_MAX = 500;

const NAME = /^[A-Za-z0-9_./-]{1,80}$/;
// An ID pairs a tool call with its result, and the agents make them: the name rule only. A name (tool, server,
// type, field) must also pass the secret check, so a key that fits the name rule is not written.
const safeId = (n) => (typeof n === 'string' && NAME.test(n) ? n : '[odd]');
const safeName = (n) => (typeof n === 'string' && NAME.test(n) && secretLines(n).length === 0 ? n : '[odd]');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const sizeOf = (v) => (v === undefined ? 0 : (JSON.stringify(v) ?? '').length);

function unknown(type, obj, names = Object.keys(obj)) {
  return { kind: 'unknown', type: safeName(type), fields: names.map((n) => ({ name: safeName(n), size: sizeOf(obj[n]), kind: kindOf(obj[n]) })) };
}
// The fields of a known object that the samples did not show, as metadata.
function extras(type, obj, known) {
  const rest = Object.keys(obj).filter((k) => !known.includes(k));
  return rest.length ? [unknown(type, obj, rest)] : [];
}

// Field names recorded in the samples (claude 2.1.337, codex 0.174.0-alpha.17).
const K = {
  init: ['type', 'subtype', 'cwd', 'session_id', 'tools', 'mcp_servers', 'model', 'permissionMode', 'slash_commands',
    'terminal_slash_commands', 'apiKeySource', 'claude_code_version', 'output_style', 'agents', 'skills', 'plugins',
    'capabilities', 'analytics_disabled', 'product_feedback_disabled', 'served_by_anthropic', 'uuid', 'sandbox_enabled',
    'memory_paths', 'scratchpad_path', 'original_cwd', 'additional_directories', 'messaging_socket_path', 'fast_mode_state',
    'fast_mode_disabled_reason', 'per_turn_effort_active', 'ultrathink_available', 'ultrathink_typed_raises', 'view_mode',
    'startup_timing', 'written_at'],
  assistant: ['type', 'message', 'parent_tool_use_id', 'session_id', 'uuid', 'timestamp', 'request_id', 'wire_tool_inputs'],
  assistantMessage: ['model', 'id', 'type', 'role', 'content', 'container', 'stop_reason', 'stop_sequence', 'stop_details',
    'usage', 'input_transformations', 'diagnostics', 'context_management'],
  text: ['type', 'text'],
  toolUse: ['type', 'id', 'name', 'input', 'caller'],
  user: ['type', 'message', 'parent_tool_use_id', 'session_id', 'uuid', 'timestamp', 'tool_use_result', 'tool_result_meta'],
  userMessage: ['role', 'content'],
  toolResult: ['tool_use_id', 'type', 'content', 'is_error'],
  rateLimit: ['type', 'rate_limit_info', 'uuid', 'session_id', 'written_at'],
  taskSummary: ['type', 'subtype', 'detail', 'uuid', 'session_id', 'written_at'],
  postTurn: ['type', 'subtype', 'summarizes_uuid', 'status_category', 'status_detail', 'needs_action', 'uuid', 'session_id', 'written_at'],
  result: ['duration_api_ms', 'stop_reason', 'session_id', 'total_cost_usd', 'usage', 'modelUsage', 'permission_denials',
    'terminal_reason', 'fast_mode_state', 'fast_mode_disabled_reason', 'subagent_stats', 'safety_stops', 'is_error', 'num_turns',
    'subtype', 'api_error_status', 'result', 'ttft_ms', 'type', 'duration_ms', 'uuid', 'ttft_stream_ms', 'time_to_request_ms',
    'time_to_request_phases_ms', 'turn_start_resume_kind', 'process_turn_index', 'time_to_request_loop_lag_ms',
    'time_to_request_cpu_ms', 'time_to_request_major_faults', 'input_attachments_detail', 'tool_schema_build_detail',
    'message_normalization_detail', 'request_build_detail', 'first_content_frame_ms', 'queued_turn_count', 'result_index',
    'model_usage_since_last_result', 'credential_expires_at', 'written_at'],
  threadStarted: ['type', 'thread_id'],
  typeOnly: ['type'],
  itemEnvelope: ['type', 'item'],
  agentMessage: ['id', 'type', 'text'],
  commandExecution: ['id', 'type', 'command', 'aggregated_output', 'exit_code', 'status'],
  // Not in the recorded sample: from the codex exec JSON item, checked again when the real probe runs (Task 8).
  mcpToolCall: ['id', 'type', 'server', 'tool', 'arguments', 'result', 'error', 'status'],
  mcpResult: ['content', 'structured_content'],
  turnCompleted: ['type', 'usage'],
};

const SESSION = /^[A-Za-z0-9-]{1,100}$/;
export function sessionIdOf(agent, obj) {
  if (!isObj(obj)) return null;
  const v = agent === 'claude'
    ? (obj.type === 'system' && obj.subtype === 'init' ? obj.session_id : null)
    : (obj.type === 'thread.started' ? obj.thread_id : null);
  return typeof v === 'string' && SESSION.test(v) ? v : null;
}

const BROWSER = /^cu-browser(-[0-9]+)?$/;
export function toolLabel(server, tool, args) {
  if (!server && (tool === 'Bash' || tool === 'shell')) return 'Ran a command';
  if (server && /^openldr-/.test(server) && tool === 'run_command') {
    const w = typeof args?.command === 'string' ? args.command.match(/^\s*([A-Za-z][A-Za-z0-9-]{0,30})(?![^\s])/) : null;
    return w ? `Ran openldr ${w[1]}` : 'Ran openldr';
  }
  if (server && BROWSER.test(server)) return `Used the browser: ${safeName(tool)}`;
  if (!server && tool === 'Read') return 'Read a file';
  if (!server && (tool === 'Write' || tool === 'Edit')) return 'Changed a file';
  return `Used ${safeName(tool)}`;
}

// The arguments are kept as they came, so cleaning can refuse a malformed shape.
function toolEvent(server, tool, args, id) {
  return { kind: 'tool', server: server ? safeName(server) : null, tool: safeName(tool), label: toolLabel(server, tool, isObj(args) ? args : {}), args, id: safeId(id) };
}

function splitName(name) {
  if (typeof name === 'string' && name.startsWith('mcp__')) {
    const rest = name.slice(5);
    const i = rest.indexOf('__');
    if (i > 0) return [rest.slice(0, i), rest.slice(i + 2)];
  }
  return [null, name];
}

// Text parts of a result's content, with any other part kept as metadata.
function contentText(type, content) {
  if (typeof content === 'string') return { text: content, more: [] };
  if (!Array.isArray(content)) return { text: '', more: content === undefined || content === null ? [] : [unknown(type, { content }, ['content'])] };
  const parts = [];
  const more = [];
  for (const c of content) {
    if (isObj(c) && c.type === 'text' && typeof c.text === 'string') {
      parts.push(c.text);
      more.push(...extras(`${type}.text`, c, K.text));
    } else more.push(isObj(c) ? unknown(`${type}.${c.type}`, c) : unknown(type, { part: c }, ['part']));
  }
  return { text: parts.join('\n'), more };
}

function claudeContent(role, content) {
  if (!Array.isArray(content)) return [unknown(`${role}.message`, { content }, ['content'])];
  return content.flatMap((c) => {
    if (!isObj(c)) return [unknown(`${role}.content`, { part: c }, ['part'])];
    if (role === 'assistant' && c.type === 'text' && typeof c.text === 'string') {
      return [{ kind: 'say', text: c.text }, ...extras('assistant.content.text', c, K.text)];
    }
    if (role === 'assistant' && c.type === 'tool_use') {
      const [server, tool] = splitName(c.name);
      return [toolEvent(server, tool, c.input, c.id), ...extras('assistant.content.tool_use', c, K.toolUse)];
    }
    if (role === 'user' && c.type === 'tool_result') {
      const { text, more } = contentText('user.content.tool_result', c.content);
      return [{ kind: 'result', id: safeId(c.tool_use_id), text, error: c.is_error === true }, ...more, ...extras('user.content.tool_result', c, K.toolResult)];
    }
    return [unknown(`${role}.content.${c.type}`, c)];
  });
}

export function mapClaude(obj) {
  if (!isObj(obj)) return [unknown('claude', { line: obj }, ['line'])];
  const t = obj.type;
  const sub = typeof obj.subtype === 'string' ? `${t}/${obj.subtype}` : t;
  if (sub === 'system/init') {
    return [{ kind: 'system', text: 'The agent started.', session: sessionIdOf('claude', obj) }, ...extras(sub, obj, K.init)];
  }
  if (t === 'assistant' || t === 'user') {
    const m = obj.message;
    const env = extras(t, obj, t === 'assistant' ? K.assistant : K.user);
    if (!isObj(m)) return [unknown(t, obj)];
    return [...claudeContent(t, m.content), ...extras(`${t}.message`, m, t === 'assistant' ? K.assistantMessage : K.userMessage), ...env];
  }
  if (t === 'result') {
    const how = safeName(obj.subtype);
    return [{ kind: 'system', text: `The agent finished (${how}${obj.is_error === true ? ', with an error' : ''}).` }, ...extras('result', obj, K.result)];
  }
  // Recorded types that carry nothing for the viewer.
  if (t === 'rate_limit_event') return extras(t, obj, K.rateLimit);
  if (sub === 'system/task_summary') return extras(sub, obj, K.taskSummary);
  if (sub === 'system/post_turn_summary') return extras(sub, obj, K.postTurn);
  return [unknown(sub, obj)];
}

function codexItem(item) {
  if (!isObj(item)) return [unknown('item', { item }, ['item'])];
  const type = `item.${item.type}`;
  if (item.type === 'agent_message' && typeof item.text === 'string') {
    return [{ kind: 'say', text: item.text }, ...extras(type, item, K.agentMessage)];
  }
  if (item.type === 'command_execution') {
    const tool = toolEvent(null, 'shell', { command: item.command }, item.id);
    const error = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0);
    const text = typeof item.aggregated_output === 'string' ? item.aggregated_output : '';
    return [tool, { kind: 'result', id: tool.id, text, error }, ...extras(type, item, K.commandExecution)];
  }
  if (item.type === 'mcp_tool_call') {
    const tool = toolEvent(item.server, item.tool, item.arguments, item.id);
    const r = isObj(item.result) ? item.result : {};
    const { text, more } = contentText(`${type}.result`, r.content);
    const err = item.error ? (typeof item.error?.message === 'string' ? item.error.message : 'error') : '';
    const out = [tool, { kind: 'result', id: tool.id, text: err || text, error: Boolean(item.error) || item.status === 'failed' }, ...more];
    if (isObj(item.result)) out.push(...extras(`${type}.result`, r, K.mcpResult));
    return [...out, ...extras(type, item, K.mcpToolCall)];
  }
  return [unknown(type, item)];
}

export function mapCodex(obj) {
  if (!isObj(obj)) return [unknown('codex', { line: obj }, ['line'])];
  const t = obj.type;
  if (t === 'thread.started') return [{ kind: 'system', text: 'The agent started.', session: sessionIdOf('codex', obj) }, ...extras(t, obj, K.threadStarted)];
  if (t === 'turn.started') return extras(t, obj, K.typeOnly);
  // The started form of an item is repeated whole when it completes.
  if (t === 'item.started') return extras(t, obj, K.itemEnvelope);
  if (t === 'item.completed') return [...codexItem(obj.item), ...extras(t, obj, K.itemEnvelope)];
  if (t === 'turn.completed') return [{ kind: 'system', text: 'The turn finished.' }, ...extras(t, obj, K.turnCompleted)];
  return [unknown(t, obj)];
}

const unreadable = (size, why) => ({ kind: 'system', text: `A stream line of ${size} bytes ${why}.` });

// One line of an agent's stdout. A line over 1 MB is not parsed.
export function mapLine(agent, line) {
  const s = String(line);
  if (s.trim() === '') return [];
  const size = Buffer.byteLength(s);
  if (size > MAX_LINE) return [unreadable(size, 'was too long to read')];
  let obj;
  try { obj = JSON.parse(s); } catch { return [unreadable(size, 'was not JSON')]; }
  if (!isObj(obj)) return [unreadable(size, 'was not a JSON object')];
  try {
    return agent === 'claude' ? mapClaude(obj) : mapCodex(obj);
  } catch {
    return [unreadable(size, 'could not be mapped')];
  }
}

// cleanText on every line, and any line the kit's secret check flags becomes "[hidden]".
function cleanBlock(text) {
  const s = String(text ?? '');
  const flagged = new Set(secretLines(s));
  return s.split('\n').map((l, i) => (flagged.has(i + 1) ? '[hidden]' : cleanText(l))).join('\n');
}

// The argument fields shown for each known tool. Any other field, and any value that is not a plain
// string, number or boolean, keeps only its name, size and kind. Text typed or filled into the browser,
// file contents and edits are never shown.
const BASE_ARGS = {
  Bash: ['command', 'description', 'timeout', 'run_in_background'],
  shell: ['command'],
  Read: ['file_path', 'offset', 'limit', 'pages'],
  Write: ['file_path'],
  Edit: ['file_path'],
  Glob: ['pattern', 'path'],
  Grep: ['pattern', 'path', 'glob', 'type', 'output_mode', '-i', '-n', '-A', '-B', '-C', 'head_limit', 'multiline'],
};
const OPENLDR_ARGS = { run_command: ['command'] };
const BROWSER_ARGS = {
  browser_navigate: ['url'],
  browser_navigate_back: [],
  browser_click: ['element', 'ref', 'button', 'doubleClick'],
  browser_type: ['element', 'ref', 'submit', 'slowly'],
  browser_hover: ['element', 'ref'],
  browser_select_option: ['element', 'ref'],
  browser_press_key: ['key'],
  browser_snapshot: [],
  browser_take_screenshot: ['filename', 'element', 'ref', 'raw', 'type', 'fullPage'],
  browser_wait_for: ['time'],
  browser_tabs: ['action', 'index'],
  browser_resize: ['width', 'height'],
  browser_handle_dialog: ['accept'],
  browser_close: [],
  browser_console_messages: [],
  browser_network_requests: [],
};
// Fields a call must carry, as strings, to count as a valid call of that tool.
const REQUIRED = {
  Bash: ['command'], shell: ['command'], Read: ['file_path'], Write: ['file_path'], Edit: ['file_path'],
  Glob: ['pattern'], Grep: ['pattern'], run_command: ['command'], browser_navigate: ['url'],
};
// Tools whose output can be any file text, log or header: their results stay hidden.
const OPAQUE_OUTPUT = new Set(['Read', 'Grep', 'browser_network_requests', 'browser_console_messages']);

function allowedArgs(server, tool) {
  const table = !server ? BASE_ARGS : /^openldr-/.test(server) ? OPENLDR_ARGS : BROWSER.test(server) ? BROWSER_ARGS : {};
  return Object.hasOwn(table, tool) ? table[tool] : null;
}

const SECRET_KEY = /pass(word)?|secret|token|key|auth|credential/i;
// Quotes, backslashes and runs of white space do not split a secret command.
const flat = (s) => s.replace(/["'\\]/g, ' ').replace(/\s+/g, ' ').trim();
const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : isObj(v) ? Object.values(v).flatMap(strings) : []);
const scalar = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
const field = (name, v) => ({ name: safeName(name), size: sizeOf(v), kind: kindOf(v) });

const SESSION_OK = (v) => typeof v === 'string' && SESSION.test(v);
const ROW = /^[A-Z][0-9]+$/;
const SCORE = /^[A-Za-z/ ]{1,12}$/;
const SAY_MAX = 20000;
const NOTE_MAX = 2000;
const VIA_MAX = 200;

// Builds the safe form of one event from its kind's own fields only.
// shown: the call IDs whose results may be shown, kept by the event log across events. A result is
// hidden unless its call was seen, recognised, and shown whole.
export function cleanEvent(ev, { secretCommands = [], shown = new Set() } = {}) {
  const kind = ev?.kind;
  if (kind === 'tool') {
    const id = safeId(ev.id);
    const server = ev.server ? safeName(ev.server) : null;
    const tool = safeName(ev.tool);
    const out = { kind, server, tool, label: cleanBlock(ev.label), id };
    shown.delete(id);
    // A malformed shape keeps its own metadata only, and its result stays hidden.
    if (!isObj(ev.args)) return { ...out, args: {}, more: ev.args === undefined ? [] : [field('args', ev.args)] };
    const raw = ev.args;
    const hay = flat(strings(raw).join(' '));
    if (secretCommands.some((c) => hay.includes(flat(c)))) return { ...out, args: '[hidden]', more: [] };
    const allowed = allowedArgs(server, tool);
    const args = {};
    const more = [];
    const valid = (REQUIRED[tool] ?? []).every((k) => typeof raw[k] === 'string' && raw[k] !== '');
    let whole = allowed !== null && valid && id !== '[odd]' && !OPAQUE_OUTPUT.has(tool);
    for (const [k, v] of Object.entries(raw)) {
      if (allowed && allowed.includes(k) && !SECRET_KEY.test(k) && scalar(v)) {
        const c = typeof v === 'string' ? cleanBlock(v) : v;
        if (c !== v) whole = false;
        args[k] = c;
      } else {
        more.push(field(k, v));
        whole = false;
      }
    }
    if (whole) shown.add(id);
    return { ...out, args, more };
  }
  if (kind === 'result') {
    const id = safeId(ev.id);
    const text = shown.has(id) ? cleanBlock(ev.text).slice(0, RESULT_MAX) : '[hidden]';
    return { kind, id, text, error: ev.error === true };
  }
  if (kind === 'say') return { kind, text: cleanBlock(ev.text).slice(0, SAY_MAX) };
  if (kind === 'system') {
    const out = { kind, text: cleanBlock(ev.text).slice(0, NOTE_MAX) };
    if (SESSION_OK(ev.session)) out.session = ev.session;
    return out;
  }
  if (kind === 'log') return { kind, line: cleanBlock(ev.line).slice(0, NOTE_MAX) };
  if (kind === 'verdict') {
    const score = cleanBlock(ev.score);
    return {
      kind,
      row: typeof ev.row === 'string' && ROW.test(ev.row) ? ev.row : null,
      score: SCORE.test(score) ? score : '[odd]',
      via: cleanBlock(ev.via).slice(0, VIA_MAX),
      note: cleanBlock(ev.note).slice(0, NOTE_MAX),
    };
  }
  if (kind === 'unknown') {
    const fields = Array.isArray(ev.fields) ? ev.fields.map((f) => ({
      name: safeName(f?.name), size: Number.isFinite(f?.size) ? f.size : 0, kind: safeName(f?.kind),
    })) : [];
    return { kind, type: safeName(ev.type), fields };
  }
  return { kind: 'system', text: `An event of kind ${safeName(kind)} was dropped.` };
}

const STDERR_LINE_MAX = 64 * 1024;

// The run's events.jsonl. Every event is rebuilt from its allowed fields and cleaned before it is
// written; the stamps are the log's own and cannot be overridden.
export function createEventLog(file, { section, rowOf = () => null, attemptOf = () => null, now = () => new Date(), secretCommands = [] } = {}) {
  const shown = new Set();
  // The agent's own call IDs are long random strings that look like a secret to the kit's check, so the
  // log keeps a short number per call instead. A result gets its call's number; an unseen ID gets a new one.
  const calls = new Map();
  const callNumber = (id) => {
    if (!calls.has(id)) calls.set(id, `call-${calls.size + 1}`);
    return calls.get(id);
  };
  const write = (safe) => {
    const { row: verdictRow, ...rest } = safe;
    const row = safe.kind === 'verdict' ? verdictRow : (rowOf() ?? null);
    const rec = { ...rest, t: now().toISOString(), section, row, attempt: attemptOf() ?? null };
    appendFileSync(file, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
    return rec;
  };
  return {
    add: (ev) => {
      let safe;
      try {
        safe = cleanEvent(ev, { secretCommands, shown });
        JSON.stringify(safe);
      } catch {
        // Too deep to clean: its result stays hidden.
        if (ev?.kind === 'tool') shown.delete(safeId(ev.id));
        safe = { kind: 'system', text: `A ${safeName(ev?.kind)} event could not be cleaned.` };
      }
      if ((safe.kind === 'tool' || safe.kind === 'result') && typeof safe.id === 'string') safe = { ...safe, id: callNumber(safe.id) };
      return write(safe);
    },
    unreadable: (size) => write(unreadable(size, 'could not be read')),
    // The whole line is cleaned before the safe text is cut, so a value across the cut is still found.
    // size: the line's byte size; startAgent passes a line over its own cap as (null, size).
    stderr: (line, size = line === null ? 0 : Buffer.byteLength(String(line))) => {
      if (line === null) return write({ kind: 'system', text: `A stderr line of ${Number(size) || 0} bytes was too long to show.` });
      const s = String(line);
      if (size > STDERR_LINE_MAX) return write({ kind: 'system', text: `A stderr line of ${size} bytes was too long to show.` });
      return write({ kind: 'system', text: cleanBlock(s).slice(0, STDERR_MAX) });
    },
  };
}
