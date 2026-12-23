// NodeSystem's admin modes, without running anything: exec is replaced, so we
// see exactly what would reach osascript / sudo (argv is what `ps` shows).
import { describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { NodeSystem } from '@maclab/system-node';
import type { ExecOptions } from '@maclab/core';

interface Call {
  cmd: string;
  args: string[];
  stdin?: string;
  script?: string;
  secrets?: Record<string, { text: string; mode: number }>;
}

class Captured extends NodeSystem {
  calls: Call[] = [];
  answer = 0;
  override async exec(cmd: string, args: string[], _opts?: ExecOptions, stdin?: string) {
    // Read the script (and secrets) while they exist: execAsAdmin removes them afterwards.
    const file = /quoted form of "([^"]+)"/.exec(stdin ?? args.join(' '))?.[1] ?? args.find((a) => a.endsWith('.sh'));
    const call: Call = { cmd, args, stdin };
    if (file && existsSync(file)) {
      call.script = readFileSync(file, 'utf8');
      const dir = /MACLAB_SECRETS='([^']+)'/.exec(call.script)?.[1];
      if (dir)
        call.secrets = Object.fromEntries(
          ['new-password', 'admin-password'].map((k) => [k, { text: readFileSync(`${dir}/${k}`, 'utf8'), mode: statSync(`${dir}/${k}`).mode & 0o777 }]),
        );
    }
    this.calls.push(call);
    return { code: this.answer, stdout: '', stderr: this.answer ? 'The user name or password was incorrect. (-60007)' : '' };
  }
}

const PW = 'p"w\\x $(id) secret';

describe('credentials mode (standard user after Unlock)', () => {
  test('unlock checks name + password via AppleScript on stdin; argv is empty', async () => {
    const sys = new Captured({ admin: 'sudo' });
    sys.answer = 1;
    expect(await sys.unlock('boss', PW)).toBe(false);
    sys.answer = 0;
    expect(await sys.unlock('boss', PW)).toBe(true);
    for (const c of sys.calls) {
      expect(c.cmd).toBe('/usr/bin/osascript');
      expect(c.args).toEqual([]);
      expect(c.stdin).toContain('user name "boss" password "p\\"w\\\\x $(id) secret" with administrator privileges');
    }
  });

  test('after unlock, execAsAdmin uses the credentials (TUI and GUI alike); temp files are removed', async () => {
    for (const admin of ['sudo', 'osascript'] as const) {
      const sys = new Captured({ admin });
      await sys.unlock('boss', PW);
      await sys.execAsAdmin('echo hi', { reason: 'x' });
      const c = sys.calls.at(-1)!;
      expect(c.cmd).toBe('/usr/bin/osascript');
      expect(c.args).toEqual([]);
      expect(c.script).toBe('#!/bin/bash\necho hi\n');
      expect(c.stdin).toMatch(/^do shell script "\/bin\/bash " & quoted form of ".*admin\.sh" user name "boss"/);
      const file = /quoted form of "([^"]+)"/.exec(c.stdin!)![1]!;
      expect(existsSync(dirname(file))).toBe(false);
    }
  });
});

describe('secrets and a known password (account creation)', () => {
  const secrets = { 'new-password': 'agent-pass-123', 'admin-password': PW };

  test('GUI: AppleScript with this user and the given password, on stdin; secrets in 0600 files', async () => {
    const sys = new Captured({ admin: 'osascript' });
    await sys.execAsAdmin('cat "$MACLAB_SECRETS/new-password" >/dev/null', { password: PW, secrets });
    const c = sys.calls[0]!;
    expect(c.args).toEqual([]);
    expect(c.stdin).toContain(`user name "${sys.user}"`);
    expect(c.script).toMatch(/^#!\/bin\/bash\nMACLAB_SECRETS='.*\/secrets'\ncat/);
    expect(c.script).not.toContain('agent-pass-123');
    expect(c.secrets).toEqual({ 'new-password': { text: 'agent-pass-123', mode: 0o600 }, 'admin-password': { text: PW, mode: 0o600 } });
  });

  test('TUI: sudo -S with the given password on stdin, no prompt', async () => {
    const sys = new Captured({ admin: 'sudo' });
    sys.setPasswordProvider(async () => {
      throw new Error('must not prompt');
    });
    await sys.execAsAdmin('true', { password: PW, secrets });
    const c = sys.calls[0]!;
    expect(c.cmd).toBe('/usr/bin/sudo');
    expect(c.args.slice(0, 5)).toEqual(['-k', '-S', '-p', '', '/bin/bash']);
    expect(c.stdin).toBe(`${PW}\n`);
    for (const a of c.args) expect(a).not.toContain('pass');
  });
});

describe('answers mid-run (the two-factor code)', () => {
  /** "Runs" the script: prints a line, then waits for the answer file like the script's poll loop. */
  class Asking extends NodeSystem {
    got: { text: string; mode: number } | null = null;
    override async exec(_cmd: string, args: string[], opts?: ExecOptions, stdin?: string) {
      const file = /quoted form of "([^"]+)"/.exec(stdin ?? '')?.[1] ?? args.find((a) => a.endsWith('.sh'))!;
      const dir = /MACLAB_SECRETS='([^']+)'/.exec(readFileSync(file, 'utf8'))![1]!;
      const output = `${dir}/../output`;
      expect(statSync(output).mode & 0o777).toBe(0o600);
      appendFileSync(output, 'Signing in…\rTwo-fac');
      await this.sleep(150);
      appendFileSync(output, 'tor authentication: ');
      for (let i = 0; i < 100 && !existsSync(`${dir}/code`); i++) await new Promise((r) => setTimeout(r, 10));
      this.got = { text: readFileSync(`${dir}/code`, 'utf8'), mode: statSync(`${dir}/code`).mode & 0o777 };
      appendFileSync(output, '\nTwo-factor authentication complete.\n');
      return { code: 0, stdout: '', stderr: '' };
    }
  }

  test('the matching line asks once; the answer lands in a 0600 file the script reads; nothing on a command line', async () => {
    const sys = new Asking({ admin: 'sudo' });
    let asked = 0;
    const logs: string[] = [];
    const result = await sys.execAsAdmin('true', {
      onLine: (line) => logs.push(line),
      password: 'x',
      answers: [{ file: 'code', when: /two-factor/i, ask: async () => (asked++, '123456') }],
    });
    expect(logs.slice(1)).toEqual(['Signing in…', 'Two-factor authentication: ', 'Two-factor authentication complete.']);
    expect(result.stdout).toContain('Two-factor authentication: ');
    expect(asked).toBe(1);
    expect(sys.got).toEqual({ text: '123456', mode: 0o600 });
  });
});
