# Smoke checklist

A tiny checklist for checking the runner itself. Every row stays inside the run folder: it starts
no service, opens no port and installs nothing.

## Scores

| Score | Means |
|-------|-------|
| `PASS` | The row did what "Pass when" says. |
| `FAIL: <why>` | It did not. |
| `BUG: <what>` | A tool misbehaved. |
| `BLOCKED by <id> (<cause>)` | A row it needs did not pass. |

## A. Smoke

| ID | Step | Pass when | Needs | Example |
|----|------|-----------|-------|---------|
| A1 | **root** Write today's date, from `date +%Y-%m-%d`, into `evidence/A1-date.txt` in your run folder. | The file holds one line with today's date. | | PASS |
| A2 | Run `node --version`. | The note names the version it printed. | | PASS |
| A3 | Check that `evidence/A1-date.txt` from A1 is there and holds a date. | The note says the file is there and names the date. | A1, A2 | PASS |
