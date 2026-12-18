#!/usr/bin/env node
// A stand-in for the docker CLI so bin/board's Docker paths can run on a machine without Docker.
// It logs every call, runs `compose run ... cli` as a local Node process with the container's flags,
// and pretends no project containers, volumes or networks exist.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (process.env.FAKE_DOCKER_LOG) fs.appendFileSync(process.env.FAKE_DOCKER_LOG, `${JSON.stringify(args)}\n`);
const images = new Set((process.env.FAKE_DOCKER_IMAGES || '').split(' ').filter(Boolean));

function compose(rest) {
  let projectDir = null;
  while (rest[0]?.startsWith('-')) {
    const flag = rest.shift();
    const value = rest.shift();
    if (flag === '--project-directory') projectDir = value;
  }
  const [cmd, ...more] = rest;
  if (cmd === 'version') return out('2.99.0');
  if (cmd === 'ps') return out(process.env.FAKE_DOCKER_APP_URL ? 'fake-app-id' : '');
  if (cmd === 'down') return 0;
  if (cmd !== 'run') return fail(`fake docker: compose ${cmd} is not faked`);
  const env = { PATH: process.env.PATH };
  let cwd = process.cwd();
  let i = 0;
  for (; i < more.length; i += 1) {
    const a = more[i];
    if (a === '-e') {
      const [k, ...v] = more[++i].split('=');
      env[k] = v.join('=');
    } else if (a === '-w') {
      cwd = more[++i];
    } else if (a === '-v' || a === '--user') {
      i += 1;
    } else if (!a.startsWith('-')) {
      break;
    }
  }
  if (more[i] !== 'cli') return fail(`fake docker: unexpected service ${more[i]}`);
  if (env.BOARD_LOCAL_URL === 'http://app:8080' && process.env.FAKE_DOCKER_APP_URL) env.BOARD_LOCAL_URL = process.env.FAKE_DOCKER_APP_URL;
  const r = spawnSync(process.execPath, [path.join(projectDir, 'src', 'cli.js'), ...more.slice(i + 1)], { env, cwd, stdio: 'inherit' });
  return r.status ?? 1;
}

function out(text) {
  if (text) process.stdout.write(`${text}\n`);
  return 0;
}

function fail(text) {
  process.stderr.write(`${text}\n`);
  return 125;
}

function main() {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case 'compose':
      return compose(rest);
    case 'version':
      return out('29.0.0-fake');
    case 'info':
      return out(process.env.FAKE_DOCKER_ROOTLESS ? '[name=seccomp name=rootless]' : '[name=seccomp]');
    case 'inspect':
      return out('healthy');
    case 'image':
      if (rest[0] === 'inspect') return images.has(rest[1]) ? out('[]') : 1;
      if (rest[0] === 'rm') {
        images.delete(rest[1]);
        return 0;
      }
      return fail(`fake docker: image ${rest[0]} is not faked`);
    case 'ps': {
      if (process.env.FAKE_DOCKER_FAIL_QUERIES) return fail('Cannot connect to the Docker daemon');
      const f = rest.join(' ');
      if (process.env.FAKE_DOCKER_LEGACY_CONTAINERS && f.includes('project=workboard-core')) {
        return out(process.env.FAKE_DOCKER_LEGACY_CONTAINERS);
      }
      return 0;
    }
    case 'volume': {
      if (process.env.FAKE_DOCKER_FAIL_QUERIES) return fail('Cannot connect to the Docker daemon');
      const f = rest.join(' ');
      if (process.env.FAKE_DOCKER_LEGACY_VOLUMES && (f.includes('workboard-core_db-data') || f.includes('project=workboard-core'))) {
        return out(process.env.FAKE_DOCKER_LEGACY_VOLUMES);
      }
      return 0;
    }
    case 'network':
      return 0;
    default:
      return fail(`fake docker: ${cmd} is not faked`);
  }
}

process.exit(main());
