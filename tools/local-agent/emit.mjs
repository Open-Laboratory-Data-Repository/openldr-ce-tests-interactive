// Prints the tester's steps as JSON lines in the shape of Codex's stream, which the run page already
// reads (src/events.mjs, mapCodex). Only the fields that reader knows are written.
const MAX = 4000;
const cut = (text) => (text.length > MAX ? `${text.slice(0, MAX)}\n[${text.length - MAX} more characters]` : text);

export function emitter(write = (s) => process.stdout.write(s)) {
  let n = 0;
  const id = () => { n += 1; return `s${n}`; };
  const line = (obj) => write(`${JSON.stringify(obj)}\n`);
  const item = (it) => line({ type: 'item.completed', item: it });
  return {
    started(sessionId) { line({ type: 'thread.started', thread_id: sessionId }); },
    said(text) { if (text && text.trim()) item({ id: id(), type: 'agent_message', text }); },
    // One tool call with its result, as runTool returned it.
    tool(r) {
      const status = r.error ? 'failed' : 'completed';
      if (r.tool === 'shell') {
        item({ id: id(), type: 'command_execution', command: String(r.toolArgs?.command ?? ''), aggregated_output: cut(r.text ?? ''), exit_code: r.exitCode ?? (r.error ? 1 : 0), status });
        return;
      }
      item({ id: id(), type: 'mcp_tool_call', server: r.server ?? 'local', tool: r.tool || 'tool', arguments: r.toolArgs ?? {}, result: { content: [{ type: 'text', text: cut(r.text ?? '') }] }, error: null, status });
    },
    turn() { line({ type: 'turn.completed', usage: {} }); },
  };
}
