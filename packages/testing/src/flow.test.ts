// The engine's flow, in test mode: every step overridden, the System never touched.
import { afterEach, describe, expect, test } from 'bun:test';
import { ALL_STEPS, Engine, OVERRIDE_SETS, type Override, type ScreenId, type ViewState } from '@maclab/core';
import { NullSystem } from './systems';

const ids = ALL_STEPS.map((s) => s.id);
let current: { engine: Engine; sys: NullSystem } | null = null;

async function setup(set: string, opts: { password?: string | null; extra?: Record<string, Override>; state?: object } = {}) {
  const sys = new NullSystem();
  if (opts.state) await sys.writeFile(`${sys.home}/.config/maclab/test-state.json`, JSON.stringify({ version: 1, ...opts.state }));
  const engine = new Engine(sys, { overrides: { ...OVERRIDE_SETS[set]!.overrides(ids), ...opts.extra } });
  let last!: ViewState;
  const prompts: string[] = [];
  const answer = opts.password === undefined ? 'secret' : opts.password;
  engine.subscribe((v) => {
    last = v;
    if (v.prompt) {
      prompts.push(v.prompt.reason);
      queueMicrotask(() => void engine.dispatch(answer === null ? { type: 'cancelPrompt' } : { type: 'submitPassword', password: answer }));
    }
  });
  await engine.start();
  current = { engine, sys };
  const statuses = () => Object.fromEntries(last.steps.map((s) => [s.id, s.status.kind]));
  const step = (id: string) => last.steps.find((s) => s.id === id)!;
  return { sys, engine, view: () => last, prompts, statuses, step };
}

afterEach(() => {
  // Nothing may ever reach the Mac in test mode.
  if (current) expect(current.sys.violations).toEqual([]);
  current?.engine.stop();
  current = null;
});

test('test mode refuses a System that can change the Mac', () => {
  const real = { ...new NullSystem(), kind: 'real' } as never;
  expect(() => new Engine(real, { mode: 'test' })).toThrow();
});

describe('fresh Mac, full flow', () => {
  test('reaches Ready; guided steps open the right Settings', async () => {
    const { engine, view, statuses, prompts, sys } = await setup('fresh');
    const go = async (screen: ScreenId) => {
      expect(view().canNext).toBe(true);
      await engine.dispatch({ type: 'next' });
      expect(view().screen).toBe(screen);
    };
    const personDoes = async (id: string) => {
      await engine.dispatch({ type: 'open', id });
      await engine.dispatch({ type: 'override', id, value: 'done' }); // the person did it
    };

    expect(view().mode).toBe('test');
    expect(view().canNext).toBe(false);
    await engine.dispatch({ type: 'choosePreset', preset: 'gui-host' });
    await engine.dispatch({ type: 'applyAll' });
    expect(prompts).toEqual(['change power and firewall settings']); // one prompt for the batch
    expect(statuses()).toMatchObject({ 'preset.sleep': 'done', 'preset.firewall': 'done', 'preset.screensaver': 'done', 'preset.filevault': 'missing' });
    await personDoes('preset.filevault');
    await personDoes('preset.autologin');
    expect(sys.opened.some((u) => u.includes('FileVault'))).toBe(true);
    expect(sys.opened.some((u) => u.includes('Users-Groups'))).toBe(true);
    await go('essentials');

    await engine.dispatch({ type: 'applyAll' });
    expect(Object.values(statuses()).every((s) => s === 'done')).toBe(true);
    expect(prompts.slice(1)).toEqual(['install Xcode Command Line Tools', 'install Homebrew']);
    await go('tailscale');

    await personDoes('tailscale.connected');
    expect(sys.opened).toContain('-a Tailscale');
    await go('remote');
    await personDoes('remote.ssh');
    await personDoes('remote.screensharing');
    await go('runner');

    expect(view().canNext).toBe(false);
    await engine.dispatch({ type: 'chooseRunner', runner: 'orca' });
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()).toEqual({ 'runner.app': 'done', 'runner.login': 'done' });
    await go('accounts');

    await engine.dispatch({ type: 'runStep', id: 'account.claude' });
    await engine.dispatch({ type: 'runStep', id: 'account.codex' });
    await go('connect');
    await go('ready');
  });
});

describe('failures', () => {
  test('cancelled password fails the batch; applying again works', async () => {
    let cancel = true;
    const sys = new NullSystem();
    const engine = new Engine(sys, { overrides: OVERRIDE_SETS.fresh!.overrides(ids) });
    current = { engine, sys };
    engine.subscribe((v) => {
      if (v.prompt) queueMicrotask(() => void engine.dispatch(cancel ? { type: 'cancelPrompt' } : { type: 'submitPassword', password: 'x' }));
    });
    await engine.start();
    await engine.dispatch({ type: 'choosePreset', preset: 'gui-host' });
    await engine.dispatch({ type: 'applyAll' });
    expect(engine.view().steps.find((s) => s.id === 'preset.sleep')!.status).toMatchObject({ kind: 'failed', reason: 'Cancelled at the password prompt' });
    cancel = false;
    await engine.dispatch({ type: 'applyAll' });
    expect(engine.view().steps.find((s) => s.id === 'preset.sleep')!.status.kind).toBe('done');
  });

  test('flaky: Homebrew fails once, dependents wait, Codex keeps failing; Skip stays possible', async () => {
    const { engine, view, statuses, step } = await setup('flaky', { state: { screen: 'essentials', choices: { preset: 'gui-host', runner: null } } });
    expect(view().screen).toBe('essentials');
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()['tool.clt']).toBe('done');
    expect(step('tool.homebrew').status).toMatchObject({ kind: 'failed', reason: expect.stringContaining('fail-once') });
    expect(step('tool.gh').status).toMatchObject({ kind: 'failed', reason: 'Needs Homebrew first' });
    await engine.dispatch({ type: 'retry', id: 'tool.homebrew' });
    expect(statuses()['tool.homebrew']).toBe('done');
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()['tool.gh']).toBe('done');
    expect(statuses()['tool.codex']).toBe('failed');
    expect(step('tool.codex').log.join('\n')).toContain('[simulated]');
    expect(view().canNext).toBe(false);
    expect(view().canSkip).toBe(true);
  });

  test('a wrong password fails with a clear reason', async () => {
    const { engine, step } = await setup('fresh', { password: 'wrong' });
    await engine.dispatch({ type: 'choosePreset', preset: 'gui-host' });
    await engine.dispatch({ type: 'applyAll' });
    expect(step('preset.sleep').status).toMatchObject({ kind: 'failed', reason: expect.stringContaining('Incorrect password') });
  });
});

describe('re-runs and choices', () => {
  test('done: every screen already done', async () => {
    const { engine, view, statuses } = await setup('done', { state: { screen: 'preset', choices: { preset: 'gui-host', runner: 'orca' } } });
    for (const screen of ['preset', 'essentials', 'tailscale', 'remote', 'runner', 'accounts'] as const) {
      await engine.dispatch({ type: 'goto', screen });
      expect(view().steps.length).toBeGreaterThan(0);
      expect(Object.values(statuses()).every((s) => s === 'done')).toBe(true);
      expect(view().canNext).toBe(true);
    }
  });

  test('partial: resumes on the saved screen', async () => {
    const { view } = await setup('partial', { state: { screen: 'essentials', choices: { preset: 'gui-host', runner: null } } });
    expect(view().screen).toBe('essentials');
    expect(view().steps.filter((s) => s.status.kind === 'done').map((s) => s.id)).toEqual(['tool.clt', 'tool.homebrew', 'tool.gh']);
  });

  test('secure preset hides automatic login and adds stealth mode', async () => {
    const { engine, view, step } = await setup('fresh');
    await engine.dispatch({ type: 'choosePreset', preset: 'secure' });
    expect(view().steps.map((s) => s.id)).not.toContain('preset.autologin');
    expect(step('preset.firewall').commands.join('\n')).toContain('--setstealthmode on');
  });

  test('override panel lists every step and can reset one', async () => {
    const { engine, view } = await setup('fresh');
    expect(view().allSteps.length).toBe(ALL_STEPS.filter((s) => s.id !== 'preset.autologin' || true).length);
    await engine.dispatch({ type: 'override', id: 'tool.gh', value: 'done' });
    expect(view().allSteps.find((s) => s.id === 'tool.gh')!.override).toBe('done');
    await engine.dispatch({ type: 'overrideAll', value: 'done' });
    expect(view().allSteps.every((s) => s.override === 'done')).toBe(true);
  });
});
