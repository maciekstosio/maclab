// End-to-end on a real (virtual) Mac: clone a clean macOS VM with Tart, run the
// whole maclab flow inside it in REAL mode, collect a report and fresh/done
// fixtures, then delete the VM. Your own Mac is never touched.
//
//   bun run e2e                          # Orca, default image
//   bun run e2e -- --xcode-auth          # real sudo and AppleScript with fake xcodes, no Apple ID
//   bun run e2e -- --runner t3code
//   bun run e2e -- --watch               # show the VM's screen in a window while it runs
//   bun run e2e -- --record              # --watch + live output in a Terminal inside the VM, and a
//                                        # screen recording of the VM window → results/<run>/recording.mov
//   bun run e2e -- --agent self          # single-user flow (no agent account); default: create "agent"
//   bun run e2e -- --keep                # leave the VM running to poke at (tart list / tart delete)
//   bun run e2e -- --android             # also install Java and the shared Android SDK for real (a few GB, ~10 min)
//   bun run e2e -- --image <tart image>  # default: ghcr.io/cirruslabs/macos-tahoe-vanilla:26.6.2
//
// Needs `tart` (https://github.com/openai/tart). The vanilla images log in
// automatically as admin/admin with SSH on.
import { spawn, spawnSync } from 'node:child_process';
import { rmSync, chmodSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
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
/** Also install Java and the Android SDK for real as the admin (a few GB, ~10 minutes). */
const android = process.argv.includes('--android');
const agentChoice = arg('agent', 'create')!;
const agentPassword = 'agent-pass-1';
const record = process.argv.includes('--record');
const watch = record || process.argv.includes('--watch');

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
// The agent account (created during the run) logs in with its own password.
const agentAskpass = join(tmpdir(), `maclab-askpass-agent-${process.pid}`);
writeFileSync(agentAskpass, `#!/bin/sh\necho '${agentPassword}'\n`);
chmodSync(agentAskpass, 0o700);
const agentEnv = { ...process.env, SSH_ASKPASS: agentAskpass, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0' };
const sshOpts = ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'PubkeyAuthentication=no'];
let ip = '';
const ssh = (cmd: string, quiet = false) => sh('/usr/bin/ssh', [...sshOpts, `${user}@${ip}`, cmd], { env: sshEnv, quiet });
const scpTo = (src: string, dest: string) => must('/usr/bin/scp', [...sshOpts, src, `${user}@${ip}:${dest}`], { env: sshEnv });
const scpFrom = (src: string, dest: string) => sh('/usr/bin/scp', [...sshOpts, '-r', `${user}@${ip}:${src}`, dest], { env: sshEnv });

/** Streams a long command's output live (the essentials take a while). */
function sshLive(cmd: string, as: 'admin' | 'agent' = 'admin'): Promise<number> {
  console.log(`[vm${as === 'agent' ? ' as agent' : ''}] $ ${cmd.replaceAll(`'${password}'`, "'***'")}`);
  // Recording: also append to ~/e2e.log, which a Terminal inside the VM shows live.
  const remote = record ? `set -o pipefail; echo '$ ${cmd.replaceAll(`'${password}'`, "'***'").replace(/'/g, '')}' >> ~/e2e.log; ${cmd} 2>&1 | tee -a ~/e2e.log` : cmd;
  return new Promise((resolve) => {
    const target = as === 'agent' ? `agent@${ip}` : `${user}@${ip}`;
    const p = spawn('/usr/bin/ssh', [...sshOpts, target, as === 'agent' ? cmd : remote], { env: as === 'agent' ? agentEnv : sshEnv, stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (c) => resolve(c ?? 1));
  });
}

/** The Tart window on the host: bounds in points, and its process. Needs no permission. */
function tartWindow(): { pid: number; x: number; y: number; w: number; h: number } | null {
  const js = `ObjC.import("CoreGraphics");
    const l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0)));
    const w = l.filter((w) => w.kCGWindowLayer === 0 && /^tart$/i.test(w.kCGWindowOwnerName))
      .sort((a, b) => b.kCGWindowBounds.Width * b.kCGWindowBounds.Height - a.kCGWindowBounds.Width * a.kCGWindowBounds.Height)[0];
    w ? JSON.stringify({ pid: w.kCGWindowOwnerPID, x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, w: w.kCGWindowBounds.Width, h: w.kCGWindowBounds.Height }) : "null"`;
  const r = sh('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { quiet: true });
  return r.code === 0 ? JSON.parse(r.stdout.trim()) : null;
}

/** Starts recording the VM window; returns a function that stops it and resolves when the file is written. */
async function startRecording(file: string): Promise<() => Promise<void>> {
  const win = tartWindow();
  if (!win) throw new Error('--record: no Tart window found');
  // Bring the VM window to the front (the recording is a screen region).
  sh('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${win.pid}).activateWithOptions(3)`], { quiet: true });
  await new Promise((r) => setTimeout(r, 1000));
  // Skip the title bar (28pt): only the VM's screen.
  const rect = `${win.x},${win.y + 28},${win.w},${win.h - 28}`;
  console.log(`Recording the VM window (${rect}) → ${file}`);
  const p = spawn('/usr/sbin/screencapture', ['-v', '-x', `-R${rect}`, file], { stdio: 'ignore' });
  return () =>
    new Promise((resolve) => {
      p.on('exit', () => resolve());
      p.kill('SIGINT');
    });
}

async function main() {
  const auth = process.argv.includes('--xcode-auth');
  const release = process.argv.includes('--release');
  if (auth && (android || release)) throw Error('Run --xcode-auth separately from --android or --release');
  if (auth) must('bun', ['build', '--compile', '--target=bun-darwin-arm64', join(root, 'packages/testing/e2e/xcode-auth.ts'), '--outfile', join(build, 'xcode-auth')]);
  else if (release) must('bun', ['run', 'package']);
  else {
    console.log('Building the guest binaries…');
    for (const [entry, out] of [
      ['packages/testing/e2e/guest.ts', 'maclab-e2e'],
      ['packages/testing/scripts/capture.ts', 'maclab-capture'],
    ]) {
      must('bun', ['build', '--compile', '--target=bun-darwin-arm64', join(root, entry!), '--outfile', join(build, out!)], { quiet: true });
    }
  }
  // The vanilla 50 GB disk runs out of space unpacking current Android images.
  const sdkDisk = android && !release ? join(build, vm + '.dmg') : null;
  must(tart, ['clone', image, vm]);
  let stopRecording: (() => Promise<void>) | null = null;
  try {
    if (sdkDisk) {
      must('/usr/bin/hdiutil', ['create', '-size', '24g', '-fs', 'APFS', '-volname', 'MaclabSDK', '-layout', 'GPTSPUD', sdkDisk]);
    }
    const args = ['run', ...(sdkDisk ? ['--disk', sdkDisk] : []), ...(watch ? [] : ['--no-graphics']), vm];
    spawn(tart, args, { stdio: 'ignore', detached: true }).unref();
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

    if (auth) {
      scpTo(join(build, 'xcode-auth'), '/tmp/xcode-auth');
      const runAuth = (command: string) => {
        const r = sh('/usr/bin/ssh', [...sshOpts, `${user}@${ip}`, command], { env: sshEnv, input: password + '\n' });
        console.log(r.stdout);
        if (r.code) throw Error(r.stderr);
      };
      if (!/^[a-zA-Z0-9_-]+$/.test(user)) throw Error('Invalid VM username');
      runAuth(`/tmp/xcode-auth ${user}`);
      // The vanilla VM has passwordless sudo. A local standard account needs no login password here.
      runAuth('sudo -n /usr/sbin/sysadminctl -addUser authguest -fullName AuthGuest');
      runAuth(`sudo -n -H -u authguest /usr/bin/env TMPDIR=/tmp /tmp/xcode-auth ${user} --standard`);
      console.log('PASS Xcode authentication in Tart');
      return;
    }

    // The guest can be up before its DNS/NAT is: don't run the flow offline.
    for (let i = 0; ; i++) {
      if (ssh('/usr/bin/curl -fsSI --max-time 5 https://github.com >/dev/null', true).code === 0) break;
      if (i > 40) throw new Error('The VM has no internet (curl https://github.com fails). Check the host network / VPN.');
      await new Promise((r) => setTimeout(r, 3000));
    }

    if (release) {
      const dir = join(root, 'apps/desktop/release');
      const archive = readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split(/\s+/)[1]!;
      for (const file of ['install.sh', 'SHA256SUMS', archive]) scpTo(join(dir, file), file);
      const result = ssh('MACLAB_RELEASE_DIR="$HOME" sh install.sh && ~/.local/bin/maclab --test --screen essentials --print');
      if (result.code || !result.stdout.includes('Xcode Command Line Tools')) throw new Error(result.stderr || result.stdout);
      console.log(result.stdout, 'PASS release installer and packaged TUI');
      return;
    }
    scpTo(join(build, 'maclab-e2e'), 'maclab-e2e');
    scpTo(join(build, 'maclab-capture'), 'maclab-capture');

    // The vanilla image's sudo needs no password; a real Mac's does, and a step that forgets that must fail here.
    const strict = ssh("sudo -n /bin/sh -c 'grep -l NOPASSWD /etc/sudoers.d/* | xargs rm -f'; sudo -k; ! sudo -n true 2>/dev/null");
    if (strict.code) throw new Error('sudo in the VM still works without a password');

    if (record) {
      // A Terminal inside the VM, sized and placed by escape sequences (no Automation permission needed).
      const watcher = `#!/bin/zsh\nprintf '\\e[3;0;0t\\e[8;46;120t'\nclear\necho 'maclab end-to-end test: live output'\necho\ntail -n +1 -f ~/e2e.log\n`;
      must('/usr/bin/ssh', [...sshOpts, `${user}@${ip}`, 'cat > ~/watch.command && chmod +x ~/watch.command && : > ~/e2e.log && open ~/watch.command'], { env: sshEnv, input: watcher });
      await new Promise((r) => setTimeout(r, 4000));
      stopRecording = await startRecording(join(results, 'recording.mov'));
      await new Promise((r) => setTimeout(r, 2000));
    }

    await sshLive('./maclab-capture --label vm-fresh --out ~/fixtures-fresh');
    let code = await sshLive(`./maclab-e2e --i-am-a-vm --runner ${runner} --agent ${agentChoice} --agent-password ${agentPassword} --password '${password}'${android ? ' --android' : ''} --out ~/report.json`);
    await sshLive('./maclab-capture --label vm-done --out ~/fixtures-done');

    if (agentChoice === 'create') {
      // Give the agent something to install through Unlock (Homebrew runs as its owner).
      await sshLive('/opt/homebrew/bin/brew uninstall gh');
      must('/usr/bin/scp', [...sshOpts, join(build, 'maclab-e2e'), `agent@${ip}:maclab-e2e`], { env: agentEnv });
      const agentCode = await sshLive(
        `./maclab-e2e --i-am-a-vm --phase agent --runner ${runner} --admin-name ${user} --password '${password}'${android ? ' --android' : ''} --out ~/report-agent.json`,
        'agent',
      );
      sh('/usr/bin/scp', [...sshOpts, `agent@${ip}:report-agent.json`, results], { env: agentEnv });
      sh('/usr/bin/scp', [...sshOpts, '-r', `agent@${ip}:Library/Logs/maclab`, join(results, 'logs-agent')], { env: agentEnv });
      if (code === 0) code = agentCode;
    }
    if (stopRecording) {
      await new Promise((r) => setTimeout(r, 3000));
      await stopRecording();
      stopRecording = null;
    }

    scpFrom('report.json', results);
    scpFrom('fixtures-fresh', results);
    scpFrom('fixtures-done', results);
    scpFrom('Library/Logs/maclab', join(results, 'logs'));
    const report = existsSync(join(results, 'report.json')) ? JSON.parse(readFileSync(join(results, 'report.json'), 'utf8')) : null;
    console.log(`\n${code === 0 ? 'PASS' : 'FAIL'} on macOS ${report?.macos ?? '?'} — ${results}`);
    const agentReport = existsSync(join(results, 'report-agent.json')) ? JSON.parse(readFileSync(join(results, 'report-agent.json'), 'utf8')) : null;
    for (const r of [report, agentReport]) if (r) for (const [k, v] of Object.entries(r.timings)) console.log(`  ${r.phase ?? 'admin'} ${k}: ${v}s`);
    process.exitCode = code;
  } finally {
    await stopRecording?.();
    if (keep) {
      if (sdkDisk) console.log(`Keep this disk attached with --disk ${sdkDisk} until you delete the VM.`);
      console.log(`Kept ${vm} running at ${ip}. Delete with: tart stop ${vm} && tart delete ${vm}`);
    } else {
      sh(tart, ['stop', vm]);
      sh(tart, ['delete', vm]);
      if (sdkDisk) rmSync(sdkDisk, { force: true });
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
}).finally(() => {
  rmSync(askpass, { force: true });
  rmSync(agentAskpass, { force: true });
});
