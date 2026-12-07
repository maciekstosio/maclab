// End-to-end on a real (virtual) Mac: clone a clean macOS VM with Tart, run the
// whole maclab flow inside it in REAL mode, collect a report and fresh/done
// fixtures, then delete the VM. Your own Mac is never touched.
//
//   bun run e2e                          # Orca, default image
//   bun run e2e -- --runner t3code
//   bun run e2e -- --watch               # show the VM's screen in a window while it runs
//   bun run e2e -- --keep                # leave the VM running to poke at (tart list / tart delete)
//   bun run e2e -- --image <tart image>  # default: ghcr.io/cirruslabs/macos-tahoe-vanilla:26.6.2
//
// Needs `tart` (https://github.com/openai/tart). The vanilla images log in
// automatically as admin/admin with SSH on.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const arg = (name: string, def?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : def;
};
const image = arg('image', 'ghcr.io/cirruslabs/macos-tahoe-vanilla:26.6.2')!;
const runner = arg('runner', 'orca')!;
const user = arg('user', 'admin')!;
const password = arg('password', 'admin')!;
const keep = process.argv.includes('--keep');
const watch = process.argv.includes('--watch');

const root = join(import.meta.dir, '..', '..', '..');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const vm = `maclab-e2e-${stamp}`;
const results = join(import.meta.dir, 'results', `${stamp}-${runner}`);
const build = join(import.meta.dir, '.build');
mkdirSync(results, { recursive: true });
mkdirSync(build, { recursive: true });

const tart = [join(homedir(), '.local/bin/tart'), '/opt/homebrew/bin/tart', '/usr/local/bin/tart'].find(existsSync) ?? 'tart';

function sh(cmd: string, args: string[], opts: { input?: string; quiet?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  if (!opts.quiet) console.log(`$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { input: opts.input, env: opts.env ?? process.env, stdio: [opts.input ? 'pipe' : 'ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
  return { code: r.status ?? 1, stdout: r.stdout?.toString() ?? '', stderr: r.stderr?.toString() ?? '' };
}
function must(cmd: string, args: string[], opts?: Parameters<typeof sh>[2]) {
  const r = sh(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(' ')} → ${r.code}\n${r.stderr || r.stdout}`);
  return r.stdout;
}

// SSH with the VM's password, without sshpass: ssh asks SSH_ASKPASS.
const askpass = join(tmpdir(), `maclab-askpass-${process.pid}`);
writeFileSync(askpass, `#!/bin/sh\necho '${password.replace(/'/g, `'\\''`)}'\n`);
chmodSync(askpass, 0o700);
const sshEnv = { ...process.env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0' };
const sshOpts = ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'PubkeyAuthentication=no'];
let ip = '';
const ssh = (cmd: string, quiet = false) => sh('/usr/bin/ssh', [...sshOpts, `${user}@${ip}`, cmd], { env: sshEnv, quiet });
const scpTo = (src: string, dest: string) => must('/usr/bin/scp', [...sshOpts, src, `${user}@${ip}:${dest}`], { env: sshEnv });
const scpFrom = (src: string, dest: string) => sh('/usr/bin/scp', [...sshOpts, '-r', `${user}@${ip}:${src}`, dest], { env: sshEnv });

/** Streams a long command's output live (the essentials take a while). */
function sshLive(cmd: string): Promise<number> {
  console.log(`[vm] $ ${cmd.replace(password, '***')}`);
  return new Promise((resolve) => {
    const p = spawn('/usr/bin/ssh', [...sshOpts, `${user}@${ip}`, cmd], { env: sshEnv, stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (c) => resolve(c ?? 1));
  });
}

async function main() {
  console.log('Building the guest binaries…');
  for (const [entry, out] of [
    ['packages/testing/e2e/guest.ts', 'maclab-e2e'],
    ['packages/testing/scripts/capture.ts', 'maclab-capture'],
  ]) {
    must('bun', ['build', '--compile', '--target=bun-darwin-arm64', join(root, entry!), '--outfile', join(build, out!)], { quiet: true });
  }

  must(tart, ['clone', image, vm]);
  const run = spawn(tart, ['run', ...(watch ? [] : ['--no-graphics']), vm], { stdio: 'ignore', detached: true });
  run.unref();
  try {
    ip = must(tart, ['ip', '--wait', '180', vm]).trim();
    console.log(`VM ${vm} at ${ip}`);
    for (let i = 0; ; i++) {
      const r = ssh('true', true);
      if (r.code === 0) break;
      if (/No route to host/.test(r.stderr) && i >= 10) {
        // The route exists (bridge100) but macOS refuses: the app this runs under
        // lacks Local Network permission (Privacy & Security → Local Network).
        throw new Error(
          'Cannot reach the VM: "No route to host". Give the app you run this from ' +
            '(Terminal, iTerm, your editor…) Local Network access in System Settings → ' +
            'Privacy & Security → Local Network, then restart it.',
        );
      }
      if (i > 60) throw new Error(`SSH never came up: ${r.stderr.trim()}`);
      await new Promise((r) => setTimeout(r, 3000));
    }

    // The guest can be up before its DNS/NAT is: don't run the flow offline.
    for (let i = 0; ; i++) {
      if (ssh('/usr/bin/curl -fsSI --max-time 5 https://github.com >/dev/null', true).code === 0) break;
      if (i > 40) throw new Error('The VM has no internet (curl https://github.com fails). Check the host network / VPN.');
      await new Promise((r) => setTimeout(r, 3000));
    }

    scpTo(join(build, 'maclab-e2e'), 'maclab-e2e');
    scpTo(join(build, 'maclab-capture'), 'maclab-capture');

    await sshLive('./maclab-capture --label vm-fresh --out ~/fixtures-fresh');
    const code = await sshLive(`./maclab-e2e --i-am-a-vm --runner ${runner} --password '${password}' --out ~/report.json`);
    await sshLive('./maclab-capture --label vm-done --out ~/fixtures-done');

    scpFrom('report.json', results);
    scpFrom('fixtures-fresh', results);
    scpFrom('fixtures-done', results);
    const report = existsSync(join(results, 'report.json')) ? JSON.parse(readFileSync(join(results, 'report.json'), 'utf8')) : null;
    console.log(`\n${code === 0 ? 'PASS' : 'FAIL'} on macOS ${report?.macos ?? '?'} — ${results}`);
    if (report) for (const [k, v] of Object.entries(report.timings)) console.log(`  ${k}: ${v}s`);
    process.exitCode = code;
  } finally {
    if (keep) {
      console.log(`Kept ${vm} running at ${ip}. Delete with: tart stop ${vm} && tart delete ${vm}`);
    } else {
      sh(tart, ['stop', vm]);
      sh(tart, ['delete', vm]);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
