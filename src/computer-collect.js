import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

function percent(used, total) {
  if (!(total > 0 && used >= 0 && used <= total)) throw new Error('No reliable reading');
  return Math.round(1000 * used / total) / 10;
}

export function linuxMemory(info) {
  const total = Number(/^MemTotal:\s+(\d+)/m.exec(info)?.[1]);
  const available = Number(/^MemAvailable:\s+(\d+)/m.exec(info)?.[1]);
  return percent(total - available, total);
}

// Activity Monitor counts app memory, wired pages and the physical size of the compressor.
export function macosMemory(info, total) {
  const pageSize = Number(/page size of (\d+) bytes/.exec(info)?.[1]);
  const pages = (label) => Number(new RegExp('^' + label + ':\\s*(\\d+)\\.\\s*$', 'm').exec(info)?.[1]);
  const apps = pages('Anonymous pages') - pages('Pages purgeable');
  const used = apps + pages('Pages wired down') + pages('Pages occupied by compressor');
  if (!(apps >= 0 && used > 0 && pageSize > 0)) throw new Error('No reliable memory reading');
  return percent(used * pageSize, total);
}

export function diskUse({ blocks, bfree, bavail }) {
  const used = blocks - bfree;
  return percent(used, used + bavail);
}

function ticks() {
  let total = 0, idle = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { total, idle };
}

// A one-shot command: take two readings without keeping local state between runs.
export async function collectComputer(name) {
  const start = ticks();
  await sleep(1000);
  const end = ticks();
  const elapsed = end.total - start.total;
  const cpu = percent(elapsed - (end.idle - start.idle), elapsed);
  const memory = process.platform === 'linux' ? linuxMemory(fs.readFileSync('/proc/meminfo', 'utf8'))
    : macosMemory(execFileSync('/usr/bin/vm_stat', { encoding: 'utf8', timeout: 2000 }), os.totalmem());
  const disk = diskUse(fs.statfsSync('/'));
  return { name, at: Math.floor(Date.now() / 1000), cpu, memory, disk };
}
