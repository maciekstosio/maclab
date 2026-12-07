// Packages (M3, SPEC §11.2): built-in groups of tools, each installed on request.
// Everything is installed once for the whole Mac, by an administrator (a
// standard user needs Unlock), so every account, and every agent account
// added later, finds it ready: Homebrew items, and mise tools installed with
// `mise install --system` (only Rust stays per account: rustup has no system
// install). maclab never uninstalls; updates are on the Updates screen.
import type { StepContext, StepDef } from '../types';
import { MISE_AS_ROOT, PATHS, lastLine, miseSystemConfigScript, must, probe, shimsOnPathScript } from '../util';
import { brewCommand, brewRun } from './essentials';
import { androidSteps, mobileSteps } from './mobile';

export type PackageGroup = 'Mobile' | 'Web' | 'Backend' | 'AI';
export const PACKAGE_GROUPS: PackageGroup[] = ['Mobile', 'Web', 'Backend', 'AI'];

type Source =
  /** Homebrew formulae, all of which must be installed. */
  | { kind: 'brew'; formulae: string[] }
  /** A Homebrew cask that installs an app into /Applications. */
  | { kind: 'cask'; cask: string; app: string }
  /** A mise tool, installed once for every account (`mise install --system`) and made their default in /etc/mise/config.toml. */
  | { kind: 'mise'; tool: string; version: string }
  /** A mise tool installed for this account only, as its global default (`mise use -g`). */
  | { kind: 'mise-user'; tool: string; version: string };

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
  { id: 'java', title: 'Java (JDK)', group: 'Mobile', why: 'The JDK Android builds (Gradle) need: Zulu 17, the version React Native recommends. Shared by every account, with mise.', source: { kind: 'mise', tool: 'java', version: 'zulu-17' } },
  { id: 'node', title: 'Node.js (LTS)', group: 'Web', why: 'JavaScript runtime, the current long-term-support release. Shared by every account, with mise.', source: { kind: 'mise', tool: 'node', version: 'lts' } },
  { id: 'pnpm', title: 'pnpm', group: 'Web', why: 'Fast, disk-efficient package manager for Node projects. Shared by every account, with mise.', source: { kind: 'mise', tool: 'pnpm', version: 'latest' } },
  { id: 'bun', title: 'Bun', group: 'Web', why: 'JavaScript runtime, bundler and package manager in one. Shared by every account, with mise.', source: { kind: 'mise', tool: 'bun', version: 'latest' } },
  {
    id: 'docker',
    title: 'Docker (colima)',
    group: 'Web',
    why: 'Containers without Docker Desktop: colima runs a small Linux VM, with the docker and docker-compose CLIs. Start it with `colima start`.',
    source: { kind: 'brew', formulae: ['colima', 'docker', 'docker-compose'] },
  },
  { id: 'python', title: 'Python', group: 'Backend', why: 'Python, the latest release. Shared by every account, with mise.', source: { kind: 'mise', tool: 'python', version: 'latest' } },
  { id: 'uv', title: 'uv', group: 'Backend', why: 'Fast Python package and project manager. Shared by every account, with mise.', source: { kind: 'mise', tool: 'uv', version: 'latest' } },
  { id: 'rust', title: 'Rust', group: 'Backend', why: "Rust toolchain (rustc, cargo) through rustup, stable channel. Per account, with mise: rustup can't be shared, so each account installs its own (no administrator needed).", source: { kind: 'mise-user', tool: 'rust', version: 'stable' } },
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

interface MiseInstall {
  version: string;
  install_path?: string;
  source?: { path?: string };
  installed?: boolean;
  active?: boolean;
}

function miseInstalls(json: string): MiseInstall[] | null {
  try {
    return (JSON.parse(json) as MiseInstall[]).filter((v) => v.installed !== false);
  } catch {
    return null;
  }
}

/** `mise ls --installed --json <tool>`: the active version, else the newest installed; null: none. */
export function parseMiseInstalled(json: string): string | null {
  const installed = miseInstalls(json) ?? [];
  return (installed.find((v) => v.active) ?? installed.at(-1))?.version ?? null;
}

/**
 * The same list, split into the shared (system) installs and this account's own.
 * `requested`: /etc/mise/config.toml asks for a shared one (without that, other
 * accounts' shims say "No version is set").
 */
export function parseMiseShared(json: string): { shared: string | null; own: string | null; requested: boolean } {
  const all = miseInstalls(json) ?? [];
  const isShared = (v: MiseInstall) => !!v.install_path?.startsWith(`${PATHS.miseSystemInstalls}/`);
  const pick = (l: MiseInstall[]) => (l.find((v) => v.active) ?? l.at(-1))?.version ?? null;
  const shared = all.filter(isShared);
  return { shared: pick(shared), own: pick(all.filter((v) => !isShared(v))), requested: shared.some((v) => v.source?.path === PATHS.miseSystemConfig) };
}

export function miseSystemScript(tool: string, version: string): string {
  return [
    'set -e',
    MISE_AS_ROOT,
    `${PATHS.mise} install --system ${tool}@${version}`,
    miseSystemConfigScript(tool, version),
    `${PATHS.mise} reshim --system`,
    shimsOnPathScript(),
  ].join('\n');
}

/** The shared shims are first on PATH (false: /etc/paths unreadable or without them). */
async function shimsOnPath(ctx: StepContext): Promise<boolean> {
  const paths = await ctx.sys.readFile(PATHS.etcPaths);
  return !!paths?.split('\n').some((l) => l.trim() === PATHS.miseSystemShims);
}

function packageStep(p: PackageDef): StepDef {
  const base = { id: packageStepId(p), screen: 'packages' as const, title: p.title, why: p.why, group: p.group, mode: 'auto' as const, goal: 'Installed', poll: false };
  const s = p.source;
  if (s.kind === 'mise')
    return {
      ...base,
      goal: 'Installed for every account',
      dependsOn: ['tool.mise'],
      password: true,
      commands: () => [
        `sudo ${PATHS.mise} install --system ${s.tool}@${s.version}`,
        `# ${s.tool} = "${s.version}" under [tools] in ${PATHS.miseSystemConfig}`,
        `sudo ${PATHS.mise} reshim --system`,
        `# ${PATHS.miseSystemShims} first in ${PATHS.etcPaths}`,
      ],
      async check(ctx) {
        const r = await probe(ctx, PATHS.mise, ['ls', '--installed', '--json', s.tool]);
        if (r.code === 127) return { ok: false, detail: 'mise is not installed' };
        const v = r.code === 0 ? parseMiseShared(r.stdout) : { shared: null, own: null, requested: false };
        if (!v.shared) return { ok: false, detail: v.own ? `${v.own} for your account only` : 'not installed' };
        if (!v.requested) return { ok: false, detail: `${v.shared} (shared), not in ${PATHS.miseSystemConfig}` };
        if (!(await shimsOnPath(ctx))) return { ok: false, detail: `${v.shared} (shared), not on PATH` };
        return { ok: true, detail: `${v.shared} (shared)` };
      },
      async apply(ctx) {
        ctx.progress('installing');
        const r = await ctx.sys.execAsAdmin(miseSystemScript(s.tool, s.version), { reason: `install ${p.title} for every account`, onLine: (l) => ctx.log(l), timeoutMs: 60 * 60_000 });
        if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || 'mise install --system failed');
      },
    };
  if (s.kind === 'mise-user')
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
