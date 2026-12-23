import type { ExecResult, StepContext } from './types';

export const PATHS = {
  brew: '/opt/homebrew/bin/brew',
  gh: '/opt/homebrew/bin/gh',
  mise: '/opt/homebrew/bin/mise',
  codex: '/opt/homebrew/bin/codex',
  tailscaleApp: '/Applications/Tailscale.app',
  tailscaleCli: '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  /** The open-source CLI/daemon from `brew install tailscale` (also valid). */
  tailscaleBrewCli: '/opt/homebrew/bin/tailscale',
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
  dscl: '/usr/bin/dscl',
  dseditgroup: '/usr/sbin/dseditgroup',
  sysadminctl: '/usr/sbin/sysadminctl',
  sudo: '/usr/bin/sudo',
  stat: '/usr/bin/stat',
  who: '/usr/bin/who',
  df: '/bin/df',
  pgrep: '/usr/bin/pgrep',
  open: '/usr/bin/open',
  homebrewPrefix: '/opt/homebrew',
  xcodes: '/opt/homebrew/bin/xcodes',
  xcrun: '/usr/bin/xcrun',
  xcodebuild: '/usr/bin/xcodebuild',
  mdfind: '/usr/bin/mdfind',
  script: '/usr/bin/script',
  stty: '/bin/stty',
  /** The android-commandlinetools cask's tools (sdkmanager, avdmanager in bin/). */
  androidCmdlineTools: '/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest',
  /** The shared Android SDK: an administrator installs into it, every account uses it. */
  androidSdk: '/opt/android-sdk',
  /** Where `mise install --system` puts tools every account sees. */
  miseSystemInstalls: '/usr/local/share/mise/installs',
  /** Shims for those tools (`mise reshim --system`), first on everyone's PATH via /etc/paths. */
  miseSystemShims: '/usr/local/share/mise/shims',
  /** The system mise config: the shared tools' versions, every account's defaults. */
  miseSystemConfig: '/etc/mise/config.toml',
  /** The PATH every login shell starts from (path_helper). */
  etcPaths: '/etc/paths',
  /** macOS Software Update's own preferences (pending updates, automatic installs). */
  softwareUpdatePrefs: '/Library/Preferences/com.apple.SoftwareUpdate',
} as const;

/** The standard account maclab creates for the AI tools, unless you name it differently. */
export const AGENT_ACCOUNT = 'agent';

/** A macOS short name maclab accepts for the agent: lowercase, starts with a letter, up to 32 characters. */
const ACCOUNT_NAME = /^[a-z][a-z0-9._-]{0,31}$/;
const RESERVED_NAMES = ['root', 'admin', 'administrator', 'daemon', 'nobody', 'guest', 'wheel', 'staff', 'everyone', 'shared'];

/** The agent account's name for these choices. */
export const agentName = (c: { agentName?: string | null }): string => c.agentName || AGENT_ACCOUNT;

/** Why `name` can't be the agent account's name (null: it can). `me` is the account running maclab. */
export function accountNameError(name: string, me: string): string | null {
  if (!name) return 'Enter a name';
  if (!ACCOUNT_NAME.test(name)) return 'Use lowercase letters, digits, ".", "_" or "-", starting with a letter (up to 32)';
  if (RESERVED_NAMES.includes(name)) return `"${name}" is reserved by macOS`;
  if (name === me) return "That's your own account: pick a name for a new one";
  return null;
}

/**
 * Runs as root (an administrator's password). mise's own state goes in a
 * private folder, not the admin's home; the tool goes to /usr/local/share/mise
 * (root-owned, readable by everyone), its version into /etc/mise/config.toml,
 * and the system shims first on everyone's PATH (/etc/paths, before /usr/bin,
 * whose python3 and java are macOS stubs).
 */
export const MISE_AS_ROOT = 'export HOME=/var/root/.maclab-mise MISE_SYSTEM_PACKAGES_SUDO=false MISE_YES=1\nmkdir -p "$HOME"';

/**
 * Adds `tool = "version"` under [tools] in /etc/mise/config.toml (created if
 * missing), unless the tool is already there; the rest of the file is kept.
 * Not `mise config set --system`: it refuses the untrusted system config, even
 * with MISE_TRUSTED_CONFIG_PATHS (seen in the VM). Readers need no trust.
 */
export function miseSystemConfigScript(tool: string, version: string): string {
  const f = PATHS.miseSystemConfig;
  return [
    `mkdir -p ${f.slice(0, f.lastIndexOf('/'))} && touch ${f}`,
    `if ! grep -qE '^${tool} *=' ${f}; then`,
    `  awk -v line='${tool} = "${version}"' '{ print } /^\\[tools\\]/ && !done { print line; done = 1 } END { if (!done) { print "[tools]"; print line } }' ${f} > ${f}.maclab`,
    `  chmod 644 ${f}.maclab && mv ${f}.maclab ${f}`,
    'fi',
  ].join('\n');
}

export function shimsOnPathScript(): string {
  const p = PATHS.etcPaths;
  return `grep -qx '${PATHS.miseSystemShims}' ${p} || { { echo '${PATHS.miseSystemShims}'; cat ${p}; } > ${p}.maclab && chmod 644 ${p}.maclab && mv ${p}.maclab ${p}; }`;
}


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
export async function probe(ctx: StepContext, cmd: string, args: string[], env?: Record<string, string>): Promise<ExecResult> {
  try {
    return await ctx.sys.exec(cmd, args, { timeoutMs: 15000, ...(env ? { env } : {}) });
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

/**
 * The commands hybrid mode may run: the read-only queries the checks use, plus
 * opening an app. Everything else is refused by ReadOnlySystem. Keep this list
 * exact (whole argument lists), so nothing that writes can slip through.
 */
export function isReadOnlyCommand(cmd: string, args: string[], home: string): boolean {
  const a = args.join(' ');
  const version = ['--version'];
  /** An app's executable name: `defaults read {/Applications,~/Applications}/<X>.app/Contents/Info CFBundleExecutable`. */
  const appInfo = (p: string) => ['/Applications/', `${home}/Applications/`].some((d) => p.startsWith(d) && /^[\w .()-]+\.app\/Contents\/Info$/.test(p.slice(d.length)));
  const bundleExecutable = args.length === 3 && args[0] === 'read' && args[2] === 'CFBundleExecutable' && appInfo(args[1]!);
  switch (cmd) {
    case PATHS.pmset:
      return a === '-g';
    case PATHS.socketfilterfw:
      return a === '--getglobalstate' || a === '--getstealthmode';
    case PATHS.defaults:
      return (
        a === '-currentHost read com.apple.screensaver idleTime' ||
        a === 'read /Library/Preferences/com.apple.loginwindow autoLoginUser' ||
        (args.length === 3 && args[0] === 'read' && args[2] === 'CFBundleShortVersionString' && /^\/Applications\/[\w .()-]+\.app\/Contents\/Info$/.test(args[1]!)) ||
        a === `read ${PATHS.softwareUpdatePrefs} AutomaticallyInstallMacOSUpdates` ||
        bundleExecutable
      );
    case PATHS.fdesetup:
      return a === 'status';
    case PATHS.xcrun:
      return a === 'simctl list runtimes --json';
    case PATHS.mdfind:
      return a === 'kMDItemCFBundleIdentifier == "com.apple.dt.Xcode"';
    case PATHS.xcodeSelect:
      return a === '-p';
    // `outdated` changes nothing installed; brew may refresh its package index cache, mise its version cache.
    case PATHS.brew:
      return a === '--version' || a === 'outdated --json=v2';
    case PATHS.mise:
      return a === '--version' || a === 'outdated --json' || (args.length === 4 && a.startsWith('ls --installed --json ') && /^[a-z][\w-]*$/.test(args[3]!));
    case PATHS.gh:
      return a === version.join(' ');
    case PATHS.codex:
      return a === '--version' || a === 'login status';
    case claudePath(home):
      return a === '--version' || a === 'auth status';
    case PATHS.tailscaleCli:
    case PATHS.tailscaleBrewCli:
      return a === 'version' || a === 'status --json';
    case PATHS.nc:
      return /^-z -G 1 127\.0\.0\.1 \d+$/.test(a);
    case PATHS.id:
      return a === '-u' || a === '-Gn';
    case PATHS.stat:
      return a === '-f %Su /dev/console';
    case PATHS.who:
      return args.length === 0;
    case PATHS.df:
      return a === '-k /';
    case PATHS.pgrep:
      return args.length === 2 && args[0] === '-x' && /^[\w .()-]+$/.test(args[1]!);
    case PATHS.dscl:
      return args.length === 4 && args[0] === '.' && args[1] === '-read' && ACCOUNT_NAME.test(args[2]!.replace(/^\/Users\//, '')) && args[2]!.startsWith('/Users/') && args[3] === 'UniqueID';
    case PATHS.dseditgroup:
      return (
        args.length === 5 &&
        args[0] === '-o' &&
        args[1] === 'checkmember' &&
        args[2] === '-m' &&
        ACCOUNT_NAME.test(args[3]!) &&
        ['admin', 'com.apple.access_ssh', 'com.apple.access_screensharing'].includes(args[4]!)
      );
    case PATHS.open:
      return args.length === 2 && args[0] === '-a' && /^[\w .-]+$/.test(args[1]!);
    default:
      return false;
  }
}
