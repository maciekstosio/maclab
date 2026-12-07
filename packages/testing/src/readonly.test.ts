// Hybrid mode's guarantee: checks only need read-only commands, and ReadOnlySystem refuses everything else.
import { describe, expect, test } from 'bun:test';
import { ALL_STEPS, PATHS, isReadOnlyCommand, type StepContext } from '@maclab/core';
import { NodeSystem, ReadOnlySystem } from '@maclab/system-node';
import { RecordingSystem } from './systems';

/** A NodeSystem that must never actually run anything in these tests. */
class Tripwire extends NodeSystem {
  ran: string[] = [];
  constructor() {
    super({ admin: 'sudo' });
  }
  override async exec(cmd: string, args: string[]) {
    this.ran.push([cmd, ...args].join(' '));
    return { code: 0, stdout: '', stderr: '' };
  }
  override async writeFile(path: string) {
    this.ran.push(`write ${path}`);
  }
}

describe('every check is read-only', () => {
  for (const step of ALL_STEPS) {
    test(step.id, async () => {
      for (const preset of ['gui-host', 'secure'] as const) {
        for (const [runner, agent, role] of [['orca', 'create', 'admin'], ['t3code', 'self', 'standard'], [null, null, 'admin']] as const) {
          const sys = new RecordingSystem(() => undefined, {}, [PATHS.tailscaleApp]);
          const ctx: StepContext = { sys, choices: { preset, runner, agent }, role, log: () => {}, progress: () => {} };
          await step.check(ctx);
          for (const call of sys.calls) {
            const [cmd, ...args] = call.split(' ');
            expect({ call, readOnly: isReadOnlyCommand(cmd!, args, sys.home) }).toEqual({ call, readOnly: true });
          }
        }
      }
    });
  }
});

test('the allowlist has the role and agent account queries', () => {
  expect(isReadOnlyCommand(PATHS.id, ['-Gn'], '/Users/admin')).toBe(true);
  expect(isReadOnlyCommand(PATHS.dscl, ['.', '-read', '/Users/agent', 'UniqueID'], '/Users/admin')).toBe(true);
  expect(isReadOnlyCommand(PATHS.dseditgroup, ['-o', 'checkmember', '-m', 'agent', 'admin'], '/Users/admin')).toBe(true);
  // An agent account with another name.
  expect(isReadOnlyCommand(PATHS.dscl, ['.', '-read', '/Users/bot-1', 'UniqueID'], '/Users/admin')).toBe(true);
  expect(isReadOnlyCommand(PATHS.dseditgroup, ['-o', 'checkmember', '-m', 'bot-1', 'com.apple.access_ssh'], '/Users/admin')).toBe(true);
});

describe('the allowlist rejects changes', () => {
  test.each([
    [PATHS.pmset, ['-a', 'sleep', '0']],
    [PATHS.socketfilterfw, ['--setglobalstate', 'on']],
    [PATHS.defaults, ['-currentHost', 'write', 'com.apple.screensaver', 'idleTime', '-int', '0']],
    [PATHS.fdesetup, ['disable']],
    [PATHS.brew, ['install', 'gh']],
    [PATHS.codex, ['login']],
    ['/Users/admin/.local/bin/claude', ['auth', 'login']],
    [PATHS.launchctl, ['bootstrap', 'gui/501', '/x.plist']],
    [PATHS.ditto, ['-x', '-k', 'a.zip', '/Applications']],
    ['/bin/bash', ['-c', 'echo hi']],
    ['/usr/bin/open', ['-a', 'Tailscale; rm -rf ~']],
    [PATHS.dscl, ['.', '-create', '/Users/agent']],
    [PATHS.dscl, ['.', '-read', '/Users/someone', 'AuthenticationAuthority']],
    [PATHS.dscl, ['.', '-read', '/Users/../Groups/admin', 'UniqueID']],
    [PATHS.dseditgroup, ['-o', 'checkmember', '-m', 'agent;rm', 'admin']],
    [PATHS.dseditgroup, ['-o', 'checkmember', '-m', 'agent', 'wheel']],
    [PATHS.dseditgroup, ['-o', 'edit', '-a', 'agent', '-t', 'user', 'admin']],
    [PATHS.sysadminctl, ['-addUser', 'agent']],
    [PATHS.id, ['-u', 'agent']],
    [PATHS.brew, ['upgrade']],
    [PATHS.mise, ['upgrade']],
    [PATHS.defaults, ['write', PATHS.softwareUpdatePrefs, 'AutomaticallyInstallMacOSUpdates', '-bool', 'false']],
    [PATHS.defaults, ['read', '/etc/../Library/Keychains/x.app/Contents/Info', 'CFBundleExecutable']],
    [PATHS.defaults, ['read', '/Applications/../x.app/Contents/Info', 'CFBundleExecutable']],
    [PATHS.pgrep, ['-x', 'Orca;', 'kill']],
    [PATHS.pgrep, ['-f', 'Orca']],
    [PATHS.open, ['-a', '/Applications/Orca.app']],
    [PATHS.who, ['-a', 'x']],
  ])('%s %p', (cmd, args) => {
    expect(isReadOnlyCommand(cmd, args, '/Users/admin')).toBe(false);
  });
});

describe('ReadOnlySystem', () => {
  test('refuses changes without running them; allows reads', async () => {
    const inner = new Tripwire();
    const sys = new ReadOnlySystem(inner);
    expect((await sys.exec(PATHS.pmset, ['-a', 'sleep', '0'])).code).toBe(126);
    expect((await sys.execAsAdmin('rm -rf /')).code).toBe(126);
    await expect(sys.download('https://example.com/x', '/tmp/x')).rejects.toThrow();
    await expect(sys.writeFile(`${sys.home}/Library/LaunchAgents/x.plist`, 'x')).rejects.toThrow();
    await expect(sys.makeTempDir()).rejects.toThrow();
    await expect(sys.openUrl('file:///etc/passwd')).rejects.toThrow();
    expect(inner.ran).toEqual([]);
    expect(sys.refused.length).toBe(6);

    await sys.exec(PATHS.pmset, ['-g']);
    await sys.writeFile(`${sys.home}/.config/maclab/hybrid-state.json`, '{}');
    expect(inner.ran).toEqual([`${PATHS.pmset} -g`, `write ${sys.home}/.config/maclab/hybrid-state.json`]);
  });
});
