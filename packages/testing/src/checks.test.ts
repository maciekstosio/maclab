// Every check, run against recorded command output (fixtures/). "real" fixtures
// came from a real Mac; "synthetic" ones are hand-written until a VM capture replaces them.
import { describe, expect, test } from 'bun:test';
import { ALL_STEPS, PATHS, claudePath, detectRole, isReadOnlyCommand, type Choices, type Role, type StepContext } from '@maclab/core';
import { fixture } from './fixtures';
import { RecordingSystem } from './systems';

const HOME = '/Users/admin';

/** A System answering each command from the named fixture. Key: the full command line. */
function answering(map: Record<string, string>, existing: string[] = []): RecordingSystem {
  return new RecordingSystem(
    (cmd, args) => {
      const key = [cmd, ...args].join(' ');
      const name = map[key];
      if (!name) return undefined;
      const f = fixture(name);
      return { code: f.code, stdout: f.stdout, stderr: f.stderr };
    },
    {},
    existing,
  );
}

async function check(id: string, sys: RecordingSystem, choices: Choices = { preset: 'gui-host', runner: null, agent: null }, role: Role = 'admin') {
  const step = ALL_STEPS.find((s) => s.id === id)!;
  const ctx: StepContext = { sys, choices, role, log: () => {}, progress: () => {} };
  return step.check(ctx);
}

const PMSET = `${PATHS.pmset} -g`;
const FW = `${PATHS.socketfilterfw} --getglobalstate`;
const STEALTH = `${PATHS.socketfilterfw} --getstealthmode`;
const FDE = `${PATHS.fdesetup} status`;
const AUTOLOGIN = `${PATHS.defaults} read /Library/Preferences/com.apple.loginwindow autoLoginUser`;
const IDLE = `${PATHS.defaults} -currentHost read com.apple.screensaver idleTime`;
const TS_STATUS = `${PATHS.tailscaleCli} status --json`;

describe('preset checks', () => {
  test('sleep and autorestart read real pmset output (with "sleep prevented by" noise)', async () => {
    expect(await check('preset.sleep', answering({ [PMSET]: 'pmset-g' }))).toMatchObject({ ok: true });
    expect(await check('preset.autorestart', answering({ [PMSET]: 'pmset-g' }))).toMatchObject({ ok: true });
    expect(await check('preset.sleep', answering({ [PMSET]: 'pmset-g.fresh' }))).toMatchObject({ ok: false });
    expect(await check('preset.autorestart', answering({ [PMSET]: 'pmset-g.fresh' }))).toMatchObject({ ok: false });
    // A VM (and some Macs) have no autorestart setting at all: nothing to do.
    expect(await check('preset.autorestart', answering({ [PMSET]: 'pmset-g.vm-fresh' }))).toEqual({ ok: true, unavailable: true, detail: 'Not available on this Mac' });
  });

  test('firewall: on, off, and stealth for the Secure preset', async () => {
    expect(await check('preset.firewall', answering({ [FW]: 'firewall-global' }))).toEqual({ ok: true, detail: 'Firewall is on' });
    expect(await check('preset.firewall', answering({ [FW]: 'firewall-global.off' }))).toMatchObject({ ok: false });
    const secure = { preset: 'secure', runner: null, agent: null } as const;
    expect(await check('preset.firewall', answering({ [FW]: 'firewall-global', [STEALTH]: 'firewall-stealth' }), secure)).toMatchObject({ ok: true });
    expect(await check('preset.firewall', answering({ [FW]: 'firewall-global', [STEALTH]: 'firewall-stealth.off' }), secure)).toMatchObject({ ok: false });
  });

  test('FileVault: GUI host wants it off, Secure wants it on', async () => {
    expect(await check('preset.filevault', answering({ [FDE]: 'fdesetup-status' }))).toEqual({ ok: false, detail: 'FileVault is on' });
    expect(await check('preset.filevault', answering({ [FDE]: 'fdesetup-status.off' }))).toEqual({ ok: true, detail: 'FileVault is off' });
    expect(await check('preset.filevault', answering({ [FDE]: 'fdesetup-status' }), { preset: 'secure', runner: null, agent: null })).toMatchObject({ ok: true });
  });

  test('automatic login: missing key (real) and set to this user', async () => {
    expect(await check('preset.autologin', answering({ [AUTOLOGIN]: 'autologin-user' }))).toEqual({ ok: false, detail: 'Automatic login is off' });
    expect(await check('preset.autologin', answering({ [AUTOLOGIN]: 'autologin-user.set' }))).toMatchObject({ ok: true });
    // The account it should be: you, or agent once it's created (unless you pick yourself).
    const as = (who: string) => new RecordingSystem((cmd, args) => ([cmd, ...args].join(' ') === AUTOLOGIN ? { code: 0, stdout: `${who}\n`, stderr: '' } : undefined));
    const create = { preset: 'gui-host', runner: null, agent: 'create' } as const;
    expect(await check('preset.autologin', as('agent'))).toEqual({ ok: false, detail: 'Logs in automatically as agent' });
    expect(await check('preset.autologin', as('agent'), create)).toEqual({ ok: true, detail: 'Logs in automatically as agent' });
    expect(await check('preset.autologin', as('admin'), create)).toMatchObject({ ok: false });
    expect(await check('preset.autologin', as('admin'), { ...create, loginAs: 'me' })).toMatchObject({ ok: true });
    // A standard user doesn't know the admin's choice: any account counts (agent's Doctor while admin logs in).
    expect(await check('preset.autologin', as('admin'), undefined, 'standard')).toEqual({ ok: true, detail: 'Logs in automatically as admin' });
  });

  test('screensaver idle time: 0 (real) and never set', async () => {
    expect(await check('preset.screensaver', answering({ [IDLE]: 'screensaver-idletime' }))).toMatchObject({ ok: true });
    expect(await check('preset.screensaver', answering({ [IDLE]: 'screensaver-idletime.unset' }))).toMatchObject({ ok: false });
  });
});

describe('essentials checks', () => {
  const versions: [string, string, string][] = [
    ['tool.homebrew', `${PATHS.brew} --version`, 'brew-version'],
    ['tool.gh', `${PATHS.gh} --version`, 'gh-version'],
    ['tool.mise', `${PATHS.mise} --version`, 'mise-version'],
    ['tool.codex', `${PATHS.codex} --version`, 'codex-version'],
    ['tool.claude', `${claudePath(HOME)} --version`, 'claude-version'],
  ];
  for (const [id, cmd, name] of versions) {
    test(`${id}: installed shows the version's first line; absent is "not installed"`, async () => {
      const r = await check(id, answering({ [cmd]: name }));
      expect(r.ok).toBe(true);
      expect(r.detail).toBe(fixture(name).stdout.trim().split('\n')[0]!);
      expect(await check(id, answering({}))).toEqual({ ok: false, detail: 'not installed' });
    });
  }

  test('Command Line Tools: path (real) or the xcode-select error', async () => {
    expect(await check('tool.clt', answering({ [`${PATHS.xcodeSelect} -p`]: 'xcode-select-p' }))).toMatchObject({ ok: true });
    expect(await check('tool.clt', answering({ [`${PATHS.xcodeSelect} -p`]: 'xcode-select-p.missing' }))).toEqual({ ok: false, detail: 'not installed' });
  });

  test('Tailscale: app, Homebrew CLI, or neither', async () => {
    expect(await check('tool.tailscale', answering({}))).toEqual({ ok: false, detail: 'not installed' });
    const app = answering({ [`${PATHS.tailscaleCli} version`]: 'brew-version' }, [PATHS.tailscaleApp]);
    expect((await check('tool.tailscale', app)).ok).toBe(true);
    const brew = new RecordingSystem((c) => (c === PATHS.tailscaleBrewCli ? { code: 0, stdout: '1.104.7\n', stderr: '' } : undefined), {}, [PATHS.tailscaleBrewCli]);
    expect(await check('tool.tailscale', brew)).toEqual({ ok: true, detail: '1.104.7 (Homebrew CLI)' });
  });

  test('Tailscale app over SSH: the app binary fails (real VM output), the bundle version is read instead', async () => {
    const plist = `${PATHS.defaults} read ${PATHS.tailscaleApp}/Contents/Info CFBundleShortVersionString`;
    const sys = answering({ [`${PATHS.tailscaleCli} version`]: 'tailscale-version.vm-done' }, [PATHS.tailscaleApp]);
    const withPlist = new RecordingSystem((c, a) => (`${c} ${a.join(' ')}` === plist ? { code: 0, stdout: '1.92.3\n', stderr: '' } : undefined), {}, [PATHS.tailscaleApp]);
    expect(await check('tool.tailscale', withPlist)).toEqual({ ok: true, detail: '1.92.3' });
    expect(await check('tool.tailscale', sys)).toEqual({ ok: true, detail: 'installed' });
    expect(isReadOnlyCommand(PATHS.defaults, plist.split(' ').slice(1), HOME)).toBe(true);
  });
});

describe('guided and account checks', () => {
  test('Tailscale connected / needs login / not installed', async () => {
    const ssh = await check('tailscale.connected', answering({ [TS_STATUS]: 'tailscale-status.vm-done' }, [PATHS.tailscaleApp]));
    expect(ssh.ok).toBe(false);
    expect(ssh.detail).toContain('Status unavailable');
    const running = await check('tailscale.connected', answering({ [TS_STATUS]: 'tailscale-status.running' }, [PATHS.tailscaleApp]));
    expect(running).toEqual({ ok: true, detail: 'Connected as mac-mini.tailnet-0000.ts.net (100.64.0.1)' });

    // Without this the app's binary acts as the GUI, unless maclab was started from a terminal.
    const sys = answering({ [TS_STATUS]: 'tailscale-status.running' }, [PATHS.tailscaleApp]);
    const envs: unknown[] = [];
    const exec = sys.exec.bind(sys);
    sys.exec = (c, a, o) => (envs.push(o?.env), exec(c, a, o));
    await check('tailscale.connected', sys);
    expect(envs).toEqual([{ TAILSCALE_BE_CLI: '1' }]);
    expect(await check('tailscale.connected', answering({ [TS_STATUS]: 'tailscale-status.needslogin' }, [PATHS.tailscaleApp]))).toEqual({
      ok: false,
      detail: 'Waiting for you to sign in',
    });
    expect(await check('tailscale.connected', answering({}))).toEqual({ ok: false, detail: 'Tailscale is not installed' });
  });

  test('SSH and Screen Sharing ports (real nc output)', async () => {
    const nc = (p: number) => `${PATHS.nc} -z -G 1 127.0.0.1 ${p}`;
    expect(await check('remote.ssh', answering({ [nc(22)]: 'nc-22' }))).toMatchObject({ ok: true });
    expect(await check('remote.screensharing', answering({ [nc(5900)]: 'nc-5900' }))).toMatchObject({ ok: true });
    expect(await check('remote.ssh', new RecordingSystem(() => ({ code: 1, stdout: '', stderr: '' })))).toMatchObject({ ok: false });
  });

  test('Claude login: real logged-in JSON, logged out, not installed', async () => {
    const cmd = `${claudePath(HOME)} auth status`;
    expect(await check('account.claude', answering({ [cmd]: 'claude-auth-status' }))).toEqual({ ok: true, detail: 'Logged in (claude.ai)' });
    expect(await check('account.claude', answering({ [cmd]: 'claude-auth-status.loggedout' }))).toEqual({ ok: false, detail: 'Not logged in' });
    expect(await check('account.claude', answering({}))).toEqual({ ok: false, detail: 'Claude Code is not installed' });
  });

  test('Codex login: real "Not logged in" and logged in', async () => {
    const cmd = `${PATHS.codex} login status`;
    expect(await check('account.codex', answering({ [cmd]: 'codex-login-status' }))).toEqual({ ok: false, detail: 'Not logged in' });
    expect(await check('account.codex', answering({ [cmd]: 'codex-login-status.loggedin' }))).toEqual({ ok: true, detail: 'Logged in using ChatGPT' });
  });
});

describe('roles and the agent account', () => {
  const ID = `${PATHS.id} -Gn`;
  const DSCL = `${PATHS.dscl} . -read /Users/agent UniqueID`;
  const MEMBER = `${PATHS.dseditgroup} -o checkmember -m agent admin`;
  const SSH = `${PATHS.dseditgroup} -o checkmember -m agent com.apple.access_ssh`;
  const SCREEN = `${PATHS.dseditgroup} -o checkmember -m agent com.apple.access_screensharing`;
  // No access groups (everyone allowed): "Group not found."
  const open = { [SSH]: 'dseditgroup-agent-access.nogroup', [SCREEN]: 'dseditgroup-agent-access.nogroup' };
  const create: Choices = { preset: 'gui-host', runner: null, agent: 'create' };

  test('role from id -Gn: admin group or not; unknown counts as admin', async () => {
    expect(await detectRole(answering({ [ID]: 'id-Gn.admin' }))).toBe('admin');
    expect(await detectRole(answering({ [ID]: 'id-Gn.standard' }))).toBe('standard');
    expect(await detectRole(answering({}))).toBe('admin');
    expect(isReadOnlyCommand(PATHS.id, ['-Gn'], HOME)).toBe(true);
  });

  test('account.agent: missing, exists as standard (real), exists as admin', async () => {
    expect(await check('account.agent', answering({ [DSCL]: 'dscl-agent.missing', [MEMBER]: 'dseditgroup-agent-admin.missing' }), create)).toEqual({
      ok: false,
      detail: 'No "agent" account yet',
    });
    expect(await check('account.agent', answering({ [DSCL]: 'dscl-agent', [MEMBER]: 'dseditgroup-agent-admin', ...open }), create)).toEqual({
      ok: true,
      detail: '"agent" is a standard account with SSH and Screen Sharing',
    });
    // Real VM: Remote Login limited to admins until maclab adds the agent.
    const restricted = { [SSH]: 'dseditgroup-agent-access_ssh.vm-restricted', [SCREEN]: 'dseditgroup-agent-access_screensharing' };
    expect(await check('account.agent', answering({ [DSCL]: 'dscl-agent', [MEMBER]: 'dseditgroup-agent-admin', ...restricted }), create)).toEqual({
      ok: false,
      detail: `"agent" can't use Remote Login (SSH) yet`,
    });
    const granted = { [SSH]: 'dseditgroup-agent-access_ssh.vm-granted', [SCREEN]: 'dseditgroup-agent-access_screensharing' };
    expect(await check('account.agent', answering({ [DSCL]: 'dscl-agent', [MEMBER]: 'dseditgroup-agent-admin', ...granted }), create)).toMatchObject({ ok: true });
    expect(await check('account.agent', answering({ [DSCL]: 'dscl-agent', [MEMBER]: 'dseditgroup-agent-admin.yes' }), create)).toEqual({
      ok: false,
      detail: '"agent" exists but is an administrator',
    });
    for (const c of [DSCL, MEMBER, SSH, SCREEN]) {
      const [cmd, ...args] = c.split(' ');
      expect(isReadOnlyCommand(cmd!, args, HOME)).toBe(true);
    }
  });

  test('runner: an app in /Applications counts for everyone; ~/Applications for this user', async () => {
    const orca: Choices = { preset: null, runner: 'orca', agent: null };
    expect(await check('runner.app', answering({}, ['/Applications/Orca.app']), orca, 'standard')).toEqual({ ok: true, detail: 'Orca is installed' });
    expect(await check('runner.app', answering({}, [`${HOME}/Applications/Orca.app`]), orca, 'standard')).toEqual({ ok: true, detail: 'Orca is installed in ~/Applications' });
    expect(await check('runner.app', answering({}, [`${HOME}/Applications/Orca.app`]), orca, 'admin')).toMatchObject({ ok: true });
    // Beta builds count too.
    const t3 = { preset: 'gui-host', runner: 't3code', agent: null } as const;
    expect(await check('runner.app', answering({}, ['/Applications/T3 Code (Beta).app']), t3)).toEqual({ ok: true, detail: 'T3 Code (Beta) is installed' });
    expect(await check('runner.app', answering({}), orca, 'standard')).toEqual({ ok: false, detail: 'Orca is not installed' });
  });
});

describe('doctor checks', () => {
  const CONSOLE = `${PATHS.stat} -f %Su /dev/console`;
  const WHO = PATHS.who;
  const DF = `${PATHS.df} -k /`;
  const AUTO = `${PATHS.defaults} read ${PATHS.softwareUpdatePrefs} AutomaticallyInstallMacOSUpdates`;
  const orca: Choices = { preset: 'gui-host', runner: 'orca', agent: null };

  test('who is logged in: console user + other desktop sessions (real), SSH sessions, nobody at the screen', async () => {
    // Real: this account at the screen, another one switched out; local terminals aren't listed.
    expect(await check('doctor.sessions', answering({ [CONSOLE]: 'stat-console', [WHO]: 'who' }))).toEqual({
      ok: true,
      detail: 'admin at the screen · user2 also logged in',
    });
    expect(await check('doctor.sessions', answering({ [CONSOLE]: 'stat-console', [WHO]: 'who.ssh' }))).toEqual({
      ok: true,
      detail: 'admin at the screen · agent also logged in · admin over SSH (2 sessions)',
    });
    expect(await check('doctor.sessions', answering({ [CONSOLE]: 'stat-console.loginwindow', [WHO]: 'who.ssh' }))).toEqual({
      ok: true,
      detail: 'Nobody at the screen · agent also logged in · admin over SSH (2 sessions)',
    });
    expect(await check('doctor.sessions', answering({}))).toEqual({ ok: true, detail: "Couldn't tell" });
  });

  test('free disk space: plenty (real), low, unreadable', async () => {
    expect(await check('doctor.disk', answering({ [DF]: 'df-k' }))).toEqual({ ok: true, detail: '348 GB free of 494 GB' });
    expect(await check('doctor.disk', answering({ [DF]: 'df-k.low' }))).toEqual({ ok: false, detail: '12 GB free of 494 GB' });
    expect(await check('doctor.disk', answering({}))).toEqual({ ok: false, detail: "Couldn't read free space" });
  });

  test('runner running: process name from the bundle, else the app name; not installed', async () => {
    const exe = `${PATHS.defaults} read /Applications/Orca.app/Contents/Info CFBundleExecutable`;
    const pgrep = `${PATHS.pgrep} -x Orca`;
    const app = ['/Applications/Orca.app'];
    expect(await check('doctor.runner-running', answering({ [exe]: 'runner-executable-orca.installed', [pgrep]: 'pgrep-orca.running' }, app), orca)).toEqual({
      ok: true,
      detail: 'Orca is running',
    });
    // Real: no Info.plist answer → falls back to "Orca"; pgrep finds nothing (exit 1).
    const sys = answering({ [exe]: 'runner-executable-orca', [pgrep]: 'pgrep-orca' }, app);
    expect(await check('doctor.runner-running', sys, orca)).toEqual({ ok: false, detail: 'Orca is not running' });
    expect(sys.calls).toContain(pgrep);
    expect(await check('doctor.runner-running', answering({}), orca)).toEqual({ ok: false, detail: 'Orca is not installed' });
    // T3 Code in ~/Applications (standard user).
    const t3 = new RecordingSystem((c, a) => (c === PATHS.pgrep && a[1] === 'T3 Code' ? { code: 0, stdout: '7\n', stderr: '' } : undefined), {}, [`${HOME}/Applications/T3 Code.app`]);
    expect(await check('doctor.runner-running', t3, { preset: null, runner: 't3code', agent: null }, 'standard')).toEqual({ ok: true, detail: 'T3 Code is running' });
  });

  test('automatic macOS installs: off (real), never set (the default: on)', async () => {
    expect(await check('doctor.autoupdate', answering({ [AUTO]: 'softwareupdate-autoinstall' }))).toEqual({ ok: true, detail: 'Updates wait for you' });
    expect(await check('doctor.autoupdate', answering({ [AUTO]: 'softwareupdate-autoinstall.missing' }))).toEqual({
      ok: false,
      detail: 'macOS installs updates by itself (the default)',
    });
    expect(await check('doctor.autoupdate', new RecordingSystem(() => ({ code: 0, stdout: '1\n', stderr: '' })))).toEqual({ ok: false, detail: 'macOS installs updates by itself' });
  });
});

describe('update checks', () => {
  const BREW = `${PATHS.brew} outdated --json=v2`;
  const MISE = `${PATHS.mise} outdated --json`;

  test('Homebrew: nothing outdated (real, as a standard user), outdated list, not installed; never updates brew itself', async () => {
    const envs: (Record<string, string> | undefined)[] = [];
    const sys = answering({ [BREW]: 'brew-outdated' });
    const exec = sys.exec.bind(sys);
    sys.exec = (c, a, o) => (envs.push(o?.env), exec(c, a, o));
    expect(await check('update.brew', sys)).toEqual({ ok: true, detail: 'Everything up to date' });
    expect(envs[0]).toEqual({ HOMEBREW_NO_AUTO_UPDATE: '1' });
    expect(await check('update.brew', answering({ [BREW]: 'brew-outdated.some' }))).toEqual({
      ok: false,
      detail: '4 outdated: gh 2.60.0 → 2.61.0, mise 2026.11.4 → 2026.12.0, git 2.51.0 → 2.52.0, …',
    });
    expect(await check('update.brew', answering({}))).toEqual({ ok: false, detail: 'Homebrew is not installed' });
  });

  test('mise: outdated tools (real), none', async () => {
    expect(await check('update.mise', answering({ [MISE]: 'mise-outdated' }))).toEqual({ ok: false, detail: '2 outdated: node 26.13.1 → 26.14.0, pnpm 12.25.1 → 12.26.0' });
    expect(await check('update.mise-shared', answering({ [MISE]: 'mise-outdated' }))).toEqual({ ok: true, detail: 'Everything up to date' });
    expect(await check('update.mise', answering({ [MISE]: 'mise-outdated.shared' }))).toEqual({ ok: false, detail: '1 outdated: rust 1.92.0 → 1.93.0' });
    expect(await check('update.mise-shared', answering({ [MISE]: 'mise-outdated.shared' }))).toEqual({ ok: false, detail: '1 outdated: bun 1.1.0 → 1.4.5' });
    expect(await check('update.mise', answering({ [MISE]: 'mise-outdated.none' }))).toEqual({ ok: true, detail: 'Everything up to date' });
    expect(await check('update.mise', answering({}))).toEqual({ ok: false, detail: 'mise is not installed' });
  });

  test('every new query is on the hybrid allowlist', () => {
    for (const c of [BREW, MISE, `${PATHS.stat} -f %Su /dev/console`, PATHS.who, `${PATHS.df} -k /`, `${PATHS.pgrep} -x Orca`]) {
      const [cmd, ...args] = c.split(' ');
      expect({ c, ok: isReadOnlyCommand(cmd!, args, HOME) }).toEqual({ c, ok: true });
    }
    expect(isReadOnlyCommand(PATHS.defaults, ['read', '/Applications/T3 Code.app/Contents/Info', 'CFBundleExecutable'], HOME)).toBe(true);
    expect(isReadOnlyCommand(PATHS.defaults, ['read', '/Applications/T3 Code (Beta).app/Contents/Info', 'CFBundleExecutable'], HOME)).toBe(true);
    expect(isReadOnlyCommand(PATHS.defaults, ['read', `${HOME}/Applications/T3 Code.app/Contents/Info`, 'CFBundleExecutable'], HOME)).toBe(true);
    expect(isReadOnlyCommand(PATHS.pgrep, ['-x', 'T3 Code (Beta)'], HOME)).toBe(true);
  });
});

describe('package checks', () => {
  const RECEIPT = (f: string) => `${PATHS.homebrewPrefix}/opt/${f}/INSTALL_RECEIPT.json`;
  const withFiles = async (sys: RecordingSystem, files: Record<string, string>) => {
    for (const [p, d] of Object.entries(files)) await sys.writeFile(p, d);
    return sys;
  };

  test('Homebrew items read the keg install receipt (no brew call); every formula must be there', async () => {
    const receipt = fixture('homebrew-receipt-cocoapods').stdout;
    expect(await check('pkg.cocoapods', await withFiles(answering({}), { [RECEIPT('cocoapods')]: receipt }))).toEqual({ ok: true, detail: '1.17.0' });
    expect(await check('pkg.cocoapods', answering({}))).toEqual({ ok: false, detail: 'not installed' });
    const docker = await withFiles(answering({}), { [RECEIPT('colima')]: receipt, [RECEIPT('docker')]: receipt });
    expect(await check('pkg.docker', docker)).toEqual({ ok: false, detail: 'docker-compose not installed' });
    await docker.writeFile(RECEIPT('docker-compose'), receipt);
    expect(await check('pkg.docker', docker)).toMatchObject({ ok: true, detail: 'colima 1.17.0, docker 1.17.0, docker-compose 1.17.0' });
    // Checks run no commands at all.
    expect(docker.calls.filter((c) => !c.startsWith('write '))).toEqual([]);
  });

  test('shared mise items: a system install with its shims on PATH; your own install alone does not count', async () => {
    const LS = (t: string) => `${PATHS.mise} ls --installed --json ${t}`;
    const shared = answering({ [LS('node')]: 'mise-ls-node.shared' });
    expect(await check('pkg.node', shared)).toEqual({ ok: false, detail: '26.14.0 (shared), not on PATH' });
    await shared.writeFile(PATHS.etcPaths, '/usr/local/share/mise/shims\n/usr/local/bin\n/usr/bin\n');
    expect(await check('pkg.node', shared)).toEqual({ ok: true, detail: '26.14.0 (shared)' });
    expect(await check('pkg.node', answering({ [LS('node')]: 'mise-ls-node' }))).toEqual({ ok: false, detail: '26.13.1 for your account only' });
    // Installed but not requested by the system config (a failed `config set`, seen in the VM): other accounts can't run it.
    expect(await check('pkg.uv', answering({ [LS('uv')]: 'mise-ls-uv.unrequested' }))).toEqual({ ok: false, detail: '0.13.13 (shared), not in /etc/mise/config.toml' });
    expect(await check('pkg.uv', answering({ [LS('uv')]: 'mise-ls-uv.missing' }))).toEqual({ ok: false, detail: 'not installed' });
    expect(await check('pkg.rust', answering({ [LS('rust')]: 'mise-ls-node' }))).toEqual({ ok: true, detail: '26.13.1 (mise)' });
    expect(isReadOnlyCommand(PATHS.mise, ['ls', '--installed', '--json', 'node'], HOME)).toBe(true);
    expect(isReadOnlyCommand(PATHS.mise, ['ls', '--installed', '--json', 'node;rm'], HOME)).toBe(false);
  });

  test('a cask app: its bundle version', async () => {
    const VER = `${PATHS.defaults} read /Applications/Ollama.app/Contents/Info CFBundleShortVersionString`;
    const sys = new RecordingSystem((cmd, args) => ([cmd, ...args].join(' ') === VER ? { code: 0, stdout: '0.13.4\n', stderr: '' } : undefined), {}, ['/Applications/Ollama.app']);
    expect(await check('pkg.ollama', sys)).toEqual({ ok: true, detail: '0.13.4' });
    expect(await check('pkg.ollama', answering({}))).toEqual({ ok: false, detail: 'not installed' });
    expect(isReadOnlyCommand(PATHS.defaults, ['read', '/Applications/Ollama.app/Contents/Info', 'CFBundleShortVersionString'], HOME)).toBe(true);
    expect(isReadOnlyCommand(PATHS.defaults, ['write', '/Applications/Ollama.app/Contents/Info', 'CFBundleShortVersionString'], HOME)).toBe(false);
  });
});

describe('mobile package checks', () => {
  const SEL = `${PATHS.xcodeSelect} -p`;
  const MDFIND = `${PATHS.mdfind} kMDItemCFBundleIdentifier == "com.apple.dt.Xcode"`;
  const RUNTIMES = `${PATHS.xcrun} simctl list runtimes --json`;

  test('Xcode: the selected one with its version; else any Spotlight finds; Command Line Tools alone is not Xcode', async () => {
    const ver = `${PATHS.defaults} read /Applications/Xcode-27.2.0.app/Contents/Info CFBundleShortVersionString`;
    const selected = new RecordingSystem((cmd, args) => {
      const k = [cmd, ...args].join(' ');
      if (k === SEL) return fixture('xcode-select-p');
      if (k === ver) return { code: 0, stdout: '27.2\n', stderr: '' };
      return undefined;
    });
    expect(await check('pkg.xcode', selected)).toEqual({ ok: true, detail: 'Xcode 27.2' });
    // Only the Command Line Tools selected, Xcode elsewhere: found, not selected.
    const notSelected = answering({ [SEL]: 'xcode-select-p.vm-done', [MDFIND]: 'mdfind-xcode' });
    expect(await check('pkg.xcode', notSelected)).toMatchObject({ ok: true, detail: expect.stringContaining('(not selected') });
    expect(await check('pkg.xcode', answering({ [SEL]: 'xcode-select-p.vm-done' }))).toEqual({ ok: false, detail: 'not installed' });
    for (const k of [SEL, MDFIND, RUNTIMES]) {
      const [cmd, ...args] = k.split(' ');
      expect(isReadOnlyCommand(cmd!, k === MDFIND ? ['kMDItemCFBundleIdentifier == "com.apple.dt.Xcode"'] : args, HOME)).toBe(true);
    }
  });

  test('iOS Simulator: the newest available iOS runtime', async () => {
    expect(await check('pkg.ios-simulator', answering({ [RUNTIMES]: 'simctl-runtimes' }))).toEqual({ ok: true, detail: 'iOS 27.2' });
    expect(await check('pkg.ios-simulator', answering({ [RUNTIMES]: 'simctl-runtimes.none' }))).toEqual({ ok: false, detail: 'no iOS runtime' });
    expect(await check('pkg.ios-simulator', answering({}))).toEqual({ ok: false, detail: 'needs Xcode' });
  });

  test('Android: tools from the cask, the shared SDK, the virtual device per user', async () => {
    const sys = answering({});
    await sys.writeFile(`${PATHS.androidCmdlineTools}/source.properties`, fixture('android-cmdline-tools').stdout);
    expect(await check('pkg.android-tools', sys)).toEqual({ ok: true, detail: '22.0' });
    expect(await check('pkg.android-sdk', sys)).toEqual({ ok: false, detail: 'not installed' });
    await sys.writeFile(`${PATHS.androidSdk}/platform-tools/source.properties`, fixture('android-platform-tools').stdout);
    expect(await check('pkg.android-sdk', sys)).toEqual({ ok: false, detail: 'emulator missing' });
    await sys.writeFile(`${PATHS.androidSdk}/emulator/source.properties`, fixture('android-emulator').stdout);
    expect(await check('pkg.android-sdk', sys)).toMatchObject({ ok: true, detail: expect.stringMatching(/^platform-tools 37\.0\.3, emulator /) });
    expect(await check('pkg.android-emulator', sys)).toEqual({ ok: false, detail: 'not created' });
    await sys.writeFile(`${sys.home}/.android/avd/maclab.ini`, 'avd.ini.encoding=UTF-8\n');
    expect(await check('pkg.android-emulator', sys)).toEqual({ ok: true, detail: 'maclab' });
  });
});
