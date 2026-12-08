# Fixture checklist

## How a run works

Not a section.

## A. Install (root)

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| A1 | Prepare the host. **root** | Docker runs. | | PASS | PASS |
| A2 | Install with a \| b. | The installer finishes. | A1 | PASS | PASS |

## B. Account

| ID | Step | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| B1 | Change your password. | The new one works. | A2, A1 | FAIL: x \| y | PASS |

## Y. Goals with no steps given

| ID | Goal | Pass when | Needs | Claude | Codex |
|----|------|-----------|-------|--------|-------|
| Y1 | "Make a dataset from my own query." | The dataset opens in Query. | A1 | PASS | PASS |

## Not in this list

| ID | Step |
|----|------|
| Z9 | Not a row. |
