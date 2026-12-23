import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, openSync, readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { access, appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile, chmod } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { AdminExecOptions, ExecOptions, ExecResult, System } from '@maclab/core';

export interface NodeSystemOptions {
  /**
   * osascript: native macOS password dialog (GUI; needs a GUI session).
   * sudo:      password from the UI's own prompt, fed to `sudo -S` (TUI, works over SSH).
   * After unlock() (a standard user can't sudo), both switch to credentials:
   * AppleScript `do shell script … user name … password … with administrator
   * privileges`, fed to osascript on stdin, never argv.
   */
  admin: 'osascript' | 'sudo';
}

/** An AppleScript string literal. */
export function appleScriptString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Runs a script file as root with an administrator's name + password, without a dialog. */
export function adminAppleScript(file: string, name: string, password: string): string {
  return `do shell script "/bin/bash " & quoted form of ${appleScriptString(file)} user name ${appleScriptString(name)} password ${appleScriptString(password)} with administrator privileges`;
}

const PATH = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  `${homedir()}/.local/bin`,
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
].join(':');

export class NodeSystem implements System {
  readonly kind = 'real' as const;
  readonly user = userInfo().username;
  readonly home = homedir();
  private passwordProvider: ((reason: string) => Promise<string | null>) | null = null;
  /** Set by unlock(): the administrator whose rights admin work runs with. */
  private credentials: { name: string; password: string } | null = null;

  constructor(private readonly opts: NodeSystemOptions) {}

  setPasswordProvider(fn: ((reason: string) => Promise<string | null>) | null): void {
    this.passwordProvider = fn;
  }

  now(): number {
    return Date.now();
  }

  sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  exec(cmd: string, args: string[], opts: ExecOptions = {}, stdin?: string): Promise<ExecResult> {
    return new Promise((resolve) => {
      const child = spawn(cmd, args, {
        env: { ...process.env, PATH, HOMEBREW_NO_ENV_HINTS: '1', NONINTERACTIVE: '1', ...opts.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let timer: ReturnType<typeof setTimeout> | undefined;
      const lines = (buf: { rest: string }, chunk: string) => {
        buf.rest += chunk;
        const parts = buf.rest.split(/\r?\n|\r/);
        buf.rest = parts.pop() ?? '';
        for (const p of parts) if (p.trim()) opts.onLine?.(p);
      };
      const outBuf = { rest: '' };
      const errBuf = { rest: '' };
      child.stdout.setEncoding('utf8').on('data', (c: string) => {
        stdout += c;
        lines(outBuf, c);
      });
      child.stderr.setEncoding('utf8').on('data', (c: string) => {
        stderr += c;
        lines(errBuf, c);
      });
      child.on('error', (e: NodeJS.ErrnoException) => {
        if (timer) clearTimeout(timer);
        resolve({ code: e.code === 'ENOENT' ? 127 : 126, stdout, stderr: e.message });
      });
      child.on('close', (code, signal) => {
        if (timer) clearTimeout(timer);
        for (const b of [outBuf, errBuf]) if (b.rest.trim()) opts.onLine?.(b.rest);
        resolve({ code: code ?? (signal ? 128 : 1), stdout, stderr });
      });
      if (opts.timeoutMs) timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
      if (stdin !== undefined) child.stdin.write(stdin);
      child.stdin.end();
    });
  }

  async execAsAdmin(script: string, opts: AdminExecOptions = {}): Promise<ExecResult> {
    // A private (0700) folder: the script, and each secret in its own 0600 file. Removed afterwards.
    const dir = await mkdtemp(join(tmpdir(), 'maclab-'));
    let stream: ReturnType<typeof followOutput> | undefined;
    const lifecycle = new AbortController();
    try {
      let preamble = '';
      if ((opts.secrets && Object.keys(opts.secrets).length) || opts.answers?.length) {
        const secrets = join(dir, 'secrets');
        await mkdir(secrets, { mode: 0o700 });
        for (const [key, value] of Object.entries(opts.secrets ?? {})) {
          if (!/^[\w.-]+$/.test(key)) throw new Error(`bad secret name ${key}`);
          await writeFile(join(secrets, key), value, { mode: 0o600 });
        }
        preamble = `MACLAB_SECRETS='${secrets}'\n`;
        if (opts.answers?.length) {
          // do shell script buffers until exit. Read the child directly, including
          // prompts that don't end in a newline. Never match the script preview.
          stream = followOutput(join(dir, 'output'), answering(opts, secrets, lifecycle.signal));
          preamble += 'exec >>"$MACLAB_SECRETS/../output" 2>&1\n';
        }
      }
      const file = join(dir, 'admin.sh');
      await writeFile(file, `#!/bin/bash\n${preamble}${script}\n`, { mode: 0o700 });
      await chmod(file, 0o700);
      opts.onLine?.(`(as administrator) ${script.split('\n').filter((l) => l && l !== 'set -e').join(' ; ')}`);

      const result = await this.elevate(file, opts);
      if (!stream) return result;
      lifecycle.abort();
      const output = stream.finish();
      return { ...result, stdout: output + result.stdout };
    } finally {
      lifecycle.abort();
      stream?.close();
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async elevate(file: string, opts: AdminExecOptions): Promise<ExecResult> {
    // A standard user who unlocked: an administrator's name + password.
    if (this.credentials) return await this.runWithCredentials(file, this.credentials.name, this.credentials.password, opts);
    // maclab already asked for this user's password (sysadminctl needs it as well).
    if (opts.password !== undefined) {
      if (this.opts.admin === 'osascript') return await this.runWithCredentials(file, this.user, opts.password, opts);
      return await this.sudo(file, opts.password, opts);
    }
    if (this.opts.admin === 'osascript') {
      const prompt = `maclab needs your password to ${opts.reason ?? 'make changes'}.`;
      const as = `do shell script "/bin/bash " & quoted form of ${appleScriptString(file)} with prompt ${appleScriptString(prompt)} with administrator privileges`;
      return await this.exec('/usr/bin/osascript', ['-e', as], opts);
    }
    const pw = this.passwordProvider ? await this.passwordProvider(opts.reason ?? 'make changes') : null;
    if (pw === null) return { code: 1, stdout: '', stderr: 'User canceled.' };
    return await this.sudo(file, pw, opts);
  }

  private sudo(file: string, password: string, opts: ExecOptions): Promise<ExecResult> {
    // -k: never reuse a cached ticket silently; -S: password on stdin; -p '': no prompt text.
    return this.exec('/usr/bin/sudo', ['-k', '-S', '-p', '', '/bin/bash', file], opts, `${password}\n`);
  }

  /** The AppleScript (password inside) goes to osascript on stdin, so it never shows in `ps`. */
  private runWithCredentials(file: string, name: string, password: string, opts: ExecOptions): Promise<ExecResult> {
    return this.exec('/usr/bin/osascript', [], opts, adminAppleScript(file, name, password));
  }

  /** Checks an administrator's name + password by running /usr/bin/true with them; keeps them if they work. */
  async unlock(name: string, password: string): Promise<boolean> {
    const dir = await mkdtemp(join(tmpdir(), 'maclab-'));
    try {
      const file = join(dir, 'check.sh');
      await writeFile(file, '#!/bin/bash\n/usr/bin/true\n', { mode: 0o700 });
      const r = await this.runWithCredentials(file, name, password, { timeoutMs: 60_000 });
      if (r.code !== 0) return false;
      this.credentials = { name, password };
      return true;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async download(url: string, dest: string, onProgress: (f: number) => void): Promise<void> {
    const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'maclab' } });
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') ?? 0);
    await mkdir(dirname(dest), { recursive: true });
    const out = createWriteStream(dest);
    let got = 0;
    let last = 0;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.byteLength;
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        if (total && got - last > total / 200) {
          last = got;
          onProgress(got / total);
        }
      }
    } finally {
      await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
    }
    if (total && got !== total) throw new Error(`Download incomplete: ${got} of ${total} bytes`);
    onProgress(1);
  }

  sha512Base64(path: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const h = createHash('sha512');
      createReadStream(path)
        .on('data', (c) => h.update(c))
        .on('error', reject)
        .on('end', () => resolve(h.digest('base64')));
    });
  }

  async fetchText(url: string, headers: Record<string, string> = {}): Promise<string> {
    const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'maclab', ...headers } });
    if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}`);
    return res.text();
  }

  async exists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }

  async readFile(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8');
    } catch {
      return null;
    }
  }

  async writeFile(path: string, data: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }

  async appendFile(path: string, data: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, data);
  }

  makeTempDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), 'maclab-'));
  }

  async openUrl(url: string): Promise<void> {
    const r = await this.exec('/usr/bin/open', [url]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `open ${url} failed`);
  }
}

// Only interactive commands use this channel. Pre-create the file as the caller,
// so even an elevated process with a restrictive umask can send output back.
function followOutput(path: string, line: (text: string, partial?: boolean) => void) {
  const fd = openSync(path, 'wx+', 0o600);
  const buffer = Buffer.alloc(65536);
  const decoder = new StringDecoder('utf8');
  let output = '';
  let rest = '';
  function drain(final = false) {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      const chunk = decoder.write(buffer.subarray(0, n));
      output += chunk;
      const parts = (rest + chunk).split(/\r\n?|\n/);
      rest = parts.pop()!;
      for (const part of parts) if (part.trim()) line(part);
      if (rest && !final) line(rest, true);
    }
    if (final && rest.trim()) line(rest);
  }
  const timer = setInterval(() => drain(), 100);
  return {
    finish() { drain(true); return output; },
    close() { clearInterval(timer); closeSync(fd); },
  };
}

/** Ask once per answer, including when a prompt spans multiple reads. */
export function answering(opts: AdminExecOptions, secrets: string, signal?: AbortSignal) {
  const done = new Set<string>();
  for (const a of opts.answers ?? []) {
    if (!/^[\w.-]+$/.test(a.file)) throw new Error(`bad answer name ${a.file}`);
  }
  return (line: string, partial = false) => {
    if (!partial) opts.onLine?.(line);
    if (signal?.aborted) return;
    for (const a of opts.answers ?? []) {
      if (done.has(a.file) || !a.when.test(line)) continue;
      done.add(a.file);
      const respond = async (value: string | null) => {
        if (signal?.aborted) return;
        const tmp = join(secrets, `.${a.file}.tmp`);
        await writeFile(tmp, value ?? 'cancel', { mode: 0o600 });
        await rename(tmp, join(secrets, a.file));
      };
      let timer: ReturnType<typeof setTimeout>;
      const expired = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), a.timeoutMs ?? 900_000);
        signal?.addEventListener('abort', () => resolve(null), { once: true });
      });
      void Promise.race([a.ask().catch(() => null), expired])
        .then(respond)
        .catch(() => { if (!signal?.aborted) opts.onLine?.('Could not write the prompt answer'); })
        .finally(() => clearTimeout(timer));
    }
  };
}
