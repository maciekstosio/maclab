import type { ExecResult, Role, StepContext, StepDef } from '../types';
import { PATHS, claudePath, firstLine, lastLine, must, probe, quote, run } from '../util';
import { tailscaleCli } from './guided';

async function version(ctx: StepContext, cmd: string, args = ['--version']) {
  const r = await probe(ctx, cmd, args);
  return r.code === 0 ? { ok: true, detail: firstLine(r.stdout) || 'installed' } : { ok: false, detail: 'not installed' };
}

export type BrewSubcommand = 'install' | 'upgrade';

/**
 * The root script a standard user (after Unlock) runs brew through: Homebrew
 * refuses root and must stay single-owner, so it runs as the owner of its prefix.
 */
export function brewAsOwnerScript(args: string[], sub: BrewSubcommand = 'install'): string {
  return [...brewOwner, asOwner([sub, ...args])].join('\n');
}

const asOwner = (args: string[]) => `${PATHS.sudo} -H -u "$owner" /usr/bin/env NONINTERACTIVE=1 HOMEBREW_NO_ENV_HINTS=1 ${[PATHS.brew, ...args].map(quote).join(' ')}`;

const brewOwner = [
  'set -e',
  `owner=$(${PATHS.stat} -f %Su ${PATHS.homebrewPrefix})`,
  'if [ -z "$owner" ] || [ "$owner" = root ]; then echo "Homebrew has no admin owner ($owner)" >&2; exit 1; fi',
    // Homebrew needs a working directory its owner can read.
    'cd /',
];

/**
 * A cask that is a .pkg: brew would run `sudo installer` itself, with no way to
 * ask for the password here. So brew only downloads it and checks its sha256, and
 * maclab runs the installer with its own admin prompt.
 */
async function pkgCaskInstall(ctx: StepContext, cask: string, reason: string) {
  const opts = { reason, onLine: (l: string) => ctx.log(l), timeoutMs: 30 * 60_000 };
  const fetch = ['fetch', '--cask', cask];
  const cached = ['--cache', '--cask', cask];
  if (ctx.role === 'admin') {
    ctx.progress('downloading');
    await must(ctx, PATHS.brew, fetch, opts.timeoutMs);
    const pkg = lastLine((await must(ctx, PATHS.brew, cached, 60_000)).stdout);
    if (!/^\/.+\.pkg$/.test(pkg)) throw new Error(`Homebrew downloaded no .pkg for ${cask}`);
    ctx.progress('installing');
    const r = await ctx.sys.execAsAdmin(`${PATHS.installer} -pkg ${quote(pkg)} -target /`, opts);
    if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || 'installer failed');
    return;
  }
  ctx.progress('installing');
  const script = [...brewOwner, asOwner(fetch), `pkg=$(${asOwner(cached)})`, `${PATHS.installer} -pkg "$pkg" -target /`].join('\n');
  const r = await ctx.sys.execAsAdmin(script, opts);
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || 'installer failed');
}

export const brewCommand = (args: string[], sub: BrewSubcommand = 'install') => (_c: unknown, _sys: unknown, role: Role) => {
  const line = [PATHS.brew, sub, ...args].join(' ');
  return role === 'standard' ? [`# as administrator: sudo -H -u <Homebrew's owner> ${line}`] : [line];
};

/** brew install/upgrade: directly for an admin; for a standard user (after Unlock) as Homebrew's owner, never as root. */
export async function brewRun(ctx: StepContext, sub: BrewSubcommand, args: string[], reason: string, timeoutMs = 30 * 60_000) {
  ctx.progress('installing');
  if (ctx.role === 'admin') {
    const r = await run(ctx, PATHS.brew, [sub, ...args], timeoutMs);
    if (r.code !== 0) throw brewError(r, sub, args);
    return;
  }
  const r = await ctx.sys.execAsAdmin(brewAsOwnerScript(args, sub), { reason, onLine: (l) => ctx.log(l), timeoutMs });
  if (r.code !== 0) throw brewError(r, sub, args);
}

/** A package whose own installer or uninstaller calls sudo can only ask for the password in a terminal. */
function brewError(r: ExecResult, sub: BrewSubcommand, args: string[]): Error {
  if (/sudo: a (password|terminal) is required/.test(`${r.stderr}\n${r.stdout}`))
    return new Error(`One of these packages asks for your password itself. As the administrator, run in Terminal: ${[PATHS.brew, sub, ...args].join(' ')}`);
  return new Error(lastLine(r.stderr) || lastLine(r.stdout) || 'brew failed');
}

const brewInstall = (ctx: StepContext, args: string[]) => brewRun(ctx, 'install', args, `install ${args.at(-1)}`);

export const essentialSteps: StepDef[] = [
  {
    id: 'tool.clt',
    screen: 'essentials',
    alsoOn: ['doctor'],
    title: 'Xcode Command Line Tools',
    goal: 'Installed',
    why: 'Compilers, git and headers that Homebrew and almost every developer tool need.',
    mode: 'auto',
    password: true,
    commands: () => [
      'touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress',
      `${PATHS.softwareupdate} --list   # find "Command Line Tools for Xcode-…"`,
      `sudo ${PATHS.softwareupdate} --install "<that label>" --verbose`,
    ],
    check: (ctx) =>
      probe(ctx, PATHS.xcodeSelect, ['-p']).then((r) =>
        r.code === 0 ? { ok: true, detail: r.stdout.trim() } : { ok: false, detail: 'not installed' },
      ),
    async apply(ctx) {
      const flag = '/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress';
      ctx.progress('downloading');
      await must(ctx, '/usr/bin/touch', [flag]);
      // Right after a restart (e.g. a fresh Mac) Apple's update service is busy with its own scan
      // and `--list` just hangs. Give it a few minutes, then restart the service once and retry.
      let list = await run(ctx, PATHS.softwareupdate, ['--list'], 3 * 60_000);
      if (list.code !== 0) {
        ctx.log("Apple's update service didn't answer (it's often busy right after a restart): restarting it and trying again.");
        await ctx.sys.execAsAdmin(`${PATHS.launchctl} kickstart -k system/com.apple.softwareupdated`, {
          reason: "restart Apple's update service",
          onLine: (l) => ctx.log(l),
          timeoutMs: 60_000,
        });
        await ctx.sys.sleep(5000);
        list = await run(ctx, PATHS.softwareupdate, ['--list'], 6 * 60_000);
      }
      if (list.code !== 0)
        throw new Error(
          list.code === 128
            ? "Apple's update service didn't answer for 9 minutes. Try again in a few minutes."
            : firstLine(list.stderr) || `softwareupdate --list exited ${list.code}`,
        );
      const label = latestCltLabel(list.stdout);
      if (!label) throw new Error('softwareupdate did not offer Command Line Tools');
      ctx.progress('installing');
      const r = await ctx.sys.execAsAdmin(`${PATHS.softwareupdate} --install '${label}' --verbose\nrm -f ${flag}`, {
        reason: 'install the Xcode Command Line Tools',
        onLine: (l) => ctx.log(l),
        timeoutMs: 60 * 60_000,
      });
      if (r.code !== 0) throw new Error(r.stderr.trim() || 'softwareupdate failed');
    },
  },
  {
    id: 'tool.homebrew',
    screen: 'essentials',
    alsoOn: ['doctor'],
    title: 'Homebrew',
    goal: 'Installed',
    why: 'The package manager maclab uses for the other tools, and you will for everything else.',
    mode: 'auto',
    password: true,
    dependsOn: ['tool.clt'],
    commands: () => [
      '# latest Homebrew.pkg from github.com/Homebrew/brew/releases',
      `sudo ${PATHS.installer} -pkg Homebrew.pkg -target /`,
    ],
    check: (ctx) => version(ctx, PATHS.brew),
    async apply(ctx) {
      const rel = JSON.parse(await ctx.sys.fetchText('https://api.github.com/repos/Homebrew/brew/releases/latest')) as {
        tag_name: string;
        assets: { name: string; browser_download_url: string }[];
      };
      const pkg = rel.assets.find((a) => a.name.endsWith('.pkg'));
      if (!pkg) throw new Error(`Homebrew ${rel.tag_name} has no .pkg`);
      const dir = await ctx.sys.makeTempDir();
      const dest = `${dir}/${pkg.name}`;
      ctx.log(`Downloading Homebrew ${rel.tag_name}`);
      ctx.progress('downloading', 0);
      await ctx.sys.download(pkg.browser_download_url, dest, (f) => ctx.progress('downloading', f));
      ctx.progress('installing');
      const r = await ctx.sys.execAsAdmin(`${PATHS.installer} -pkg '${dest}' -target /`, {
        reason: 'install Homebrew',
        onLine: (l) => ctx.log(l),
        timeoutMs: 20 * 60_000,
      });
      if (r.code !== 0) throw new Error(r.stderr.trim() || 'installer failed');
    },
  },
  {
    id: 'tool.gh',
    screen: 'essentials',
    alsoOn: ['doctor'],
    title: 'GitHub CLI',
    goal: 'Installed',
    why: 'Clone, review and open pull requests from the terminal; agents use it too.',
    mode: 'auto',
    dependsOn: ['tool.homebrew'],
    brew: true,
    commands: brewCommand(['gh']),
    check: (ctx) => version(ctx, PATHS.gh),
    apply: (ctx) => brewInstall(ctx, ['gh']),
  },
  {
    id: 'tool.mise',
    screen: 'essentials',
    alsoOn: ['doctor'],
    title: 'mise',
    goal: 'Installed',
    why: 'Installs per-project Node, Ruby, Java and more without fighting system versions.',
    mode: 'auto',
    dependsOn: ['tool.homebrew'],
    brew: true,
    commands: brewCommand(['mise']),
    check: (ctx) => version(ctx, PATHS.mise),
    apply: (ctx) => brewInstall(ctx, ['mise']),
  },
  {
    id: 'tool.tailscale',
    screen: 'essentials',
    alsoOn: ['doctor'],
    title: 'Tailscale',
    goal: 'Installed',
    why: 'Gives this Mac a private address your phone can reach from anywhere, with no open ports.',
    mode: 'auto',
    dependsOn: ['tool.homebrew'],
    brew: true,
    password: true,
    commands: (_c, _sys, role) => [
      `${role === 'standard' ? "# as Homebrew's owner: " : ''}${PATHS.brew} fetch --cask tailscale-app   # downloads and verifies the .pkg`,
      `sudo ${PATHS.installer} -pkg <that .pkg> -target /`,
    ],
    async check(ctx) {
      // The app's binary can't run outside the desktop session (e.g. over SSH):
      // read the bundle's version instead of executing it.
      if (await ctx.sys.exists(PATHS.tailscaleApp)) {
        const r = await probe(ctx, PATHS.defaults, ['read', `${PATHS.tailscaleApp}/Contents/Info`, 'CFBundleShortVersionString']);
        return { ok: true, detail: r.code === 0 && r.stdout.trim() ? r.stdout.trim() : 'installed' };
      }
      const cli = await tailscaleCli(ctx);
      if (!cli) return { ok: false, detail: 'not installed' };
      const v = await version(ctx, cli, ['version']);
      return cli === PATHS.tailscaleBrewCli && v.ok ? { ok: true, detail: `${v.detail} (Homebrew CLI)` } : v;
    },
    apply: (ctx) => pkgCaskInstall(ctx, 'tailscale-app', 'install Tailscale'),
  },
  {
    id: 'tool.claude',
    screen: 'essentials',
    // On Accounts too: it installs per account, and an agent account's setup has no Essentials step.
    alsoOn: ['accounts', 'doctor'],
    title: 'Claude Code',
    goal: 'Installed',
    why: 'Anthropic\'s coding agent CLI. Both runners drive it. Every account needs its own copy, even if another account on this Mac has it. No administrator needed.',
    mode: 'auto',
    commands: () => ['curl -fsSL https://claude.ai/install.sh | bash'],
    check: (ctx) => version(ctx, claudePath(ctx.sys.home)),
    async apply(ctx) {
      ctx.progress('downloading');
      const dir = await ctx.sys.makeTempDir();
      const script = `${dir}/claude-install.sh`;
      await ctx.sys.download('https://claude.ai/install.sh', script, () => {});
      ctx.progress('installing');
      const r = await run(ctx, PATHS.bash, [script], 15 * 60_000);
      if (r.code !== 0) throw new Error(firstLine(r.stderr) || 'Claude Code installer failed');
    },
  },
  {
    id: 'tool.codex',
    screen: 'essentials',
    alsoOn: ['doctor'],
    title: 'Codex',
    goal: 'Installed',
    why: 'OpenAI\'s coding agent CLI. Both runners drive it.',
    mode: 'auto',
    dependsOn: ['tool.homebrew'],
    brew: true,
    commands: brewCommand(['--cask', 'codex']),
    check: (ctx) => version(ctx, PATHS.codex),
    apply: (ctx) => brewInstall(ctx, ['--cask', 'codex']),
  },
];

/**
 * Newest "Command Line Tools" label from `softwareupdate --list`. Formats seen:
 * `Command Line Tools for Xcode-16.4` and `Command Line Tools for Xcode 26.6-26.6`.
 */
export function latestCltLabel(list: string): string | null {
  const labels = [...list.matchAll(/^\s*\*\s*Label:\s*(Command Line Tools[^\n]*?)\s*$/gm)].map((m) => m[1]!);
  const version = (l: string) => (l.match(/(\d+(?:\.\d+)*)/)?.[1] ?? '0').split('.').map(Number);
  const cmp = (a: number[], b: number[]) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
    return 0;
  };
  return labels.sort((a, b) => cmp(version(a), version(b))).pop() ?? null;
}
