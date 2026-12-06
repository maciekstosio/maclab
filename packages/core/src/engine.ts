import { accountSteps, runnerSteps } from './steps/runner';
import { essentialSteps } from './steps/essentials';
import { guidedSteps, tailscaleStatus } from './steps/guided';
import { presetSteps } from './steps/preset';
import type {
  Choices,
  ConnectInfo,
  Intent,
  Prompt,
  ScreenId,
  StepContext,
  StepDef,
  StepStatus,
  StepView,
  System,
  ViewState,
} from './types';
import { FLOW } from './types';

export const ALL_STEPS: StepDef[] = [...presetSteps, ...essentialSteps, ...guidedSteps, ...runnerSteps, ...accountSteps];

const STATE_VERSION = 1;
const LOG_LIMIT = 200;

interface Saved {
  version: number;
  screen: ScreenId;
  choices: Choices;
}

export interface EngineOptions {
  scenario?: string | null;
  /** Re-check guided/action steps while their screen is visible. 0 disables. */
  pollMs?: number;
  steps?: StepDef[];
}

export class Engine {
  private screen: ScreenId = 'preset';
  private choices: Choices = { preset: null, runner: null };
  private status = new Map<string, StepStatus>();
  private logs = new Map<string, string[]>();
  private busy = false;
  private prompt: Prompt | null = null;
  private promptResolve: ((v: string | null) => void) | null = null;
  private message: string | null = null;
  private connect: ConnectInfo = { tailscaleName: null, tailscaleIp: null };
  private listeners = new Set<(v: ViewState) => void>();
  private pollToken = 0;
  private stopped = false;
  private readonly steps: StepDef[];
  private readonly pollMs: number;
  private readonly scenario: string | null;

  constructor(
    private readonly sys: System,
    opts: EngineOptions = {},
  ) {
    this.steps = opts.steps ?? ALL_STEPS;
    this.pollMs = opts.pollMs ?? 3000;
    this.scenario = opts.scenario ?? null;
    sys.setPasswordProvider?.((reason) => this.askPassword(reason));
  }

  // ── public API ────────────────────────────────────────────────

  async start(): Promise<void> {
    const saved = await this.load();
    if (saved) {
      this.screen = saved.screen;
      this.choices = saved.choices;
    }
    await this.enter(this.screen);
  }

  stop(): void {
    this.stopped = true;
    this.pollToken++;
    this.listeners.clear();
  }

  subscribe(fn: (v: ViewState) => void): () => void {
    this.listeners.add(fn);
    fn(this.view());
    return () => this.listeners.delete(fn);
  }

  view(): ViewState {
    const steps = this.screenSteps(this.screen).map((s) => this.stepView(s));
    const allDone = steps.every((s) => s.status.kind === 'done');
    const needsChoice =
      (this.screen === 'preset' && !this.choices.preset) || (this.screen === 'runner' && !this.choices.runner);
    return {
      mode: this.sys.kind,
      scenario: this.scenario,
      screen: this.screen,
      flow: FLOW,
      choices: { ...this.choices },
      steps,
      busy: this.busy,
      canNext: !this.busy && !needsChoice && allDone && this.screen !== 'ready',
      canSkip: !this.busy && !needsChoice && !allDone && this.screen !== 'ready',
      prompt: this.prompt,
      connect: { ...this.connect },
      user: this.sys.user,
      message: this.message,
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
      case 'applyAll':
        return this.applyAll();
      case 'runStep':
      case 'retry':
        return this.guard(() => this.runOne(intent.id));
      case 'open':
        return this.open(intent.id);
      case 'refresh':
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
      case 'submitPassword':
        return this.resolvePrompt(intent.password);
      case 'cancelPrompt':
        return this.resolvePrompt(null);
    }
  }

  // ── screens ───────────────────────────────────────────────────

  screenSteps(screen: ScreenId): StepDef[] {
    return this.steps.filter((s) => s.screen === screen && (s.appliesTo?.(this.choices) ?? true));
  }

  private async move(delta: number): Promise<void> {
    const i = FLOW.indexOf(this.screen) + delta;
    const next = FLOW[Math.max(0, Math.min(FLOW.length - 1, i))]!;
    await this.enter(next);
  }

  private async enter(screen: ScreenId): Promise<void> {
    this.screen = screen;
    await this.save();
    this.emit();
    if (screen === 'connect' || screen === 'ready') await this.refreshConnect();
    await this.checkScreen();
    this.startPolling();
  }

  private async refreshConnect(): Promise<void> {
    const s = await tailscaleStatus(this.ctx({ id: 'connect' } as StepDef));
    this.connect = { tailscaleName: s.name, tailscaleIp: s.ip };
    this.emit();
  }

  private startPolling(): void {
    const token = ++this.pollToken;
    const polled = this.screenSteps(this.screen).some((s) => s.mode !== 'auto');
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
    const steps = this.screenSteps(this.screen).filter((s) => !opts.onlyPolled || s.mode !== 'auto');
    await Promise.all(steps.map((s) => this.check(s, opts.quiet)));
  }

  private async check(step: StepDef, quiet = false): Promise<boolean> {
    const cur = this.status.get(step.id);
    if (cur?.kind === 'running' || cur?.kind === 'queued') return false;
    if (!quiet || !cur) this.set(step.id, { kind: 'checking' });
    try {
      const r = await step.check(this.ctx(step));
      const prev = this.status.get(step.id);
      if (prev?.kind === 'running' || prev?.kind === 'queued') return r.ok;
      // Keep a failure visible until the check actually passes.
      if (!r.ok && prev?.kind === 'failed') return false;
      this.set(step.id, r.ok ? { kind: 'done', detail: r.detail } : { kind: 'missing', detail: r.detail });
      return r.ok;
    } catch (e) {
      this.set(step.id, { kind: 'missing', detail: (e as Error).message });
      return false;
    }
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
      const steps = this.screenSteps(this.screen).filter((s) => s.mode === 'auto');
      const todo = steps.filter((s) => this.status.get(s.id)?.kind !== 'done');
      for (const s of todo) this.set(s.id, { kind: 'queued' });

      // One password prompt for every admin step on the screen.
      const admin = todo.filter((s) => s.admin && !s.apply);
      if (admin.length) await this.runAdminBatch(admin);

      for (const s of todo.filter((t) => !admin.includes(t))) await this.runStep(s);
    });
  }

  private async runAdminBatch(steps: StepDef[]): Promise<void> {
    const lines = steps.flatMap((s) => s.commands?.(this.choices, this.sys) ?? []);
    for (const s of steps) {
      this.set(s.id, { kind: 'running', phase: 'applying' });
      this.log(s.id, ...(s.commands?.(this.choices, this.sys) ?? []).map((l) => `# ${l}`));
    }
    let result;
    try {
      result = await this.sys.execAsAdmin(['set -e', ...lines].join('\n'), {
        reason: 'change power and firewall settings',
        onLine: (l) => steps.forEach((s) => this.log(s.id, l)),
      });
    } catch (e) {
      result = { code: 1, stdout: '', stderr: (e as Error).message };
    }
    if (result.code !== 0) {
      const reason = /cancel/i.test(result.stderr) ? 'Cancelled at the password prompt' : result.stderr.trim() || 'Failed';
      for (const s of steps) this.set(s.id, { kind: 'failed', reason });
      return;
    }
    for (const s of steps) {
      this.set(s.id, { kind: 'checking' });
      const ok = await this.check(s);
      if (!ok) this.set(s.id, { kind: 'failed', reason: 'Applied, but the check still fails' });
    }
  }

  private async runOne(id: string): Promise<void> {
    const step = this.steps.find((s) => s.id === id);
    if (!step) return;
    if (step.admin && !step.apply) return this.runAdminBatch([step]);
    await this.runStep(step);
  }

  private async runStep(step: StepDef): Promise<void> {
    for (const dep of step.dependsOn ?? []) {
      const st = this.status.get(dep);
      if (st?.kind === 'done') continue;
      const def = this.steps.find((s) => s.id === dep);
      // A dependency on another screen may not have been checked yet.
      if (def && (await this.check(def, true))) continue;
      this.set(step.id, { kind: 'failed', reason: `Needs ${def?.title ?? dep} first` });
      return;
    }
    if (!step.apply) {
      await this.check(step);
      return;
    }
    this.logs.set(step.id, []);
    this.set(step.id, { kind: 'running', phase: 'applying' });
    try {
      await step.apply(this.ctx(step));
    } catch (e) {
      this.set(step.id, { kind: 'failed', reason: (e as Error).message });
      return;
    }
    this.set(step.id, { kind: 'checking' });
    const ok = await this.check(step);
    if (!ok) this.set(step.id, { kind: 'failed', reason: 'Finished, but the check still fails' });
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

  // ── password prompt (TUI / mock) ──────────────────────────────

  private askPassword(reason: string): Promise<string | null> {
    return new Promise((resolve) => {
      this.prompt = { kind: 'password', reason };
      this.promptResolve = resolve;
      this.emit();
    });
  }

  private resolvePrompt(v: string | null): void {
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
      log: (line) => this.log(step.id, line),
      progress: (phase, fraction) => this.set(step.id, { kind: 'running', phase, progress: fraction }),
    };
  }

  private stepView(s: StepDef): StepView {
    return {
      id: s.id,
      title: s.title,
      why: s.why,
      mode: s.mode,
      admin: !!s.admin,
      status: this.status.get(s.id) ?? { kind: 'unknown' },
      commands: s.commands?.(this.choices, this.sys) ?? [],
      log: this.logs.get(s.id) ?? [],
      guide: s.guide,
      actionLabel: s.actionLabel,
    };
  }

  private set(id: string, st: StepStatus): void {
    this.status.set(id, st);
    this.emit();
  }

  private log(id: string, ...lines: string[]): void {
    const l = this.logs.get(id) ?? [];
    l.push(...lines);
    if (l.length > LOG_LIMIT) l.splice(0, l.length - LOG_LIMIT);
    this.logs.set(id, l);
    this.emit();
  }

  private emit(): void {
    if (this.stopped) return;
    const v = this.view();
    for (const fn of this.listeners) fn(v);
  }

  private get statePath(): string {
    return `${this.sys.home}/.config/maclab/state.json`;
  }

  private async load(): Promise<Saved | null> {
    try {
      const text = await this.sys.readFile(this.statePath);
      if (!text) return null;
      const s = JSON.parse(text) as Saved;
      if (s.version !== STATE_VERSION || !FLOW.includes(s.screen)) return null;
      return s;
    } catch {
      return null;
    }
  }

  private async save(): Promise<void> {
    const s: Saved = { version: STATE_VERSION, screen: this.screen, choices: this.choices };
    try {
      await this.sys.writeFile(this.statePath, JSON.stringify(s, null, 2));
    } catch {
      // Saving progress is best-effort.
    }
  }
}
