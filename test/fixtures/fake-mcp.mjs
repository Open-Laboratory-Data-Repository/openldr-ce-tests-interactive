#!/usr/bin/env node
// A stand-in MCP server over stdio, for tests. One JSON-RPC object per line.
// Tools: echo, die, slow, the three OpenLDR tools, and the test browser's tools.
// Set FAKE_MCP_FLAG to a file path: "die" with { forever: true } makes that file, and a start that
// finds it exits at once. That is how a test makes a server that cannot come back.
import { createInterface } from 'node:readline';
import { existsSync, writeFileSync, appendFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

const flag = process.env.FAKE_MCP_FLAG;
if (flag && existsSync(flag)) process.exit(1);
// FAKE_MCP_STALE_FILE: a file that stands for an ended sign-in. A server that finds it when it starts
// keeps refusing, as openldr mcp keeps the sign-in it started with.
const staleAtStart = Boolean(process.env.FAKE_MCP_STALE_FILE && existsSync(process.env.FAKE_MCP_STALE_FILE));

const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });

const names = ['echo', 'die', 'mark_die', 'slow', 'big', 'search_commands', 'describe_command', 'run_command',
  'browser_navigate', 'browser_click', 'browser_type', 'browser_press_key', 'browser_select_option', 'browser_snapshot', 'browser_take_screenshot', 'browser_file_upload', 'browser_resize'];

// A 2 x 2 PNG of one colour, as the test browser's screenshot.
function tinyPng([r, g, b]) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.from([0, r, g, b, r, g, b]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat([row, row]))), chunk('IEND', Buffer.alloc(0))]);
}

const page = { url: 'about:blank', log: [], chooser: false, values: {} };
// FAKE_MCP_CHOOSER: a click on e5 opens a file chooser, as the real browser does. While it is open,
// every tool but browser_file_upload fails, and an upload with none open fails too.
const chooserMode = Boolean(process.env.FAKE_MCP_CHOOSER);
const MODAL = '\n### Modal state\n- [File chooser]: can be handled by browser_file_upload';
const snapshot = () => [
  `- Page URL: ${page.url}`,
  '- Page Title: Fake page',
  '- Page Snapshot:',
  '```yaml',
  // FAKE_MCP_LOGIN_PAGE: the heading Studio's own sign-in page has.
  `- heading "${process.env.FAKE_MCP_LOGIN_PAGE ? 'Sign in to OpenLDR' : 'Sign in'}" [level=1] [ref=e1]`,
  // FAKE_MCP_FILLS: a box shows what was typed into it, as the real snapshot does.
  `- textbox "Username" [ref=e2]${page.values.e2 ? `: ${page.values.e2}` : ''}`,
  `- textbox "Password" [ref=e3]${page.values.e3 ? `: ${page.values.e3}` : ''}`,
  '- button "Sign in" [ref=e4]',
  ...(process.env.FAKE_MCP_GROUP ? ['- generic [ref=g1]:', '  - button "dhis2-sink plugin" [ref=g2] [cursor=pointer]:', '    - generic [ref=g3]: dhis2-sink', '  - button "hl7v2 plugin" [ref=g4] [cursor=pointer]'] : []),
  // FAKE_MCP_REFS_CHANGE: the theme button is drawn again after a click, under a new ref, as Studio's is.
  ...(process.env.FAKE_MCP_REFS_CHANGE ? [page.toggled ? '- button "Switch to light mode" [ref=e8] [cursor=pointer]' : '- button "Switch to dark mode" [ref=e7] [cursor=pointer]'] : []),
  ...(process.env.FAKE_MCP_NEWPW ? ['- textbox "Current password" [ref=p0]', '- textbox "New password" [ref=p1]'] : []),
  ...(process.env.FAKE_MCP_DISABLED ? ['- button "Show data" [disabled] [ref=e9] [cursor=pointer]'] : []),
  ...page.log.map((l) => `- text: ${l}`),
  // FAKE_MCP_LISTBOX: a styled list that is open, as Studio's is after a click on it (row D6).
  ...(process.env.FAKE_MCP_LISTBOX ? ['- combobox "Level" [ref=c1] [cursor=pointer]', '- listbox [ref=l1]:', '  - option "Low" [ref=o1] [cursor=pointer]', '  - option "High" [selected] [ref=o2] [cursor=pointer]'] : []),
  // FAKE_MCP_LISTBOX_CLOSED: a styled list that shows its options only after a click on it (rows F1, I1).
  ...(process.env.FAKE_MCP_LISTBOX_CLOSED ? ['- combobox "Category" [ref=k1] [cursor=pointer]', ...(page.listOpen ? ['- listbox [ref=k2]:', '  - option "Blood" [ref=k3] [cursor=pointer]', '  - option "Urine" [ref=k4] [cursor=pointer]'] : [])] : []),
  ...(process.env.FAKE_MCP_DIALOG ? ['- dialog "Confirm" [ref=d1]:', '  - button "Yes" [ref=d2]'] : []),
  '```',
].join('\n');

function call(name, args) {
  if (name === 'echo') return text(String(args.text ?? ''));
  if (name === 'big') return text('x'.repeat(args.size ?? 100000));
  if (name === 'die') {
    if (args.forever && flag) writeFileSync(flag, 'dead');
    process.exit(1);
  }
  if (name === 'mark_die') { appendFileSync(args.file, 'called\n'); process.exit(1); }
  if (name === 'slow') return null;
  if (name === 'search_commands') return text(`found: users list (query ${args.query})`);
  if (name === 'describe_command') return text(`usage of ${args.path}`);
  // As openldr mcp sends it (row D10): an ordinary result, not an error, with exit code 1 inside.
  if (staleAtStart && name === 'run_command') return text(JSON.stringify({ exitCode: 1, stdout: '', stderr: 'This AI connection still holds the sign-in from when it started, and OpenLDR no longer takes it. Restart your AI app to use your new sign-in.\n', truncated: false }));
  // FAKE_MCP_TEMP_PW: user create prints the temporary password, as openldr does (row C1).
  if (process.env.FAKE_MCP_TEMP_PW && name === 'run_command' && args.path === 'user create') return text(JSON.stringify({ exitCode: 0, stdout: 'created tech1 (57f6)\ntemporary password: tmp-pass-1\ntech1 must change it at first sign-in.\n', stderr: '', truncated: false }));
  if (name === 'run_command') return args.path === 'boom' ? text('exit 1: no such command', true) : text(`ran ${args.path} ${JSON.stringify(args.args ?? [])}`);
  if (chooserMode) {
    if (name === 'browser_file_upload') {
      if (!page.chooser) return text('### Error\nError: The tool "browser_file_upload" can only be used when there is related modal state present.', true);
      page.chooser = false;
    } else if (page.chooser && name.startsWith('browser_')) {
      return text(`### Error\nError: Tool "${name}" does not handle the modal state.${MODAL}`, true);
    } else if (name === 'browser_click' && args.target === 'e5') {
      page.chooser = true;
      return text(`### Result\nClicked.${MODAL}`);
    }
  }
  // FAKE_MCP_BUSY: the first n page reads show only "Signing in…" (or FAKE_MCP_BUSY_TEXT), as Studio does while it loads.
  if (name === 'browser_snapshot' && Number(process.env.FAKE_MCP_BUSY) > (page.busyReads ?? 0)) {
    page.busyReads = (page.busyReads ?? 0) + 1;
    return text(`- Page URL: ${page.url}\n- Page Title: Fake page\n- Page Snapshot:\n\`\`\`yaml\n- paragraph [ref=b1]: ${process.env.FAKE_MCP_BUSY_TEXT ?? 'Signing in…'}\n- region "Notifications alt+T"\n\`\`\``);
  }
  if (name === 'browser_snapshot') {
    if (args.filename) page.log.push(`${name} ${JSON.stringify(args)}`);
    return text(snapshot());
  }
  if (name === 'browser_take_screenshot') {
    page.log.push(`${name} ${JSON.stringify(args)}`);
    return { content: [{ type: 'text', text: '### Result\nTook the screenshot of the page.' }, { type: 'image', mimeType: 'image/png', data: process.env.FAKE_MCP_BAD_PICTURE ? Buffer.from('not a picture').toString('base64') : tinyPng([200, 30, 30]).toString('base64') }], isError: false };
  }
  if (process.env.FAKE_MCP_REFS_CHANGE && name === 'browser_click' && args.target === 'e7') {
    if (page.toggled) return text('### Error\nError: Ref e7 not found in the current page snapshot. Try capturing new snapshot.', true);
    page.toggled = true;
  }
  if (process.env.FAKE_MCP_LISTBOX_CLOSED && name === 'browser_select_option') {
    return text('### Error\nError: browserBackend.callTool: Error: Element is not a <select> element', true);
  }
  if (process.env.FAKE_MCP_LISTBOX_CLOSED && name === 'browser_click' && args.target === 'k1') page.listOpen = true;
  if (process.env.FAKE_MCP_LISTBOX && name === 'browser_select_option') {
    return text(`### Error\nError: Ref ${args.target} not found in the current page snapshot. Try capturing new snapshot.`, true);
  }
  if (name.startsWith('browser_')) {
    // FAKE_MCP_REDIRECT: every address is sent to this one, as a gateway that drops the port does.
    if (name === 'browser_navigate') page.url = process.env.FAKE_MCP_REDIRECT || args.url;
    if (process.env.FAKE_MCP_FILLS && name === 'browser_type') page.values[args.target] = args.text;
    // F13 stands for a key the page does not react to.
    if (args.key !== 'F13') page.log.push(`${name} ${JSON.stringify(args)}`);
    return text('### Result\nDone. See the snapshot file.');
  }
  return text(`no tool named ${name}`, true);
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: names.map((name) => ({ name, description: `fake ${name}`, inputSchema: { type: 'object', properties: {} } })) } });
  } else if (msg.method === 'tools/call') {
    const result = call(msg.params.name, msg.params.arguments ?? {});
    if (result) send({ jsonrpc: '2.0', id: msg.id, result });
  } else {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } });
  }
}).on('close', () => process.exit(0));
