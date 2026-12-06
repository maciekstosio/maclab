import type { ExecResult, StepContext } from './types';

export const PATHS = {
  brew: '/opt/homebrew/bin/brew',
  gh: '/opt/homebrew/bin/gh',
  mise: '/opt/homebrew/bin/mise',
  codex: '/opt/homebrew/bin/codex',
  tailscaleApp: '/Applications/Tailscale.app',
  tailscaleCli: '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  pmset: '/usr/bin/pmset',
  socketfilterfw: '/usr/libexec/ApplicationFirewall/socketfilterfw',
  defaults: '/usr/bin/defaults',
  fdesetup: '/usr/bin/fdesetup',
  xcodeSelect: '/usr/bin/xcode-select',
  nc: '/usr/bin/nc',
  launchctl: '/bin/launchctl',
  ditto: '/usr/bin/ditto',
  installer: '/usr/sbin/installer',
  softwareupdate: '/usr/sbin/softwareupdate',
  bash: '/bin/bash',
  id: '/usr/bin/id',
} as const;

export const claudePath = (home: string) => `${home}/.local/bin/claude`;

/** Runs a command, streaming its output into the step's log. */
export async function run(ctx: StepContext, cmd: string, args: string[], timeoutMs?: number): Promise<ExecResult> {
  ctx.log(`$ ${[cmd, ...args].map(quote).join(' ')}`);
  const r = await ctx.sys.exec(cmd, args, { onLine: (l) => ctx.log(l), timeoutMs });
  if (r.code !== 0) ctx.log(`exit ${r.code}`);
  return r;
}

/** Like run, but throws a readable error on a non-zero exit. */
export async function must(ctx: StepContext, cmd: string, args: string[], timeoutMs?: number): Promise<ExecResult> {
  const r = await run(ctx, cmd, args, timeoutMs);
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || `${cmd} exited ${r.code}`);
  return r;
}

/** Quiet exec for checks (no log). */
export async function probe(ctx: StepContext, cmd: string, args: string[]): Promise<ExecResult> {
  try {
    return await ctx.sys.exec(cmd, args, { timeoutMs: 15000 });
  } catch (e) {
    return { code: 127, stdout: '', stderr: (e as Error).message };
  }
}

export const firstLine = (s: string) => s.trim().split('\n')[0]?.trim() ?? '';
export const lastLine = (s: string) => s.trim().split('\n').pop()?.trim() ?? '';

export function quote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Minimal parser for electron-builder's latest-mac.yml: version + files[{url, sha512, size}]. */
export function parseLatestMacYml(text: string): { version: string; files: { url: string; sha512: string; size: number }[] } {
  const version = /^version:\s*'?([^'\n]+)'?\s*$/m.exec(text)?.[1]?.trim() ?? '';
  const files: { url: string; sha512: string; size: number }[] = [];
  let cur: { url?: string; sha512?: string; size?: number } | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const url = /^\s*-\s+url:\s*(.+)$/.exec(line);
    if (url) {
      if (cur?.url) files.push({ url: cur.url, sha512: cur.sha512 ?? '', size: cur.size ?? 0 });
      cur = { url: url[1]!.trim() };
      continue;
    }
    if (!cur || !/^\s{4,}\w/.test(line)) {
      if (cur?.url && /^\S/.test(line)) {
        files.push({ url: cur.url, sha512: cur.sha512 ?? '', size: cur.size ?? 0 });
        cur = null;
      }
      continue;
    }
    const kv = /^\s+(\w+):\s*(.+)$/.exec(line);
    if (kv?.[1] === 'sha512') cur.sha512 = kv[2]!.trim();
    if (kv?.[1] === 'size') cur.size = Number(kv[2]);
  }
  if (cur?.url) files.push({ url: cur.url, sha512: cur.sha512 ?? '', size: cur.size ?? 0 });
  return { version, files };
}
