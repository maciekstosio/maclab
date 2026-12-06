import type { Behaviour, Facts } from './system';
import { MockSystem } from './system';

export interface Scenario {
  description: string;
  facts: Partial<Facts>;
  behaviour?: Behaviour;
  /** Saved maclab state to start from (re-runs). */
  state?: { screen: string; choices: { preset: string | null; runner: string | null } };
}

const ALL_DONE: Partial<Facts> = {
  sleep: true,
  autorestart: true,
  firewall: true,
  screensaverOff: true,
  filevault: false,
  autologinUser: 'admin',
  clt: true,
  brew: true,
  gh: true,
  mise: true,
  tailscaleApp: true,
  claude: true,
  codex: true,
  tailscaleState: 'Running',
  ssh: true,
  screenSharing: true,
  apps: ['Orca.app'],
  claudeLoggedIn: true,
  codexLoggedIn: true,
};

export const SCENARIOS: Record<string, Scenario> = {
  fresh: {
    description: 'Brand-new Mac straight out of macOS setup: nothing done, FileVault on.',
    facts: {},
  },
  partial: {
    description: 'Preset applied, Homebrew and gh installed; Tailscale and the rest missing.',
    facts: { sleep: true, autorestart: true, firewall: true, screensaverOff: true, filevault: false, autologinUser: 'admin', clt: true, brew: true, gh: true },
    state: { screen: 'essentials', choices: { preset: 'gui-host', runner: null } },
  },
  done: {
    description: 'Everything configured: a re-run shows every step as done.',
    facts: {
      ...ALL_DONE,
      files: {
        '/Users/admin/Library/LaunchAgents/dev.maclab.runner.plist': '<string>/Applications/Orca.app</string>',
      },
    },
    state: { screen: 'preset', choices: { preset: 'gui-host', runner: 'orca' } },
  },
  flaky: {
    description: 'Password cancelled once, Homebrew download fails twice, Codex install always fails.',
    facts: {},
    behaviour: {
      cancelPassword: 1,
      failDownloads: { 'Homebrew.pkg': 2 },
      failCommands: { 'install --cask codex': Infinity },
    },
  },
  secure: {
    description: 'Secure preset: FileVault stays on, no automatic login.',
    facts: { filevault: true },
    state: { screen: 'preset', choices: { preset: 'secure', runner: null } },
  },
  offline: {
    description: 'No network: every download and API call fails.',
    facts: { clt: true },
    behaviour: { offline: true },
  },
};

export function createMock(name: string, behaviour: Behaviour = {}): MockSystem {
  const s = SCENARIOS[name];
  if (!s) throw new Error(`Unknown mock scenario "${name}". Try: ${Object.keys(SCENARIOS).join(', ')}`);
  const sys = new MockSystem(s.facts, { ...s.behaviour, ...behaviour });
  if (s.state) {
    void sys.writeFile(`${sys.home}/.config/maclab/state.json`, JSON.stringify({ version: 1, ...s.state }));
  }
  return sys;
}
