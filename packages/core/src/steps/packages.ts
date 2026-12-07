// Packages (M3, SPEC §11.2): built-in groups of tools, each installed on request.
// Machine-wide items come from Homebrew (an administrator's; a standard user
// needs Unlock), per-user items from mise (each account its own, no admin).
// maclab never uninstalls; updates are on the Updates screen.
import type { StepContext, StepDef } from '../types';
import { PATHS, must, probe } from '../util';
import { brewCommand, brewRun } from './essentials';
import { androidSteps, mobileSteps } from './mobile';

export type PackageGroup = 'Mobile' | 'Web' | 'Backend' | 'AI';
export const PACKAGE_GROUPS: PackageGroup[] = ['Mobile', 'Web', 'Backend', 'AI'];

type Source =
  /** Homebrew formulae, all of which must be installed. */
  | { kind: 'brew'; formulae: string[] }
  /** A Homebrew cask that installs an app into /Applications. */
  | { kind: 'cask'; cask: string; app: string }
  /** A mise tool, installed for this account and made its global default (`mise use -g`). */
  | { kind: 'mise'; tool: string; version: string };

export interface PackageDef {
  id: string;
  title: string;
  group: PackageGroup;
  why: string;
  source: Source;
}

export const PACKAGES: PackageDef[] = [
  { id: 'cocoapods', title: 'CocoaPods', group: 'Mobile', why: 'Dependency manager for iOS projects (React Native and Flutter apps use it).', source: { kind: 'brew', formulae: ['cocoapods'] } },
  { id: 'watchman', title: 'Watchman', group: 'Mobile', why: 'File watcher that React Native\'s bundler uses to pick up changes quickly.', source: { kind: 'brew', formulae: ['watchman'] } },
  { id: 'fastlane', title: 'fastlane', group: 'Mobile', why: 'Automates iOS and Android builds, signing and store uploads.', source: { kind: 'brew', formulae: ['fastlane'] } },
  { id: 'java', title: 'Java (JDK)', group: 'Mobile', why: 'The JDK Android builds (Gradle) need: installs Zulu 17, the version React Native recommends; any JDK already installed with mise counts. Per account, with mise.', source: { kind: 'mise', tool: 'java', version: 'zulu-17' } },
  { id: 'node', title: 'Node.js (LTS)', group: 'Web', why: 'JavaScript runtime, the current long-term-support release. Per account, with mise.', source: { kind: 'mise', tool: 'node', version: 'lts' } },
  { id: 'pnpm', title: 'pnpm', group: 'Web', why: 'Fast, disk-efficient package manager for Node projects. Per account, with mise.', source: { kind: 'mise', tool: 'pnpm', version: 'latest' } },
  { id: 'bun', title: 'Bun', group: 'Web', why: 'JavaScript runtime, bundler and package manager in one. Per account, with mise.', source: { kind: 'mise', tool: 'bun', version: 'latest' } },
  {
    id: 'docker',
    title: 'Docker (colima)',
    group: 'Web',
    why: 'Containers without Docker Desktop: colima runs a small Linux VM, with the docker and docker-compose CLIs. Start it with `colima start`.',
    source: { kind: 'brew', formulae: ['colima', 'docker', 'docker-compose'] },
  },
  { id: 'python', title: 'Python', group: 'Backend', why: 'Python, the latest release. Per account, with mise.', source: { kind: 'mise', tool: 'python', version: 'latest' } },
  { id: 'uv', title: 'uv', group: 'Backend', why: 'Fast Python package and project manager. Per account, with mise.', source: { kind: 'mise', tool: 'uv', version: 'latest' } },
  { id: 'rust', title: 'Rust', group: 'Backend', why: 'Rust toolchain (rustc, cargo) through rustup, stable channel. Per account, with mise.', source: { kind: 'mise', tool: 'rust', version: 'stable' } },
  { id: 'postgresql', title: 'PostgreSQL 17', group: 'Backend', why: 'The database. Installed, not started: run `brew services start postgresql@17` when you need it.', source: { kind: 'brew', formulae: ['postgresql@17'] } },
  { id: 'redis', title: 'Redis', group: 'Backend', why: 'In-memory store. Installed, not started: run `brew services start redis` when you need it.', source: { kind: 'brew', formulae: ['redis'] } },
  { id: 'gemini', title: 'Gemini CLI', group: 'AI', why: "Google's coding agent CLI.", source: { kind: 'brew', formulae: ['gemini-cli'] } },
  { id: 'ollama', title: 'Ollama', group: 'AI', why: 'Runs open models locally (Llama, Qwen, Gemma…), with an API other tools can use.', source: { kind: 'cask', cask: 'ollama-app', app: '/Applications/Ollama.app' } },
];

export const packageStepId = (p: PackageDef) => `pkg.${p.id}`;

/** A formula's installed version, from its keg's install receipt (no brew call; null: not installed). */
async function formulaVersion(ctx: StepContext, formula: string): Promise<string | null> {
  const receipt = await ctx.sys.readFile(`${PATHS.homebrewPrefix}/opt/${formula}/INSTALL_RECEIPT.json`);
  if (receipt === null) return null;
  try {
    const j = JSON.parse(receipt) as { source?: { versions?: { stable?: string } } };
    return j.source?.versions?.stable ?? 'installed';
  } catch {
    return 'installed';
  }
}

/** `mise ls --installed --json <tool>`: the active version, else the newest installed; null: none. */
export function parseMiseInstalled(json: string): string | null {
  try {
    const list = JSON.parse(json) as { version: string; installed?: boolean; active?: boolean }[];
    const installed = list.filter((v) => v.installed !== false);
    return (installed.find((v) => v.active) ?? installed.at(-1))?.version ?? null;
  } catch {
    return null;
  }
}

function packageStep(p: PackageDef): StepDef {
  const base = { id: packageStepId(p), screen: 'packages' as const, title: p.title, why: p.why, group: p.group, mode: 'auto' as const, goal: 'Installed', poll: false };
  const s = p.source;
  if (s.kind === 'mise')
    return {
      ...base,
      dependsOn: ['tool.mise'],
      commands: () => [`${PATHS.mise} use -g ${s.tool}@${s.version}`],
      async check(ctx) {
        const r = await probe(ctx, PATHS.mise, ['ls', '--installed', '--json', s.tool]);
        if (r.code === 127) return { ok: false, detail: 'mise is not installed' };
        const v = r.code === 0 ? parseMiseInstalled(r.stdout) : null;
        return v ? { ok: true, detail: `${v} (mise)` } : { ok: false, detail: 'not installed' };
      },
      async apply(ctx) {
        ctx.progress('installing');
        await must(ctx, PATHS.mise, ['use', '-g', `${s.tool}@${s.version}`], 60 * 60_000);
      },
    };
  if (s.kind === 'cask')
    return {
      ...base,
      dependsOn: ['tool.homebrew'],
      brew: true,
      commands: brewCommand(['--cask', s.cask]),
      async check(ctx) {
        if (!(await ctx.sys.exists(s.app))) return { ok: false, detail: 'not installed' };
        const r = await probe(ctx, PATHS.defaults, ['read', `${s.app}/Contents/Info`, 'CFBundleShortVersionString']);
        return { ok: true, detail: r.code === 0 && r.stdout.trim() ? r.stdout.trim() : 'installed' };
      },
      apply: (ctx) => brewRun(ctx, 'install', ['--cask', s.cask], `install ${p.title}`),
    };
  return {
    ...base,
    dependsOn: ['tool.homebrew'],
    brew: true,
    commands: brewCommand(s.formulae),
    async check(ctx) {
      const versions = await Promise.all(s.formulae.map((f) => formulaVersion(ctx, f)));
      const missing = s.formulae.filter((_, i) => !versions[i]);
      if (missing.length === s.formulae.length) return { ok: false, detail: 'not installed' };
      if (missing.length) return { ok: false, detail: `${missing.join(', ')} not installed` };
      return { ok: true, detail: s.formulae.length > 1 ? s.formulae.map((f, i) => `${f} ${versions[i]}`).join(', ') : versions[0]! };
    },
    apply: (ctx) => brewRun(ctx, 'install', s.formulae, `install ${p.title}`),
  };
}

/** Mobile first: Xcode and its Simulator, the Homebrew/mise items, then Android (after Java). */
export const packageSteps: StepDef[] = [
  ...mobileSteps,
  ...PACKAGES.filter((p) => p.group === 'Mobile').map(packageStep),
  ...androidSteps,
  ...PACKAGES.filter((p) => p.group !== 'Mobile').map(packageStep),
];
