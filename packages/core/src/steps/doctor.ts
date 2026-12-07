// Doctor: is this Mac still as setup left it, and how is it doing right now. Most of
// its rows are setup steps shown again (`alsoOn: ['doctor']`); these are its own.
import type { StepContext, StepDef } from '../types';
import { PATHS, probe, run } from '../util';
import { RUNNERS, installedApp, type RunnerRecipe } from './runner';

/** Free disk space below this needs attention (Xcode, simulators and caches fill a disk quickly). */
export const MIN_FREE_BYTES = 20e9;

export interface WhoLine {
  user: string;
  tty: string;
  /** Where the session comes from (SSH: the client's address); null for local ones. */
  host: string | null;
}

/** `who` lines: "admin  ttys004  Dec  7 10:12  (100.64.0.2)". */
export function parseWho(text: string): WhoLine[] {
  return text
    .split('\n')
    .map((l) => /^(\S+)\s+(\S+)\s+.*?(?:\(([^)]*)\))?\s*$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ user: m[1]!, tty: m[2]!, host: m[3]?.trim() || null }));
}

/** tmux and local X displays also put something in parentheses; they aren't remote. */
const remote = (l: WhoLine) => !!l.host && l.tty !== 'console' && !/^(tmux|:\d)/.test(l.host);

/** "agent at the screen · admin also logged in · admin over SSH (2 sessions)". */
export function describeSessions(consoleUser: string | null, lines: WhoLine[]): string {
  const atScreen = consoleUser && !['root', 'loginwindow', '_mbsetupuser'].includes(consoleUser) ? consoleUser : null;
  const parts = [atScreen ? `${atScreen} at the screen` : 'Nobody at the screen'];
  // Fast user switching: other desktop sessions, in the background.
  const otherGui = [...new Set(lines.filter((l) => l.tty === 'console' && l.user !== atScreen).map((l) => l.user))];
  for (const u of otherGui) parts.push(`${u} also logged in`);
  const ssh = new Map<string, number>();
  for (const l of lines.filter(remote)) ssh.set(l.user, (ssh.get(l.user) ?? 0) + 1);
  for (const [u, n] of ssh) parts.push(`${u} over SSH${n > 1 ? ` (${n} sessions)` : ''}`);
  return parts.join(' · ');
}

const gb = (bytes: number) => `${Math.round(bytes / 1e9)} GB`;

/** `df -k /`: free and total bytes of the system volume. */
export function parseDf(text: string): { free: number; total: number } | null {
  const row = text.trim().split('\n')[1]?.trim().split(/\s+/);
  if (!row || row.length < 4) return null;
  const total = Number(row[1]) * 1024;
  const free = Number(row[3]) * 1024;
  return Number.isFinite(total) && Number.isFinite(free) ? { free, total } : null;
}

/** The runner's process name: its bundle's CFBundleExecutable, else the app's name. */
export async function runnerProcess(ctx: StepContext, appPath: string): Promise<string> {
  const r = await probe(ctx, PATHS.defaults, ['read', `${appPath}/Contents/Info`, 'CFBundleExecutable']);
  const exe = r.code === 0 ? r.stdout.trim() : '';
  return exe || appPath.split('/').pop()!.replace(/\.app$/, '');
}

async function runnerState(ctx: StepContext): Promise<{ r: RunnerRecipe; app: string | null; running: boolean }> {
  const r = RUNNERS[ctx.choices.runner!];
  const app = await installedApp(ctx, r);
  if (!app) return { r, app, running: false };
  const p = await probe(ctx, PATHS.pgrep, ['-x', await runnerProcess(ctx, app)]);
  return { r, app, running: p.code === 0 };
}

export const doctorSteps: StepDef[] = [
  {
    id: 'doctor.sessions',
    screen: 'doctor',
    title: 'Who is logged in',
    why: 'Who is at the screen, who else has a desktop session, and who is connected over SSH. The runner needs a logged-in desktop session.',
    mode: 'info',
    commands: () => [`${PATHS.stat} -f %Su /dev/console`, PATHS.who],
    async check(ctx) {
      const [c, w] = await Promise.all([probe(ctx, PATHS.stat, ['-f', '%Su', '/dev/console']), probe(ctx, PATHS.who, [])]);
      if (c.code !== 0 && w.code !== 0) return { ok: true, detail: "Couldn't tell" };
      return { ok: true, detail: describeSessions(c.code === 0 ? c.stdout.trim() : null, w.code === 0 ? parseWho(w.stdout) : []) };
    },
  },
  {
    id: 'doctor.disk',
    screen: 'doctor',
    title: 'Free disk space',
    goal: `At least ${gb(MIN_FREE_BYTES)} free`,
    why: 'Xcode, simulators, caches and agents\' work trees fill a disk quickly; builds fail in odd ways when it is full.',
    mode: 'info',
    commands: () => [`${PATHS.df} -k /`],
    async check(ctx) {
      const d = parseDf((await probe(ctx, PATHS.df, ['-k', '/'])).stdout);
      if (!d) return { ok: false, detail: "Couldn't read free space" };
      return { ok: d.free >= MIN_FREE_BYTES, detail: `${gb(d.free)} free of ${gb(d.total)}` };
    },
  },
  {
    id: 'doctor.runner-running',
    screen: 'doctor',
    title: 'Runner is running',
    goal: 'Running',
    why: 'Your phone talks to the runner app on this Mac; if it isn\'t running, nothing answers.',
    mode: 'auto',
    dependsOn: ['runner.app'],
    appliesTo: (c) => !!c.runner,
    commands: (c) => {
      const app = c.runner ? RUNNERS[c.runner].app : '<runner>.app';
      return [`${PATHS.pgrep} -x <${app}'s executable>`, `${PATHS.open} -a <path of ${app}>`];
    },
    async check(ctx) {
      if (!ctx.choices.runner) return { ok: false, detail: 'No runner chosen' };
      const s = await runnerState(ctx);
      if (!s.app) return { ok: false, detail: `${s.r.name} is not installed` };
      return { ok: s.running, detail: `${s.r.name} is ${s.running ? '' : 'not '}running` };
    },
    async apply(ctx) {
      const r = RUNNERS[ctx.choices.runner!];
      const app = await installedApp(ctx, r);
      if (!app) throw new Error(`${r.name} is not installed`);
      ctx.progress('applying');
      const o = await run(ctx, PATHS.open, ['-a', app]);
      if (o.code !== 0) throw new Error(o.stderr.trim() || `Couldn't open ${r.name}`);
      // `open` returns as soon as the launch starts: give the process a few seconds to appear.
      const exe = await runnerProcess(ctx, app);
      for (let i = 0; i < 10; i++) {
        if ((await probe(ctx, PATHS.pgrep, ['-x', exe])).code === 0) return;
        await ctx.sys.sleep(500);
      }
    },
  },
  {
    id: 'doctor.autoupdate',
    screen: 'doctor',
    title: "macOS doesn't install updates by itself",
    goal: 'Updates wait for you',
    why: 'An update restarts the Mac whenever macOS decides. With FileVault on, the Mac then waits at the unlock screen until someone types the password there. Install them yourself in System Settings → Software Update, when it suits you.',
    mode: 'auto',
    admin: true,
    commands: () => [`${PATHS.defaults} write ${PATHS.softwareUpdatePrefs} AutomaticallyInstallMacOSUpdates -bool false`],
    async check(ctx) {
      const r = await probe(ctx, PATHS.defaults, ['read', PATHS.softwareUpdatePrefs, 'AutomaticallyInstallMacOSUpdates']);
      if (r.code === 0 && r.stdout.trim() === '0') return { ok: true, detail: 'Updates wait for you' };
      // Not set: recent macOS installs updates automatically unless told otherwise.
      return { ok: false, detail: r.code === 0 ? 'macOS installs updates by itself' : 'macOS installs updates by itself (the default)' };
    },
  },
];
