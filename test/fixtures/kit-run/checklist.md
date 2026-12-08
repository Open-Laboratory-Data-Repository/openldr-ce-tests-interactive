# Fixture checklist

## A. Install (root)

| ID | Step | Pass when | Needs |
|----|------|-----------|-------|
| A1 | Prepare the host. **root** | Docker runs. | |
| A2 | Install with a \| b. | The installer finishes. | A1 |

## B. Account

| ID | Step | Pass when | Needs |
|----|------|-----------|-------|
| B1 | Change your password. | The new one works. | A2, A1 |

## Y. Goals with no steps given

| ID | Goal | Pass when | Needs |
|----|------|-----------|-------|
| Y1 | "Make a dataset from my own query." | The dataset opens in Query. | A1 |
