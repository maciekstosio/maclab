// Updates: outdated Homebrew packages and mise tools (local queries, nothing installed).
// macOS updates are yours, in System Settings → Software Update (SPEC §11.2).
// Nothing updates by itself: each row has its own button.
import type { StepDef } from '../types';
import { PATHS, must, probe } from '../util';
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

/** `mise outdated --json`: {tool: {name, current, latest}}, keyed by the tool's name. */
export function parseMiseOutdated(json: string): string[] | null {
  try {
    const j = JSON.parse(json) as Record<string, { current?: string; latest?: string }>;
    return Object.entries(j).map(([k, t]) => (t.current && t.latest ? `${k} ${t.current} → ${t.latest}` : k));
  } catch {
    return null;
  }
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
    id: 'update.mise',
    screen: 'updates',
    title: 'mise tools',
    why: 'Your own runtimes and tools (Node, pnpm, Ruby, Java…). Per account, no administrator needed.',
    mode: 'action',
    actionLabel: 'Upgrade all',
    poll: false,
    dependsOn: ['tool.mise'],
    commands: () => [`${PATHS.mise} upgrade`],
    async check(ctx) {
      const r = await probe(ctx, PATHS.mise, ['outdated', '--json']);
      if (r.code === 127) return { ok: false, detail: 'mise is not installed' };
      const list = parseMiseOutdated(r.stdout);
      if (!list) return { ok: false, detail: "Couldn't read mise outdated" };
      return list.length ? { ok: false, detail: outdated(list) } : { ok: true, detail: 'Everything up to date' };
    },
    async apply(ctx) {
      ctx.progress('installing');
      await must(ctx, PATHS.mise, ['upgrade'], 30 * 60_000);
    },
  },
];
