export * from './types';
export * from './engine';
export { PRESETS } from './steps/preset';
export { RUNNERS, LAUNCH_AGENT_LABEL, appsDir } from './steps/runner';
export { agentSteps, detectRole, createAgentScript } from './steps/agent';
export { presetSteps } from './steps/preset';
export { essentialSteps, latestCltLabel, brewAsOwnerScript, type BrewSubcommand } from './steps/essentials';
export { doctorSteps, parseWho, describeSessions, parseDf, MIN_FREE_BYTES } from './steps/doctor';
export { updateSteps, parseBrewOutdated, parseMiseOutdated, miseSystemUpgradeScript } from './steps/updates';
export { androidSdkScript, androidEmulatorScript } from './steps/mobile';
export { packageSteps, PACKAGES, PACKAGE_GROUPS, parseMiseInstalled, parseMiseShared, miseSystemScript, type PackageDef, type PackageGroup } from './steps/packages';
export { guidedSteps } from './steps/guided';
export { runnerSteps, accountSteps } from './steps/runner';
export { PATHS, AGENT_ACCOUNT, accountNameError, agentName, claudePath, isReadOnlyCommand, miseSystemConfigScript, shimsOnPathScript, parseLatestMacYml, quote } from './util';
export { tailscaleStatus } from './steps/guided';
export { launchAgentPlist } from './steps/runner';

export const SCREEN_TITLES: Record<import('./types').ScreenId, string> = {
  preset: 'Choose a preset',
  essentials: 'Essentials',
  tailscale: 'Tailscale',
  remote: 'Remote access',
  agent: 'Agent account',
  runner: 'Runner',
  accounts: 'Accounts',
  connect: 'How to connect',
  ready: 'Ready',
  doctor: 'Doctor',
  packages: 'Packages',
  updates: 'Updates',
};

/** Doctor rows are grouped by where they come from. */
export const DOCTOR_GROUPS: Partial<Record<import('./types').ScreenId, string>> = {
  doctor: 'Right now',
  preset: 'Settings',
  essentials: 'Tools',
  tailscale: 'Network',
  remote: 'Network',
  runner: 'Runner',
  accounts: 'Logins',
};

export const SCREEN_WHY: Record<import('./types').ScreenId, string> = {
  preset: 'How this Mac behaves when nobody is around. Each choice changes a few system settings; you will see exactly which.',
  essentials: 'The tools every other step needs. maclab installs them in order; you can retry anything that fails.',
  tailscale: 'Tailscale gives this Mac a private address reachable from your phone anywhere, without opening ports.',
  remote: 'For maintenance: SSH for terminal access, Screen Sharing to see and control the desktop.',
  agent: 'Who runs the AI tools. A separate standard account keeps them away from admin rights; this account stays for managing the Mac.',
  runner: 'The app that runs your agents and that your phone connects to.',
  accounts: 'Sign the agent CLIs in on this Mac. Logins on your laptop do not carry over.',
  connect: 'Pair your phone (and optionally your laptop) with the runner on this Mac.',
  ready: 'This Mac is set up. Run maclab again any time: finished steps show as done.',
  doctor: 'Is this Mac still as setup left it, and how is it doing right now. Fix what maclab can fix from here.',
  packages: 'Tools by kind of work. Tick what you want and install it; everything starts ticked. maclab never uninstalls anything.',
  updates: 'What has updates waiting. Nothing updates by itself: each one runs when you press its button.',
};

/** "How to connect" instructions per runner, shared by both UIs. */
/** The two choices on the agent screen, shared by both UIs. */
export const AGENT_CHOICES: Record<import('./types').AgentChoice, { title: string; summary: string; info: string }> = {
  create: {
    title: 'Create an agent account (recommended)',
    summary: 'AI tools run in a standard account; this admin account stays for management.',
    info: 'maclab creates a standard (non-admin) account, named "agent" unless you pick another name. You then log in as it, on this Mac or over Screen Sharing, and open maclab there to install the runner, sign in to Claude and Codex, and pair your phone. Agents can install what they need with mise, but cannot change the system or run sudo.',
  },
  self: {
    title: 'Use this account',
    summary: 'Single-user setup: the runner and AI tools run here, with admin rights.',
    info: 'Simpler, but anything an agent runs can use this account\'s administrator rights. You can still create the agent account later.',
  },
};

export const CONNECT_GUIDE: Record<import('./types').RunnerId, { phone: string[]; laptop: string[]; appStore: string }> = {
  orca: {
    appStore: 'https://apps.apple.com/us/app/orca-ide/id6766130217',
    phone: [
      'Install Orca on your phone (scan the QR code or search "Orca IDE").',
      'On this Mac, open Orca → account menu → Pair. Codes expire after 10 minutes.',
      'Choose Orca Relay (works anywhere), or this Mac\'s Tailscale address for a direct connection.',
      'In the phone app, tap Pair and enter the code.',
    ],
    laptop: [
      'On this Mac: Orca → Settings → Remote Orca Servers → Share → Another device.',
      'Pick the Tailscale address (100.x.y.z) and create the link.',
      'On your laptop: Orca → Settings → Remote Orca Servers → Add server, paste the link.',
    ],
  },
  t3code: {
    appStore: 'https://t3.codes',
    phone: [
      'On this Mac, open T3 Code and start pairing from its settings.',
      'Open the pairing link or code on your phone (T3 Code works in the phone\'s browser).',
      'Use this Mac\'s Tailscale name as the address so it works away from home.',
    ],
    laptop: ['Open T3 Code on your laptop and add this Mac as a remote environment, using its Tailscale name.'],
  },
};
export { parseCli, choiceIntents, CLI_HELP, type CliOptions } from './cli';
