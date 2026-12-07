import type { Choices, LoginAs, StepDef } from '../types';
import { PATHS, agentName, probe } from '../util';

/** Who should log in automatically: the chosen account; by default agent once it's created, else you. */
export function loginAs(c: Choices): LoginAs {
  if (c.agent !== 'create') return 'me';
  return c.loginAs ?? 'agent';
}

const isSecure = (c: Choices) => c.preset === 'secure';

export const PRESETS = {
  'gui-host': {
    title: 'GUI host',
    summary: 'Always logged in, comes back by itself after a power cut.',
    consequences:
      'After a power cut the Mac boots straight into your session and your runner starts again by itself, so your phone can reach it. FileVault is off: anyone with physical access to this Mac can read its disk.',
  },
  secure: {
    title: 'Secure',
    summary: 'Disk encrypted; needs you to unlock it after a power cut.',
    consequences:
      'The disk is encrypted with FileVault. After a power cut the Mac waits at the unlock screen and nothing is reachable from your phone until you unlock it (locally, or over SSH where macOS supports FileVault unlock over SSH). Automatic login is impossible with FileVault.',
  },
} as const;

export const presetSteps: StepDef[] = [
  {
    id: 'preset.sleep',
    screen: 'preset',
    alsoOn: ['doctor'],
    title: 'Never sleep',
    goal: 'Never sleeps',
    why: 'A sleeping Mac drops off the network and stops running agents. The display may still turn off.',
    mode: 'auto',
    admin: true,
    commands: () => [`${PATHS.pmset} -a sleep 0 disksleep 0`],
    async check(ctx) {
      const r = await probe(ctx, PATHS.pmset, ['-g']);
      const ok = /^\s*sleep\s+0\b/m.test(r.stdout);
      return { ok, detail: ok ? 'System sleep is off' : 'System sleep is on' };
    },
  },
  {
    id: 'preset.autorestart',
    screen: 'preset',
    alsoOn: ['doctor'],
    title: 'Start after power failure',
    goal: 'Turns itself on when power comes back',
    why: 'When power comes back, the Mac turns itself on instead of waiting for someone to press the button.',
    mode: 'auto',
    admin: true,
    commands: () => [`${PATHS.pmset} -a autorestart 1`],
    async check(ctx) {
      const r = await probe(ctx, PATHS.pmset, ['-g']);
      // Macs without the setting (VMs, some laptops) don't list it at all: nothing to do.
      if (r.code === 0 && !/^\s*autorestart\s/m.test(r.stdout)) return { ok: true, unavailable: true, detail: 'Not available on this Mac' };
      const ok = /^\s*autorestart\s+1\b/m.test(r.stdout);
      return { ok, detail: ok ? 'Restarts after power failure' : 'Stays off after power failure' };
    },
  },
  {
    id: 'preset.firewall',
    screen: 'preset',
    alsoOn: ['doctor'],
    title: 'Firewall',
    goal: (c) => (isSecure(c) ? 'Firewall and stealth mode on' : 'Firewall on'),
    why: 'Blocks unexpected incoming connections. Tailscale, SSH and Screen Sharing keep working. The Secure preset also turns on stealth mode (no reply to pings).',
    mode: 'auto',
    admin: true,
    commands: (c) => [
      `${PATHS.socketfilterfw} --setglobalstate on`,
      ...(isSecure(c) ? [`${PATHS.socketfilterfw} --setstealthmode on`] : []),
    ],
    async check(ctx) {
      const g = await probe(ctx, PATHS.socketfilterfw, ['--getglobalstate']);
      const on = /enabled|State = 1/i.test(g.stdout);
      if (!on) return { ok: false, detail: 'Firewall is off' };
      if (!isSecure(ctx.choices)) return { ok: true, detail: 'Firewall is on' };
      const s = await probe(ctx, PATHS.socketfilterfw, ['--getstealthmode']);
      const stealth = /\bon\b|enabled/i.test(s.stdout);
      return { ok: stealth, detail: stealth ? 'Firewall and stealth mode are on' : 'Firewall on, stealth mode off' };
    },
  },
  {
    id: 'preset.screensaver',
    screen: 'preset',
    alsoOn: ['doctor'],
    title: 'No screensaver',
    goal: 'Screensaver off',
    why: 'A screensaver over Screen Sharing is just in the way; the display can still sleep.',
    mode: 'auto',
    commands: () => [`${PATHS.defaults} -currentHost write com.apple.screensaver idleTime -int 0`],
    async check(ctx) {
      const r = await probe(ctx, PATHS.defaults, ['-currentHost', 'read', 'com.apple.screensaver', 'idleTime']);
      const ok = r.code === 0 && r.stdout.trim() === '0';
      return { ok, detail: ok ? 'Screensaver is off' : 'Screensaver is on' };
    },
    async apply(ctx) {
      const r = await ctx.sys.exec(PATHS.defaults, ['-currentHost', 'write', 'com.apple.screensaver', 'idleTime', '-int', '0']);
      if (r.code !== 0) throw new Error(r.stderr.trim() || 'defaults write failed');
    },
  },
  {
    id: 'preset.filevault',
    screen: 'preset',
    alsoOn: ['doctor'],
    title: 'FileVault',
    goal: (c) => (isSecure(c) ? 'FileVault on' : 'FileVault off, so the Mac can log in by itself'),
    why: 'Disk encryption. With it on, the Mac cannot log in by itself after a restart: it waits at the unlock screen.',
    mode: 'guided',
    commands: () => [`${PATHS.fdesetup} status`],
    guide: {
      instructions: [
        'Open System Settings → Privacy & Security → FileVault.',
        'GUI host: turn FileVault off (decrypting runs in the background).',
        'Secure: turn FileVault on and store the recovery key somewhere safe.',
      ],
      settingsUrl: 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?FileVault',
      openLabel: 'Open FileVault settings',
    },
    async check(ctx) {
      const r = await probe(ctx, PATHS.fdesetup, ['status']);
      const on = /FileVault is On/i.test(r.stdout);
      const busy = /in progress/i.test(r.stdout);
      const want = isSecure(ctx.choices);
      if (busy) return { ok: false, detail: firstStatus(r.stdout) };
      return { ok: on === want, detail: on ? 'FileVault is on' : 'FileVault is off' };
    },
  },
  {
    id: 'preset.autologin',
    screen: 'preset',
    // On the agent screen too, when creating one: that's where you pick who logs in.
    alsoOn: (c) => (c.agent === 'create' ? ['agent', 'doctor'] : ['doctor']),
    title: 'Automatic login',
    goal: (c) => (loginAs(c) === 'agent' ? `Logs in automatically as ${agentName(c)}` : 'Logs you in automatically'),
    why: 'Logs an account in at boot so its desktop session (Xcode, Simulator, the runner) is always there. Pick the account that runs the runner and the AI tools: the agent account, if you created one.',
    mode: 'guided',
    appliesTo: (c) => !isSecure(c),
    dependsOn: ['preset.filevault'],
    commands: () => [`${PATHS.defaults} read /Library/Preferences/com.apple.loginwindow autoLoginUser`],
    guide: {
      instructions: [
        'FileVault must be off first.',
        'Open System Settings → Users & Groups.',
        'Set "Automatically log in as" to the account chosen here, and enter that account\'s password.',
      ],
      settingsUrl: 'x-apple.systempreferences:com.apple.Users-Groups-Settings.extension',
      openLabel: 'Open Users & Groups',
    },
    // Only with an agent account there is something to choose; a standard user sees the admin's setting.
    choice: (c, sys, role) =>
      role === 'admin' && c.agent === 'create'
        ? {
            label: 'After a restart, log in as',
            options: [
              { id: 'agent', label: agentName(c) },
              { id: 'me', label: `${sys.user} (you)` },
            ],
            value: loginAs(c),
          }
        : null,
    choose: (_c, value) => ({ loginAs: value as LoginAs }),
    async check(ctx) {
      const r = await probe(ctx, PATHS.defaults, ['read', '/Library/Preferences/com.apple.loginwindow', 'autoLoginUser']);
      const who = r.code === 0 ? r.stdout.trim() : '';
      if (!who) return { ok: false, detail: 'Automatic login is off' };
      // A standard user doesn't know the admin's choice: any account logging in counts.
      const want = ctx.role === 'standard' ? who : loginAs(ctx.choices) === 'agent' ? agentName(ctx.choices) : ctx.sys.user;
      return { ok: who === want, detail: `Logs in automatically as ${who}` };
    },
  },
];

function firstStatus(s: string): string {
  return s.trim().split('\n')[0] ?? s;
}
