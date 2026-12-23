// Runs only in the disposable Tart guest. Use real elevation and a real PTY,
// but replace xcodes and xcodebuild so no Apple account or download is needed.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALL_STEPS, PATHS, type AdminExecOptions, type ExecOptions } from '@maclab/core';
import { NodeSystem, adminAppleScript } from '@maclab/system-node';

if (execFileSync('/usr/sbin/sysctl', ['-n', 'kern.hv_vmm_present']).toString().trim() !== '1') throw Error('VM only');
const password = readFileSync(0, 'utf8').trimEnd();
const role = process.argv.includes('--standard') ? 'standard' : 'admin';
const step = ALL_STEPS.find((s) => s.id === 'pkg.xcode')!;
const dir = mkdtempSync(join(tmpdir(), 'maclab-auth-'));
const fake = join(dir, 'xcodes');
const build = join(dir, 'xcodebuild');
const code = '482915';
const admin = process.argv[2]!;
let scenario = '';

class Guest extends NodeSystem {
  override async exists(path: string) {
    return path === PATHS.xcodes || super.exists(path);
  }

  override exec(cmd: string, args: string[], opts?: ExecOptions, stdin?: string) {
    // The test supplies the VM admin's password instead of clicking a native dialog.
    if (cmd === '/usr/bin/osascript' && args[0] === '-e') {
      const file = /quoted form of "([^"]+)"/.exec(args[1]!)![1]!;
      return super.exec(cmd, [], opts, adminAppleScript(file, admin, password));
    }
    return super.exec(cmd, args, opts, stdin);
  }

  override execAsAdmin(script: string, opts: AdminExecOptions = {}) {
    if (!script.includes(PATHS.xcodes)) throw Error('Unexpected install');
    return super.execAsAdmin(script.replace(PATHS.xcodes, fake).replaceAll(PATHS.xcodebuild, build), {
      ...opts, timeoutMs: 12000,
      answers: opts.answers!.map((a) => ({ ...a, timeoutMs: scenario === 'timeout' ? 400 : 5000 })),
    });
  }
}

try {
  writeFileSync(build, '#!/bin/bash\necho "build $1"\n', { mode: 0o700 });
  for (const mode of ['osascript', 'sudo'] as const) {
    const sys = new Guest({ admin: mode });
    if (role === 'standard') {
      if (!(await sys.unlock(admin, password))) throw Error('Unlock failed');
    } else sys.setPasswordProvider(async () => password);
    for (scenario of ['success', 'cancel', 'timeout', 'cached', 'rejected', 'password']) {
      writeFileSync(fake, `#!/bin/bash
set -eu
[ "$EUID" = 0 ] && [ -t 0 ] && [ "$XCODES_PASSWORD" = fake-password ] || exit 20
${scenario === 'cached' ? 'exit 0' : ''}
${scenario === 'password' ? 'echo "Try entering your password again"; read -r -s -p "Apple ID Password (test): " again < /dev/tty; exit 24' : ''}
printf 'Enter verifi'
sleep 0.3
printf 'cation code: ' >&2
read -r -t 6 input || exit 21
[ "$input" = "${code}" ] || exit 22
${scenario === 'rejected' ? 'echo "Invalid authentication code" >&2; exit 23' : 'echo accepted'}
`, { mode: 0o700 });
      const lines: string[] = [];
      let asked = 0;
      let error = '';
      const start = Date.now();
      try {
        await step.apply!({
          sys, role, choices: { preset: 'gui-host', runner: null, agent: null },
          log: (l) => lines.push(l), progress: () => {},
          askAppleId: async () => ({ name: 'test@example.invalid', password: 'fake-password' }),
          askCode: async () => {
            asked++;
            if (scenario === 'timeout') return new Promise<null>(() => {});
            return scenario === 'cancel' ? null : code;
          },
        });
      } catch (e) { error = (e as Error).message; }
      const elapsed = Date.now() - start;
      const success = scenario === 'success' || scenario === 'cached';
      const output = lines.join('\n');
      if (output.includes(code) || output.includes('fake-password')) throw Error('Secret in logs');
      if ((scenario === 'cancel' || scenario === 'timeout') && !error.includes('cancelled or timed out')) throw Error(error || 'No cancellation error');
      if (scenario === 'password' && !error.includes('refused this Apple ID or password')) throw Error(error || 'No wrong-password error');
      if (asked !== Number(scenario !== 'cached' && scenario !== 'password') || !!error === success || elapsed >= 6000 ||
          lines.includes('build -runFirstLaunch') !== success || (scenario === 'success' && !output.includes('accepted'))) {
        throw Error(`${role} ${mode} ${scenario} asked=${asked} elapsed=${elapsed} ${error} ${lines.slice(-2).join(' ')}`);
      }
      console.log(`ok   ${role} ${mode} ${scenario} (${elapsed}ms)`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
