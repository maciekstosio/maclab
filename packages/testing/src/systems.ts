import type { AdminExecOptions, ExecOptions, ExecResult, System } from '@maclab/core';

const USER = 'admin';
const HOME = '/Users/admin';

/**
 * Test mode's System: touches nothing. Anything that would reach the Mac is
 * recorded in `violations` (tests assert it stays empty). Opening Settings or
 * an app is allowed and recorded in `opened`; the progress file lives in memory.
 */
export class NullSystem implements System {
  readonly kind = 'null' as const;
  readonly user = USER;
  readonly home = HOME;
  readonly violations: string[] = [];
  readonly opened: string[] = [];
  private files = new Map<string, string>();

  private violate(what: string): never {
    this.violations.push(what);
    throw new Error(`test mode: unexpected real access: ${what}`);
  }

  async exec(cmd: string, args: string[]): Promise<ExecResult> {
    if (cmd === '/usr/bin/open') {
      this.opened.push(args.join(' '));
      return { code: 0, stdout: '', stderr: '' };
    }
    this.violate([cmd, ...args].join(' '));
  }
  async execAsAdmin(script: string): Promise<ExecResult> {
    this.violate(`(admin) ${script}`);
  }
  async download(url: string): Promise<void> {
    this.violate(`download ${url}`);
  }
  async sha512Base64(path: string): Promise<string> {
    this.violate(`sha512 ${path}`);
  }
  async fetchText(url: string): Promise<string> {
    this.violate(`fetch ${url}`);
  }
  async exists(path: string): Promise<boolean> {
    this.violate(`exists ${path}`);
  }
  async readFile(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }
  async writeFile(path: string, data: string): Promise<void> {
    this.files.set(path, data);
  }
  async appendFile(path: string): Promise<void> {
    this.violate(`append ${path}`);
  }
  async makeTempDir(): Promise<string> {
    this.violate('mkdtemp');
  }
  async openUrl(url: string): Promise<void> {
    this.opened.push(url);
  }
  now(): number {
    return Date.now();
  }
  sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }
}

export type Responder = (cmd: string, args: string[]) => ExecResult | undefined;

/**
 * For testing checks and applies directly (not through the engine): every call
 * is recorded in `calls`; commands are answered by `respond` (recorded real
 * output, see fixtures/), fetches by `pages`. Unanswered commands exit 127.
 */
export class RecordingSystem implements System {
  readonly kind = 'real' as const;
  readonly user = USER;
  readonly home = HOME;
  readonly calls: string[] = [];
  readonly files = new Map<string, string>();
  /** Lines every execAsAdmin script "prints" (to drive `answers`). */
  adminOutput: string[] = [];
  /** What the next admin scripts return (default: success). */
  adminResult: ExecResult = { code: 0, stdout: '', stderr: '' };
  /** What `answers` wrote, by file name. */
  readonly answered: Record<string, string> = {};
  /** Each execAsAdmin's secrets (kept apart from `calls`, which stand for what `ps` could see). */
  readonly secrets: Record<string, string>[] = [];
  /** unlock(): the accepted administrator; `badPassword` is refused. */
  unlockedAs: string | null = null;
  badPassword = 'wrong';
  private tmp = 0;
  private passwordProvider: ((reason: string) => Promise<string | null>) | null = null;

  constructor(
    private readonly respond: Responder = () => undefined,
    private readonly pages: Record<string, string> = {},
    private readonly existing: string[] = [],
  ) {}

  async exec(cmd: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    this.calls.push([cmd, ...args].join(' '));
    const r = this.respond(cmd, args) ?? { code: 127, stdout: '', stderr: `${cmd}: not found` };
    for (const l of r.stdout.split('\n')) if (l.trim()) opts.onLine?.(l);
    return r;
  }
  async execAsAdmin(script: string, opts: AdminExecOptions = {}): Promise<ExecResult> {
    this.calls.push(`(admin) ${script}`);
    if (opts.secrets) this.secrets.push(opts.secrets);
    // What the script prints (adminOutput), answering mid-run questions as NodeSystem does.
    for (const line of this.adminOutput) {
      opts.onLine?.(line);
      for (const a of opts.answers ?? []) if (a.when.test(line)) this.answered[a.file] = (await a.ask()) ?? 'cancel';
    }
    // Unlocked, or given the password already: no prompt (as NodeSystem).
    if (!this.unlockedAs && opts.password === undefined && this.passwordProvider && (await this.passwordProvider(opts.reason ?? '')) === null)
      return { code: 1, stdout: '', stderr: 'User canceled.' };
    return this.adminResult;
  }
  async unlock(name: string, password: string): Promise<boolean> {
    this.calls.push(`unlock ${name}`);
    if (password === this.badPassword) return false;
    this.unlockedAs = name;
    return true;
  }
  setPasswordProvider(fn: ((reason: string) => Promise<string | null>) | null): void {
    this.passwordProvider = fn;
  }
  async download(url: string, dest: string, onProgress: (f: number) => void): Promise<void> {
    this.calls.push(`download ${url} -> ${dest}`);
    this.files.set(dest, `downloaded:${url}`);
    onProgress(1);
  }
  async sha512Base64(path: string): Promise<string> {
    this.calls.push(`sha512 ${path}`);
    return this.sha ?? '';
  }
  /** What sha512Base64 answers (set it to the fixture's checksum to pass verification). */
  sha: string | null = null;
  async fetchText(url: string): Promise<string> {
    this.calls.push(`fetch ${url}`);
    const page = Object.entries(this.pages).find(([k]) => url.includes(k));
    if (!page) throw new Error(`no fixture for ${url}`);
    return page[1];
  }
  async exists(path: string): Promise<boolean> {
    return this.existing.includes(path) || this.files.has(path);
  }
  async readFile(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }
  async writeFile(path: string, data: string): Promise<void> {
    this.calls.push(`write ${path}`);
    this.files.set(path, data);
  }
  async appendFile(path: string, data: string): Promise<void> {
    this.files.set(path, (this.files.get(path) ?? '') + data);
  }
  async makeTempDir(): Promise<string> {
    return `/tmp/maclab-test-${++this.tmp}`;
  }
  async openUrl(url: string): Promise<void> {
    this.calls.push(`open ${url}`);
  }
  now(): number {
    return Date.now();
  }
  async sleep(): Promise<void> {}
}
