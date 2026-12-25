import { agentSteps, detectRole } from './steps/agent';
import { accountSteps, runnerSteps } from './steps/runner';
import { essentialSteps } from './steps/essentials';
import { guidedSteps, tailscaleStatus } from './steps/guided';
import { presetSteps } from './steps/preset';
import { packageSteps } from './steps/packages';
import { doctorSteps } from './steps/doctor';
import { updateSteps } from './steps/updates';
import type {
  CheckResult,
  Choices,
  ConnectInfo,
  Intent,
  Mode,
  Override,
  Prompt,
  PromptAnswer,
  Role,
  ScreenId,
  StepContext,
  StepDef,
  StepStatus,
  StepView,
  System,
  ViewState,
} from './types';
import { DASHBOARD, FLOW, MACHINE_SCREENS, MIN_PASSWORD_LENGTH, OVERRIDES, SCREEN_TITLES } from './types';
import { AGENT_ACCOUNT, accountNameError } from './util';

export const ALL_STEPS: StepDef[] = [
  ...presetSteps,
  ...essentialSteps,
  ...guidedSteps,
  ...agentSteps,
  ...runnerSteps,
  ...accountSteps,
  ...doctorSteps,
  ...packageSteps,
  ...updateSteps,
];

/** Shown on this screen: its own, or also shown there (`alsoOn`). */
export const onScreen = (s: StepDef, screen: ScreenId, choices: Choices) =>
  s.screen === screen || !!(typeof s.alsoOn === 'function' ? s.alsoOn(choices) : s.alsoOn)?.includes(screen);

/**
 * The wizard for a role and its choices:
 *   admin + create:  machine-wide screens, then the agent account; agent does the rest at its login.
 *   admin + self (or not chosen yet): everything, in this account.
 *   standard:        the per-user part only.
 */
export function flowFor(role: Role, choices: Pick<Choices, 'agent'>): ScreenId[] {
  if (role === 'standard') return ['runner', 'accounts', 'connect', 'ready'];
  if (choices.agent === 'create') return [...MACHINE_SCREENS, 'agent', 'ready'];
  return FLOW;
}

/** Steps after the ones they depend on (the Doctor mixes screens: "runner is running" is listed before the runner). Otherwise in order. */
export function dependencyOrder(steps: StepDef[]): StepDef[] {
  const out: StepDef[] = [];
  const visit = (s: StepDef, seen: Set<string>) => {
    if (out.includes(s) || seen.has(s.id)) return;
    seen.add(s.id);
    for (const d of s.dependsOn ?? []) {
      const dep = steps.find((x) => x.id === d);
      if (dep) visit(dep, seen);
    }
    out.push(s);
  };
  for (const s of steps) visit(s, new Set());
  return out;
}

/** Needs administrator rights: admin batches, password installs and Homebrew. */
export const needsAdmin = (s: StepDef) => !!s.admin || !!s.password || !!s.brew;

const EMPTY_CHOICES: Choices = { preset: null, runner: null, agent: null, loginAs: null, agentName: null, packagesOff: null };

/** Who is logged in is informational: it always reads as fine, so every set has it done. */
const ALWAYS_DONE = ['doctor.sessions'];
const withInfo = (o: Record<string, Override>) => ({ ...o, ...Object.fromEntries(ALWAYS_DONE.filter((id) => id in o).map((id) => [id, 'done' as Override])) });

/** Named override sets: `--as <name>`. */
export const OVERRIDE_SETS: Record<string, { description: string; overrides: (ids: string[]) => Record<string, Override> }> = {
  fresh: {
    description: 'Every step reads as not done.',
    overrides: (ids) => withInfo(Object.fromEntries(ids.map((id) => [id, 'missing' as Override]))),
  },
  done: {
    description: 'Every step reads as done (a re-run).',
    overrides: (ids) => Object.fromEntries(ids.map((id) => [id, 'done' as Override])),
  },
  partial: {
    description: 'Preset applied; Command Line Tools, Homebrew and gh installed; plenty of disk, macOS up to date; the rest not done.',
    overrides: (ids) =>
      withInfo(
        Object.fromEntries(
          ids.map((id) => [
            id,
            (id.startsWith('preset.') || ['tool.clt', 'tool.homebrew', 'tool.gh', 'doctor.disk'].includes(id) ? 'done' : 'missing') as Override,
          ]),
        ),
      ),
  },
  flaky: {
    description: 'Everything not done; Homebrew and its upgrade fail once, Codex and the runner always fail.',
    overrides: (ids) => ({
      ...withInfo(Object.fromEntries(ids.map((id) => [id, 'missing' as Override]))),
      'tool.homebrew': 'fail-once',
      'tool.codex': 'fail',
      'runner.app': 'fail',
      'update.brew': 'fail-once',
    }),
  },
};

/** 3: setupDone. 2: choices.agent. Versions 1–2 still load (agent not chosen, setup not done). */
const STATE_VERSION = 3;
const LOG_LIMIT = 200;

/** 2026-12-07_10-47-28 (UTC): sortable, safe in paths. */
function logStamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
}

interface Saved {
  version: number;
  screen: ScreenId;
  choices: Choices;
  setupDone?: boolean;
}

export interface EngineOptions {
  /** hybrid/test: applies are simulated and overrides apply. Default: from the System's kind. */
  mode?: Mode;
  overrides?: Record<string, Override>;
  /** Who runs maclab. Default: `id -Gn` (real/hybrid), admin in test mode. */
  role?: Role;
  /** Simulated timing: 1 realistic, 0 instant. */
  speed?: number;
  /** Re-check guided/action steps while their screen is visible. 0 disables. */
  pollMs?: number;
  steps?: StepDef[];
}

export class Engine {
  readonly mode: Mode;
  private screen: ScreenId = 'preset';
  private choices: Choices = { ...EMPTY_CHOICES };
  /** The wizard was finished once: open on the Doctor. */
  private setupDone = false;
  private role: Role = 'admin';
  private readonly roleOption: Role | undefined;
  /** Standard user: the administrator whose name + password unlocked admin work. */
  private unlockedAs: string | null = null;
  private status = new Map<string, StepStatus>();
  private real = new Map<string, CheckResult>();
  private overrides = new Map<string, Override>();
  private logs = new Map<string, string[]>();
  /** Real mode: ~/Library/Logs/maclab/<run>/, created on the first write. */
  private logDir: string | null = null;
  private logWrites: Promise<void> = Promise.resolve();
  /** Steps whose install is in progress (session.log records how each ends). */
  private readonly applying = new Set<string>();
  private busy = false;
  private prompt: Prompt | null = null;
  private promptResolve: ((v: PromptAnswer | null) => void) | null = null;
  private message: string | null = null;
  private connect: ConnectInfo = { tailscaleName: null, tailscaleIp: null };
  private listeners = new Set<(v: ViewState) => void>();
  private pollToken = 0;
  /** The screen a sign-in sent the person away from (sendToInstall). */
  private returnTo: ScreenId | null = null;
  private stopped = false;
  private readonly steps: StepDef[];
  private readonly pollMs: number;
  private readonly speed: number;

  constructor(
    private readonly sys: System,
    opts: EngineOptions = {},
  ) {
    this.mode = opts.mode ?? (sys.kind === 'real' ? 'real' : sys.kind === 'readonly' ? 'hybrid' : 'test');
    if (this.mode === 'real' && sys.kind !== 'real') throw new Error('real mode needs a real System');
    if (this.mode !== 'real' && sys.kind === 'real') throw new Error(`${this.mode} mode must not get a System that changes the Mac`);
    this.steps = opts.steps ?? ALL_STEPS;
    this.pollMs = opts.pollMs ?? (this.mode === 'test' ? 0 : 3000);
    this.speed = opts.speed ?? (this.mode === 'test' ? 0 : 1);
    this.roleOption = opts.role;
    if (opts.role) this.role = opts.role;
    for (const [id, v] of Object.entries(opts.overrides ?? {})) this.setOverride(id, v);
    if (this.mode === 'real') sys.setPasswordProvider?.((reason) => this.askPassword(reason));
  }

  get simulated(): boolean {
    return this.mode !== 'real';
  }

  // ── public API ────────────────────────────────────────────────

  async start(): Promise<void> {
    this.role = this.roleOption ?? (this.mode === 'test' ? 'admin' : await detectRole(this.sys));
    const saved = await this.load();
    if (saved) {
      this.screen = saved.screen;
      this.choices = { ...EMPTY_CHOICES, ...saved.choices };
      this.setupDone = !!saved.setupDone;
    }
    // After setup: the Doctor. Before: resume inside this user's wizard, or start at its first screen.
    if (this.setupDone) this.screen = DASHBOARD[0]!;
    else if (!saved || !this.flow.includes(this.screen)) this.screen = this.flow[0]!;
    if (this.simulated) await this.checkAll();
    await this.enter(this.screen);
  }

  stop(): void {
    this.stopped = true;
    this.pollToken++;
    this.listeners.clear();
    this.promptResolve?.(null);
  }

  subscribe(fn: (v: ViewState) => void): () => void {
    this.listeners.add(fn);
    fn(this.view());
    return () => this.listeners.delete(fn);
  }

  get flow(): ScreenId[] {
    return flowFor(this.role, this.choices);
  }

  /** Standard users may look at the machine-wide screens (greyed, Unlock). */
  get managedScreens(): ScreenId[] {
    return this.role === 'standard' ? MACHINE_SCREENS : [];
  }

  private reachable(screen: ScreenId): boolean {
    return this.flow.includes(screen) || this.managedScreens.includes(screen) || DASHBOARD.includes(screen);
  }

  /** A standard user who hasn't unlocked can't run this step. */
  private managed(s: StepDef): boolean {
    return this.role === 'standard' && !this.unlockedAs && needsAdmin(s);
  }

  view(): ViewState {
    const steps = this.screenSteps(this.screen).map((s) => this.stepView(s));
    const inFlow = this.flow.includes(this.screen);
    const dashboard = DASHBOARD.includes(this.screen);
    // Greyed steps don't hold a standard user up; outside the wizard nothing does.
    const allDone = !inFlow || steps.every((s) => s.status.kind === 'done' || s.managed);
    const needsChoice =
      (this.screen === 'preset' && !this.choices.preset && inFlow) ||
      (this.screen === 'runner' && !this.choices.runner) ||
      (this.screen === 'agent' && !this.choices.agent);
    return {
      mode: this.mode,
      role: this.role,
      unlockedAs: this.unlockedAs,
      screen: this.screen,
      flow: this.flow,
      managedScreens: this.managedScreens,
      dashboard: DASHBOARD,
      setupDone: this.setupDone,
      choices: { ...this.choices },
      steps,
      allSteps: this.simulated ? this.steps.filter((s) => s.appliesTo?.(this.choices) ?? true).map((s) => this.stepView(s)) : [],
      busy: this.busy,
      // Next on Ready finishes setup (and opens the Doctor). The dashboard has no Next or Skip.
      canNext: !this.busy && !needsChoice && allDone && !dashboard,
      canSkip: !this.busy && !needsChoice && !allDone && this.screen !== 'ready' && inFlow,
      prompt: this.prompt,
      connect: { ...this.connect },
      user: this.sys.user,
      message: this.message,
      logDir: this.logDir,
    };
  }

  async dispatch(intent: Intent): Promise<void> {
    this.message = null;
    switch (intent.type) {
      case 'choosePreset':
        if (this.busy) return;
        this.choices.preset = intent.preset;
        await this.save();
        await this.checkScreen();
        return;
      case 'chooseRunner':
        if (this.busy) return;
        this.choices.runner = intent.runner;
        await this.save();
        await this.checkScreen();
        return;
      case 'chooseAgent':
        if (this.busy || this.role !== 'admin') return;
        this.choices.agent = intent.agent;
        await this.save();
        this.emit(); // the flow changed, even if this screen has no steps to check
        await this.checkScreen();
        return;
      case 'nameAgent': {
        if (this.busy || this.role !== 'admin') return;
        const name = intent.name.trim();
        const error = accountNameError(name, this.sys.user);
        if (error) {
          this.message = error;
          this.emit();
          return;
        }
        this.choices.agentName = name === AGENT_ACCOUNT ? null : name;
        await this.save();
        await this.checkScreen();
        return;
      }
      case 'togglePackage': {
        if (this.busy || !this.steps.some((s) => s.id === intent.id && s.screen === 'packages')) return;
        const off = new Set(this.choices.packagesOff ?? []);
        if (off.has(intent.id)) off.delete(intent.id);
        else off.add(intent.id);
        this.choices.packagesOff = off.size ? [...off] : null;
        await this.save();
        this.emit();
        return;
      }
      case 'choose': {
        if (this.busy) return;
        const step = this.steps.find((s) => s.id === intent.id);
        const c = step?.choice?.(this.choices, this.sys, this.role);
        if (!step?.choose || !c?.options.some((o) => o.id === intent.value)) return;
        Object.assign(this.choices, step.choose(this.choices, intent.value));
        await this.save();
        await this.checkScreen();
        return;
      }
      case 'unlock':
        return this.guard(() => this.unlock());
      case 'applyAll':
        return this.applyAll();
      case 'runStep':
      case 'retry':
        return this.guard(() => this.runOne(intent.id));
      case 'open':
        return this.open(intent.id);
      case 'openLogs':
        if (this.logDir) await this.sys.openUrl(this.logDir).catch(() => {});
        return;
      case 'refresh':
        if (this.simulated) await this.checkAll();
        return this.checkScreen();
      case 'next':
        if (!this.view().canNext) return;
        return this.move(1);
      case 'skip':
        if (!this.view().canSkip) return;
        return this.move(1);
      case 'back':
        if (this.busy) return;
        return this.move(-1);
      case 'goto':
        if (this.busy) return;
        return this.enter(intent.screen);
      case 'override':
        if (!this.simulated || this.busy) return;
        this.setOverride(intent.id, intent.value);
        return this.recheck(intent.id);
      case 'overrideAll':
        if (!this.simulated || this.busy) return;
        for (const s of this.steps) this.setOverride(s.id, intent.value);
        await this.checkAll();
        return;
      case 'submitPassword':
        return this.answerPrompt({ password: intent.password, confirm: intent.confirm, name: intent.name });
      case 'cancelPrompt':
        return this.resolvePrompt(null);
    }
  }

  // ── screens ───────────────────────────────────────────────────

  /**
   * The steps a screen shows: its own, then those also shown there whose own screen
   * this user has (admin + agent account: no runner or logins on admin's Doctor).
   */
  screenSteps(screen: ScreenId): StepDef[] {
    const applies = (s: StepDef) => s.appliesTo?.(this.choices) ?? true;
    const own = this.steps.filter((s) => s.screen === screen && applies(s));
    const also = this.steps.filter((s) => s.screen !== screen && onScreen(s, screen, this.choices) && applies(s) && this.reachable(s.screen));
    return [...own, ...also];
  }

  /** Re-checked while visible: guided and action steps (people finish them elsewhere), unless slow. */
  private polled(s: StepDef): boolean {
    return s.poll ?? s.mode !== 'auto';
  }

  private async move(delta: number): Promise<void> {
    if (this.returnTo) return this.enter(this.returnTo);
    if (this.screen === 'ready' && delta > 0) {
      // Finishing the wizard: from now on maclab opens on the Doctor.
      this.setupDone = true;
      return this.enter(DASHBOARD[0]!);
    }
    const flow = this.flow;
    const at = flow.indexOf(this.screen);
    // From a machine-wide screen outside a standard user's wizard, both ways lead back into it.
    const i = at < 0 ? 0 : at + delta;
    const next = flow[Math.max(0, Math.min(flow.length - 1, i))]!;
    await this.enter(next);
  }

  private async enter(screen: ScreenId): Promise<void> {
    this.returnTo = null;
    this.screen = this.reachable(screen) ? screen : this.flow[0]!;
    await this.save();
    this.emit();
    if (screen === 'connect' || screen === 'ready') await this.refreshConnect();
    await this.checkScreen();
    this.startPolling();
  }

  private async refreshConnect(): Promise<void> {
    if (this.mode === 'test') return;
    const s = await tailscaleStatus(this.ctx({ id: 'connect' } as StepDef));
    this.connect = { tailscaleName: s.name, tailscaleIp: s.ip };
    this.emit();
  }

  private startPolling(): void {
    const token = ++this.pollToken;
    const polled = this.screenSteps(this.screen).some((s) => this.polled(s));
    if (!polled || this.pollMs <= 0) return;
    const loop = async () => {
      while (!this.stopped && token === this.pollToken) {
        await this.sys.sleep(this.pollMs);
        if (this.stopped || token !== this.pollToken) return;
        if (!this.busy && !this.prompt) await this.checkScreen({ quiet: true, onlyPolled: true });
      }
    };
    void loop();
  }

  // ── checks ────────────────────────────────────────────────────

  async checkScreen(opts: { quiet?: boolean; onlyPolled?: boolean } = {}): Promise<void> {
    const steps = this.screenSteps(this.screen).filter((s) => !opts.onlyPolled || this.polled(s));
    await Promise.all(steps.map((s) => this.check(s, opts.quiet)));
  }

  /** Hybrid: every step's real status, for the override panel. */
  private async checkAll(): Promise<void> {
    const steps = this.steps.filter((s) => s.appliesTo?.(this.choices) ?? true);
    await Promise.all(steps.map((s) => this.check(s, true)));
  }

  private async recheck(id: string): Promise<void> {
    const s = this.steps.find((x) => x.id === id);
    if (s) {
      if (this.status.get(id)?.kind === 'failed') this.status.delete(id);
      await this.check(s);
    }
  }

  /** The real check, unless an override makes it irrelevant (test mode never reaches the System). */
  private async realCheck(step: StepDef): Promise<CheckResult> {
    const ov = this.overrides.get(step.id);
    if (this.mode === 'test' && ov) return { ok: ov === 'done', detail: '' };
    try {
      const r = await step.check(this.ctx(step));
      this.real.set(step.id, r);
      return r;
    } catch (e) {
      const r = { ok: false, detail: (e as Error).message };
      this.real.set(step.id, r);
      return r;
    }
  }

  private async check(step: StepDef, quiet = false): Promise<boolean> {
    const cur = this.status.get(step.id);
    if (cur?.kind === 'running' || cur?.kind === 'queued') return false;
    if (!quiet || !cur) this.set(step.id, { kind: 'checking' });
    const real = await this.realCheck(step);
    const ov = this.overrides.get(step.id);
    const r: CheckResult =
      ov === 'done' ? { ok: true, detail: 'Done (override)' } : ov ? { ok: false, detail: 'Not done (override)' } : real;
    const prev = this.status.get(step.id);
    if (prev?.kind === 'running' || prev?.kind === 'queued') return r.ok;
    // Keep a failure visible until the check actually passes.
    if (!r.ok && prev?.kind === 'failed') return false;
    this.set(step.id, r.ok ? { kind: 'done', detail: r.detail, ...(r.unavailable ? { unavailable: true } : {}) } : { kind: 'missing', detail: r.detail });
    return r.ok;
  }

  private setOverride(id: string, v: Override | null): void {
    if (v === null) this.overrides.delete(id);
    else if (OVERRIDES.includes(v)) this.overrides.set(id, v);
    else throw new Error(`Unknown override "${v}" for ${id}. Use: ${OVERRIDES.join(', ')}`);
  }

  // ── applying ──────────────────────────────────────────────────

  private async guard(fn: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.pollToken++;
    this.emit();
    try {
      await fn();
    } finally {
      this.busy = false;
      this.emit();
      this.startPolling();
    }
  }

  private async applyAll(): Promise<void> {
    await this.guard(async () => {
      const steps = this.screenSteps(this.screen).filter((s) => s.mode === 'auto' && !this.managed(s) && this.selected(s) !== false);
      const todo = dependencyOrder(steps.filter((s) => this.status.get(s.id)?.kind !== 'done'));
      for (const s of todo) this.set(s.id, { kind: 'queued' });

      // One password prompt for every admin step on the screen.
      const admin = todo.filter((s) => s.admin && !s.apply);
      if (admin.length) await this.runAdminBatch(admin);

      for (const s of todo.filter((t) => !admin.includes(t))) await this.runStep(s);
    });
  }

  private async runAdminBatch(steps: StepDef[]): Promise<void> {
    const lines = steps.flatMap((s) => s.commands?.(this.choices, this.sys, this.role) ?? []);
    for (const s of steps) {
      this.set(s.id, { kind: 'running', phase: 'applying' });
      this.log(s.id, ...(s.commands?.(this.choices, this.sys, this.role) ?? []).map((l) => `# ${l}`));
    }
    const reason = steps.every((s) => s.screen === 'preset') ? 'change power and firewall settings' : 'change system settings';
    let result;
    if (this.simulated) {
      result = this.unlockedAs ? { code: 0, stderr: '' } : await this.simulatedPassword(reason);
      if (result.code === 0) {
        await this.pause(600);
        for (const s of steps) {
          const fail = this.simulatedFailure(s);
          if (fail) this.set(s.id, { kind: 'failed', reason: fail });
          else this.setOverride(s.id, 'done');
        }
      }
    } else {
      try {
        result = await this.sys.execAsAdmin(['set -e', ...lines].join('\n'), {
          reason,
          onLine: (l) => steps.forEach((s) => this.log(s.id, l)),
        });
      } catch (e) {
        result = { code: 1, stdout: '', stderr: (e as Error).message };
      }
    }
    if (result.code !== 0) {
      const why = /cancel/i.test(result.stderr) ? 'Cancelled at the password prompt' : result.stderr.trim() || 'Failed';
      for (const s of steps) this.set(s.id, { kind: 'failed', reason: why });
      return;
    }
    for (const s of steps) {
      if (this.status.get(s.id)?.kind === 'failed') continue;
      this.set(s.id, { kind: 'checking' });
      const ok = await this.check(s);
      if (!ok) this.set(s.id, { kind: 'failed', reason: 'Applied, but the check still fails' });
    }
  }

  private async runOne(id: string): Promise<void> {
    const step = this.steps.find((s) => s.id === id);
    if (!step) return;
    if (this.managed(step)) {
      this.message = `${step.title} is managed by an administrator. Unlock to change it.`;
      return;
    }
    if (step.admin && !step.apply) return this.runAdminBatch([step]);
    if (this.screen === 'accounts' && (await this.sendToInstall(step))) return;
    await this.runStep(step);
  }

  /** A sign-in whose tool isn't installed: opens the screen that installs it. Next or Back then returns here. */
  private async sendToInstall(login: StepDef): Promise<boolean> {
    for (const dep of login.dependsOn ?? []) {
      const def = this.steps.find((s) => s.id === dep);
      if (!def || !this.reachable(def.screen) || (await this.check(def, true))) continue;
      const from = this.screen;
      if (this.status.get(login.id)?.kind === 'failed') this.status.delete(login.id);
      await this.enter(def.screen);
      this.returnTo = from;
      this.message = `${this.managed(def) ? `Unlock, then install ${def.title}` : `Install ${def.title}`} here. Then go back to log in.`;
      return true;
    }
    return false;
  }

  /** For a missing dependency that isn't on this screen: who installs it, and where. */
  private whereToGet(def: StepDef): string {
    if (this.managed(def)) return '. An administrator has to install it.';
    if (this.screenSteps(this.screen).includes(def)) return '';
    return `. Install it on the ${SCREEN_TITLES[def.screen]} screen.`;
  }

  private async runStep(step: StepDef): Promise<void> {
    for (const dep of step.dependsOn ?? []) {
      const st = this.status.get(dep);
      if (st?.kind === 'done') continue;
      const def = this.steps.find((s) => s.id === dep);
      // A dependency on another screen may not have been checked yet.
      if (def && (await this.check(def, true))) continue;
      this.set(step.id, { kind: 'failed', reason: `Needs ${def?.title ?? dep} first${def ? this.whereToGet(def) : ''}` });
      return;
    }
    if (!step.apply) {
      await this.check(step);
      return;
    }
    this.logs.set(step.id, []);
    this.set(step.id, { kind: 'running', phase: 'applying' });
    try {
      if (this.simulated) await this.simulateApply(step);
      else await step.apply(this.ctx(step));
    } catch (e) {
      this.set(step.id, { kind: 'failed', reason: (e as Error).message });
      return;
    } finally {
      if (this.prompt?.kind === 'code') this.resolvePrompt(null);
    }
    this.set(step.id, { kind: 'checking' });
    const ok = await this.check(step);
    if (!ok) this.set(step.id, { kind: 'failed', reason: 'Finished, but the check still fails' });
  }

  /** Plays an apply without touching the Mac: progress, log, password, then marks it done. */
  private async simulateApply(step: StepDef): Promise<void> {
    const log = (l: string) => this.log(step.id, l);
    for (const c of step.commands?.(this.choices, this.sys, this.role) ?? []) log(`[simulated] $ ${c}`);
    if (step.appleId) {
      const id = await this.askAppleId(`download ${step.title}`);
      if (id === null) throw new Error('Cancelled at the Apple ID prompt');
      log('[simulated] xcodes signs in with your Apple ID');
      if ((await this.askCode('finish signing in to Apple')) === null) throw new Error('Cancelled at the two-factor code prompt');
    }
    if (step.newPasswordFor) {
      const pw = await this.askNewPassword(step.newPasswordFor(this.choices));
      if (pw === null) throw new Error('Cancelled at the password prompt');
    }
    if (step.password && !this.unlockedAs) {
      const r = await this.simulatedPassword(`install ${step.title}`);
      if (r.code !== 0) throw new Error(/cancel/i.test(r.stderr) ? 'Cancelled at the password prompt' : r.stderr);
    }
    if (step.mode === 'action' && step.screen === 'accounts') {
      this.set(step.id, { kind: 'running', phase: 'waiting' });
      log('[simulated] waiting for you to finish in the browser');
      await this.pause(2500);
    } else {
      for (let i = 1; i <= 10; i++) {
        this.set(step.id, { kind: 'running', phase: 'downloading', progress: i / 10 });
        await this.pause(150);
      }
      this.set(step.id, { kind: 'running', phase: 'installing' });
      await this.pause(600);
    }
    const fail = this.simulatedFailure(step);
    if (fail) {
      log(`[simulated] ${fail}`);
      throw new Error(fail);
    }
    this.setOverride(step.id, 'done');
  }

  private simulatedFailure(step: StepDef): string | null {
    const ov = this.overrides.get(step.id);
    if (ov === 'fail') return 'Simulated failure (override: fail)';
    if (ov === 'fail-once') {
      this.setOverride(step.id, 'missing');
      return 'Simulated failure (override: fail-once; retry will work)';
    }
    return null;
  }

  /** Standard user: asks for an administrator's name + password until they work or the person cancels. */
  private async unlock(): Promise<void> {
    if (this.role !== 'standard' || this.unlockedAs) return;
    let error: string | undefined;
    let name = '';
    for (;;) {
      const a = await this.ask({ kind: 'admin-login', reason: 'make changes that need an administrator', name, ...(error ? { error } : {}) });
      if (!a) return;
      name = (a.name ?? '').trim();
      if (!name || !a.password) {
        error = 'Enter an administrator\'s name and password.';
        continue;
      }
      const ok = this.simulated ? a.password !== 'wrong' : ((await this.sys.unlock?.(name, a.password)) ?? false);
      if (ok) {
        this.unlockedAs = name;
        return;
      }
      error = this.simulated ? 'Incorrect name or password (simulated)' : 'That name and password are not an administrator\'s on this Mac.';
    }
  }

  private async simulatedPassword(reason: string): Promise<{ code: number; stderr: string }> {
    const pw = await this.askPassword(reason);
    if (pw === null) return { code: 1, stderr: 'User canceled.' };
    if (pw === 'wrong') return { code: 1, stderr: 'Incorrect password (simulated)' };
    return { code: 0, stderr: '' };
  }

  private pause(ms: number): Promise<void> {
    const t = ms * this.speed;
    return t > 0 ? this.sys.sleep(t) : Promise.resolve();
  }

  private async open(id: string): Promise<void> {
    const step = this.steps.find((s) => s.id === id);
    const g = step?.guide;
    if (!g) return;
    try {
      if (g.settingsUrl) await this.sys.openUrl(g.settingsUrl);
      else if (g.openApp) await this.sys.exec('/usr/bin/open', ['-a', g.openApp]);
    } catch (e) {
      this.message = `Could not open: ${(e as Error).message}`;
      this.emit();
    }
  }

  // ── prompts ───────────────────────────────────────────────────

  private ask(prompt: Prompt): Promise<PromptAnswer | null> {
    return new Promise((resolve) => {
      this.prompt = prompt;
      this.promptResolve = resolve;
      this.emit();
    });
  }

  private async askPassword(reason: string): Promise<string | null> {
    return (await this.ask({ kind: 'password', reason }))?.password ?? null;
  }

  /** The Apple ID typed last (this run only), offered again next time. */
  private lastAppleId = '';

  private async askAppleId(reason: string): Promise<{ name: string; password: string } | null> {
    const a = await this.ask({ kind: 'apple-id', reason, name: this.lastAppleId });
    if (!a) return null;
    this.lastAppleId = a.name ?? '';
    return { name: a.name ?? '', password: a.password };
  }

  private async askCode(reason: string): Promise<string | null> {
    return (await this.ask({ kind: 'code', reason }))?.password.trim() ?? null;
  }

  private async askNewPassword(account: string): Promise<string | null> {
    return (await this.ask({ kind: 'new-password', reason: `choose a password for the "${account}" account`, account }))?.password ?? null;
  }

  /** Checks a new password here, so every front end gets the same rules; a refused answer keeps the prompt open. */
  private answerPrompt(a: PromptAnswer): void {
    const p = this.prompt;
    const refuse = (error: string) => {
      this.prompt = { ...p!, error };
      this.emit();
    };
    if (p?.kind === 'apple-id' && (!a.name?.trim() || !a.password)) return refuse('Enter your Apple ID and its password.');
    if (p?.kind === 'code' && !/^\d{6}$/.test(a.password.trim())) return refuse('Enter the 6-digit code.');
    if (p?.kind === 'new-password') {
      const error =
        a.password.length < MIN_PASSWORD_LENGTH
          ? `Use at least ${MIN_PASSWORD_LENGTH} characters.`
          : a.password !== a.confirm
            ? 'The passwords don\'t match.'
            : null;
      if (error) {
        this.prompt = { ...p, error };
        this.emit();
        return;
      }
    }
    this.resolvePrompt(a);
  }

  private resolvePrompt(v: PromptAnswer | null): void {
    const r = this.promptResolve;
    this.prompt = null;
    this.promptResolve = null;
    this.emit();
    r?.(v);
  }

  // ── plumbing ──────────────────────────────────────────────────

  private ctx(step: StepDef): StepContext {
    return {
      sys: this.sys,
      choices: this.choices,
      role: this.role,
      log: (line) => this.log(step.id, line),
      progress: (phase, fraction) => this.set(step.id, { kind: 'running', phase, progress: fraction }),
      askNewPassword: (account) => this.askNewPassword(account),
      askPassword: (reason) => this.askPassword(reason),
      askAppleId: (reason) => this.askAppleId(reason),
      askCode: (reason) => this.askCode(reason),
    };
  }

  private stepView(s: StepDef): StepView {
    return {
      id: s.id,
      screen: s.screen,
      title: s.title,
      why: s.why,
      goal: typeof s.goal === 'function' ? s.goal(this.choices) : (s.goal ?? null),
      mode: s.mode,
      admin: !!s.admin || !!s.password,
      managed: this.managed(s),
      status: this.status.get(s.id) ?? { kind: 'unknown' },
      real: this.real.get(s.id) ?? null,
      override: this.overrides.get(s.id) ?? null,
      commands: s.commands?.(this.choices, this.sys, this.role) ?? [],
      log: this.logs.get(s.id) ?? [],
      guide: s.guide,
      actionLabel: s.actionLabel,
      choice: s.choice?.(this.choices, this.sys, this.role) ?? null,
      group: s.group ?? null,
      selected: this.selected(s),
    };
  }

  /** Packages: ticked unless unticked (everything starts ticked). null: not a package. */
  private selected(s: StepDef): boolean | null {
    return s.screen === 'packages' ? !(this.choices.packagesOff ?? []).includes(s.id) : null;
  }

  private set(id: string, st: StepStatus): void {
    const prev = this.status.get(id);
    this.status.set(id, st);
    // session.log: each install starting, finishing or failing (not plain checks).
    const logged = st.kind === 'running' ? prev?.kind !== 'running' : (st.kind === 'done' && this.applying.has(id)) || (st.kind === 'failed' && (this.applying.has(id) || !!this.logDir));
    if (logged) {
      const detail = st.kind === 'done' ? st.detail : st.kind === 'failed' ? st.reason : '';
      this.writeLog('session', `${id}: ${st.kind}${detail ? ` — ${detail}` : ''}`);
      if (st.kind === 'running') this.applying.add(id);
      else this.applying.delete(id);
    }
    this.emit();
  }

  private log(id: string, ...lines: string[]): void {
    const l = this.logs.get(id) ?? [];
    l.push(...lines);
    if (l.length > LOG_LIMIT) l.splice(0, l.length - LOG_LIMIT);
    this.logs.set(id, l);
    this.writeLog(id, ...lines);
    this.emit();
  }

  /** Appends to <logDir>/<name>.log in real mode; in order, best-effort, never throws. */
  private writeLog(name: string, ...lines: string[]): void {
    if (this.mode !== 'real' || lines.length === 0) return;
    if (!this.logDir) this.logDir = `${this.sys.home}/Library/Logs/maclab/${logStamp(this.sys.now())}`;
    const t = new Date(this.sys.now()).toISOString().slice(11, 19);
    const text = lines.map((l) => `${t} ${l}\n`).join('');
    const path = `${this.logDir}/${name}.log`;
    this.logWrites = this.logWrites.then(() => this.sys.appendFile(path, text)).catch(() => {});
  }

  /** Resolves once every log line so far is on disk (tests, shutdown). */
  flushLogs(): Promise<void> {
    return this.logWrites;
  }

  private emit(): void {
    if (this.stopped) return;
    const v = this.view();
    for (const fn of this.listeners) fn(v);
  }

  /** Hybrid keeps its own progress file, so trying things never moves the real one. */
  private get statePath(): string {
    return `${this.sys.home}/.config/maclab/${this.mode === 'real' ? 'state' : `${this.mode}-state`}.json`;
  }

  private async load(): Promise<Saved | null> {
    try {
      const text = await this.sys.readFile(this.statePath);
      if (!text) return null;
      const s = JSON.parse(text) as Saved;
      if (![1, 2, STATE_VERSION].includes(s.version) || (!FLOW.includes(s.screen) && !DASHBOARD.includes(s.screen))) return null;
      return { ...s, choices: { ...EMPTY_CHOICES, ...s.choices }, setupDone: s.version === STATE_VERSION && s.setupDone === true };
    } catch {
      return null;
    }
  }

  private async save(): Promise<void> {
    const s: Saved = { version: STATE_VERSION, screen: this.screen, choices: this.choices, setupDone: this.setupDone };
    try {
      await this.sys.writeFile(this.statePath, JSON.stringify(s, null, 2));
    } catch {
      // Saving progress is best-effort.
    }
  }
}
