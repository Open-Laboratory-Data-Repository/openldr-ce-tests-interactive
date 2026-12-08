// Who owns a run or a lock: a process named by its PID, this machine's boot ID and the process's start
// time, so a reused PID or a reboot never passes for the same owner.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function bootId(procRoot = '/proc') {
  return readFileSync(join(procRoot, 'sys/kernel/random/boot_id'), 'utf8').trim();
}

// Field 22 of /proc/<pid>/stat, the start time in clock ticks since boot, or null when the PID is gone.
// The command name in field 2 may hold spaces and brackets, so fields are counted after the last ")".
export function startTime(pid, procRoot = '/proc') {
  let stat;
  try { stat = readFileSync(join(procRoot, String(pid), 'stat'), 'utf8'); } catch { return null; }
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const start = Number(fields[22 - 3]);
  return Number.isInteger(start) ? start : null;
}

export function ownerNow({ procRoot = '/proc', pid = process.pid } = {}) {
  return { pid, bootId: bootId(procRoot), start: startTime(pid, procRoot) };
}

export function ownerAlive(owner, { procRoot = '/proc', boot } = {}) {
  if (!owner || !Number.isInteger(owner.pid)) return false;
  let now;
  try { now = boot ?? bootId(procRoot); } catch { return false; }
  return owner.bootId === now && owner.start !== null && startTime(owner.pid, procRoot) === owner.start;
}
