import type { StepContext, StepDef } from '../types';
import { PATHS, probe } from '../util';

export interface TailscaleStatus {
  running: boolean;
  state: string;
  name: string | null;
  ip: string | null;
}

/** The standalone app's CLI if the app is installed, else Homebrew's `tailscale` formula. */
export async function tailscaleCli(ctx: StepContext): Promise<string | null> {
  if (await ctx.sys.exists(PATHS.tailscaleApp)) return PATHS.tailscaleCli;
  if (await ctx.sys.exists(PATHS.tailscaleBrewCli)) return PATHS.tailscaleBrewCli;
  return null;
}

export async function tailscaleStatus(ctx: StepContext): Promise<TailscaleStatus> {
  const cli = await tailscaleCli(ctx);
  if (!cli) return { running: false, state: 'NotInstalled', name: null, ip: null };
  // The app's binary is both the app and the CLI. It tells them apart by the terminal's
  // variables (TERM, SHLVL), which an app opened from Finder or at login doesn't have.
  const r = await probe(ctx, cli, ['status', '--json'], { TAILSCALE_BE_CLI: '1' });
  try {
    const j = JSON.parse(r.stdout) as {
      BackendState?: string;
      Self?: { DNSName?: string; TailscaleIPs?: string[] };
    };
    const state = j.BackendState ?? 'Unknown';
    return {
      running: state === 'Running',
      state,
      name: j.Self?.DNSName?.replace(/\.$/, '') || null,
      ip: j.Self?.TailscaleIPs?.find((a) => a.startsWith('100.')) ?? null,
    };
  } catch {
    return { running: false, state: 'Unavailable', name: null, ip: null };
  }
}

async function listening(ctx: StepContext, port: number): Promise<boolean> {
  const r = await probe(ctx, PATHS.nc, ['-z', '-G', '1', '127.0.0.1', String(port)]);
  return r.code === 0;
}

const SHARING = 'x-apple.systempreferences:com.apple.Sharing-Settings.extension';

export const guidedSteps: StepDef[] = [
  {
    id: 'tailscale.connected',
    screen: 'tailscale',
    alsoOn: ['doctor'],
    title: 'Connect Tailscale',
    goal: 'Connected to your tailnet',
    why: 'Tailscale gives this Mac a private address reachable from your phone anywhere, without opening ports on your router.',
    mode: 'guided',
    dependsOn: ['tool.tailscale'],
    guide: {
      instructions: [
        'Open Tailscale. Look for its icon in the menu bar.',
        'For the network extension, click Open System Settings. In General → Login Items & Extensions → Network Extensions, enable Tailscale.',
        'When asked to add VPN configurations, click Allow.',
        'You can dismiss the App Background Activity notification. Leave Tailscale enabled.',
        'Sign in from the menu bar and finish in your browser.',
      ],
      openApp: 'Tailscale',
      openLabel: 'Open Tailscale',
    },
    async check(ctx) {
      const s = await tailscaleStatus(ctx);
      if (s.running) return { ok: true, detail: `Connected as ${s.name ?? 'this Mac'} (${s.ip ?? 'no IPv4'})` };
      const words: Record<string, string> = {
        Unavailable: 'Status unavailable. Check Tailscale in the Mac menu bar, especially over SSH.',
        NeedsLogin: 'Waiting for you to sign in',
        NeedsMachineAuth: 'Waiting for admin approval in the tailnet',
        Stopped: 'Tailscale is not running',
        NotInstalled: 'Tailscale is not installed',
      };
      return { ok: false, detail: words[s.state] ?? `Tailscale: ${s.state}` };
    },
  },
  {
    id: 'remote.ssh',
    screen: 'remote',
    alsoOn: ['doctor'],
    title: 'Remote Login (SSH)',
    goal: 'Remote Login on',
    why: 'Terminal access for maintenance, from your laptop or phone over Tailscale.',
    mode: 'guided',
    guide: {
      instructions: ['Open System Settings → General → Sharing.', 'Scroll to the bottom. Under Advanced, turn on "Remote Login".', 'Keep access limited to your account.'],
      settingsUrl: SHARING,
      openLabel: 'Open Sharing settings',
    },
    async check(ctx) {
      const ok = await listening(ctx, 22);
      return { ok, detail: ok ? 'SSH is accepting connections' : 'Off. Turn it on under Advanced, at the bottom of Sharing settings' };
    },
  },
  {
    id: 'remote.screensharing',
    screen: 'remote',
    alsoOn: ['doctor'],
    title: 'Screen Sharing',
    goal: 'Screen Sharing on',
    why: 'See and control the desktop with the Screen Sharing app, for anything that needs the GUI.',
    mode: 'guided',
    guide: {
      instructions: [
        'Open System Settings → General → Sharing.',
        'Turn on "Screen Sharing".',
        'Running without a monitor? An HDMI dummy plug gives Screen Sharing a sensible resolution.',
      ],
      settingsUrl: SHARING,
      openLabel: 'Open Sharing settings',
    },
    async check(ctx) {
      const ok = await listening(ctx, 5900);
      return { ok, detail: ok ? 'Screen Sharing is on' : 'Screen Sharing is off' };
    },
  },
];
