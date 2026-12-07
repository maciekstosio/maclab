// Updates: what's pending, read from caches and local queries (cheap, nothing installed).
// Nothing updates by itself: each row has its own button.
import type { StepDef } from '../types';
import { PATHS, must, probe } from '../util';
import { brewCommand, brewRun } from './essentials';

/** Titles in `defaults read …SoftwareUpdate RecommendedUpdates` (the last scan's result, an old-style plist array). */
export function parseRecommendedUpdates(text: string): string[] {
  const items = text.split(/\}\s*,?/).filter((b) => b.includes('='));
  return items.map((b) => {
    const name = /"Display Name"\s*=\s*"?([^";\n]+)"?;/.exec(b)?.[1]?.trim();
    const version = /"Display Version"\s*=\s*"?([^";\n]+)"?;/.exec(b)?.[1]?.trim();
    const id = /Identifier\s*=\s*"?([^";\n]+)"?;/.exec(b)?.[1]?.trim();
    const title = name ?? id ?? 'Update';
    return version && !title.includes(version) ? `${title} ${version}` : title;
  });
}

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

const SOFTWARE_UPDATE = 'x-apple.systempreferences:com.apple.Software-Update-Settings.extension';
/** brew outdated would otherwise update Homebrew itself first. */
const NO_AUTO_UPDATE = { HOMEBREW_NO_AUTO_UPDATE: '1' };

export const updateSteps: StepDef[] = [
  {
    id: 'update.macos',
    screen: 'updates',
    title: 'macOS updates',
    why: 'Security fixes and new macOS versions (Command Line Tools updates show up here too). System Settings installs them with an authenticated restart, so a FileVault Mac comes back unlocked.',
    mode: 'guided',
    commands: () => [`${PATHS.defaults} read ${PATHS.softwareUpdatePrefs} RecommendedUpdates`, `${PATHS.defaults} read ${PATHS.softwareUpdatePrefs} LastSuccessfulDate`],
    guide: {
      instructions: [
        'Open System Settings → General → Software Update.',
        'Install the updates it lists. The Mac restarts and comes back by itself, unlocked even with FileVault on.',
        'Do it when nobody is using the runner: running agents stop during the restart.',
      ],
      settingsUrl: SOFTWARE_UPDATE,
      openLabel: 'Open Software Update',
    },
    async check(ctx) {
      const [list, last] = await Promise.all([
        probe(ctx, PATHS.defaults, ['read', PATHS.softwareUpdatePrefs, 'RecommendedUpdates']),
        probe(ctx, PATHS.defaults, ['read', PATHS.softwareUpdatePrefs, 'LastSuccessfulDate']),
      ]);
      const pending = list.code === 0 ? parseRecommendedUpdates(list.stdout) : [];
      if (pending.length) return { ok: false, detail: `${pending.length} pending: ${pending.join(', ')}` };
      const date = last.code === 0 ? /\d{4}-\d{2}-\d{2}/.exec(last.stdout)?.[0] : undefined;
      return { ok: true, detail: date ? `Up to date (checked ${date})` : 'Up to date' };
    },
  },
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
