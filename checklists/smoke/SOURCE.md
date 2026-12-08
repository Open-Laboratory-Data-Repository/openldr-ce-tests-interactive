# Where this checklist comes from

This repo's own checklist, written on 2026-12-08 to check the runner during its build and after
changes to it. Its three rows touch only the run folder, so it may run while another checklist run
holds the shared environment. It has no environment, no checkout and no MCP servers.

The `Example` column is a stand-in baseline, so the page's baseline line has something to show.

Codex runs with the ChatGPT app's bundled CLI, `/usr/lib/chatgpt/resources/codex` (0.174.0-alpha.17 on
2026-12-08): the `codex` on PATH (0.159.2) is refused `gpt-6.2-sol` for this ChatGPT sign-in. The
operator chose this on 2026-12-08. The configuration check's fingerprint covers the CLI's real path and
version, so an app update makes the check run again.
