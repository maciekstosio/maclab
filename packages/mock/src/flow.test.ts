import { describe, expect, test } from 'bun:test';
import { createMock } from '@maclab/mock';
import { Engine, parseLatestMacYml, type ScreenId, type ViewState } from '@maclab/core';

/** An engine over a mock scenario, instant timing, auto-answering password prompts. */
async function setup(scenario: string, password: string | null = 'secret') {
  const sys = createMock(scenario, { speed: 0 });
  const engine = new Engine(sys, { scenario, pollMs: 0 });
  let last!: ViewState;
  const prompts: string[] = [];
  engine.subscribe((v) => {
    last = v;
    if (v.prompt) {
      prompts.push(v.prompt.reason);
      queueMicrotask(() =>
        void engine.dispatch(password === null ? { type: 'cancelPrompt' } : { type: 'submitPassword', password }),
      );
    }
  });
  await engine.start();
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const statuses = () => Object.fromEntries(last.steps.map((s) => [s.id, s.status.kind]));
  return { sys, engine, view: () => last, prompts, tick, statuses };
}

describe('fresh Mac, full flow', () => {
  test('reaches Ready with everything done', async () => {
    const { engine, view, tick, statuses, prompts } = await setup('fresh');
    const go = async (screen: ScreenId) => {
      expect(view().canNext).toBe(true);
      await engine.dispatch({ type: 'next' });
      expect(view().screen).toBe(screen);
    };

    // Preset
    expect(view().screen).toBe('preset');
    expect(view().canNext).toBe(false);
    await engine.dispatch({ type: 'choosePreset', preset: 'gui-host' });
    await engine.dispatch({ type: 'applyAll' });
    expect(prompts.length).toBe(1); // one prompt for all admin steps
    expect(statuses()).toMatchObject({
      'preset.sleep': 'done',
      'preset.autorestart': 'done',
      'preset.firewall': 'done',
      'preset.screensaver': 'done',
      'preset.filevault': 'missing',
    });
    await engine.dispatch({ type: 'open', id: 'preset.filevault' });
    await tick();
    await engine.dispatch({ type: 'open', id: 'preset.autologin' });
    await tick();
    await engine.dispatch({ type: 'refresh' });
    expect(statuses()['preset.autologin']).toBe('done');
    await go('essentials');

    // Essentials
    await engine.dispatch({ type: 'applyAll' });
    expect(Object.values(statuses()).every((s) => s === 'done')).toBe(true);
    await go('tailscale');

    await engine.dispatch({ type: 'open', id: 'tailscale.connected' });
    await tick();
    await engine.dispatch({ type: 'refresh' });
    await go('remote');

    await engine.dispatch({ type: 'open', id: 'remote.ssh' });
    await tick();
    await engine.dispatch({ type: 'open', id: 'remote.screensharing' });
    await tick();
    await engine.dispatch({ type: 'refresh' });
    await go('runner');

    expect(view().canNext).toBe(false);
    await engine.dispatch({ type: 'chooseRunner', runner: 'orca' });
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()).toEqual({ 'runner.app': 'done', 'runner.login': 'done' });
    await go('accounts');

    await engine.dispatch({ type: 'runStep', id: 'account.claude' });
    await engine.dispatch({ type: 'runStep', id: 'account.codex' });
    await go('connect');
    expect(view().connect.tailscaleName).toBe('mac-mini.tail1234.ts.net');
    expect(view().connect.tailscaleIp).toBe('100.101.102.103');
    await go('ready');
    engine.stop();
  });
});

describe('flaky', () => {
  test('cancelled password fails the batch; retry succeeds', async () => {
    const { engine, statuses } = await setup('flaky');
    await engine.dispatch({ type: 'choosePreset', preset: 'gui-host' });
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()['preset.sleep']).toBe('failed');
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()['preset.sleep']).toBe('done');
    engine.stop();
  });

  test('Homebrew download fails twice then installs; Codex keeps failing; dependents wait', async () => {
    const { engine, view, statuses } = await setup('flaky');
    await engine.dispatch({ type: 'goto', screen: 'essentials' });
    // First admin prompt (Command Line Tools) is cancelled.
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()['tool.clt']).toBe('failed');
    expect(view().steps.find((s) => s.id === 'tool.homebrew')!.status).toMatchObject({
      kind: 'failed',
      reason: 'Needs Xcode Command Line Tools first',
    });
    await engine.dispatch({ type: 'retry', id: 'tool.clt' });
    expect(statuses()['tool.clt']).toBe('done');
    // Homebrew's download fails twice.
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()['tool.homebrew']).toBe('failed');
    const gh = view().steps.find((s) => s.id === 'tool.gh')!;
    expect(gh.status).toMatchObject({ kind: 'failed', reason: 'Needs Homebrew first' });
    await engine.dispatch({ type: 'retry', id: 'tool.homebrew' });
    expect(statuses()['tool.homebrew']).toBe('failed');
    await engine.dispatch({ type: 'retry', id: 'tool.homebrew' });
    expect(statuses()['tool.homebrew']).toBe('done');
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()['tool.gh']).toBe('done');
    expect(statuses()['tool.codex']).toBe('failed');
    expect(view().canNext).toBe(false);
    expect(view().canSkip).toBe(true);
    const codex = view().steps.find((s) => s.id === 'tool.codex')!;
    expect(codex.log.join('\n')).toContain('simulated failure');
    engine.stop();
  });
});

describe('re-run', () => {
  test('done scenario: every screen is already done', async () => {
    const { engine, view, statuses } = await setup('done');
    for (const screen of ['preset', 'essentials', 'tailscale', 'remote', 'runner', 'accounts'] as const) {
      await engine.dispatch({ type: 'goto', screen });
      expect(view().steps.length).toBeGreaterThan(0);
      expect(Object.values(statuses()).every((s) => s === 'done')).toBe(true);
      expect(view().canNext).toBe(true);
    }
    engine.stop();
  });

  test('resumes on the saved screen', async () => {
    const { view, engine } = await setup('partial');
    expect(view().screen).toBe('essentials');
    expect(view().choices.preset).toBe('gui-host');
    engine.stop();
  });

  test('secure preset hides automatic login and wants FileVault on', async () => {
    const { view, statuses, engine } = await setup('secure');
    expect(view().steps.map((s) => s.id)).not.toContain('preset.autologin');
    expect(statuses()['preset.filevault']).toBe('done');
    expect(view().steps.find((s) => s.id === 'preset.firewall')!.commands.join('\n')).toContain('--setstealthmode on');
    engine.stop();
  });
});

describe('offline', () => {
  test('runner download fails with a readable reason', async () => {
    const { engine, view } = await setup('offline');
    await engine.dispatch({ type: 'goto', screen: 'runner' });
    await engine.dispatch({ type: 'chooseRunner', runner: 't3code' });
    await engine.dispatch({ type: 'applyAll' });
    const app = view().steps.find((s) => s.id === 'runner.app')!;
    expect(app.status).toMatchObject({ kind: 'failed', reason: expect.stringContaining('offline') });
    engine.stop();
  });
});

test('parses electron-builder latest-mac.yml', () => {
  const yml = `version: 1.4.292
files:
  - url: Orca-1.4.292-mac.zip
    sha512: AAA==
    size: 277098767
  - url: Orca-1.4.292-arm64-mac.zip
    sha512: BBB==
    size: 269489166
path: Orca-1.4.292-mac.zip
sha512: AAA==
releaseDate: '2026-12-06T11:00:34.000Z'
`;
  const m = parseLatestMacYml(yml);
  expect(m.version).toBe('1.4.292');
  expect(m.files).toEqual([
    { url: 'Orca-1.4.292-mac.zip', sha512: 'AAA==', size: 277098767 },
    { url: 'Orca-1.4.292-arm64-mac.zip', sha512: 'BBB==', size: 269489166 },
  ]);
  expect(parseLatestMacYml("version: '0.1.14'\nfiles: []\n").version).toBe('0.1.14');
});
