import { homedir } from 'node:os';
import { isReadOnlyCommand, type ExecOptions, type ExecResult, type System } from '@maclab/core';
import { NodeSystem } from './node';

/**
 * Hybrid mode's System: real reads, no changes. Enforced here, not by trusting
 * step code: only isReadOnlyCommand() may run; admin scripts, downloads and file
 * writes (except hybrid's own progress file) are refused and recorded.
 */
export class ReadOnlySystem implements System {
  readonly kind = 'readonly' as const;
  readonly user: string;
  readonly home: string;
  /** What was refused, newest last. */
  readonly refused: string[] = [];
  private readonly inner: NodeSystem;
  private readonly writable: string;

  constructor(inner = new NodeSystem({ admin: 'sudo' })) {
    this.inner = inner;
    this.user = inner.user;
    this.home = inner.home;
    this.writable = `${homedir()}/.config/maclab/hybrid-state.json`;
  }

  private refuse(what: string): ExecResult {
    this.refused.push(what);
    return { code: 126, stdout: '', stderr: `maclab hybrid: refused (would change this Mac): ${what}` };
  }

  exec(cmd: string, args: string[], opts?: ExecOptions): Promise<ExecResult> {
    if (!isReadOnlyCommand(cmd, args, this.home)) return Promise.resolve(this.refuse([cmd, ...args].join(' ')));
    return this.inner.exec(cmd, args, opts);
  }

  async execAsAdmin(script: string): Promise<ExecResult> {
    return this.refuse(`(admin) ${script.replace(/\n/g, ' ; ')}`);
  }

  async download(url: string, _dest?: string, _onProgress?: (f: number) => void): Promise<void> {
    this.refuse(`download ${url}`);
    throw new Error('maclab hybrid: downloads are refused');
  }

  sha512Base64(path: string) {
    return this.inner.sha512Base64(path);
  }

  fetchText(url: string, headers?: Record<string, string>) {
    return this.inner.fetchText(url, headers);
  }

  exists(path: string) {
    return this.inner.exists(path);
  }

  readFile(path: string) {
    return this.inner.readFile(path);
  }

  async writeFile(path: string, data: string): Promise<void> {
    if (path !== this.writable) {
      this.refuse(`write ${path}`);
      throw new Error(`maclab hybrid: refused to write ${path}`);
    }
    return this.inner.writeFile(path, data);
  }

  async appendFile(path: string): Promise<void> {
    this.refuse(`append ${path}`);
    throw new Error(`maclab hybrid: refused to write ${path}`);
  }

  async makeTempDir(): Promise<string> {
    this.refuse('make temp dir');
    throw new Error('maclab hybrid: refused to create files');
  }

  async openUrl(url: string): Promise<void> {
    if (!/^(x-apple\.systempreferences:|https:\/\/)/.test(url)) {
      this.refuse(`open ${url}`);
      throw new Error(`maclab hybrid: refused to open ${url}`);
    }
    return this.inner.openUrl(url);
  }

  now() {
    return this.inner.now();
  }

  sleep(ms: number) {
    return this.inner.sleep(ms);
  }
}
