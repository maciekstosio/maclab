// Runs INSIDE a throwaway macOS VM: the real engine with the real NodeSystem,
// walking the whole flow like a person would. Never run this on your own Mac.
//
//   maclab-e2e --i-am-a-vm --password <admin pw> [--runner orca|t3code] [--out report.json]
//              [--phase admin|agent] [--agent create|self] [--agent-password <pw>] [--admin-name admin]
//
// phase admin (as the admin user): preset → essentials → tailscale → remote → agent account
//   (--agent create: creates the standard user "agent"; --agent self: continues with runner etc.).
// phase agent (as "agent", a standard user): runner into ~/Applications → accounts → connect,
//   then Unlock with the admin's name + password and install a Homebrew package as its owner.
//
// Compiled to a single binary by vm.ts (a fresh Mac has no Node/Bun).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { Engine, type Intent, type RunnerId, type StepView, type ViewState } from '@maclab/core';
import { NodeSystem } from '@maclab/system-node';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
if (!process.argv.includes('--i-am-a-vm')) {
  console.error('maclab-e2e changes system settings and installs software. Run it only in a throwaway VM (--i-am-a-vm).');
  process.exit(2);
}
// Hard stop on a physical Mac, whatever the flags say.
if (execFileSync('/usr/sbin/sysctl', ['-n', 'kern.hv_vmm_present']).toString().trim() !== '1') {
  console.error('maclab-e2e: this is not a virtual machine. Refusing.');
  process.exit(2);
}
const password = arg('password') ?? process.env.MACLAB_E2E_PASSWORD;
if (!password) throw new Error('--password required');
const runner = (arg('runner') ?? 'orca') as RunnerId;
const out = arg('out') ?? '/tmp/maclab-e2e.json';
const phase = (arg('phase') ?? 'admin') as 'admin' | 'agent';
const agentChoice = (arg('agent') ?? 'create') as 'create' | 'self';
const agentPassword = arg('agent-password') ?? 'agent-pass-1';
const adminName = arg('admin-name') ?? 'admin';

type Check = { step: string; want: string; got: string; detail?: string; ok: boolean; log?: string[] };
const report = {
  macos: execFileSync('/usr/bin/sw_vers', ['-productVersion']).toString().trim(),
  runner,
  phase,
  started: new Date().toISOString(),
  initial: {} as Record<string, string>,
  checks: [] as Check[],
  notes: [] as string[],
  timings: {} as Record<string, number>,
  ok: false,
};

const sys = new NodeSystem({ admin: 'sudo' });
const engine = new Engine(sys, { mode: 'real', pollMs: 0 });
let view!: ViewState;
const prompts: string[] = [];
engine.subscribe((v) => {
  view = v;
  const p = v.prompt;
  if (p && !p.error) {
    prompts.push(`${p.kind}: ${p.reason}`);
    const answer =
      p.kind === 'new-password'
        ? { password: agentPassword, confirm: agentPassword }
        : p.kind === 'admin-login'
          ? { name: adminName, password }
          : { password };
    queueMicrotask(() => void engine.dispatch({ type: 'submitPassword', ...answer }));
  } else if (p?.error) {
    // A refused answer would loop forever: record it and give up on this prompt.
    report.notes.push(`prompt refused (${p.kind}): ${p.error}`);
    queueMicrotask(() => void engine.dispatch({ type: 'cancelPrompt' }));
  }
});

const send = (i: Intent) => engine.dispatch(i);
const step = (id: string): StepView => {
  const s = view.steps.find((x) => x.id === id);
  if (!s) throw new Error(`step ${id} not on screen ${view.screen}`);
  return s;
};
const statusText = (s: StepView) => {
  const st = s.status as { kind: string; detail?: string; reason?: string };
  return st.detail ?? st.reason;
};
function expectStatus(id: string, want: string) {
  const s = step(id);
  const ok = s.status.kind === want;
  report.checks.push({ step: id, want, got: s.status.kind, detail: statusText(s), ok, ...(ok ? {} : { log: s.log.slice(-40) }) });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}: ${s.status.kind}${ok ? '' : ` (want ${want})`} ${statusText(s) ?? ''}`);
}
async function timed<T>(name: string, f: () => Promise<T>): Promise<T> {
  const t = Date.now();
  try {
    return await f();
  } finally {
    report.timings[name] = Math.round((Date.now() - t) / 1000);
    console.log(`-- ${name}: ${report.timings[name]}s`);
  }
}
async function next(screen: string) {
  if (view.canNext) await send({ type: 'next' });
  else await send({ type: 'skip' });
  if (view.screen !== screen) throw new Error(`expected screen ${screen}, on ${view.screen}`);
}
/** The "person" for guided steps: does in Terminal what they'd do in System Settings. */
function sh(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  } catch (e) {
    // Some tools report through the exit code (dseditgroup checkmember: 67 = not a member): keep their output.
    const out = `${(e as { stdout?: Buffer }).stdout ?? ''}${(e as { stderr?: Buffer }).stderr ?? ''}`.trim();
    return out || `ERROR ${(e as Error).message.split('\n')[0]}`;
  }
}
function expectThat(name: string, ok: boolean, got: string, want: string) {
  report.checks.push({ step: name, want, got, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`);
}
function sudo(args: string[]) {
  execFileSync('/usr/bin/sudo', ['-S', '-p', '', ...args], { input: `${password}\n`, stdio: ['pipe', 'pipe', 'pipe'] });
}

async function main() {
  await engine.start();
  if (phase === 'agent') return agentPhase();
  if (process.argv.includes('--android')) {
    const volume = '/Volumes/MaclabSDK';
    sudo(['/usr/sbin/diskutil', 'enableOwnership', volume]);
    sudo(['/bin/mkdir', '-p', '/opt', volume + '/sdk']);
    sudo(['/bin/ln', '-s', volume + '/sdk', '/opt/android-sdk']);
    console.log('ok   Android SDK volume mounted');
  }
  for (const s of view.allSteps.length ? view.allSteps : view.steps) report.initial[s.id] = s.status.kind;

  // 1. Preset
  await send({ type: 'choosePreset', preset: 'gui-host' });
  report.initial = { ...report.initial, ...Object.fromEntries(view.steps.map((s) => [s.id, s.status.kind])) };
  await timed('preset', () => send({ type: 'applyAll' }));
  for (const id of ['preset.sleep', 'preset.autorestart', 'preset.firewall', 'preset.screensaver']) expectStatus(id, 'done');
  // FileVault / auto-login are guided; the vanilla image has FileVault off and auto-login on.
  expectStatus('preset.filevault', 'done');
  expectStatus('preset.autologin', 'done');
  await next('essentials');

  // 2. Essentials — real installs.
  await timed('essentials', () => send({ type: 'applyAll' }));
  for (const s of view.steps) if (s.status.kind !== 'done') await timed(`retry ${s.id}`, () => send({ type: 'retry', id: s.id }));
  for (const id of ['tool.clt', 'tool.homebrew', 'tool.gh', 'tool.mise', 'tool.tailscale', 'tool.claude', 'tool.codex']) expectStatus(id, 'done');
  await next('tailscale');

  // 3. Tailscale — needs a real account; only check it's detected as not connected and opens.
  await send({ type: 'refresh' });
  expectStatus('tailscale.connected', 'missing');
  await send({ type: 'open', id: 'tailscale.connected' });
  await next('remote');

  // 4. Remote access — the person turns Screen Sharing on.
  await send({ type: 'refresh' });
  expectStatus('remote.ssh', 'done'); // the VM is driven over SSH
  if (step('remote.screensharing').status.kind !== 'done') {
    try {
      sudo(['/bin/launchctl', 'enable', 'system/com.apple.screensharing']);
      sudo(['/bin/launchctl', 'bootstrap', 'system', '/System/Library/LaunchDaemons/com.apple.screensharing.plist']);
    } catch (e) {
      report.notes.push(`enabling Screen Sharing from the CLI: ${(e as Error).message.split('\n')[0]}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
    await send({ type: 'refresh' });
  }
  expectStatus('remote.screensharing', 'done');
  await next('agent');

  // 5. Agent account
  await send({ type: 'chooseAgent', agent: agentChoice });
  if (agentChoice === 'create') {
    await timed('agent account', () => send({ type: 'applyAll' }));
    expectStatus('account.agent', 'done');
    const id = sh('/usr/bin/dscl', ['.', '-read', '/Users/agent', 'UniqueID', 'NFSHomeDirectory']);
    expectThat('agent exists', /UniqueID: \d+/.test(id), id.replace(/\n/g, ' '), 'UniqueID + home');
    const admin = sh('/usr/sbin/dseditgroup', ['-o', 'checkmember', '-m', 'agent', 'admin']);
    expectThat('agent is standard', /^no /.test(admin), admin, 'no agent is NOT a member of admin');
    const token = sh('/usr/sbin/sysadminctl', ['-secureTokenStatus', 'agent']) + sh('/bin/sh', ['-c', '/usr/sbin/sysadminctl -secureTokenStatus agent 2>&1']);
    expectThat('agent secure token', /ENABLED/.test(token), token.replace(/\n/g, ' ').slice(0, 160), 'Secure token is ENABLED');
    await next('ready');
    await dashboard();
    return finish();
  }
  await next('runner');

  // 5. Runner — GitHub release download, sha512 check, install, open at login.
  await send({ type: 'chooseRunner', runner });
  await timed('runner', () => send({ type: 'applyAll' }));
  for (const s of view.steps) expectStatus(s.id, 'done');
  await next('accounts');

  // 6. Accounts — logins need a person in a browser; check they're detected as logged out.
  await send({ type: 'refresh' });
  for (const s of view.steps) expectStatus(s.id, 'missing');
  await next('connect');
  await next('ready');
  await dashboard();
  return finish();
}

/** As the standard user "agent": its part of the flow, then Unlock + a Homebrew install as Homebrew's owner. */
async function agentPhase() {
  expectThat('role', view.role === 'standard', view.role, 'standard');
  expectThat('agent flow', view.flow.join(',') === 'runner,accounts,connect,ready', view.flow.join(','), 'runner,accounts,connect,ready');
  if (view.screen !== 'runner') await send({ type: 'goto', screen: 'runner' });

  // Runner into ~/Applications, no admin rights.
  await send({ type: 'chooseRunner', runner });
  await timed('agent runner', () => send({ type: 'applyAll' }));
  for (const s of view.steps) expectStatus(s.id, 'done');
  const apps = sh('/bin/ls', [`${process.env.HOME}/Applications`]);
  expectThat('runner in ~/Applications', /\.app/.test(apps), apps.replace(/\n/g, ', '), 'an .app');
  await next('accounts');
  await send({ type: 'refresh' });
  for (const s of view.steps) expectStatus(s.id, 'missing');

  // Managed by admin: gh was removed by the harness; install it after Unlock, as Homebrew's owner.
  await send({ type: 'goto', screen: 'essentials' });
  await send({ type: 'refresh' });
  expectStatus('tool.gh', 'missing');
  await timed('unlock', () => send({ type: 'unlock' }));
  expectThat('unlocked', view.unlockedAs === adminName, String(view.unlockedAs), adminName);
  await timed('gh via unlock', () => send({ type: 'runStep', id: 'tool.gh' }));
  expectStatus('tool.gh', 'done');
  const owner = sh('/usr/bin/stat', ['-f', '%Su', '/opt/homebrew/Cellar/gh']);
  expectThat('gh owned by Homebrew owner', owner === adminName, owner, adminName);
  // Claude Code installs per user, no Unlock needed.
  await timed('agent claude', () => send({ type: 'runStep', id: 'tool.claude' }));
  expectStatus('tool.claude', 'done');
  await dashboard();
  return finish();
}

/** After setup: Finish opens the Doctor; its checks run for real; the admin fixes automatic macOS updates. */
async function dashboard() {
  if (view.screen === 'ready') await send({ type: 'next' });
  else await send({ type: 'goto', screen: 'doctor' });
  expectThat('opens on doctor', view.screen === 'doctor', view.screen, 'doctor');
  await timed('doctor checks', () => send({ type: 'refresh' }));
  for (const s of view.steps) report.notes.push(`doctor ${s.id}: ${s.status.kind} ${statusText(s) ?? ''}`);
  expectThat('doctor: nothing failed', !view.steps.some((s) => s.status.kind === 'failed'), view.steps.filter((s) => s.status.kind === 'failed').map((s) => s.id).join(',') || 'none', 'none');
  expectStatus('doctor.sessions', 'done');
  // A VM disk is small: below the threshold is a correct reading too; it just has to read.
  const disk = step('doctor.disk');
  expectThat('doctor.disk reads', /GB free of \d+ GB/.test(statusText(disk) ?? ''), `${disk.status.kind} ${statusText(disk)}`, '<n> GB free of <m> GB');
  if (phase === 'admin') {
    await timed('fix auto updates', () => send({ type: 'runStep', id: 'doctor.autoupdate' }));
    expectStatus('doctor.autoupdate', 'done');
    const v = sh('/usr/bin/defaults', ['read', '/Library/Preferences/com.apple.SoftwareUpdate', 'AutomaticallyInstallMacOSUpdates']);
    expectThat('auto install off', v === '0', v, '0');
  }
  await send({ type: 'goto', screen: 'updates' });
  await timed('updates checks', () => send({ type: 'refresh' }));
  for (const s of view.steps) report.notes.push(`updates ${s.id}: ${s.status.kind} ${statusText(s) ?? ''}`);
  expectThat('updates: nothing failed', !view.steps.some((s) => s.status.kind === 'failed'), view.steps.filter((s) => s.status.kind === 'failed').map((s) => s.id).join(',') || 'none', 'none');
  await packages();
}

/**
 * Packages: every row reads. The admin installs a Homebrew item and a shared
 * mise one (and, with --android, the shared SDK); the agent account then finds
 * them installed, with nothing in its own home, and runs them from a login shell.
 */
async function packages() {
  await send({ type: 'goto', screen: 'packages' });
  await timed('packages checks', () => send({ type: 'refresh' }));
  for (const s of view.steps) report.notes.push(`packages ${s.id}: ${s.status.kind} ${statusText(s) ?? ''}`);
  expectThat('packages: nothing failed', !view.steps.some((s) => s.status.kind === 'failed'), view.steps.filter((s) => s.status.kind === 'failed').map((s) => s.id).join(',') || 'none', 'none');
  const android = process.argv.includes('--android');
  if (phase === 'admin') {
    for (const id of ['pkg.redis', 'pkg.uv', ...(android ? ['pkg.android-tools', 'pkg.java', 'pkg.android-sdk', 'pkg.android-emulator'] : [])]) {
      await timed(`install ${id}`, () => send({ type: 'runStep', id }));
      expectStatus(id, 'done');
    }
    // The shared upgrade runs as root (nothing outdated right after installing: it must still succeed).
    await send({ type: 'goto', screen: 'updates' });
    await timed('upgrade shared mise', () => send({ type: 'runStep', id: 'update.mise-shared' }));
    expectStatus('update.mise-shared', 'done');
  } else {
    // Installed by the admin: done here without installing anything.
    for (const id of ['pkg.uv', ...(android ? ['pkg.java', 'pkg.android-sdk'] : [])]) expectStatus(id, 'done');
    const own = sh('/bin/ls', [`${process.env.HOME}/.local/share/mise/installs`]);
    expectThat('agent: no mise installs of its own', /No such file/.test(own), own.replace(/\n/g, ', '), 'No such file or directory');
    if (android) {
      await timed('install pkg.android-emulator', () => send({ type: 'runStep', id: 'pkg.android-emulator' }));
      expectStatus('pkg.android-emulator', 'done');
    }
  }
  const uv = sh('/bin/zsh', ['-lc', 'command -v uv; uv --version']);
  expectThat(`${phase}: uv from the shared shims`, /^\/usr\/local\/share\/mise\/shims\/uv\nuv \d/.test(uv), uv.replace(/\n/g, ' | '), '/usr/local/share/mise/shims/uv | uv <version>');
  if (android) {
    const avds = sh('/bin/zsh', ['-lc', 'echo "$ANDROID_HOME"; command -v adb; emulator -list-avds']);
    expectThat(`${phase}: android SDK on PATH, own virtual device`, avds.split('\n').join('|') === '/opt/android-sdk|/opt/android-sdk/platform-tools/adb|maclab', avds.replace(/\n/g, ' | '), '/opt/android-sdk | /opt/android-sdk/platform-tools/adb | maclab');
  }
}

async function finish() {
  // Logs on disk: one folder for this run, a log per installed step.
  await engine.flushLogs();
  const dir = view.logDir;
  const files = dir ? execFileSync('/bin/ls', [dir]).toString().split('\n').filter(Boolean) : [];
  const logsOk = !!dir && files.includes('session.log') && files.length > 1;
  report.checks.push({ step: 'logs', want: 'session.log + step logs', got: dir ? `${dir}: ${files.join(', ')}` : 'no log dir', ok: logsOk });
  console.log(`${logsOk ? 'ok  ' : 'FAIL'} logs: ${dir} (${files.length} files)`);

  report.notes.push(`password prompts: ${prompts.join(' | ')}`);
  report.ok = report.checks.every((c) => c.ok);
}

main()
  .catch((e) => {
    report.notes.push(`crashed: ${(e as Error).stack ?? e}`);
    console.error(e);
  })
  .finally(() => {
    engine.stop();
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
    console.log(`\n${report.ok ? 'PASS' : 'FAIL'} — report: ${out}`);
    process.exit(report.ok ? 0 : 1);
  });
