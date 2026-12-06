import type { ExecOptions, ExecResult, System } from '@maclab/core';

/** Everything the mock Mac "is". Commands read and change these. */
export interface Facts {
  sleep: boolean;
  autorestart: boolean;
  firewall: boolean;
  stealth: boolean;
  screensaverOff: boolean;
  filevault: boolean;
  autologinUser: string | null;
  clt: boolean;
  brew: boolean;
  gh: boolean;
  mise: boolean;
  tailscaleApp: boolean;
  claude: boolean;
  codex: boolean;
  tailscaleState: 'Stopped' | 'NeedsLogin' | 'Running';
  ssh: boolean;
  screenSharing: boolean;
  apps: string[];
  files: Record<string, string>;
  claudeLoggedIn: boolean;
  codexLoggedIn: boolean;
}

export interface Behaviour {
  /** Downloads whose URL contains the key fail this many times (Infinity: always). */
  failDownloads?: Record<string, number>;
  /** Commands whose joined text contains the key fail this many times. */
  failCommands?: Record<string, number>;
  /** Password prompts answered with cancel this many times. */
  cancelPassword?: number;
  offline?: boolean;
  /** After "Open settings", how long until the simulated person finishes. */
  guidedDelayMs?: number;
  /** 1 = realistic timing, 0 = instant (tests). */
  speed?: number;
}

export const FRESH_FACTS: Facts = {
  sleep: false,
  autorestart: false,
  firewall: false,
  stealth: false,
  screensaverOff: false,
  filevault: true, // macOS setup turns FileVault on by default
  autologinUser: null,
  clt: false,
  brew: false,
  gh: false,
  mise: false,
  tailscaleApp: false,
  claude: false,
  codex: false,
  tailscaleState: 'Stopped',
  ssh: false,
  screenSharing: false,
  apps: [],
  files: {},
  claudeLoggedIn: false,
  codexLoggedIn: false,
};

const MOCK_SHA = 'bW9jay1zaGE1MTItb2YtdGhlLXppcA==';
const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string, code = 1): ExecResult => ({ code, stdout: '', stderr });

export class MockSystem implements System {
  readonly kind = 'mock' as const;
  readonly user = 'admin';
  readonly home = '/Users/admin';
  facts: Facts;
  private behaviour: Required<Omit<Behaviour, 'failDownloads' | 'failCommands'>> &
    Pick<Behaviour, 'failDownloads' | 'failCommands'>;
  private failures = new Map<string, number>();
  private tmp = 0;
  private passwordProvider: ((reason: string) => Promise<string | null>) | null = null;
  private listeners = new Set<() => void>();
  /** Every command run, for tests and the dev panel. */
  readonly history: string[] = [];

  constructor(facts: Partial<Facts> = {}, behaviour: Behaviour = {}) {
    this.facts = structuredClone({ ...FRESH_FACTS, ...facts });
    this.behaviour = {
      cancelPassword: 0,
      offline: false,
      guidedDelayMs: 2500,
      speed: 1,
      ...behaviour,
    };
    for (const [k, n] of Object.entries(behaviour.failDownloads ?? {})) this.failures.set(`dl:${k}`, n);
    for (const [k, n] of Object.entries(behaviour.failCommands ?? {})) this.failures.set(`cmd:${k}`, n);
  }

  /** Dev panel: change a fact as if the person did something. */
  setFact<K extends keyof Facts>(key: K, value: Facts[K]): void {
    this.facts[key] = value;
    this.changed();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setPasswordProvider(fn: ((reason: string) => Promise<string | null>) | null): void {
    this.passwordProvider = fn;
  }

  now(): number {
    return Date.now();
  }

  sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  /** Simulated work: scaled by speed. */
  private work(ms: number): Promise<void> {
    const t = ms * this.behaviour.speed;
    return t > 0 ? this.sleep(t) : Promise.resolve();
  }

  private shouldFail(key: string): boolean {
    const n = this.failures.get(key);
    if (!n) return false;
    this.failures.set(key, n - 1);
    return true;
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  // ── System ────────────────────────────────────────────────────

  async exec(cmd: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    const line = [cmd, ...args].join(' ');
    this.history.push(line);
    for (const key of [...this.failures.keys()].filter((k) => k.startsWith('cmd:'))) {
      if (line.includes(key.slice(4)) && this.shouldFail(key)) {
        await this.work(800);
        opts.onLine?.(`Error: simulated failure of "${key.slice(4)}"`);
        return fail(`simulated failure of "${key.slice(4)}"`);
      }
    }
    const r = await this.run(cmd, args, opts);
    this.changed();
    return r;
  }

  async execAsAdmin(script: string, opts: ExecOptions & { reason?: string } = {}): Promise<ExecResult> {
    if (this.behaviour.cancelPassword > 0) {
      this.behaviour.cancelPassword--;
      await this.work(300);
      return fail('User canceled. (-128)');
    }
    if (this.passwordProvider) {
      const pw = await this.passwordProvider(opts.reason ?? 'make changes');
      if (pw === null) return fail('User canceled. (-128)');
      if (pw === 'wrong') return fail('Sorry, try again. Incorrect password.');
    }
    for (const raw of script.split('\n')) {
      const l = raw.trim();
      if (!l || l.startsWith('#') || l === 'set -e') continue;
      const [cmd, ...args] = tokenize(l);
      const r = await this.exec(cmd!, args, opts);
      if (r.code !== 0) return r;
    }
    return ok();
  }

  async download(url: string, dest: string, onProgress: (f: number) => void): Promise<void> {
    this.history.push(`download ${url}`);
    if (this.behaviour.offline) throw new Error('The Internet connection appears to be offline.');
    const failKey = [...this.failures.keys()].find((k) => k.startsWith('dl:') && url.includes(k.slice(3)));
    const willFail = failKey ? this.shouldFail(failKey) : false;
    for (let i = 1; i <= 20; i++) {
      await this.work(120);
      if (willFail && i === 9) throw new Error('Download interrupted: the network connection was lost.');
      onProgress(i / 20);
    }
    this.facts.files[dest] = `downloaded:${url}`;
  }

  async sha512Base64(path: string): Promise<string> {
    return this.facts.files[path]?.startsWith('downloaded:') ? MOCK_SHA : '';
  }

  async fetchText(url: string): Promise<string> {
    this.history.push(`fetch ${url}`);
    await this.work(300);
    if (this.behaviour.offline) throw new Error('The Internet connection appears to be offline.');
    if (url.includes('Homebrew/brew/releases/latest'))
      return JSON.stringify({
        tag_name: '7.0.19',
        assets: [{ name: 'Homebrew.pkg', browser_download_url: 'https://github.com/Homebrew/brew/releases/download/7.0.19/Homebrew.pkg' }],
      });
    if (url.includes('stablyai/orca')) return latestMac('1.4.292', 'Orca-1.4.292-arm64-mac.zip', 269489166);
    if (url.includes('pingdotgg/t3code')) return latestMac('0.1.14', 'T3-Code-0.1.14-arm64.zip', 227942890);
    throw new Error(`mock: no response for ${url}`);
  }

  async exists(path: string): Promise<boolean> {
    if (path === '/Applications/Tailscale.app') return this.facts.tailscaleApp;
    if (path.startsWith('/Applications/')) return this.facts.apps.includes(path.slice('/Applications/'.length));
    return path in this.facts.files;
  }

  async readFile(path: string): Promise<string | null> {
    return this.facts.files[path] ?? null;
  }

  async writeFile(path: string, data: string): Promise<void> {
    this.facts.files[path] = data;
  }

  async makeTempDir(): Promise<string> {
    return `/tmp/maclab-mock-${++this.tmp}`;
  }

  async openUrl(url: string): Promise<void> {
    this.history.push(`open ${url}`);
    this.later(() => {
      if (url.includes('FileVault')) this.facts.filevault = !this.facts.filevault;
      else if (url.includes('Users-Groups') && !this.facts.filevault) this.facts.autologinUser = this.user;
      else if (url.includes('Sharing')) {
        if (!this.facts.ssh) this.facts.ssh = true;
        else this.facts.screenSharing = true;
      }
    });
  }

  private later(fn: () => void): void {
    const ms = this.behaviour.guidedDelayMs * (this.behaviour.speed || 0);
    setTimeout(() => {
      fn();
      this.changed();
    }, ms);
  }

  // ── the mock Mac's commands ───────────────────────────────────

  private async run(cmd: string, args: string[], opts: ExecOptions): Promise<ExecResult> {
    const f = this.facts;
    const a = args.join(' ');
    const say = async (lines: string[], ms = 150) => {
      for (const l of lines) {
        await this.work(ms);
        opts.onLine?.(l);
      }
      return ok(lines.join('\n'));
    };
    const name = cmd.split('/').pop()!;
    const claude = `${this.home}/.local/bin/claude`;

    switch (name) {
      case 'pmset':
        if (args[0] === '-g')
          return ok(`System-wide power settings:\n sleep                ${f.sleep ? 0 : 1}\n autorestart          ${f.autorestart ? 1 : 0}\n`);
        if (args[0] === '-a') {
          for (let i = 1; i < args.length; i += 2) {
            if (args[i] === 'sleep') f.sleep = args[i + 1] === '0';
            if (args[i] === 'autorestart') f.autorestart = args[i + 1] === '1';
          }
          return ok();
        }
        break;
      case 'socketfilterfw':
        if (a === '--getglobalstate') return ok(f.firewall ? 'Firewall is enabled. (State = 1)' : 'Firewall is disabled. (State = 0)');
        if (a === '--setglobalstate on') return (f.firewall = true), ok('Firewall is enabled. (State = 1)');
        if (a === '--getstealthmode') return ok(f.stealth ? 'Firewall stealth mode is on' : 'Firewall stealth mode is off');
        if (a === '--setstealthmode on') return (f.stealth = true), ok('Firewall stealth mode is on');
        break;
      case 'defaults':
        if (a.includes('screensaver idleTime')) {
          if (args.includes('write')) return (f.screensaverOff = true), ok();
          return ok(f.screensaverOff ? '0' : '300');
        }
        if (a.includes('loginwindow autoLoginUser'))
          return f.autologinUser ? ok(f.autologinUser) : fail('The domain/default pair does not exist');
        break;
      case 'fdesetup':
        return ok(f.filevault ? 'FileVault is On.' : 'FileVault is Off.');
      case 'xcode-select':
        return f.clt ? ok('/Library/Developer/CommandLineTools') : fail('xcode-select: error: unable to get active developer directory', 2);
      case 'touch':
      case 'rm':
        return ok();
      case 'softwareupdate':
        if (args[0] === '--list')
          return say(['Software Update Tool', 'Finding available software', '* Label: Command Line Tools for Xcode-27.2', '\tTitle: Command Line Tools for Xcode, Version: 27.2, Size: 812000KiB'], 400);
        if (args[0] === '--install') {
          await say(['Downloading Command Line Tools for Xcode', 'Downloaded Command Line Tools for Xcode', 'Installing Command Line Tools for Xcode'], 900);
          f.clt = true;
          return say(['Done with Command Line Tools for Xcode', 'Done.']);
        }
        break;
      case 'installer':
        await say(['installer: Package name is Homebrew', 'installer: Installing at base path /', 'installer: The install was successful.'], 700);
        f.brew = true;
        return ok();
      case 'brew':
        if (!f.brew) return fail(`${cmd}: No such file or directory`, 127);
        if (args[0] === '--version') return ok('Homebrew 7.0.19');
        if (args[0] === 'install') {
          if (!f.clt) return fail('Error: Xcode Command Line Tools are required');
          const pkg = args[args.length - 1]!;
          await say([`==> Fetching ${pkg}`, `==> Downloading https://ghcr.io/v2/homebrew/core/${pkg}`, '######################################################################## 100.0%', `==> Installing ${pkg}`], 350);
          if (pkg === 'gh') f.gh = true;
          if (pkg === 'mise') f.mise = true;
          if (pkg === 'tailscale-app') f.tailscaleApp = true;
          if (pkg === 'codex') f.codex = true;
          return say([`🍺  ${pkg} was successfully installed!`]);
        }
        break;
      case 'gh':
        return f.gh ? ok('gh version 2.106.0 (2026-11-25)') : fail('not found', 127);
      case 'mise':
        return f.mise ? ok('2026.12.0 macos-arm64 (2026-12-01)') : fail('not found', 127);
      case 'Tailscale':
        if (!f.tailscaleApp) return fail('not found', 127);
        if (args[0] === 'version') return ok('1.104.7');
        if (args[0] === 'status')
          return ok(
            JSON.stringify({
              BackendState: f.tailscaleState,
              Self: f.tailscaleState === 'Running' ? { DNSName: 'mac-mini.tail1234.ts.net.', TailscaleIPs: ['100.101.102.103', 'fd7a:115c::1'] } : {},
            }),
          );
        break;
      case 'open':
        if (args[0] === '-a' && args[1] === 'Tailscale' && f.tailscaleApp) {
          if (f.tailscaleState === 'Stopped') f.tailscaleState = 'NeedsLogin';
          this.later(() => (f.tailscaleState = 'Running'));
        }
        return ok();
      case 'bash':
        await say(['Setting up Claude Code...', 'Downloading claude 2.1.334', '✔ Claude Code successfully installed!'], 500);
        f.claude = true;
        return ok();
      case 'claude':
        if (cmd !== claude || !f.claude) return fail('not found', 127);
        if (args[0] === '--version') return ok('2.1.334 (Claude Code)');
        if (a === 'auth status') return ok(JSON.stringify({ loggedIn: f.claudeLoggedIn, authMethod: f.claudeLoggedIn ? 'claude.ai' : null }));
        if (a === 'auth login') {
          await say(['Opening browser to sign in…'], 200);
          await this.work(this.behaviour.guidedDelayMs);
          f.claudeLoggedIn = true;
          return say(['Login successful.']);
        }
        break;
      case 'codex':
        if (!f.codex) return fail('not found', 127);
        if (args[0] === '--version') return ok('codex-cli 0.172.0');
        if (a === 'login status') return f.codexLoggedIn ? ok('Logged in using ChatGPT') : fail('Not logged in');
        if (a === 'login') {
          await say(['Starting local login server on http://localhost:1455', 'Opening browser…'], 200);
          await this.work(this.behaviour.guidedDelayMs);
          f.codexLoggedIn = true;
          return say(['Successfully logged in']);
        }
        break;
      case 'nc': {
        const port = args[args.length - 1];
        return (port === '22' ? f.ssh : port === '5900' ? f.screenSharing : false) ? ok() : fail('', 1);
      }
      case 'id':
        return ok('501');
      case 'launchctl':
        return ok();
      case 'ditto': {
        const zip = args[2] ?? '';
        if (!f.files[zip]) return fail(`ditto: ${zip}: No such file or directory`);
        await this.work(1500);
        const app = /orca/i.test(zip) ? 'Orca.app' : 'T3 Code.app';
        if (!f.apps.includes(app)) f.apps.push(app);
        return ok();
      }
    }
    return fail(`mock: unknown command: ${[cmd, ...args].join(' ')}`, 127);
  }
}

function latestMac(version: string, file: string, size: number): string {
  return `version: ${version}\nfiles:\n  - url: ${file}\n    sha512: ${MOCK_SHA}\n    size: ${size}\npath: ${file}\nsha512: ${MOCK_SHA}\n`;
}

/** Enough shell word-splitting for the scripts maclab generates. */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  let has = false;
  for (const ch of line) {
    if (q) {
      if (ch === q) q = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      q = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}
