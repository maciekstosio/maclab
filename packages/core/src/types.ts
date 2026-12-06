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

/** The only way maclab touches the Mac. Real (`system-node`) or mock. */
export interface System {
  readonly kind: 'real' | 'mock';
  readonly user: string;
  readonly home: string;
  exec(cmd: string, args: string[], opts?: ExecOptions): Promise<ExecResult>;
  /** Runs a shell script as root with one password prompt. */
  execAsAdmin(script: string, opts?: ExecOptions & { reason?: string }): Promise<ExecResult>;
  download(url: string, dest: string, onProgress: (fraction: number) => void): Promise<void>;
  /** Base64 SHA-512 of a file (electron-builder's latest-mac.yml format). */
  sha512Base64(path: string): Promise<string>;
  fetchText(url: string, headers?: Record<string, string>): Promise<string>;
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, data: string): Promise<void>;
  makeTempDir(): Promise<string>;
  openUrl(url: string): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** TUI: how execAsAdmin gets the password (the GUI uses the native macOS prompt). */
  setPasswordProvider?(fn: ((reason: string) => Promise<string | null>) | null): void;
}

export type ScreenId = 'preset' | 'essentials' | 'tailscale' | 'remote' | 'runner' | 'accounts' | 'connect' | 'ready';

export const FLOW: ScreenId[] = ['preset', 'essentials', 'tailscale', 'remote', 'runner', 'accounts', 'connect', 'ready'];

export type PresetId = 'gui-host' | 'secure';
export type RunnerId = 'orca' | 't3code';

export type StepStatus =
  | { kind: 'unknown' }
  | { kind: 'checking' }
  | { kind: 'done'; detail: string }
  | { kind: 'missing'; detail?: string }
  | { kind: 'queued' }
  | { kind: 'running'; phase: 'downloading' | 'installing' | 'applying' | 'waiting'; progress?: number }
  | { kind: 'failed'; reason: string };

export interface CheckResult {
  ok: boolean;
  detail: string;
}

export interface Choices {
  preset: PresetId | null;
  runner: RunnerId | null;
}

export interface StepContext {
  sys: System;
  choices: Choices;
  log(line: string): void;
  progress(phase: 'downloading' | 'installing' | 'applying' | 'waiting', fraction?: number): void;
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
 * auto:    maclab applies it (Set up / Apply).
 * guided:  the person does it in System Settings or an app; maclab checks.
 * action:  maclab runs it when the person presses its button (logins).
 */
export type StepMode = 'auto' | 'guided' | 'action';

export interface StepDef {
  id: string;
  screen: ScreenId;
  title: string;
  why: string;
  mode: StepMode;
  dependsOn?: string[];
  /** Skipped for this preset/runner. */
  appliesTo?(choices: Choices): boolean;
  /** Shell lines shown under "Show commands" (and run for admin batches). */
  commands?(choices: Choices, sys: System): string[];
  /** Run as part of one admin script (preset screen). */
  admin?: boolean;
  check(ctx: StepContext): Promise<CheckResult>;
  apply?(ctx: StepContext): Promise<void>;
  guide?: Guide;
  actionLabel?: string;
}

export interface StepView {
  id: string;
  title: string;
  why: string;
  mode: StepMode;
  admin: boolean;
  status: StepStatus;
  commands: string[];
  log: string[];
  guide?: Guide;
  actionLabel?: string;
}

export interface Prompt {
  kind: 'password';
  reason: string;
}

export interface ConnectInfo {
  tailscaleName: string | null;
  tailscaleIp: string | null;
}

export interface ViewState {
  mode: 'real' | 'mock';
  scenario: string | null;
  screen: ScreenId;
  flow: ScreenId[];
  choices: Choices;
  steps: StepView[];
  busy: boolean;
  canNext: boolean;
  canSkip: boolean;
  prompt: Prompt | null;
  connect: ConnectInfo;
  user: string;
  message: string | null;
}

export type Intent =
  | { type: 'choosePreset'; preset: PresetId }
  | { type: 'chooseRunner'; runner: RunnerId }
  | { type: 'applyAll' }
  | { type: 'runStep'; id: string }
  | { type: 'retry'; id: string }
  | { type: 'open'; id: string }
  | { type: 'refresh' }
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'skip' }
  | { type: 'goto'; screen: ScreenId }
  | { type: 'submitPassword'; password: string }
  | { type: 'cancelPrompt' };
