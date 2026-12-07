// What each install would run, recorded instead of executed.
import { describe, expect, test } from 'bun:test';
import { ALL_STEPS, PATHS, latestCltLabel, parseLatestMacYml, type Choices, type StepContext } from '@maclab/core';
import { fixture } from './fixtures';
import { RecordingSystem } from './systems';

const PAGES = {
  'Homebrew/brew/releases/latest': fixture('github-homebrew-latest').stdout,
  'stablyai/orca/releases/latest/download/latest-mac.yml': fixture('orca-latest-mac').stdout,
  'pingdotgg/t3code/releases/latest/download/latest-mac.yml': fixture('t3code-latest-mac').stdout,
};

async function apply(id: string, sys: RecordingSystem, choices: Choices = { preset: 'gui-host', runner: null }) {
  const step = ALL_STEPS.find((s) => s.id === id)!;
  const log: string[] = [];
  const ctx: StepContext = { sys, choices, log: (l) => log.push(l), progress: () => {} };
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
    ['tool.tailscale', 'install --cask tailscale-app'],
    ['tool.codex', 'install --cask codex'],
  ])('%s runs brew %s', async (id, args) => {
    const sys = new RecordingSystem(() => ok);
    await apply(id, sys);
    expect(sys.calls).toEqual([`${PATHS.brew} ${args}`]);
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
    await apply('runner.app', sys, { preset: 'gui-host', runner });
    const dl = sys.calls.find((c) => c.startsWith('download'))!;
    expect(dl).toContain(`/releases/latest/download/${file.url}`);
    expect(sys.calls.some((c) => c.startsWith('sha512'))).toBe(true);
    expect(sys.calls.at(-1)).toMatch(new RegExp(`^${PATHS.ditto} -x -k .*${file.url.replace(/\./g, '\\.')} /Applications$`));
  });

  test('checksum mismatch stops before installing', async () => {
    const sys = new RecordingSystem(() => ok, PAGES);
    sys.sha = 'not-the-right-hash';
    await expect(apply('runner.app', sys, { preset: 'gui-host', runner: 'orca' })).rejects.toThrow('Checksum mismatch');
    expect(sys.calls.some((c) => c.startsWith(PATHS.ditto))).toBe(false);
  });

  test('open at login: writes a LaunchAgent that opens the app, and loads it', async () => {
    const sys = new RecordingSystem((cmd) => (cmd === PATHS.id ? { code: 0, stdout: '501\n', stderr: '' } : ok));
    await apply('runner.login', sys, { preset: 'gui-host', runner: 't3code' });
    const plist = sys.files.get('/Users/admin/Library/LaunchAgents/dev.maclab.runner.plist')!;
    expect(plist).toContain('<string>/Applications/T3 Code.app</string>');
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(sys.calls).toContain(`${PATHS.launchctl} bootstrap gui/501 /Users/admin/Library/LaunchAgents/dev.maclab.runner.plist`);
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
