// Updates: outdated Homebrew packages and mise tools (local queries, nothing installed).
// macOS updates are yours, in System Settings → Software Update (SPEC §11.2).
// Nothing updates by itself: each row has its own button.
import type { StepDef } from '../types';
import type { StepContext } from '../types';
import { MISE_AS_ROOT, PATHS, lastLine, must, probe, shimsOnPathScript } from '../util';
import { brewCommand, brewRun } from './essentials';

interface BrewOutdated {
  formulae?: { name: string; installed_versions?: string[]; current_version?: string }[];
  casks?: { name: string; installed_versions?: string[] | string; current_version?: string }[];
}

/** "gh 2.60.0 → 2.61.0" for each outdated formula and cask. */
export function parseBrewOutdated(json: string): string[] | null {
  try {
    const j = JSON.parse(json) as BrewOutdated;
    return [...(j.formulae ?? []), ...(j.casks ?? [])].map((p) => {
      const from = ([] as string[]).concat(p.installed_versions ?? []).at(-1);
      return from && p.current_version ? `${p.name} ${from} → ${p.current_version}` : p.name;
    });
  } catch {
    return null;
  }
}

/**
 * `mise outdated --json`: {tool: {name, current, latest, source}}, keyed by the
 * tool's name. `shared`: only the tools /etc/mise/config.toml requests (true),
 * or only the others (false); omitted: all.
 */
export function parseMiseOutdated(json: string, shared?: boolean): string[] | null {
  const list = miseOutdated(json, shared);
  return list && list.map((t) => t.text);
}

function miseOutdated(json: string, shared?: boolean): { name: string; text: string }[] | null {
  try {
    const j = JSON.parse(json) as Record<string, { current?: string; latest?: string; source?: { path?: string } }>;
    return Object.entries(j)
      .filter(([, t]) => shared === undefined || (t.source?.path === PATHS.miseSystemConfig) === shared)
      .map(([k, t]) => ({ name: k, text: t.current && t.latest ? `${k} ${t.current} → ${t.latest}` : k }));
  } catch {
    return null;
  }
}

async function outdatedMise(ctx: StepContext, shared: boolean) {
  const r = await probe(ctx, PATHS.mise, ['outdated', '--json']);
  if (r.code === 127) return { error: 'mise is not installed' };
  const list = miseOutdated(r.stdout, shared);
  return list ? { list } : { error: "Couldn't read mise outdated" };
}

/** Upgrades the shared tools (root, nothing of the admin's own) and refreshes their shims. */
export function miseSystemUpgradeScript(): string {
  return ['set -e', MISE_AS_ROOT, `${PATHS.mise} upgrade`, `${PATHS.mise} reshim --system`, shimsOnPathScript()].join('\n');
}

/** "3 outdated: gh 2.60 → 2.61, mise …, node …" (the first three, then "…"). */
function outdated(list: string[]): string {
  return `${list.length} outdated: ${list.slice(0, 3).join(', ')}${list.length > 3 ? ', …' : ''}`;
}

/** brew outdated would otherwise update Homebrew itself first. */
const NO_AUTO_UPDATE = { HOMEBREW_NO_AUTO_UPDATE: '1' };

export const updateSteps: StepDef[] = [
  {
    id: 'update.brew',
    screen: 'updates',
    title: 'Homebrew packages',
    why: 'Command-line tools and apps installed with Homebrew (gh, mise, Tailscale, Codex…). Homebrew belongs to an administrator.',
    mode: 'action',
    actionLabel: 'Upgrade all',
    brew: true,
    poll: false,
    dependsOn: ['tool.homebrew'],
    commands: brewCommand([], 'upgrade'),
    async check(ctx) {
      const r = await probe(ctx, PATHS.brew, ['outdated', '--json=v2'], NO_AUTO_UPDATE);
      if (r.code === 127) return { ok: false, detail: 'Homebrew is not installed' };
      const list = parseBrewOutdated(r.stdout);
      if (!list) return { ok: false, detail: "Couldn't read brew outdated" };
      return list.length ? { ok: false, detail: outdated(list) } : { ok: true, detail: 'Everything up to date' };
    },
    apply: (ctx) => brewRun(ctx, 'upgrade', [], 'upgrade Homebrew packages', 60 * 60_000),
  },
  {
    id: 'update.mise-shared',
    screen: 'updates',
    title: 'Shared mise tools',
    why: 'The runtimes every account shares (Node, pnpm, Bun, Python, uv, Java), from /etc/mise/config.toml. Only an administrator upgrades them.',
    mode: 'action',
    actionLabel: 'Upgrade all',
    password: true,
    poll: false,
    dependsOn: ['tool.mise'],
    commands: () => [`sudo ${PATHS.mise} upgrade   # the shared tools only`, `sudo ${PATHS.mise} reshim --system`],
    async check(ctx) {
      const o = await outdatedMise(ctx, true);
      if (!o.list) return { ok: false, detail: o.error };
      return o.list.length ? { ok: false, detail: outdated(o.list.map((t) => t.text)) } : { ok: true, detail: 'Everything up to date' };
    },
    async apply(ctx) {
      ctx.progress('installing');
      const r = await ctx.sys.execAsAdmin(miseSystemUpgradeScript(), { reason: 'upgrade the shared mise tools', onLine: (l) => ctx.log(l), timeoutMs: 30 * 60_000 });
      if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || 'mise upgrade failed');
    },
  },
  {
    id: 'update.mise',
    screen: 'updates',
    title: 'Your mise tools',
    why: "Runtimes and tools you installed for your own account (Rust, or anything you added with `mise use -g`). No administrator needed.",
    mode: 'action',
    actionLabel: 'Upgrade all',
    poll: false,
    dependsOn: ['tool.mise'],
    commands: () => [`${PATHS.mise} upgrade <your tools>`],
    async check(ctx) {
      const o = await outdatedMise(ctx, false);
      if (!o.list) return { ok: false, detail: o.error };
      return o.list.length ? { ok: false, detail: outdated(o.list.map((t) => t.text)) } : { ok: true, detail: 'Everything up to date' };
    },
    async apply(ctx) {
      // Named, so mise leaves the shared tools (which need root) alone.
      const o = await outdatedMise(ctx, false);
      if (!o.list) throw new Error(o.error);
      if (!o.list.length) return;
      ctx.progress('installing');
      await must(ctx, PATHS.mise, ['upgrade', ...o.list.map((t) => t.name)], 30 * 60_000);
    },
  },
];
