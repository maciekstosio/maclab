// The engine's flow, in test mode: every step overridden, the System never touched.
import { afterEach, describe, expect, test } from 'bun:test';
import { ALL_STEPS, DASHBOARD, Engine, FLOW, OVERRIDE_SETS, type Intent, type Override, type Prompt, type Role, type ScreenId, type ViewState } from '@maclab/core';
import { NullSystem } from './systems';

const ids = ALL_STEPS.map((s) => s.id);
let current: { engine: Engine; sys: NullSystem } | null = null;

async function setup(
  set: string,
  opts: {
    password?: string | null;
    extra?: Record<string, Override>;
    state?: object;
    role?: Role;
    /** Answers every prompt (default: the password, or cancel when it is null). */
    answer?: (p: Prompt) => Intent;
  } = {},
) {
  const sys = new NullSystem();
  if (opts.state) await sys.writeFile(`${sys.home}/.config/maclab/test-state.json`, JSON.stringify({ version: 1, ...opts.state }));
  const engine = new Engine(sys, { overrides: { ...OVERRIDE_SETS[set]!.overrides(ids), ...opts.extra }, role: opts.role });
  let last!: ViewState;
  const prompts: string[] = [];
  const shown: Prompt[] = [];
  const password = opts.password === undefined ? 'secret' : opts.password;
  const answer =
    opts.answer ??
    ((p: Prompt): Intent =>
      password === null
        ? { type: 'cancelPrompt' }
        : p.kind === 'apple-id'
          ? { type: 'submitPassword', name: 'dev@example.com', password }
          : p.kind === 'code'
            ? { type: 'submitPassword', password: '123456' }
            : { type: 'submitPassword', password });
  engine.subscribe((v) => {
    last = v;
    if (v.prompt && v.prompt !== shown.at(-1)) {
      shown.push(v.prompt);
      prompts.push(v.prompt.reason);
      const p = v.prompt;
      queueMicrotask(() => void engine.dispatch(answer(p)));
    }
  });
  await engine.start();
  current = { engine, sys };
  const statuses = () => Object.fromEntries(last.steps.map((s) => [s.id, s.status.kind]));
  const step = (id: string) => last.steps.find((s) => s.id === id)!;
  return { sys, engine, view: () => last, prompts, shown, statuses, step };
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
    expect(prompts.slice(1)).toEqual(['install Xcode Command Line Tools', 'install Homebrew', 'install Tailscale']);
    await go('tailscale');

    await personDoes('tailscale.connected');
    expect(sys.opened).toContain('-a Tailscale');
    await go('remote');
    await personDoes('remote.ssh');
    await personDoes('remote.screensharing');
    await go('agent');

    // Not chosen yet: every screen is listed; a choice is needed to go on.
    expect(view().flow).toEqual(FLOW);
    expect(view().canNext).toBe(false);
    expect(view().canSkip).toBe(false);
    await engine.dispatch({ type: 'chooseAgent', agent: 'self' });
    expect(view().steps).toEqual([]);
    expect(view().flow).toEqual(['preset', 'essentials', 'tailscale', 'remote', 'agent', 'runner', 'accounts', 'connect', 'ready']);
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
    // The agent account step only applies once "create" is chosen; the runner's steps once a runner is.
    expect(view().allSteps.map((s) => s.id)).toEqual(ALL_STEPS.filter((s) => s.id !== 'account.agent' && !['runner.app', 'runner.login', 'doctor.runner-running'].includes(s.id)).map((s) => s.id));
    await engine.dispatch({ type: 'override', id: 'tool.gh', value: 'done' });
    expect(view().allSteps.find((s) => s.id === 'tool.gh')!.override).toBe('done');
    await engine.dispatch({ type: 'overrideAll', value: 'done' });
    expect(view().allSteps.every((s) => s.override === 'done')).toBe(true);
  });
});

describe('agent account (admin)', () => {
  const atAgent = { screen: 'agent', choices: { preset: 'gui-host', runner: null } };

  test('create: new password is checked (too short, mismatch), then the admin password; the flow ends at Ready', async () => {
    const answers: Intent[] = [
      { type: 'submitPassword', password: 'short', confirm: 'short' },
      { type: 'submitPassword', password: 'long-enough-1', confirm: 'long-enough-2' },
      { type: 'submitPassword', password: 'long-enough-1', confirm: 'long-enough-1' },
      { type: 'submitPassword', password: 'admin-secret' },
    ];
    const { engine, view, shown, step } = await setup('done', { state: atAgent, extra: { 'account.agent': 'missing' }, answer: () => answers.shift()! });
    expect(view().screen).toBe('agent');
    expect(view().role).toBe('admin');
    await engine.dispatch({ type: 'chooseAgent', agent: 'create' });
    expect(view().flow).toEqual(['preset', 'essentials', 'tailscale', 'remote', 'agent', 'ready']);
    expect(step('account.agent').status.kind).toBe('missing');
    expect(step('account.agent').commands[0]).toContain('-password <new password>');
    expect(view().canNext).toBe(false);

    await engine.dispatch({ type: 'applyAll' });
    expect(shown.map((p) => [p.kind, p.error ?? null])).toEqual([
      ['new-password', null],
      ['new-password', 'Use at least 8 characters.'],
      ['new-password', "The passwords don't match."],
      ['password', null],
    ]);
    expect(answers).toEqual([]);
    expect(step('account.agent').status.kind).toBe('done');
    await engine.dispatch({ type: 'next' });
    expect(view().screen).toBe('ready');
    await engine.dispatch({ type: 'back' });
    expect(view().screen).toBe('agent');
  });

  test('create: cancelling the new password fails the step; a wrong admin password too', async () => {
    let cancel = true;
    const { engine, step } = await setup('done', {
      state: atAgent,
      extra: { 'account.agent': 'missing' },
      answer: (p) =>
        cancel ? { type: 'cancelPrompt' } : p.kind === 'new-password' ? { type: 'submitPassword', password: 'abcdefgh', confirm: 'abcdefgh' } : { type: 'submitPassword', password: 'wrong' },
    });
    await engine.dispatch({ type: 'chooseAgent', agent: 'create' });
    await engine.dispatch({ type: 'applyAll' });
    expect(step('account.agent').status).toMatchObject({ kind: 'failed', reason: 'Cancelled at the password prompt' });
    cancel = false;
    await engine.dispatch({ type: 'retry', id: 'account.agent' });
    expect(step('account.agent').status).toMatchObject({ kind: 'failed', reason: expect.stringContaining('Incorrect password') });
  });

  test('who logs in after a restart: agent by default once created, changeable in the row', async () => {
    const { engine, view, step } = await setup('fresh', { state: { version: 2, screen: 'agent', choices: { preset: 'gui-host', runner: null, agent: 'self' } } });
    expect(view().steps.map((s) => s.id)).not.toContain('preset.autologin'); // self: nothing to choose
    await engine.dispatch({ type: 'chooseAgent', agent: 'create' });
    expect(step('preset.autologin').choice).toEqual({
      label: 'After a restart, log in as',
      options: [{ id: 'agent', label: 'agent' }, { id: 'me', label: 'admin (you)' }],
      value: 'agent',
    });
    expect(step('preset.autologin').goal).toBe('Logs in automatically as agent');
    await engine.dispatch({ type: 'choose', id: 'preset.autologin', value: 'nobody' }); // not an option: ignored
    expect(view().choices.loginAs).toBeNull();
    await engine.dispatch({ type: 'choose', id: 'preset.autologin', value: 'me' });
    expect(view().choices.loginAs).toBe('me');
    expect(step('preset.autologin').choice!.value).toBe('me');
    expect(step('preset.autologin').goal).toBe('Logs you in automatically');
    // Kept in state.json, and the Doctor shows the same choice.
    await engine.dispatch({ type: 'goto', screen: 'doctor' });
    expect(step('preset.autologin').choice!.value).toBe('me');
  });

  test('the agent account is named "agent" unless you pick another name', async () => {
    const { engine, view, step } = await setup('fresh', { state: { version: 2, screen: 'agent', choices: { preset: 'gui-host', runner: null, agent: 'create' } } });
    expect(step('account.agent').goal).toBe('Standard account "agent" exists');
    for (const bad of ['Bad Name', '1bot', 'root', '']) {
      await engine.dispatch({ type: 'nameAgent', name: bad });
      expect(view().choices.agentName).toBeNull();
      expect(view().message).toBeTruthy();
    }
    await engine.dispatch({ type: 'nameAgent', name: 'bot' });
    expect(view().choices.agentName).toBe('bot');
    expect(view().message).toBeNull();
    expect(step('account.agent').goal).toBe('Standard account "bot" exists');
    expect(step('account.agent').commands[0]).toContain('-addUser bot -fullName Bot');
    expect(step('preset.autologin').choice!.options[0]).toEqual({ id: 'agent', label: 'bot' });
    expect(step('preset.autologin').goal).toBe('Logs in automatically as bot');
    // Back to the default: stored as no choice.
    await engine.dispatch({ type: 'nameAgent', name: 'agent' });
    expect(view().choices.agentName).toBeNull();
  });

  test('only an admin names the agent account', async () => {
    const { engine, view } = await setup('fresh', { role: 'standard', state: { version: 2, screen: 'runner', choices: { preset: 'gui-host', runner: null, agent: 'create' } } });
    await engine.dispatch({ type: 'nameAgent', name: 'bot' });
    expect(view().choices.agentName).toBeNull();
  });

  test('old (version 1) progress files still load, with no agent choice', async () => {
    const { view } = await setup('done', { state: { screen: 'runner', choices: { preset: 'secure', runner: 'orca' } } });
    expect(view().screen).toBe('runner');
    expect(view().choices).toEqual({ preset: 'secure', runner: 'orca', agent: null, loginAs: null, agentName: null, packagesOff: null });
  });
});

describe('standard user', () => {
  test('walks only the per-user part; machine-wide screens are greyed until Unlock', async () => {
    const { engine, view, step, statuses, shown } = await setup('fresh', {
      role: 'standard',
      answer: (p) => ({ type: 'submitPassword', password: shown.filter((x) => x.kind === 'admin-login').length === 1 ? 'wrong' : 'pw', name: p.kind === 'admin-login' ? 'admin' : undefined }),
    });
    expect(view().role).toBe('standard');
    expect(view().flow).toEqual(['runner', 'accounts', 'connect', 'ready']);
    expect(view().managedScreens).toEqual(['preset', 'essentials', 'tailscale', 'remote']);
    expect(view().screen).toBe('runner');
    expect(view().unlockedAs).toBeNull();

    // The agent screen is admin-only: going there lands on the first screen.
    await engine.dispatch({ type: 'goto', screen: 'agent' });
    expect(view().screen).toBe('runner');
    await engine.dispatch({ type: 'chooseRunner', runner: 'orca' });
    expect(step('runner.app').managed).toBe(false);
    expect(step('runner.app').commands.join('\n')).toContain('/Users/admin/Applications');

    // Essentials: Homebrew things are managed; Claude Code (per user) is not.
    await engine.dispatch({ type: 'goto', screen: 'essentials' });
    expect(view().screen).toBe('essentials');
    expect(step('tool.gh').managed).toBe(true);
    expect(step('tool.homebrew').managed).toBe(true);
    expect(step('tool.claude').managed).toBe(false);
    expect(view().canSkip).toBe(false);
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()).toMatchObject({ 'tool.claude': 'done', 'tool.gh': 'missing', 'tool.homebrew': 'missing' });
    await engine.dispatch({ type: 'runStep', id: 'tool.gh' });
    expect(view().message).toContain('Unlock');
    expect(statuses()['tool.gh']).toBe('missing');

    // Unlock: a wrong password keeps the prompt open with a reason; the right one unlocks.
    await engine.dispatch({ type: 'unlock' });
    expect(shown.map((p) => [p.kind, p.error ?? null])).toEqual([
      ['admin-login', null],
      ['admin-login', 'Incorrect name or password (simulated)'],
    ]);
    expect(view().unlockedAs).toBe('admin');
    expect(step('tool.gh').managed).toBe(false);
    expect(step('tool.gh').commands[0]).toContain("sudo -H -u <Homebrew's owner>");
    await engine.dispatch({ type: 'applyAll' });
    expect(Object.values(statuses()).every((s) => s === 'done')).toBe(true);
    expect(shown.length).toBe(2); // unlocked: no more password prompts

    // The preset admin batch runs unlocked too.
    await engine.dispatch({ type: 'goto', screen: 'preset' });
    await engine.dispatch({ type: 'choosePreset', preset: 'gui-host' });
    await engine.dispatch({ type: 'applyAll' });
    expect(statuses()).toMatchObject({ 'preset.sleep': 'done', 'preset.firewall': 'done' });
    expect(shown.length).toBe(2);

    // Next from a machine-wide screen leads back into the wizard.
    await engine.dispatch({ type: 'next' });
    expect(view().screen).toBe('runner');
  });

  test('cancelling Unlock leaves things managed', async () => {
    // A saved machine-wide screen isn't resumed: standard users start in their wizard.
    const { engine, view, step } = await setup('fresh', { role: 'standard', password: null, state: { screen: 'essentials', choices: { preset: null, runner: null } } });
    expect(view().screen).toBe('runner');
    await engine.dispatch({ type: 'goto', screen: 'essentials' });
    await engine.dispatch({ type: 'unlock' });
    expect(view().unlockedAs).toBeNull();
    expect(step('tool.gh').managed).toBe(true);
  });

  test('a saved admin-only screen falls back to the first screen', async () => {
    const { view } = await setup('fresh', { role: 'standard', state: { screen: 'agent', choices: { preset: null, runner: null } } });
    expect(view().screen).toBe('runner');
  });
});

describe('dashboard', () => {
  const STATE = '/Users/admin/.config/maclab/test-state.json';
  const done = { screen: 'ready', choices: { preset: 'gui-host', runner: 'orca', agent: 'self' } };

  test('finishing the wizard saves setupDone (state v3) and opens the Doctor, now and next time', async () => {
    const { engine, view, sys } = await setup('done', { state: done });
    expect(view().screen).toBe('ready');
    expect(view().setupDone).toBe(false);
    expect(view().canNext).toBe(true);
    await engine.dispatch({ type: 'next' });
    expect(view().screen).toBe('doctor');
    expect(view().setupDone).toBe(true);
    expect(view().dashboard).toEqual(DASHBOARD);
    // No Next / Skip on the dashboard; the wizard stays reachable.
    expect(view().canNext).toBe(false);
    expect(view().canSkip).toBe(false);
    await engine.dispatch({ type: 'goto', screen: 'essentials' });
    expect(view().screen).toBe('essentials');
    const saved = JSON.parse((await sys.readFile(STATE))!);
    expect(saved).toMatchObject({ version: 3, setupDone: true, screen: 'essentials' });

    const again = new Engine(sys, { overrides: OVERRIDE_SETS.done!.overrides(ids) });
    await again.start();
    expect(again.view().screen).toBe('doctor');
    again.stop();
  });

  test('version 2 files load with setup not done: resume in the wizard', async () => {
    const { view } = await setup('done', { state: { version: 2, ...done } });
    expect(view().screen).toBe('ready');
    expect(view().setupDone).toBe(false);
  });

  test('Doctor: its own items first, then setup steps that should still hold; Fix all fixes what maclab can', async () => {
    const { engine, view, step, statuses } = await setup('fresh', { state: { version: 3, setupDone: true, ...done } });
    expect(view().screen).toBe('doctor');
    const shown = view().steps.map((s) => s.id);
    expect(shown.slice(0, 4)).toEqual(['doctor.sessions', 'doctor.disk', 'doctor.runner-running', 'doctor.autoupdate']);
    for (const id of ['preset.sleep', 'preset.firewall', 'tool.homebrew', 'tool.gh', 'tailscale.connected', 'remote.ssh', 'remote.screensharing', 'runner.app', 'runner.login', 'account.claude', 'account.codex'])
      expect(shown).toContain(id);
    for (const id of ['account.agent', 'update.brew']) expect(shown).not.toContain(id);
    expect(step('doctor.sessions').status.kind).toBe('done'); // informational: fine in every set
    expect(step('preset.sleep').screen).toBe('preset');

    await engine.dispatch({ type: 'applyAll' });
    // Auto items are fixed (one password prompt for the admin settings); guided, action and info ones are left.
    expect(statuses()).toMatchObject({
      'preset.sleep': 'done',
      'doctor.autoupdate': 'done',
      'tool.gh': 'done',
      'runner.app': 'done',
      'doctor.runner-running': 'done',
      'remote.ssh': 'missing',
      'account.claude': 'missing',
      'doctor.disk': 'missing',
    });
  });

  test('Updates: nothing runs until pressed; Upgrade all runs that one', async () => {
    const { engine, view, step, statuses } = await setup('fresh', { state: { version: 3, setupDone: true, ...done }, extra: { 'tool.mise': 'done' } });
    await engine.dispatch({ type: 'goto', screen: 'updates' });
    expect(view().steps.map((s) => s.id)).toEqual(['update.brew', 'update.mise-shared', 'update.mise']);
    expect(view().canNext).toBe(false);
    await engine.dispatch({ type: 'applyAll' });
    expect(Object.values(statuses())).toEqual(['missing', 'missing', 'missing']);
    await engine.dispatch({ type: 'runStep', id: 'update.mise' });
    expect(statuses()['update.mise']).toBe('done');
    expect(step('update.mise').log.join('\n')).toContain('[simulated] $ /opt/homebrew/bin/mise upgrade <your tools>');
  });

  test('agent account: a sign-in whose tool is missing opens Essentials, and going back returns to Accounts', async () => {
    const { engine, view, step } = await setup('fresh', { role: 'standard' });
    await engine.dispatch({ type: 'chooseRunner', runner: 'orca' });
    await engine.dispatch({ type: 'goto', screen: 'accounts' });

    // Claude Code is this account's own: no administrator needed.
    await engine.dispatch({ type: 'runStep', id: 'account.claude' });
    expect(view().screen).toBe('essentials');
    expect(view().message).toBe('Install Claude Code here. Then go back to log in.');
    await engine.dispatch({ type: 'applyAll' });
    expect(step('tool.claude').status.kind).toBe('done');
    await engine.dispatch({ type: 'next' });
    expect(view().screen).toBe('accounts');
    await engine.dispatch({ type: 'runStep', id: 'account.claude' });
    expect(view().screen).toBe('accounts');
    expect(step('account.claude').status.kind).toBe('done');

    // Codex is shared: an administrator installs it.
    await engine.dispatch({ type: 'runStep', id: 'account.codex' });
    expect(view().screen).toBe('essentials');
    expect(view().message).toBe('Unlock, then install Codex here. Then go back to log in.');

    // Going elsewhere forgets it: back leads into the wizard as usual.
    await engine.dispatch({ type: 'goto', screen: 'tailscale' });
    await engine.dispatch({ type: 'back' });
    expect(view().screen).toBe('runner');
  });

  test('admin who handed the runner to an agent account: no runner or logins on their Doctor', async () => {
    const { engine, view } = await setup('fresh', { state: { version: 3, setupDone: true, screen: 'ready', choices: { preset: 'gui-host', runner: null, agent: 'create' } } });
    await engine.dispatch({ type: 'goto', screen: 'doctor' });
    const shown = view().steps.map((s) => s.id);
    expect(shown).toContain('tool.claude');
    for (const id of ['runner.app', 'runner.login', 'account.claude', 'doctor.runner-running']) expect(shown).not.toContain(id);
  });

  test('standard user: machine-wide items are managed on the Doctor and Updates; per-user ones are not', async () => {
    const { engine, step } = await setup('fresh', { role: 'standard', state: { version: 3, setupDone: true, ...done } });
    expect(step('preset.sleep').managed).toBe(true);
    expect(step('doctor.autoupdate').managed).toBe(true);
    expect(step('tool.gh').managed).toBe(true);
    expect(step('doctor.runner-running').managed).toBe(false);
    expect(step('account.claude').managed).toBe(false);
    await engine.dispatch({ type: 'goto', screen: 'updates' });
    expect(step('update.brew').managed).toBe(true);
    expect(step('update.mise').managed).toBe(false);
    expect(step('update.mise-shared').managed).toBe(true);
    expect(step('update.brew').commands[0]).toContain("sudo -H -u <Homebrew's owner> /opt/homebrew/bin/brew upgrade");
  });
});

describe('packages', () => {
  const done = { version: 3, screen: 'doctor', choices: { preset: 'gui-host', runner: 'orca', agent: 'self' }, setupDone: true };
  // Homebrew and mise installed, no packages yet.
  const noPackages = Object.fromEntries(ids.filter((id) => id.startsWith('pkg.')).map((id) => [id, 'missing' as Override]));

  test('grouped Mobile → AI, everything ticked; Install selected installs only the ticked ones, and the choice is kept', async () => {
    const { engine, view, step, sys } = await setup('done', { state: done, extra: noPackages });
    await engine.dispatch({ type: 'goto', screen: 'packages' });
    expect(view().dashboard).toEqual(['doctor', 'packages', 'updates']);
    expect([...new Set(view().steps.map((s) => s.group))]).toEqual(['Mobile', 'Web', 'Backend', 'AI']);
    expect(view().steps.every((s) => s.selected === true)).toBe(true);
    await engine.dispatch({ type: 'togglePackage', id: 'pkg.ollama' });
    await engine.dispatch({ type: 'togglePackage', id: 'pkg.redis' });
    await engine.dispatch({ type: 'togglePackage', id: 'pkg.redis' }); // ticked again
    expect(step('pkg.ollama').selected).toBe(false);
    expect(view().choices.packagesOff).toEqual(['pkg.ollama']);
    await engine.dispatch({ type: 'applyAll' });
    expect(step('pkg.ollama').status.kind).toBe('missing');
    expect(view().steps.filter((s) => s.id !== 'pkg.ollama').every((s) => s.status.kind === 'done')).toBe(true);
    // Saved with the other choices.
    expect(JSON.parse((await sys.readFile(`${sys.home}/.config/maclab/test-state.json`))!).choices.packagesOff).toEqual(['pkg.ollama']);
  });

  test('only package rows can be ticked; other steps have no tick', async () => {
    const { engine, view, step } = await setup('fresh', { state: done });
    await engine.dispatch({ type: 'togglePackage', id: 'tool.gh' });
    expect(view().choices.packagesOff ?? null).toBeNull();
    expect(step('tool.gh').selected).toBeNull();
  });

  test('a standard user: shared items (Homebrew, mise, the Android SDK) are managed by admin; Rust and the virtual device are theirs', async () => {
    const { engine, step } = await setup('done', { role: 'standard', state: done, extra: { ...noPackages, 'pkg.android-sdk': 'done' } });
    await engine.dispatch({ type: 'goto', screen: 'packages' });
    for (const id of ['pkg.node', 'pkg.java', 'pkg.cocoapods', 'pkg.android-sdk']) expect(step(id).managed).toBe(true);
    for (const id of ['pkg.rust', 'pkg.android-emulator']) expect(step(id).managed).toBe(false);
    await engine.dispatch({ type: 'applyAll' });
    expect(step('pkg.rust').status.kind).toBe('done');
    expect(step('pkg.android-emulator').status.kind).toBe('done');
    expect(step('pkg.node').status.kind).toBe('missing');
    expect(step('pkg.cocoapods').status.kind).toBe('missing');
  });
});
