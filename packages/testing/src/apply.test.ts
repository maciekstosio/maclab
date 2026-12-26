// What each install would run, recorded instead of executed.
import { describe, expect, test } from 'bun:test';
import { ALL_STEPS, Engine, PATHS, androidEmulatorScript, latestCltLabel, parseLatestMacYml, miseSystemConfigScript, shimsOnPathScript, type Choices, type StepContext } from '@maclab/core';
import { fixture } from './fixtures';
import { RecordingSystem } from './systems';

const PAGES = {
  'Homebrew/brew/releases/latest': fixture('github-homebrew-latest').stdout,
  'stablyai/orca/releases/latest/download/latest-mac.yml': fixture('orca-latest-mac').stdout,
  'pingdotgg/t3code/releases/latest/download/latest-mac.yml': fixture('t3code-latest-mac').stdout,
};

async function apply(id: string, sys: RecordingSystem, choices: Choices = { preset: 'gui-host', runner: null, agent: null }, extra: Partial<StepContext> = {}) {
  const step = ALL_STEPS.find((s) => s.id === id)!;
  const log: string[] = [];
  const ctx: StepContext = { sys, choices, role: 'admin', log: (l) => log.push(l), progress: () => {}, ...extra };
  await step.apply!(ctx);
  return log;
}

const ok = { code: 0, stdout: '', stderr: '' };

describe('essentials', () => {
  test('Command Line Tools: picks the newest label from real softwareupdate output (VM) and installs it as admin', async () => {
    const list = fixture('softwareupdate-list.vm-clt');
    const sys = new RecordingSystem((cmd) => (cmd === PATHS.softwareupdate ? { code: 0, stdout: list.stdout, stderr: '' } : ok));
    await apply('tool.clt', sys);
    expect(sys.calls).toContain(`${PATHS.softwareupdate} --list`);
    const admin = sys.calls.find((c) => c.startsWith('(admin)'))!;
    expect(admin).toContain("--install 'Command Line Tools for Xcode 26.6-26.6'");
  });

  test('Command Line Tools label: both formats, numeric version order', () => {
    const list = (...labels: string[]) => labels.map((l) => `* Label: ${l}\n\tTitle: x, Version: 1, Size: 1KiB, Recommended: YES, `).join('\n');
    expect(latestCltLabel(list('Command Line Tools for Xcode-16.3', 'Command Line Tools for Xcode-16.4'))).toBe('Command Line Tools for Xcode-16.4');
    expect(latestCltLabel(list('Command Line Tools for Xcode 26.10-26.10', 'Command Line Tools for Xcode 26.9-26.9'))).toBe('Command Line Tools for Xcode 26.10-26.10');
    expect(latestCltLabel(list('Command Line Tools for Xcode-16.4', 'Command Line Tools for Xcode 26.6-26.6', 'macOS 27.2.1-26B131'))).toBe('Command Line Tools for Xcode 26.6-26.6');
    expect(latestCltLabel(list('Safari27.2TahoeAuto-27.2'))).toBeNull();
  });

  test('Command Line Tools: softwareupdate --list hangs (real VM: killed after the timeout) → restart the service, retry', async () => {
    const list = fixture('softwareupdate-list.vm-clt');
    let lists = 0;
    const sys = new RecordingSystem((cmd, args) => {
      if (cmd === PATHS.softwareupdate && args[0] === '--list') return ++lists === 1 ? { code: 128, stdout: '', stderr: '' } : { code: 0, stdout: list.stdout, stderr: '' };
      return ok;
    });
    const log = await apply('tool.clt', sys);
    expect(lists).toBe(2);
    const admin = sys.calls.filter((c) => c.startsWith('(admin)'));
    expect(admin[0]).toContain(`${PATHS.launchctl} kickstart -k system/com.apple.softwareupdated`);
    expect(admin[1]).toContain("--install 'Command Line Tools for Xcode 26.6-26.6'");
    expect(log.join('\n')).toContain("Apple's update service didn't answer");
  });

  test('Command Line Tools: still no answer after the restart → clear error', async () => {
    const sys = new RecordingSystem((cmd) => (cmd === PATHS.softwareupdate ? { code: 128, stdout: '', stderr: '' } : ok));
    await expect(apply('tool.clt', sys)).rejects.toThrow("Apple's update service didn't answer for 9 minutes");
  });

  test('Command Line Tools: real "No new software" output gives a clear error', async () => {
    const list = fixture('softwareupdate-list');
    const sys = new RecordingSystem((cmd) => (cmd === PATHS.softwareupdate ? { code: 0, stdout: list.stdout, stderr: list.stderr } : ok));
    await expect(apply('tool.clt', sys)).rejects.toThrow('did not offer Command Line Tools');
  });

  test('Homebrew: downloads the .pkg from the real latest release and runs installer as admin', async () => {
    const sys = new RecordingSystem(() => ok, PAGES);
    await apply('tool.homebrew', sys);
    const rel = JSON.parse(PAGES['Homebrew/brew/releases/latest']) as { assets: { browser_download_url: string }[] };
    expect(sys.calls.find((c) => c.startsWith('download'))).toContain(rel.assets[0]!.browser_download_url);
    expect(sys.calls.find((c) => c.startsWith('(admin)'))).toMatch(/\/usr\/sbin\/installer -pkg '.*Homebrew\.pkg' -target \//);
  });

  test.each([
    ['tool.gh', 'install gh'],
    ['tool.mise', 'install mise'],
    ['tool.codex', 'install --cask codex'],
  ])('%s runs brew %s', async (id, args) => {
    const sys = new RecordingSystem(() => ok);
    await apply(id, sys);
    expect(sys.calls).toEqual([`${PATHS.brew} ${args}`]);
  });

  test('Tailscale: brew only downloads the .pkg; the installer runs through the admin prompt, so brew never needs sudo', async () => {
    const pkg = "/Users/admin/Library/Caches/Homebrew/downloads/abc--Tailscale-1.106.7-macos.pkg";
    const sys = new RecordingSystem((_c, a) => (a[0] === '--cache' ? { code: 0, stdout: `${pkg}\n`, stderr: '' } : ok));
    await apply('tool.tailscale', sys);
    expect(sys.calls).toEqual([`${PATHS.brew} fetch --cask tailscale-app`, `${PATHS.brew} --cache --cask tailscale-app`, `(admin) ${PATHS.installer} -pkg ${pkg} -target /`]);

    await expect(apply('tool.tailscale', new RecordingSystem(() => ok))).rejects.toThrow('no .pkg');

    // After Unlock: one admin script, brew as its owner, only the installer as root.
    const std = new RecordingSystem(() => ok);
    await apply('tool.tailscale', std, undefined, { role: 'standard' });
    expect(std.calls).toHaveLength(1);
    const lines = std.calls[0]!.split('\n');
    for (const l of lines.filter((x) => x.includes(PATHS.brew))) expect(l).toContain('sudo -H -u "$owner"');
    expect(lines.at(-1)).toBe(`${PATHS.installer} -pkg "$pkg" -target /`);
    expect(std.calls[0]).not.toContain('install --cask');
  });

  test('a package that calls sudo itself: says which command to run in Terminal', async () => {
    const sys = new RecordingSystem(() => ({ code: 1, stdout: '', stderr: 'sudo: a terminal is required to read the password\nsudo: a password is required\nError: Failure while executing' }));
    await expect(apply('update.brew', sys)).rejects.toThrow(`run in Terminal: ${PATHS.brew} upgrade`);
  });

  test('brew failure surfaces its last line', async () => {
    const sys = new RecordingSystem(() => ({ code: 1, stdout: '', stderr: 'Error: Cannot install gh because the network is down' }));
    await expect(apply('tool.gh', sys)).rejects.toThrow('network is down');
  });

  test('Claude Code: downloads the official installer and runs it with bash', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('tool.claude', sys);
    expect(sys.calls[0]).toMatch(/^download https:\/\/claude\.ai\/install\.sh -> /);
    expect(sys.calls[1]).toMatch(/^\/bin\/bash .*claude-install\.sh$/);
  });
});

describe('runner', () => {
  test.each([
    ['orca', 'orca-latest-mac', /Orca-[\d.]+-arm64-mac\.zip$/],
    ['t3code', 't3code-latest-mac', /T3-Code-[\d.]+-arm64\.zip$/],
  ] as const)('%s: picks the arm64 zip from the real latest-mac.yml, verifies sha512, unzips to /Applications', async (runner, page, asset) => {
    const meta = parseLatestMacYml(fixture(page).stdout);
    const file = meta.files.find((f) => asset.test(f.url))!;
    const sys = new RecordingSystem(() => ok, PAGES);
    sys.sha = file.sha512;
    await apply('runner.app', sys, { preset: 'gui-host', runner, agent: null });
    const dl = sys.calls.find((c) => c.startsWith('download'))!;
    expect(dl).toContain(`/releases/latest/download/${file.url}`);
    expect(sys.calls.some((c) => c.startsWith('sha512'))).toBe(true);
    expect(sys.calls.at(-1)).toMatch(new RegExp(`^${PATHS.ditto} -x -k .*${file.url.replace(/\./g, '\\.')} /Applications$`));
  });

  test('checksum mismatch stops before installing', async () => {
    const sys = new RecordingSystem(() => ok, PAGES);
    sys.sha = 'not-the-right-hash';
    await expect(apply('runner.app', sys, { preset: 'gui-host', runner: 'orca', agent: null })).rejects.toThrow('Checksum mismatch');
    expect(sys.calls.some((c) => c.startsWith(PATHS.ditto))).toBe(false);
  });

  test('open at login: writes a LaunchAgent that opens the app, and loads it', async () => {
    const sys = new RecordingSystem((cmd) => (cmd === PATHS.id ? { code: 0, stdout: '501\n', stderr: '' } : ok));
    await apply('runner.login', sys, { preset: 'gui-host', runner: 't3code', agent: null });
    const plist = sys.files.get('/Users/admin/Library/LaunchAgents/dev.maclab.runner.plist')!;
    expect(plist).toContain('<string>/Applications/T3 Code.app</string>');
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(sys.calls).toContain(`${PATHS.launchctl} bootstrap gui/501 /Users/admin/Library/LaunchAgents/dev.maclab.runner.plist`);
  });

  test('open at login over SSH before the first desktop login: plist written, no error (real VM output)', async () => {
    const sys = new RecordingSystem((cmd, args) => {
      if (cmd === PATHS.id) return { code: 0, stdout: '502\n', stderr: '' };
      if (cmd === PATHS.launchctl && args[0] === 'bootstrap') return { code: 125, stdout: '', stderr: 'Bootstrap failed: 125: Domain does not support specified action\n' };
      return ok;
    });
    const log = await apply('runner.login', sys, { preset: 'gui-host', runner: 'orca', agent: null });
    expect(sys.files.get('/Users/admin/Library/LaunchAgents/dev.maclab.runner.plist')).toContain('RunAtLoad');
    expect(log).toContain('No desktop session yet: the runner starts at the next login.');
  });

  test('open at login: other launchctl errors still fail', async () => {
    const sys = new RecordingSystem((cmd, args) =>
      cmd === PATHS.launchctl && args[0] === 'bootstrap' ? { code: 5, stdout: '', stderr: 'Bootstrap failed: 5: Input/output error\n' } : ok,
    );
    await expect(apply('runner.login', sys, { preset: 'gui-host', runner: 'orca', agent: null })).rejects.toThrow('Input/output error');
  });
});

describe('preset admin batch', () => {
  test('GUI host runs pmset and the firewall as one admin script; Secure adds stealth', async () => {
    const { Engine } = await import('@maclab/core');
    for (const [preset, stealth] of [['gui-host', false], ['secure', true]] as const) {
      const sys = new RecordingSystem((cmd) => (cmd === PATHS.pmset ? { code: 0, stdout: ' sleep 1\n autorestart 0\n', stderr: '' } : { code: 1, stdout: '', stderr: '' }));
      const engine = new Engine(sys, { pollMs: 0 });
      engine.subscribe((v) => {
        if (v.prompt) queueMicrotask(() => void engine.dispatch({ type: 'submitPassword', password: 'x' }));
      });
      await engine.start();
      await engine.dispatch({ type: 'choosePreset', preset });
      await engine.dispatch({ type: 'applyAll' });
      const admin = sys.calls.filter((c) => c.startsWith('(admin)'));
      expect(admin.length).toBe(1);
      expect(admin[0]).toContain(`${PATHS.pmset} -a sleep 0 disksleep 0`);
      expect(admin[0]).toContain(`${PATHS.pmset} -a autorestart 1`);
      expect(admin[0]).toContain(`${PATHS.socketfilterfw} --setglobalstate on`);
      expect(admin[0]!.includes('--setstealthmode on')).toBe(stealth);
      expect(admin[0]!.startsWith('(admin) set -e')).toBe(true);
      engine.stop();
    }
  });
});

describe('agent account', () => {
  const NEW = 'agent-pass-123';
  const ADMIN = 'admin-pass-456';
  const noAgent = (cmd: string) =>
    cmd === PATHS.dscl ? { code: 56, stdout: '', stderr: '<dscl_cmd> DS Error: -14136 (eDSRecordNotFound)\n' } : undefined;

  test('creates a standard user with sysadminctl as admin; passwords only in secret files, never on a command line', async () => {
    const sys = new RecordingSystem(noAgent);
    const asked: string[] = [];
    await apply('account.agent', sys, { preset: 'gui-host', runner: null, agent: 'create' }, {
      askNewPassword: async (a) => (asked.push(`new ${a}`), NEW),
      askPassword: async (r) => (asked.push(`admin ${r}`), ADMIN),
    });
    expect(asked).toEqual(['new agent', 'admin create the "agent" account']);
    const admin = sys.calls.filter((c) => c.startsWith('(admin)'));
    expect(admin).toHaveLength(1);
    expect(admin[0]).toContain(
      `${PATHS.sysadminctl} -addUser agent -fullName Agent -password "$(cat "$s/new-password")" -adminUser admin -adminPassword "$(cat "$s/admin-password")"`,
    );
    expect(admin[0]).toContain('s="$MACLAB_SECRETS"');
    expect(admin[0]).toContain('rm -f "$s/new-password" "$s/admin-password"');
    expect(admin[0]).not.toContain(' -admin ');
    expect(sys.secrets).toEqual([{ 'new-password': NEW, 'admin-password': ADMIN }]);
    for (const c of sys.calls) {
      expect(c).not.toContain(NEW);
      expect(c).not.toContain(ADMIN);
    }
  });

  test('a chosen name: the account, its full name and remote access use it', async () => {
    const sys = new RecordingSystem(noAgent);
    const asked: string[] = [];
    await apply('account.agent', sys, { preset: 'gui-host', runner: null, agent: 'create', agentName: 'bot-1' }, {
      askNewPassword: async (a) => (asked.push(`new ${a}`), NEW),
      askPassword: async (r) => (asked.push(`admin ${r}`), ADMIN),
    });
    expect(asked).toEqual(['new bot-1', 'admin create the "bot-1" account']);
    expect(sys.calls).toContain(`${PATHS.dscl} . -read /Users/bot-1 UniqueID`);
    const admin = sys.calls.find((c) => c.startsWith('(admin)'))!;
    expect(admin).toContain(`${PATHS.sysadminctl} -addUser bot-1 -fullName Bot-1 -password`);
    expect(admin).toContain(`${PATHS.dseditgroup} -o edit -a bot-1 -t user com.apple.access_ssh`);
    expect(admin).not.toMatch(/-a agent\b|-addUser agent\b/);
  });

  test('an existing admin "agent" is reported, not recreated', async () => {
    const sys = new RecordingSystem((cmd) =>
      cmd === PATHS.dscl ? { code: 0, stdout: 'UniqueID: 502\n', stderr: '' } : cmd === PATHS.dseditgroup ? { code: 0, stdout: 'yes agent is a member of admin\n', stderr: '' } : undefined,
    );
    await expect(apply('account.agent', sys, { preset: 'gui-host', runner: null, agent: 'create' }, { askNewPassword: async () => NEW, askPassword: async () => ADMIN })).rejects.toThrow(
      'is an administrator',
    );
    expect(sys.calls.some((c) => c.startsWith('(admin)'))).toBe(false);
  });

  test('through the engine (real mode): both prompts, one admin script, then the check passes', async () => {
    let created = false;
    const sys = new RecordingSystem((cmd, args) => {
      if (cmd === PATHS.id) return { code: 0, stdout: 'staff everyone admin\n', stderr: '' };
      if (cmd === PATHS.dscl) return created ? { code: 0, stdout: 'UniqueID: 502\n', stderr: '' } : noAgent(cmd);
      // Not an admin; SSH / Screen Sharing limited to admins until the script adds the agent.
      if (cmd === PATHS.dseditgroup)
        return created && args.at(-1) !== 'admin'
          ? { code: 0, stdout: `yes agent is a member of ${args.at(-1)}\n`, stderr: '' }
          : { code: 67, stdout: `no agent is NOT a member of ${args.at(-1)}\n`, stderr: '' };
      return undefined;
    });
    const execAsAdmin = sys.execAsAdmin.bind(sys);
    sys.execAsAdmin = async (script, opts) => ((created = true), execAsAdmin(script, opts));
    const engine = new Engine(sys, { pollMs: 0 });
    const kinds: string[] = [];
    engine.subscribe((v) => {
      const p = v.prompt;
      if (!p || kinds.length > 5) return;
      kinds.push(p.kind);
      queueMicrotask(() => void engine.dispatch(p.kind === 'new-password' ? { type: 'submitPassword', password: NEW, confirm: NEW } : { type: 'submitPassword', password: ADMIN }));
    });
    await engine.start();
    expect(engine.view().role).toBe('admin');
    await engine.dispatch({ type: 'goto', screen: 'agent' });
    await engine.dispatch({ type: 'chooseAgent', agent: 'create' });
    await engine.dispatch({ type: 'applyAll' });
    expect(kinds).toEqual(['new-password', 'password']);
    expect(engine.view().steps.find((s) => s.id === 'account.agent')!.status).toMatchObject({
      kind: 'done',
      detail: '"agent" is a standard account with SSH and Screen Sharing',
    });
    const script = sys.calls.find((c) => c.startsWith('(admin)'))!;
    expect(script).toContain(`${PATHS.dseditgroup} -o edit -a agent -t user com.apple.access_ssh`);
    expect(script).toContain(`${PATHS.dseditgroup} -o edit -a agent -t user com.apple.access_screensharing`);
    expect(sys.calls.join('\n')).not.toContain(NEW);
    engine.stop();
  });
});

describe('standard user', () => {
  test('runner installs into ~/Applications; the LaunchAgent opens it from there', async () => {
    const meta = parseLatestMacYml(fixture('orca-latest-mac').stdout);
    const file = meta.files.find((f) => /arm64-mac\.zip$/.test(f.url))!;
    const sys = new RecordingSystem(() => ok, PAGES);
    sys.sha = file.sha512;
    const choices: Choices = { preset: null, runner: 'orca', agent: null };
    await apply('runner.app', sys, choices, { role: 'standard' });
    expect(sys.calls.at(-1)).toMatch(new RegExp(`^${PATHS.ditto} -x -k .*\\.zip /Users/admin/Applications$`));

    const login = new RecordingSystem((cmd) => (cmd === PATHS.id ? { code: 0, stdout: '502\n', stderr: '' } : ok), {}, ['/Users/admin/Applications/Orca.app']);
    await apply('runner.login', login, choices, { role: 'standard' });
    expect(login.files.get('/Users/admin/Library/LaunchAgents/dev.maclab.runner.plist')).toContain('<string>/Users/admin/Applications/Orca.app</string>');
  });

  test('Homebrew after Unlock runs as its owner through one admin script, never brew as root', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('tool.gh', sys, undefined, { role: 'standard' });
    expect(sys.calls).toHaveLength(1);
    const script = sys.calls[0]!;
    expect(script.startsWith('(admin) set -e')).toBe(true);
    expect(script).toContain(`owner=$(${PATHS.stat} -f %Su /opt/homebrew)`);
    expect(script).toContain('[ "$owner" = root ]');
    expect(script).toContain(`${PATHS.sudo} -H -u "$owner" /usr/bin/env NONINTERACTIVE=1 HOMEBREW_NO_ENV_HINTS=1 ${PATHS.brew} install gh`);
    // Every brew line runs through sudo -u.
    for (const l of script.split('\n').filter((x) => x.includes(PATHS.brew))) expect(l).toContain('sudo -H -u "$owner"');
  });

  test('through the engine: managed until Unlock; then the preset batch and brew run with the admin credentials, no prompt', async () => {
    const sys = new RecordingSystem((cmd, args) => {
      if (cmd === PATHS.id && args[0] === '-Gn') return { code: 0, stdout: 'staff everyone localaccounts\n', stderr: '' };
      if (cmd === PATHS.pmset) return { code: 0, stdout: ' sleep 1\n', stderr: '' };
      if (cmd === PATHS.brew) return { code: 0, stdout: 'Homebrew 7.0.19\n', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    });
    const engine = new Engine(sys, { pollMs: 0 });
    let prompts = 0;
    engine.subscribe((v) => {
      if (!v.prompt) return;
      prompts++;
      queueMicrotask(() => void engine.dispatch({ type: 'submitPassword', name: 'boss', password: prompts === 1 ? 'wrong' : 'right' }));
    });
    await engine.start();
    expect(engine.view().role).toBe('standard');
    await engine.dispatch({ type: 'goto', screen: 'essentials' });
    await engine.dispatch({ type: 'runStep', id: 'tool.gh' });
    expect(sys.calls.some((c) => c.startsWith('(admin)'))).toBe(false);

    await engine.dispatch({ type: 'unlock' });
    expect(sys.calls.filter((c) => c.startsWith('unlock'))).toEqual(['unlock boss', 'unlock boss']);
    expect(engine.view().unlockedAs).toBe('boss');
    await engine.dispatch({ type: 'runStep', id: 'tool.gh' });
    expect(sys.calls.find((c) => c.startsWith('(admin)'))).toContain('sudo -H -u "$owner"');

    await engine.dispatch({ type: 'goto', screen: 'preset' });
    await engine.dispatch({ type: 'choosePreset', preset: 'gui-host' });
    await engine.dispatch({ type: 'applyAll' });
    expect(sys.calls.filter((c) => c.startsWith('(admin)'))[1]).toContain(`${PATHS.pmset} -a sleep 0 disksleep 0`);
    expect(prompts).toBe(2); // just the two Unlock attempts
    engine.stop();
  });
});

describe('doctor', () => {
  test('runner not running: opens the installed app, then waits for its process', async () => {
    let started = false;
    const sys = new RecordingSystem(
      (cmd, args) => {
        if (cmd === PATHS.open) return (started = true), ok;
        if (cmd === PATHS.defaults && args[2] === 'CFBundleExecutable') return { code: 0, stdout: 'Orca\n', stderr: '' };
        if (cmd === PATHS.pgrep) return started ? { code: 0, stdout: '42\n', stderr: '' } : { code: 1, stdout: '', stderr: '' };
        return undefined;
      },
      {},
      ['/Applications/Orca.app'],
    );
    await apply('doctor.runner-running', sys, { preset: 'gui-host', runner: 'orca', agent: null });
    expect(sys.calls).toEqual([
      `${PATHS.open} -a /Applications/Orca.app`,
      `${PATHS.defaults} read /Applications/Orca.app/Contents/Info CFBundleExecutable`,
      `${PATHS.pgrep} -x Orca`,
    ]);
  });

  test('runner not installed: says so, opens nothing', async () => {
    const sys = new RecordingSystem(() => ok);
    await expect(apply('doctor.runner-running', sys, { preset: 'gui-host', runner: 't3code', agent: null })).rejects.toThrow('T3 Code is not installed');
    expect(sys.calls).toEqual([]);
  });

  test('Fix all on the Doctor: the preset settings and automatic macOS installs in one admin script', async () => {
    const sys = new RecordingSystem((cmd, args) => {
      if (cmd === PATHS.id) return { code: 0, stdout: 'staff admin\n', stderr: '' };
      if (cmd === PATHS.pmset) return { code: 0, stdout: ' sleep 1\n autorestart 0\n', stderr: '' };
      if (cmd === PATHS.defaults && args.includes('AutomaticallyInstallMacOSUpdates')) return { code: 1, stdout: '', stderr: 'Could not find key' };
      return { code: 1, stdout: '', stderr: '' };
    });
    const engine = new Engine(sys, { pollMs: 0, steps: ALL_STEPS.filter((s) => s.admin && !s.apply) });
    const reasons: string[] = [];
    engine.subscribe((v) => {
      if (v.prompt) reasons.push(v.prompt.reason), queueMicrotask(() => void engine.dispatch({ type: 'submitPassword', password: 'x' }));
    });
    await engine.start();
    await engine.dispatch({ type: 'goto', screen: 'doctor' });
    expect(engine.view().steps.map((s) => s.id)).toEqual(['doctor.autoupdate', 'preset.sleep', 'preset.autorestart', 'preset.firewall']);
    await engine.dispatch({ type: 'applyAll' });
    const admin = sys.calls.filter((c) => c.startsWith('(admin)'));
    expect(admin).toHaveLength(1);
    expect(admin[0]).toContain(`${PATHS.pmset} -a sleep 0 disksleep 0`);
    expect(admin[0]).toContain(`${PATHS.defaults} write /Library/Preferences/com.apple.SoftwareUpdate AutomaticallyInstallMacOSUpdates -bool false`);
    expect(reasons).toEqual(['change system settings']);
    engine.stop();
  });
});

describe('updates', () => {
  test('Homebrew: an admin runs brew upgrade; a standard user (unlocked) runs it as Homebrew\'s owner', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('update.brew', sys);
    expect(sys.calls).toEqual([`${PATHS.brew} upgrade`]);

    const std = new RecordingSystem(() => ok);
    await apply('update.brew', std, undefined, { role: 'standard' });
    expect(std.calls).toHaveLength(1);
    expect(std.calls[0]).toContain(`${PATHS.sudo} -H -u "$owner" /usr/bin/env NONINTERACTIVE=1 HOMEBREW_NO_ENV_HINTS=1 ${PATHS.brew} upgrade`);
    expect(std.calls[0]).toContain('[ "$owner" = root ]');
    const step = ALL_STEPS.find((s) => s.id === 'update.brew')!;
    expect(step.commands!({ preset: null, runner: null, agent: null }, sys, 'admin')).toEqual([`${PATHS.brew} upgrade`]);
  });

  test('mise: your own tools by name, as you; the shared ones as root, then their shims', async () => {
    const outdated = fixture('mise-outdated.shared');
    const sys = new RecordingSystem((cmd, args) => (cmd === PATHS.mise && args[0] === 'outdated' ? { code: 0, stdout: outdated.stdout, stderr: '' } : ok));
    await apply('update.mise', sys, undefined, { role: 'standard' });
    expect(sys.calls).toEqual([`${PATHS.mise} outdated --json`, `${PATHS.mise} upgrade rust`]);
    const shared = new RecordingSystem(() => ok);
    await apply('update.mise-shared', shared);
    expect(shared.calls).toHaveLength(1);
    const script = shared.calls[0]!.slice('(admin) '.length);
    expect(script).toContain('export HOME=/var/root/.maclab-mise');
    expect(script).toContain(`${PATHS.mise} upgrade\n${PATHS.mise} reshim --system`);
    expect(Bun.spawnSync(['/bin/bash', '-n'], { stdin: new TextEncoder().encode(script) }).exitCode).toBe(0);
  });

  test('mise: nothing of your own outdated, nothing runs', async () => {
    const sys = new RecordingSystem((cmd) => (cmd === PATHS.mise ? { code: 0, stdout: '{}', stderr: '' } : ok));
    await apply('update.mise', sys);
    expect(sys.calls).toEqual([`${PATHS.mise} outdated --json`]);
  });

});

describe('packages', () => {
  test('shared mise items: one root script (system install, system config, shims first on PATH)', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('pkg.node', sys, undefined, { role: 'standard' });
    expect(sys.calls).toHaveLength(1);
    const script = sys.calls[0]!.slice('(admin) '.length);
    for (const part of [
      'export HOME=/var/root/.maclab-mise MISE_SYSTEM_PACKAGES_SUDO=false MISE_YES=1',
      `${PATHS.mise} install --system node@lts`,
      `awk -v line='node = "lts"'`,
      `${PATHS.mise} reshim --system`,
      `grep -qx '/usr/local/share/mise/shims' /etc/paths || { { echo '/usr/local/share/mise/shims'; cat /etc/paths; } > /etc/paths.maclab`,
    ])
      expect(script).toContain(part);
    expect(Bun.spawnSync(['/bin/bash', '-n'], { stdin: new TextEncoder().encode(script) }).exitCode).toBe(0);
  });

  test('the /etc/paths edit: shims first, once, the rest kept', () => {
    const dir = Bun.spawnSync(['/usr/bin/mktemp', '-d']).stdout.toString().trim();
    const paths = `${dir}/paths`;
    Bun.spawnSync(['/bin/sh', '-c', `printf '/usr/local/bin\n/usr/bin\n/bin\n' > ${paths}`]);
    const script = shimsOnPathScript().replaceAll('/etc/paths', paths);
    for (let i = 0; i < 2; i++) expect(Bun.spawnSync(['/bin/bash', '-c', script]).exitCode).toBe(0);
    expect(require('node:fs').readFileSync(paths, 'utf8')).toBe('/usr/local/share/mise/shims\n/usr/local/bin\n/usr/bin\n/bin\n');
  });

  test('the system config edit: under [tools], once per tool, other tables kept', () => {
    const dir = Bun.spawnSync(['/usr/bin/mktemp', '-d']).stdout.toString().trim();
    const cfg = `${dir}/mise/config.toml`;
    const run = (tool: string, version: string) => Bun.spawnSync(['/bin/bash', '-c', miseSystemConfigScript(tool, version).replaceAll('/etc/mise', `${dir}/mise`)]).exitCode;
    const read = () => require('node:fs').readFileSync(cfg, 'utf8');
    expect(run('node', 'lts')).toBe(0);
    expect(read()).toBe('[tools]\nnode = "lts"\n');
    expect(run('uv', 'latest')).toBe(0);
    expect(run('node', '22')).toBe(0);
    expect(read()).toBe('[tools]\nuv = "latest"\nnode = "lts"\n');
    require('node:fs').writeFileSync(cfg, '[settings]\nexperimental = true\n\n[tools]\npython = "3.13"\n\n[env]\nFOO = "1"\n');
    expect(run('java', 'zulu-17')).toBe(0);
    expect(read()).toBe('[settings]\nexperimental = true\n\n[tools]\njava = "zulu-17"\npython = "3.13"\n\n[env]\nFOO = "1"\n');
  });

  test('Rust: `mise use -g` for this account, no admin', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('pkg.rust', sys, undefined, { role: 'standard' });
    expect(sys.calls).toEqual([`${PATHS.mise} use -g rust@stable`]);
  });

  test('Homebrew items: brew install for an admin; as Homebrew\'s owner for a standard user', async () => {
    const admin = new RecordingSystem(() => ok);
    await apply('pkg.docker', admin);
    await apply('pkg.ollama', admin);
    expect(admin.calls).toEqual([`${PATHS.brew} install colima docker docker-compose`, `${PATHS.brew} install --cask ollama-app`]);
    const std = new RecordingSystem(() => ok);
    await apply('pkg.postgresql', std, undefined, { role: 'standard' });
    expect(std.calls).toHaveLength(1);
    expect(std.calls[0]).toStartWith('(admin)');
    expect(std.calls[0]).toContain(`-u "$owner" /usr/bin/env NONINTERACTIVE=1 HOMEBREW_NO_ENV_HINTS=1 ${PATHS.brew} install postgresql@17`);
  });
});

describe('mobile packages', () => {
  const APPLE = { name: 'dev@example.com', password: 'apple-pass-789' };

  test('Xcode: xcodes first, then one root script; the Apple ID only in secret files, the code written when xcodes asks', async () => {
    const sys = new RecordingSystem(() => ok);
    sys.adminOutput = ['Two-factor authentication is enabled for this account.', 'Enter the 6 digit code from one of your trusted devices:'];
    const asked: string[] = [];
    await apply('pkg.xcode', sys, undefined, {
      askAppleId: async (r) => (asked.push(`apple ${r}`), APPLE),
      askCode: async (r) => (asked.push(`code ${r}`), '123456'),
    });
    expect(asked).toEqual(['apple download Xcode from Apple', 'code finish signing in to Apple']);
    expect(sys.calls[0]).toBe(`${PATHS.brew} install xcodes aria2`);
    const admin = sys.calls.filter((c) => c.startsWith('(admin)'));
    expect(admin).toHaveLength(1);
    expect(admin[0]).toContain('export XCODES_USERNAME="$(cat "$s/apple-id")" XCODES_PASSWORD="$(cat "$s/apple-password")"');
    expect(admin[0]).toContain(`${PATHS.script} -q /dev/null ${PATHS.bash} -c`);
    expect(admin[0]).toContain(`${PATHS.stty} -echo`);
    expect(admin[0]).toContain(`maclab ${PATHS.xcodes} install --latest --select --experimental-unxip --empty-trash < <(code)`);
    expect(sys.secrets).toEqual([{ 'apple-id': APPLE.name, 'apple-password': APPLE.password }]);
    expect(sys.answered).toEqual({ code: '123456' });
    expect(Bun.spawnSync(['/bin/bash', '-n'], { stdin: new TextEncoder().encode(admin[0]!.slice('(admin) '.length)) }).exitCode).toBe(0);
    for (const c of sys.calls) {
      expect(c).not.toContain(APPLE.password);
      expect(c).not.toContain(APPLE.name);
    }
  });

  test('Xcode: cancelling the Apple ID stops before anything runs as admin; a cancelled code reaches the script as "cancel"', async () => {
    const sys = new RecordingSystem(() => ok, {}, [PATHS.xcodes]);
    await expect(apply('pkg.xcode', sys, undefined, { askAppleId: async () => null, askCode: async () => '1' })).rejects.toThrow('Cancelled at the Apple ID prompt');
    expect(sys.calls).toEqual([]);
    sys.adminOutput = ['Enter "6" digit code from one of your trusted devices:'];
    await apply('pkg.xcode', sys, undefined, { askAppleId: async () => APPLE, askCode: async () => null });
    expect(sys.answered).toEqual({ code: 'cancel' });
  });

  test('Xcode: sign-in questions maclab cannot answer stop xcodes with a reason, without asking for a code', async () => {
    for (const [lines, reason] of [
      [['Invalid username and password combination.', 'Try entering your password again'], /refused this Apple ID or password/],
      [['- This account uses federated authentication via Example'], /organization's website/],
      [['Two-factor authentication is enabled for this account.', 'Trusted phone numbers:'], /pick a phone number/],
    ] as const) {
      const sys = new RecordingSystem(() => ok, {}, [PATHS.xcodes]);
      sys.adminOutput = [...lines];
      let codes = 0;
      await expect(apply('pkg.xcode', sys, undefined, { askAppleId: async () => APPLE, askCode: async () => (codes++, '123456') })).rejects.toThrow(reason);
      expect(codes).toBe(0);
      expect(sys.answered).toEqual({ code: 'cancel' });
    }
  });

  test('iOS Simulator: xcodebuild -downloadPlatform as admin; Android tools: the cask', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('pkg.ios-simulator', sys);
    await apply('pkg.android-tools', sys);
    expect(sys.calls).toEqual([`(admin) ${PATHS.xcodebuild} -downloadPlatform iOS`, `${PATHS.brew} install --cask android-commandlinetools`]);
  });

  test('Android SDK: one root script into /opt/android-sdk (newest platform, licenses, image, PATH) that bash accepts', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('pkg.android-sdk', sys, undefined, { role: 'standard' });
    expect(sys.calls).toHaveLength(1);
    const script = sys.calls[0]!.slice('(admin) '.length);
    for (const part of ['SDK=/opt/android-sdk', 'sm --licenses', `${PATHS.mise} where java`, 'export HOME=/var/root/.maclab-mise', 'google_apis;arm64-v8a', '"cmdline-tools;latest"', 'chmod -RH a+rX "$SDK"', '/etc/paths.d/android-sdk'])
      expect(script).toContain(part);
    expect(script).not.toContain('avdmanager');
    // Syntax only (bash -n runs nothing).
    const check = Bun.spawnSync(['/bin/bash', '-n'], { stdin: new TextEncoder().encode(script) });
    expect(check.stderr.toString()).toBe('');
    expect(check.exitCode).toBe(0);
  });

  test('Android SDK: selects stable releases from both package listing formats', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('pkg.android-sdk', sys);
    const script = sys.calls[0]!;
    // Run only the list parser, without any installs or privilege changes.
    const parser = script.slice(script.indexOf('ids=$('), script.indexOf('sm --install'));
    for (const sep of [';', '/']) {
      const list = [
        'platforms/android-36', 'platforms/android-37.2', 'platforms/android-38.0-beta2',
        'build-tools/37.0.0', 'build-tools/38.0.0-rc2',
        'system-images/android-37.0/google_apis/arm64-v8a', 'system-images/android-38/google_apis/x86_64',
      ].map((id) => '  ' + id.replaceAll('/', sep) + '  | 1.0').join('\n');
      const result = Bun.spawnSync(['/bin/bash', '-c', parser], { env: { ...process.env, list } });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString().trim()).toBe('Installing platforms;android-37.2, build-tools;37.0.0, system-images;android-37.0;google_apis;arm64-v8a');
    }
  });

  test('Android virtual device: a per-user script (the shared image, AVD, ANDROID_HOME), no admin', async () => {
    const sys = new RecordingSystem(() => ok);
    await apply('pkg.android-emulator', sys, undefined, { role: 'standard' });
    const file = sys.calls.find((c) => c.startsWith('write '))!.slice('write '.length);
    expect(sys.calls).toContain(`${PATHS.bash} ${file}`);
    expect(sys.calls.some((c) => c.startsWith('(admin)'))).toBe(false);
    const script = (await sys.readFile(file))!;
    for (const part of ['SDK=/opt/android-sdk', '"$SDK/cmdline-tools/latest/bin/avdmanager" create avd -n maclab', 'export ANDROID_HOME=/opt/android-sdk'])
      expect(script).toContain(part);
    expect(Bun.spawnSync(['/bin/bash', '-n'], { stdin: new TextEncoder().encode(script) }).exitCode).toBe(0);
  });

  test('Android virtual device: the image path becomes the package id avdmanager wants', () => {
    const line = androidEmulatorScript().split('\n').find((l) => l.includes('create avd'))!;
    const key = /-k "(.*)"$/.exec(line)![1]!;
    const r = Bun.spawnSync(['/bin/bash', '-c', `image=system-images/android-36/google_apis/arm64-v8a/; printf '%s' "${key}"`]);
    expect(r.stdout.toString()).toBe('system-images;android-36;google_apis;arm64-v8a');
  });

  test('Android SDK: a failure reports sdkmanager\'s own error line (seen in the VM), not the "null" after it', async () => {
    const out = 'Loading local repository...\nError: Package path is not valid. Valid system image paths are:\nnull\n';
    const sys = new RecordingSystem(() => ok);
    sys.adminResult = { code: 1, stdout: out, stderr: '' };
    await expect(apply('pkg.android-sdk', sys)).rejects.toThrow('Error: Package path is not valid. Valid system image paths are:');
  });
});
