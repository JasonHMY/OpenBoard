// launchd and systemd definitions and manager calls, shared by the local server and the host relay.
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function xmlEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function systemdQuote(s) {
  const escaped = String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '');
  return `"${escaped}"`;
}

// `program` is the command line, `env` a list of [name, value] pairs.
export function serviceDefinition(type, { label, description, program, env, logFile }) {
  if (type === 'launchd') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xmlEsc(label)}</string>
  <key>ProgramArguments</key>
  <array>
${program.map((arg) => `    <string>${xmlEsc(arg)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env.map(([name, value]) => `    <key>${name}</key><string>${xmlEsc(value)}</string>`).join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xmlEsc(logFile)}</string>
  <key>StandardErrorPath</key><string>${xmlEsc(logFile)}</string>
</dict>
</plist>
`;
  }
  // Plain words (flags, numbers) stay bare; paths and addresses are quoted.
  const command = program.map((arg) => (/^[\w-]+$/.test(arg) ? arg : systemdQuote(arg))).join(' ');
  return `[Unit]
Description=${description}
After=network.target

[Service]
Type=simple
${env.map(([name, value]) => `Environment=${systemdQuote(`${name}=${value}`)}`).join('\n')}
ExecStart=${command}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
}

// Loads and starts a written definition. Throws at the first command that does not exit 0.
export function startService(type, servicePath, env) {
  function run(command, args, action) {
    const r = spawnSync(command, args, { encoding: 'utf8', env });
    if (r.status !== 0) throw new Error(`${command} ${action} failed: ${r.error?.message || (r.stderr || r.stdout || '').trim() || r.signal || r.status}`);
  }
  if (type === 'launchd') {
    run('launchctl', ['bootstrap', `gui/${process.getuid()}`, servicePath], 'bootstrap');
  } else {
    run('systemctl', ['--user', 'daemon-reload'], 'daemon-reload');
    run('systemctl', ['--user', 'enable', '--now', path.basename(servicePath)], 'enable');
  }
}

// Returns null once the service is stopped, otherwise why it could not be stopped.
export function stopService(type, servicePath, env) {
  const launchd = type === 'launchd';
  const r = launchd
    ? spawnSync('launchctl', ['bootout', `gui/${process.getuid()}`, servicePath], { encoding: 'utf8', env })
    : spawnSync('systemctl', ['--user', 'disable', '--now', path.basename(servicePath)], { encoding: 'utf8', env });
  if (r.error) return `${launchd ? 'launchctl bootout' : 'systemctl stop'} failed: ${r.error.message}`;
  // Besides success: launchctl exits 3 or 113, and systemctl 5, when the service was already unloaded.
  if ((launchd ? [0, 3, 113] : [0, 5]).includes(r.status)) return null;
  const how = r.signal ?? `exit ${r.status}`;
  return `${launchd ? 'launchctl bootout' : 'systemctl disable --now'} failed (${how}): ${(r.stderr || r.stdout || '').trim()}`;
}
