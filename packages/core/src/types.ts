// Core types. Nothing here imports Node or browser APIs: the engine runs in
// Electron's main process, in the TUI, in tests, and in a browser (mock).

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  onLine?: (line: string) => void;
  timeoutMs?: number;
  env?: Record<string, string>;
}

export interface AdminExecOptions extends ExecOptions {
  /** Shown in the password prompt: "maclab needs your password to <reason>". */
  reason?: string;
  /** This user's admin password, already asked for by maclab: no second prompt. */
  password?: string;
  /**
   * Values the script needs but that must never appear on a command line (ps).
   * Written to 0600 files in a private temp folder; the script reads them from
   * "$MACLAB_SECRETS/<key>". Deleted when the script ends.
   */
  secrets?: Record<string, string>;
  /**
   * Answers the script waits for mid-run (a two-factor code): when an output line
   * matches `when`, `ask()` runs and its answer is written to
   * "$MACLAB_SECRETS/<file>" (0600), which the script polls for. null: cancelled
   * (the file gets the word `cancel`).
   */
  answers?: { file: string; when: RegExp; timeoutMs?: number; ask: () => Promise<string | null> }[];
}

/** The only way maclab touches the Mac. Real (`system-node`) or mock. */
export interface System {
  /** real: changes the Mac. readonly: refuses changes (hybrid). null: refuses everything (tests). */
  readonly kind: 'real' | 'readonly' | 'null';
  readonly user: string;
  readonly home: string;
  exec(cmd: string, args: string[], opts?: ExecOptions): Promise<ExecResult>;
  /**
   * Runs a shell script as root with one password prompt. After unlock(), runs
   * it with those administrator credentials instead (no prompt).
   */
  execAsAdmin(script: string, opts?: AdminExecOptions): Promise<ExecResult>;
  /**
   * Standard user: checks an administrator's name + password and keeps them for
   * later execAsAdmin calls (like System Settings' lock). False if they're wrong.
   */
  unlock?(name: string, password: string): Promise<boolean>;
  download(url: string, dest: string, onProgress: (fraction: number) => void): Promise<void>;
  /** Base64 SHA-512 of a file (electron-builder's latest-mac.yml format). */
  sha512Base64(path: string): Promise<string>;
  fetchText(url: string, headers?: Record<string, string>): Promise<string>;
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, data: string): Promise<void>;
  /** Appends, creating the file and its folders if needed (logs). */
  appendFile(path: string, data: string): Promise<void>;
  makeTempDir(): Promise<string>;
  openUrl(url: string): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** TUI: how execAsAdmin gets the password (the GUI uses the native macOS prompt). */
  setPasswordProvider?(fn: ((reason: string) => Promise<string | null>) | null): void;
}

export type ScreenId =
  | 'preset'
  | 'essentials'
  | 'tailscale'
  | 'remote'
  | 'agent'
  | 'runner'
  | 'accounts'
  | 'connect'
  | 'ready'
  | 'doctor'
  | 'packages'
  | 'updates';

/** Every wizard screen, in order. Each role/choice walks a part of it (see flowFor). */
export const FLOW: ScreenId[] = ['preset', 'essentials', 'tailscale', 'remote', 'agent', 'runner', 'accounts', 'connect', 'ready'];

/** After setup: not part of the wizard, reachable any time; maclab opens on the first once setup is done. */
export const DASHBOARD: ScreenId[] = ['doctor', 'packages', 'updates'];

/** Machine-wide screens: admin's part of the setup. */
export const MACHINE_SCREENS: ScreenId[] = ['preset', 'essentials', 'tailscale', 'remote'];

export type PresetId = 'gui-host' | 'secure';
export type RunnerId = 'orca' | 't3code';
/** create: a standard `agent` account runs the AI tools. self: this account does everything. */
export type AgentChoice = 'create' | 'self';
/** Who logs in automatically after a restart (GUI host): the agent account, or the admin running setup. */
export type LoginAs = 'agent' | 'me';
/** admin: in the admin group (manages the Mac). standard: everyone else. */
export type Role = 'admin' | 'standard';
export const ROLES: Role[] = ['admin', 'standard'];

export type StepStatus =
  | { kind: 'unknown' }
  | { kind: 'checking' }
  | { kind: 'done'; detail: string; unavailable?: boolean }
  | { kind: 'missing'; detail?: string }
  | { kind: 'queued' }
  | { kind: 'running'; phase: 'downloading' | 'installing' | 'applying' | 'waiting'; progress?: number }
  | { kind: 'failed'; reason: string };

/**
 * Overrides replace a step's check result, and make its apply simulated.
 *   done / missing: the step reads as that.
 *   fail:      every apply fails.
 *   fail-once: the first apply fails, the next succeeds.
 */
export type Override = 'done' | 'missing' | 'fail' | 'fail-once';
export const OVERRIDES: Override[] = ['done', 'missing', 'fail', 'fail-once'];

/**
 * real:   real checks, real changes.
 * hybrid: real checks (read-only System), overrides on top, applies simulated.
 * test:   no System access at all; every step must be overridden.
 */
export type Mode = 'real' | 'hybrid' | 'test';

export interface CheckResult {
  ok: boolean;
  /** The Mac's current state, in words ("System sleep is on"). */
  detail: string;
  /** This Mac has no such setting: nothing to do (shown as "Not available", not as done). */
  unavailable?: boolean;
}

export interface Choices {
  preset: PresetId | null;
  runner: RunnerId | null;
  agent: AgentChoice | null;
  /** null: agent if one is created, else this account. */
  loginAs?: LoginAs | null;
  /** The agent account's name. null: "agent". */
  agentName?: string | null;
  /** Packages unticked on the Packages screen (step ids); everything else is ticked. */
  packagesOff?: string[] | null;
}

export interface StepContext {
  sys: System;
  choices: Choices;
  /** Who runs maclab: decides where per-user things go and how admin work runs. */
  role: Role;
  log(line: string): void;
  progress(phase: 'downloading' | 'installing' | 'applying' | 'waiting', fraction?: number): void;
  /** Asks for a new account's password, typed twice (validated by the engine). null: cancelled. */
  askNewPassword?(account: string): Promise<string | null>;
  /** Asks for this user's own administrator password in maclab's dialog. null: cancelled. */
  askPassword?(reason: string): Promise<string | null>;
  /** Asks for an Apple ID and its password in maclab's dialog. null: cancelled. */
  askAppleId?(reason: string): Promise<{ name: string; password: string } | null>;
  /** Asks for a 6-digit two-factor code. null: cancelled. */
  askCode?(reason: string): Promise<string | null>;
}

export interface Guide {
  /** What to do, step by step. */
  instructions: string[];
  /** x-apple.systempreferences:… or an app to open. */
  settingsUrl?: string;
  openApp?: string;
  openLabel?: string;
  /** Path of a GIF/video to show; recorded later. */
  media?: string;
}

/**
 * auto:    maclab applies it (Set up / Apply / Fix).
 * guided:  the person does it in System Settings or an app; maclab checks.
 * action:  maclab runs it when the person presses its button (logins, upgrades).
 * info:    maclab only reports it (who is logged in, free disk space); nothing to apply.
 */
export type StepMode = 'auto' | 'guided' | 'action' | 'info';

export interface StepDef {
  id: string;
  screen: ScreenId;
  /** A heading the step is listed under (Packages: Mobile, Web…). */
  group?: string;
  /** Also shown on these screens (the Doctor lists setup steps that should still hold); may depend on the choices. */
  alsoOn?: ScreenId[] | ((choices: Choices) => ScreenId[]);
  title: string;
  why: string;
  /** The state after maclab (or you) did it, for "Now → After" ("Never sleeps"). */
  goal?: string | ((choices: Choices) => string);
  mode: StepMode;
  dependsOn?: string[];
  /** Skipped for this preset/runner. */
  appliesTo?(choices: Choices): boolean;
  /** Shell lines shown under "Show commands" (and run for admin batches). */
  commands?(choices: Choices, sys: System, role: Role): string[];
  /** Needs administrator rights. Without apply: run as part of one admin script (preset screen). */
  admin?: boolean;
  /** Its apply asks for the administrator password (shown, and simulated, as such). */
  password?: boolean;
  /** Installs with Homebrew, which only its owner (an admin) may run. */
  brew?: boolean;
  /** Its apply asks for an Apple ID, then a two-factor code (simulated as such). */
  appleId?: boolean;
  /** Its apply first asks for a new password for this account (simulated as such). */
  newPasswordFor?: (choices: Choices) => string;
  check(ctx: StepContext): Promise<CheckResult>;
  apply?(ctx: StepContext): Promise<void>;
  guide?: Guide;
  actionLabel?: string;
  /** Re-check every few seconds while visible. Default: every step that isn't `auto`. Off for slow checks (brew outdated). */
  poll?: boolean;
  /** A choice shown in the step's row (which account logs in automatically). null: none here. */
  choice?(choices: Choices, sys: System, role: Role): StepChoice | null;
  /** The choices after picking `value` from `choice`. */
  choose?(choices: Choices, value: string): Partial<Choices>;
}

export interface StepChoice {
  label: string;
  options: { id: string; label: string }[];
  value: string;
}

export interface StepView {
  id: string;
  /** Its own screen (on a dashboard screen, where the step comes from). */
  screen: ScreenId;
  title: string;
  why: string;
  /** What it will be after the step ("Never sleeps"). */
  goal: string | null;
  mode: StepMode;
  admin: boolean;
  /** Needs an admin, and this is a standard user who hasn't unlocked: greyed "Managed by admin". */
  managed: boolean;
  status: StepStatus;
  /** What the real check said (hybrid), when it ran. */
  real: CheckResult | null;
  override: Override | null;
  commands: string[];
  log: string[];
  guide?: Guide;
  actionLabel?: string;
  choice: StepChoice | null;
  /** Its heading (Packages: Mobile, Web…), if any. */
  group: string | null;
  /** Packages: ticked to install. null: not a package. */
  selected: boolean | null;
}

/**
 * password:     this user's administrator password.
 * new-password: a new account's password, typed twice (min 8 characters).
 * admin-login:  an administrator's name + password (Unlock, for standard users).
 * `error` explains why the last answer was refused; the prompt stays open.
 */
export type Prompt =
  | { kind: 'password'; reason: string; error?: string }
  | { kind: 'new-password'; reason: string; account: string; error?: string }
  | { kind: 'admin-login'; reason: string; name: string; error?: string }
  /** An Apple ID and its password (xcodes downloads Xcode with it); `name` is the Apple ID. */
  | { kind: 'apple-id'; reason: string; name: string; error?: string }
  /** A one-time code (Apple's two-factor code); the answer's `password` holds it. */
  | { kind: 'code'; reason: string; error?: string };

export interface PromptAnswer {
  password: string;
  /** new-password: the second copy. */
  confirm?: string;
  /** admin-login: the administrator's account name. apple-id: the Apple ID. */
  name?: string;
}

export const MIN_PASSWORD_LENGTH = 8;

export interface ConnectInfo {
  tailscaleName: string | null;
  tailscaleIp: string | null;
}

export interface ViewState {
  mode: Mode;
  /** Whether this user can administer the Mac (from `id -Gn`, or --role). */
  role: Role;
  /** Standard user: the administrator who unlocked maclab, if any. */
  unlockedAs: string | null;
  screen: ScreenId;
  /** The wizard's screens for this role and these choices (sidebar, progress). */
  flow: ScreenId[];
  /** Standard user: machine-wide screens they can look at (greyed, Unlock). Empty for admins. */
  managedScreens: ScreenId[];
  /** The dashboard's screens (Doctor, Updates): outside the wizard, reachable any time. */
  dashboard: ScreenId[];
  /** The wizard was finished once (Next on Ready): maclab now opens on the Doctor. */
  setupDone: boolean;
  choices: Choices;
  steps: StepView[];
  /** Every step on every screen (the override panel). Empty in real mode. */
  allSteps: StepView[];
  busy: boolean;
  canNext: boolean;
  canSkip: boolean;
  prompt: Prompt | null;
  connect: ConnectInfo;
  user: string;
  message: string | null;
  /** Real mode: this run's log folder, once something was logged. */
  logDir: string | null;
}

export type Intent =
  | { type: 'choosePreset'; preset: PresetId }
  | { type: 'chooseRunner'; runner: RunnerId }
  | { type: 'chooseAgent'; agent: AgentChoice }
  /** Names the agent account (see accountNameError). */
  | { type: 'nameAgent'; name: string }
  /** Ticks or unticks a package on the Packages screen. */
  | { type: 'togglePackage'; id: string }
  | { type: 'unlock' }
  /** Picks an option of a step's `choice`. */
  | { type: 'choose'; id: string; value: string }
  | { type: 'applyAll' }
  | { type: 'runStep'; id: string }
  | { type: 'retry'; id: string }
  | { type: 'open'; id: string }
  | { type: 'openLogs' }
  | { type: 'refresh' }
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'skip' }
  | { type: 'goto'; screen: ScreenId }
  | { type: 'override'; id: string; value: Override | null }
  | { type: 'overrideAll'; value: Override | null }
  | ({ type: 'submitPassword' } & PromptAnswer)
  | { type: 'cancelPrompt' };

export const SCREEN_TITLES: Record<ScreenId, string> = {
  preset: 'Choose a preset',
  essentials: 'Essentials',
  tailscale: 'Tailscale',
  remote: 'Remote access',
  agent: 'Agent account',
  runner: 'Runner',
  accounts: 'Accounts',
  connect: 'How to connect',
  ready: 'Ready',
  doctor: 'Doctor',
  packages: 'Packages',
  updates: 'Updates',
};
