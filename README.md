# openldr-ce-tests-interactive

A page that shows a checklist run live. Today it watches the OpenLDR CE computer-use run that the
openldr_ce kit writes into `~/cli-run`. You see the current row and its time limit, the scores, every
row by state, the latest verdicts, and the evidence for each row.

This is stage 1 of 7. The run itself is read only: the page has no buttons that start, stop or change
it. The one thing the tool writes is a record of each evidence release, in its own state folder.

## Needs

Node 24 or later. No packages to install.

## Test

```bash
npm test
```

## Run

```bash
node bin/ti.mjs serve
```

Then open http://127.0.0.1:7090/ on this computer.

Options, with their defaults:

| Option | Default | What it is |
|--------|---------|------------|
| `--port` | `7090` | The port for both addresses. |
| `--kit` | `~/cli-run` | The kit's run folder. Read only. |
| `--checklist` | `checklists/openldr-ce` | The checklist folder: `checklist.md` and `settings.json`. |
| `--state` | `~/tests-interactive/state` | Where this tool keeps its own records (evidence releases). Made at start, private to you. Must be outside `--kit`. |
| `--evidence` | from `settings.json` | `open`, `held` or `strict`. See below. |

## Who can open it

- On this computer: http://127.0.0.1:7090/ or http://localhost:7090/.
- From your phone: the computer's Tailscale address, `http://<tailscale ip -4>:7090/`. Only devices
  of the same Tailscale person get an answer. Everyone else gets 403.
- A request that names another host is refused, so another web site cannot reach the page.

## Evidence

The kit saves screenshots and text files for each row in `~/cli-run/evidence`. The page lists them as
"Screenshot 1", "Text evidence 1" and so on, never by file name. A file opens only when you tap it.

Text is cleaned before it is shown: passwords, tokens and keys it recognises are hidden. The cleaning
is a best guess, not a guarantee, so a secret in an unusual form can still show.

| Mode | What happens |
|------|--------------|
| `open` | Any file opens when you tap it. |
| `held` | Files of the rows named in `heldRows` are held. Each one needs a Release on the page first. |
| `strict` | Every file needs an Approve first. |

A release is for one file, at its exact version, in this run. If the file changes, or a new run
starts, it is held again. Each release is written to `releases.jsonl` in `--state`, with who released
it and when. It is never written to the kit folder.

The OpenLDR CE checklist sets `open`, because its run uses a throwaway test install. Use `held` or
`strict` when the screens may show real secrets.

## The kit folder is read only

The tool never writes to `--kit`. It refuses a `--state` folder that is `--kit` or inside it, by any
name or link, before making anything. It reads `results.md`, the progress log, the section output
files and `evidence/`. To tell whether the run is still going, it looks for the kit's runner process
working in that folder.

## Later stages

Stages 2 to 7 come later: a runner that starts Claude or Codex itself, operator verdicts and remarks,
partial runs, a quick single row, the same rows done two ways, and making checklists. See the design:
[docs/superpowers/specs/2026-12-08-tests-interactive-design.md](docs/superpowers/specs/2026-12-08-tests-interactive-design.md).
