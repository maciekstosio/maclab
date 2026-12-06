import type { Answer, Result, Sources } from './app.contract.d.ts';
import { execFile, processStatus } from '@exact/child-process';

// Each program the app may start needs its own grant line.
const TOOLS = [
  { id: 'brew', name: 'Homebrew', args: ['--version'] },
  { id: 'git', name: 'git', args: ['--version'] },
  { id: 'gh', name: 'GitHub CLI', args: ['--version'] },
  { id: 'mise', name: 'mise', args: ['--version'] },
  { id: 'tailscale', name: 'Tailscale', args: ['version'] },
  { id: 'claude', name: 'Claude Code', args: ['--version'] },
  { id: 'codex', name: 'Codex', args: ['--version'] },
] as const;

// Grants must be a literal: one line per program in TOOLS.
export const grants = [
  'process.spawn path:brew',
  'process.spawn path:git',
  'process.spawn path:gh',
  'process.spawn path:mise',
  'process.spawn path:tailscale',
  'process.spawn path:claude',
  'process.spawn path:codex',
].join('\n');

type Probe = { id: string; name: string; state: string; detail: string };

// Mock answers: what a half-set-up Mac looks like.
const MOCK: Record<string, string | null> = {
  brew: 'Homebrew 5.0.4',
  git: 'git version 2.50.1 (Apple Git-155)',
  gh: 'gh version 2.83.0',
  mise: null,
  tailscale: null,
  claude: null,
  codex: null,
};

const real = (): boolean => {
  try {
    return processStatus().available === true;
  } catch {
    return false;
  }
};

const firstLine = (s: string) => s.trim().split('\n')[0] ?? '';

async function probe(t: (typeof TOOLS)[number]): Promise<Probe> {
  if (!real()) {
    const v = MOCK[t.id];
    return { id: t.id, name: t.name, state: v ? 'installed' : 'missing', detail: v ?? 'not installed' };
  }
  try {
    const r = await execFile(`path:${t.id}`, [...t.args], { encoding: 'utf8', timeout: 5000 });
    if (r.code === 0) return { id: t.id, name: t.name, state: 'installed', detail: firstLine(String(r.stdout)) };
    return { id: t.id, name: t.name, state: 'error', detail: `exit ${r.code}: ${firstLine(String(r.stderr))}` };
  } catch (x) {
    const code = (x as { code?: string }).code ?? 'error';
    const missing = code === 'ENOENT';
    return {
      id: t.id,
      name: t.name,
      state: missing ? 'missing' : 'error',
      detail: missing ? 'not installed' : `${code}: ${(x as Error).message}`,
    };
  }
}

const sources: Sources = {
  environment: (): Result<'environment'> => {
    let status = 'unknown';
    try {
      status = JSON.stringify(processStatus());
    } catch (x) {
      status = (x as Error).message;
    }
    return real()
      ? { mode: 'real', note: `child processes: ${status}` }
      : { mode: 'MOCK — nothing on this Mac is checked or changed', note: `child processes: ${status}` };
  },
  probes: async ([_gen]): Promise<Result<'probes'>> => Promise.all(TOOLS.map(probe)),
};

export const answer: Answer = (source, args, store, storage, native) =>
  sources[source](args, store, storage, native);
