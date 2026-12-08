// The Codex command line for a section run. The prompt goes on stdin ("-").
// ISOLATION keeps the operator's apps, plugins, hooks, browser and skills out of a run; it was found
// by rendering the model prompt with `codex debug prompt-input` (Task 6).
export const ISOLATION = [
  '--disable', 'apps', '--disable', 'plugins', '--disable', 'remote_plugin', '--disable', 'plugin_sharing',
  '--disable', 'hooks', '--disable', 'browser_use', '--disable', 'browser_use_external',
  '--disable', 'computer_use', '--disable', 'in_app_browser', '--disable', 'skill_mcp_dependency_install',
  '--disable', 'image_generation', '-c', 'skills.include_instructions=false',
];

const BARE = /^[A-Za-z0-9_-]+$/;
const tomlKey = (k) => (BARE.test(k) ? k : JSON.stringify(k));
// A JSON string is a valid TOML basic string.
const tomlString = (v) => JSON.stringify(String(v));

function serverFlags(name, s) {
  if (!BARE.test(name)) throw new Error(`the MCP server name "${name}" may hold only letters, digits, - and _`);
  const p = `mcp_servers.${name}`;
  const out = ['-c', `${p}.command=${tomlString(s.command)}`];
  if (s.args?.length) out.push('-c', `${p}.args=[${s.args.map(tomlString).join(',')}]`);
  const env = Object.entries(s.env ?? {});
  if (env.length) out.push('-c', `${p}.env={${env.map(([k, v]) => `${tomlKey(k)}=${tomlString(v)}`).join(',')}}`);
  return out;
}

// resume: a session ID to continue. The run flags stay before `resume`; the parser rejects them after it.
export function command({ bin = 'codex', model, mcpServers = {}, cwd, resume }) {
  const args = [
    'exec', '--json', '-m', model, '-s', 'danger-full-access', '-c', 'approval_policy="never"',
    '-C', cwd, '--skip-git-repo-check',
    ...ISOLATION,
    ...Object.entries(mcpServers).flatMap(([name, s]) => serverFlags(name, s)),
    ...(resume ? ['resume', resume] : []),
    '-',
  ];
  return { bin, args, cwd };
}
