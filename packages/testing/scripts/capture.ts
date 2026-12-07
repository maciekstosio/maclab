// Records real command output into fixtures/, redacted. Read-only: runs a fixed
// list of query commands and public HTTP GETs, nothing else.
//
//   bun packages/testing/scripts/capture.ts            # write fixtures (review the diff before committing!)
//   bun packages/testing/scripts/capture.ts --label vm-fresh   # name suffix, e.g. from a fresh VM
//   … --out <dir>                                             # write elsewhere (the VM run does)
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { AGENT_ACCOUNT, PATHS, claudePath } from '@maclab/core';
import { NodeSystem } from '@maclab/system-node';
import { FIXTURE_DIR, redact, type Fixture } from '../src/fixtures';

const labelArg = process.argv.indexOf('--label');
const label = labelArg > 0 ? `.${process.argv[labelArg + 1]}` : '';
const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? process.argv[outArg + 1]! : FIXTURE_DIR;
const home = homedir();
const sys = new NodeSystem({ admin: 'sudo' });
const macos = execFileSync('/usr/bin/sw_vers', ['-productVersion']).toString().trim();
const hostnames = [hostname(), hostname().replace(/\.local$/, ''), safe(() => execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName']).toString().trim())];
const ctx = { user: userInfo().username, home, hostnames: hostnames.filter(Boolean) as string[] };

function safe<T>(f: () => T): T | null {
  try {
    return f();
  } catch {
    return null;
  }
}

/** name → [cmd, args]. Only queries. */
const COMMANDS: Record<string, [string, string[]]> = {
  'pmset-g': [PATHS.pmset, ['-g']],
  'firewall-global': [PATHS.socketfilterfw, ['--getglobalstate']],
  'firewall-stealth': [PATHS.socketfilterfw, ['--getstealthmode']],
  'screensaver-idletime': [PATHS.defaults, ['-currentHost', 'read', 'com.apple.screensaver', 'idleTime']],
  'autologin-user': [PATHS.defaults, ['read', '/Library/Preferences/com.apple.loginwindow', 'autoLoginUser']],
  'fdesetup-status': [PATHS.fdesetup, ['status']],
  'xcode-select-p': [PATHS.xcodeSelect, ['-p']],
  'brew-version': [PATHS.brew, ['--version']],
  'gh-version': [PATHS.gh, ['--version']],
  'mise-version': [PATHS.mise, ['--version']],
  'codex-version': [PATHS.codex, ['--version']],
  'codex-login-status': [PATHS.codex, ['login', 'status']],
  'claude-version': [claudePath(home), ['--version']],
  'claude-auth-status': [claudePath(home), ['auth', 'status']],
  'tailscale-version': [PATHS.tailscaleCli, ['version']],
  'tailscale-app-version': [PATHS.defaults, ['read', `${PATHS.tailscaleApp}/Contents/Info`, 'CFBundleShortVersionString']],
  'tailscale-status': [PATHS.tailscaleCli, ['status', '--json']],
  'nc-22': [PATHS.nc, ['-z', '-G', '1', '127.0.0.1', '22']],
  'nc-5900': [PATHS.nc, ['-z', '-G', '1', '127.0.0.1', '5900']],
  // Role and the agent account. Careful on a Mac whose own user is named "agent": redaction renames it.
  'id-Gn': [PATHS.id, ['-Gn']],
  'dscl-agent': [PATHS.dscl, ['.', '-read', `/Users/${AGENT_ACCOUNT}`, 'UniqueID']],
  'dseditgroup-agent-admin': [PATHS.dseditgroup, ['-o', 'checkmember', '-m', AGENT_ACCOUNT, 'admin']],
  'dseditgroup-agent-access_ssh': [PATHS.dseditgroup, ['-o', 'checkmember', '-m', AGENT_ACCOUNT, 'com.apple.access_ssh']],
  'dseditgroup-agent-access_screensharing': [PATHS.dseditgroup, ['-o', 'checkmember', '-m', AGENT_ACCOUNT, 'com.apple.access_screensharing']],
  // Doctor. Session lists name people: redactSessions() renames everyone but admin/agent.
  'stat-console': [PATHS.stat, ['-f', '%Su', '/dev/console']],
  who: [PATHS.who, []],
  'df-k': [PATHS.df, ['-k', '/']],
  'softwareupdate-autoinstall': [PATHS.defaults, ['read', PATHS.softwareUpdatePrefs, 'AutomaticallyInstallMacOSUpdates']],
  'runner-executable-orca': [PATHS.defaults, ['read', '/Applications/Orca.app/Contents/Info', 'CFBundleExecutable']],
  'runner-executable-t3code': [PATHS.defaults, ['read', '/Applications/T3 Code.app/Contents/Info', 'CFBundleExecutable']],
  'pgrep-orca': [PATHS.pgrep, ['-x', 'Orca']],
  'pgrep-t3code': [PATHS.pgrep, ['-x', 'T3 Code']],
  // Updates: cached / local queries.
  'softwareupdate-recommended': [PATHS.defaults, ['read', PATHS.softwareUpdatePrefs, 'RecommendedUpdates']],
  'softwareupdate-lastsuccessful': [PATHS.defaults, ['read', PATHS.softwareUpdatePrefs, 'LastSuccessfulDate']],
  'brew-outdated': [PATHS.brew, ['outdated', '--json=v2']],
  'mise-outdated': [PATHS.mise, ['outdated', '--json']],
  // Read-only, but slow and asks Apple's servers: lists available updates.
  'softwareupdate-list': [PATHS.softwareupdate, ['--list']],
};

/** Public pages the applies read. */
const PAGES: Record<string, string> = {
  'github-homebrew-latest': 'https://api.github.com/repos/Homebrew/brew/releases/latest',
  'orca-latest-mac': 'https://github.com/stablyai/orca/releases/latest/download/latest-mac.yml',
  't3code-latest-mac': 'https://github.com/pingdotgg/t3code/releases/latest/download/latest-mac.yml',
};

/** Keep only what the checks read from Tailscale's large status JSON. */
function trimTailscale(stdout: string): string {
  try {
    const j = JSON.parse(stdout) as { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[] } };
    return JSON.stringify({ BackendState: j.BackendState, Self: { DNSName: j.Self?.DNSName, TailscaleIPs: j.Self?.TailscaleIPs } });
  } catch {
    return stdout;
  }
}

/**
 * `who` and the console user name people beyond this account (other logins, SSH clients):
 * keep admin/agent, call anyone else user2, user3…, and hide where SSH sessions come from.
 */
const others = new Map<string, string>();
function redactSessions(text: string): string {
  return text
    .split('\n')
    .map((l) => {
      const m = /^(\S+)(.*)$/.exec(l);
      if (!m) return l;
      let [, user, rest] = m;
      if (!['admin', 'agent', 'root', 'loginwindow', '_mbsetupuser'].includes(user!)) {
        if (!others.has(user!)) others.set(user!, `user${others.size + 2}`);
        user = others.get(user!)!.padEnd(user!.length);
      }
      return `${user}${rest!.replace(/\(([^)]*)\)/, (_x, h: string) => (/^(tmux|:\d)/.test(h) ? `(${h})` : '(100.64.0.2)'))}`;
    })
    .join('\n');
}

function trimRelease(text: string): string {
  const j = JSON.parse(text) as { tag_name: string; assets: { name: string; browser_download_url: string }[] };
  return JSON.stringify({ tag_name: j.tag_name, assets: j.assets.map((a) => ({ name: a.name, browser_download_url: a.browser_download_url })) }, null, 2);
}

mkdirSync(OUT, { recursive: true });
for (const [name, [cmd, args]] of Object.entries(COMMANDS)) {
  const r = await sys.exec(cmd, args, { timeoutMs: 120_000, env: cmd === PATHS.brew ? { HOMEBREW_NO_AUTO_UPDATE: '1' } : {} });
  const stdout = name === 'tailscale-status' ? trimTailscale(r.stdout) : r.stdout;
  const sessions = name === 'who' || name === 'stat-console' ? redactSessions : (t: string) => t;
  const f: Fixture = {
    cmd: redact([cmd, ...args].join(' '), ctx),
    code: r.code,
    stdout: sessions(redact(stdout, ctx)),
    stderr: redact(r.stderr, ctx),
    source: 'real',
    macos,
  };
  writeFileSync(join(OUT, `${name}${label}.json`), JSON.stringify(f, null, 2) + '\n');
  console.log(`${name}${label}: exit ${r.code}`);
}
for (const [name, url] of Object.entries(PAGES)) {
  const text = await sys.fetchText(url);
  const body = name.startsWith('github-') ? trimRelease(text) : text;
  const f: Fixture = { cmd: `GET ${url}`, code: 0, stdout: body, stderr: '', source: 'real', macos };
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(f, null, 2) + '\n');
  console.log(`${name}: ${body.length} bytes`);
}
console.log(`\nWrote ${OUT}. Review the diff for anything personal before committing.`);
