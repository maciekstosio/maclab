import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, appendFile, mkdir, mkdtemp, readFile, writeFile, chmod } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { ExecOptions, ExecResult, System } from '@maclab/core';

export interface NodeSystemOptions {
  /**
   * osascript: native macOS password dialog (GUI; needs a GUI session).
   * sudo:      password from the UI's own prompt, fed to `sudo -S` (TUI, works over SSH).
   */
  admin: 'osascript' | 'sudo';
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

  async execAsAdmin(script: string, opts: ExecOptions & { reason?: string } = {}): Promise<ExecResult> {
    const dir = await mkdtemp(join(tmpdir(), 'maclab-'));
    const file = join(dir, 'admin.sh');
    await writeFile(file, `#!/bin/bash\n${script}\n`, { mode: 0o700 });
    await chmod(file, 0o700);
    opts.onLine?.(`(as administrator) ${script.split('\n').filter((l) => l && l !== 'set -e').join(' ; ')}`);

    if (this.opts.admin === 'osascript') {
      const prompt = `maclab needs your password to ${opts.reason ?? 'make changes'}.`;
      const as = `do shell script "/bin/bash " & quoted form of "${file}" with prompt "${prompt.replace(/"/g, '\\"')}" with administrator privileges`;
      return this.exec('/usr/bin/osascript', ['-e', as], opts);
    }
    const pw = this.passwordProvider ? await this.passwordProvider(opts.reason ?? 'make changes') : null;
    if (pw === null) return { code: 1, stdout: '', stderr: 'User canceled.' };
    // -k: never reuse a cached ticket silently; -S: password on stdin; -p '': no prompt text.
    return this.exec('/usr/bin/sudo', ['-k', '-S', '-p', '', '/bin/bash', file], opts, `${pw}\n`);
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
