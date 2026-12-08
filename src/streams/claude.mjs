// The Claude command line for a section run: the kit's flags (run-section.sh at cc5160760), with the
// stream-json input and output this runner reads and writes.
export function command({ bin = 'claude', model, mcpConfig, addDirs = [], allowedTools = [], cwd, resume }) {
  const args = [
    '-p', '--model', model, '--setting-sources', 'project',
    '--mcp-config', mcpConfig, '--strict-mcp-config',
    ...addDirs.flatMap((d) => ['--add-dir', d]),
    '--allowedTools', allowedTools.join(' '),
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    ...(resume ? ['--resume', resume] : []),
  ];
  return { bin, args, cwd };
}

// One stream-json user message, as a line for the agent's stdin.
export function input(prompt) {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } })}\n`;
}
