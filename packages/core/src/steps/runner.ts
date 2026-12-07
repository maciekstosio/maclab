import type { Role, RunnerId, StepContext, StepDef, System } from '../types';
import { PATHS, claudePath, firstLine, must, parseLatestMacYml, probe, run } from '../util';

export interface RunnerRecipe {
  id: RunnerId;
  name: string;
  summary: string;
  repo: string;
  app: string; // bundle name in /Applications
  /** Picks the arm64 macOS zip from latest-mac.yml. */
  asset: RegExp;
}

export const RUNNERS: Record<RunnerId, RunnerRecipe> = {
  orca: {
    id: 'orca',
    name: 'Orca',
    summary: 'Agent IDE with bots, orchestration and a mobile companion app.',
    repo: 'stablyai/orca',
    app: 'Orca.app',
    asset: /arm64-mac\.zip$/,
  },
  t3code: {
    id: 't3code',
    name: 'T3 Code',
    summary: 'Control Claude Code and Codex from any computer or phone.',
    repo: 'pingdotgg/t3code',
    app: 'T3 Code.app',
    asset: /-arm64\.zip$/,
  },
};

export const LAUNCH_AGENT_LABEL = 'dev.maclab.runner';
const agentPath = (home: string) => `${home}/Library/LaunchAgents/${LAUNCH_AGENT_LABEL}.plist`;

function recipe(ctx: StepContext): RunnerRecipe {
  const id = ctx.choices.runner;
  if (!id) throw new Error('Choose a runner first');
  return RUNNERS[id];
}

/** Where this user installs apps: /Applications for admins, ~/Applications (no admin needed) otherwise. */
export const appsDir = (sys: Pick<System, 'home'>, role: Role) => (role === 'standard' ? `${sys.home}/Applications` : '/Applications');

/** Bundle names a runner can have: its release, or a beta build ("T3 Code (Beta).app"). */
export const appNames = (r: RunnerRecipe) => [r.app, r.app.replace(/\.app$/, ' (Beta).app')];

/** The installed runner: /Applications counts for everyone, then this user's ~/Applications. */
export async function installedApp(ctx: StepContext, r: RunnerRecipe): Promise<string | null> {
  for (const dir of ['/Applications', `${ctx.sys.home}/Applications`]) {
    for (const name of appNames(r)) {
      const path = `${dir}/${name}`;
      if (await ctx.sys.exists(path)) return path;
    }
  }
  return null;
}

/** The LaunchAgent that opens the runner at login; appPath is the full path of the .app. */
export function launchAgentPlist(appPath: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/open</string><string>-a</string><string>${appPath}</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`;
}

export const runnerSteps: StepDef[] = [
  {
    id: 'runner.app',
    screen: 'runner',
    alsoOn: ['doctor'],
    title: 'Install runner',
    goal: (c) => `${c.runner ? RUNNERS[c.runner].name : 'The runner'} installed`,
    why: 'Downloads the latest release from GitHub, verifies its checksum and installs it in Applications (your own ~/Applications in a standard account). It updates itself afterwards.',
    mode: 'auto',
    appliesTo: (c) => !!c.runner,
    commands: (c, sys, role) => {
      const r = c.runner ? RUNNERS[c.runner] : null;
      if (!r) return ['# choose a runner'];
      return [
        `# latest-mac.yml from github.com/${r.repo}/releases/latest`,
        '# download the arm64 .zip, verify its sha512',
        `${PATHS.ditto} -x -k <zip> ${appsDir(sys, role)}`,
      ];
    },
    async check(ctx) {
      if (!ctx.choices.runner) return { ok: false, detail: 'No runner chosen' };
      const r = recipe(ctx);
      const path = await installedApp(ctx, r);
      if (!path) return { ok: false, detail: `${r.name} is not installed` };
      const name = path.endsWith(' (Beta).app') ? `${r.name} (Beta)` : r.name;
      return { ok: true, detail: path.startsWith('/Applications/') ? `${name} is installed` : `${name} is installed in ~/Applications` };
    },
    async apply(ctx) {
      const r = recipe(ctx);
      const base = `https://github.com/${r.repo}/releases/latest/download`;
      const meta = parseLatestMacYml(await ctx.sys.fetchText(`${base}/latest-mac.yml`));
      const file = meta.files.find((f) => r.asset.test(f.url));
      if (!file) throw new Error(`${r.name} ${meta.version}: no arm64 zip in latest-mac.yml`);
      const dir = await ctx.sys.makeTempDir();
      const zip = `${dir}/${file.url}`;
      ctx.log(`Downloading ${r.name} ${meta.version} (${Math.round(file.size / 1e6)} MB)`);
      ctx.progress('downloading', 0);
      await ctx.sys.download(`${base}/${file.url}`, zip, (f) => ctx.progress('downloading', f));
      ctx.progress('installing');
      const sum = await ctx.sys.sha512Base64(zip);
      if (file.sha512 && sum !== file.sha512) throw new Error('Checksum mismatch: the download is corrupt or was tampered with');
      ctx.log('Checksum verified');
      await must(ctx, PATHS.ditto, ['-x', '-k', zip, appsDir(ctx.sys, ctx.role)], 10 * 60_000);
    },
  },
  {
    id: 'runner.login',
    screen: 'runner',
    alsoOn: ['doctor'],
    title: 'Open at login',
    goal: 'Opens when you log in',
    why: 'Starts the runner whenever you log in (automatic login included), so it is there after a reboot.',
    mode: 'auto',
    appliesTo: (c) => !!c.runner,
    dependsOn: ['runner.app'],
    commands: (c, sys) => [
      `# write ${agentPath(sys.home)}`,
      `${PATHS.launchctl} bootstrap gui/$(id -u) ${agentPath(sys.home)}`,
    ],
    async check(ctx) {
      if (!ctx.choices.runner) return { ok: false, detail: 'No runner chosen' };
      const text = await ctx.sys.readFile(agentPath(ctx.sys.home));
      const ok = !!text && appNames(recipe(ctx)).some((name) => text.includes(`/${name}</string>`));
      return { ok, detail: ok ? 'Opens at login' : 'Does not open at login' };
    },
    async apply(ctx) {
      const r = recipe(ctx);
      const app = (await installedApp(ctx, r)) ?? `${appsDir(ctx.sys, ctx.role)}/${r.app}`;
      const path = agentPath(ctx.sys.home);
      await ctx.sys.writeFile(path, launchAgentPlist(app));
      ctx.log(`Wrote ${path}`);
      const uid = (await probe(ctx, PATHS.id, ['-u'])).stdout.trim();
      // Already loaded is fine; the plist is used at next login either way.
      await ctx.sys.exec(PATHS.launchctl, ['bootout', `gui/${uid}/${LAUNCH_AGENT_LABEL}`]);
      const b = await run(ctx, PATHS.launchctl, ['bootstrap', `gui/${uid}`, path]);
      if (b.code === 0) return;
      // No desktop session for this user yet (e.g. set up over SSH before their first login):
      // launchd has no gui/<uid> domain. The plist is in place and starts the runner at login.
      if (/Domain does not support|Could not find domain|\b125\b|\b113\b/i.test(`${b.stderr}${b.stdout}`)) {
        ctx.log('No desktop session yet: the runner starts at the next login.');
        return;
      }
      throw new Error(firstLine(b.stderr) || firstLine(b.stdout) || 'launchctl bootstrap failed');
    },
  },
];

export const accountSteps: StepDef[] = [
  {
    id: 'account.claude',
    screen: 'accounts',
    alsoOn: ['doctor'],
    title: 'Claude',
    goal: 'Logged in',
    why: 'Signs Claude Code in with your Anthropic account. A browser window opens on this Mac.',
    mode: 'action',
    actionLabel: 'Log in to Claude',
    dependsOn: ['tool.claude'],
    commands: (_c, sys) => [`${claudePath(sys.home)} auth login`],
    async check(ctx) {
      const r = await probe(ctx, claudePath(ctx.sys.home), ['auth', 'status']);
      try {
        const j = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string };
        return j.loggedIn
          ? { ok: true, detail: `Logged in (${j.authMethod ?? 'account'})` }
          : { ok: false, detail: 'Not logged in' };
      } catch {
        return { ok: false, detail: r.code === 127 ? 'Claude Code is not installed' : 'Not logged in' };
      }
    },
    async apply(ctx) {
      ctx.progress('waiting');
      ctx.log('Finish signing in in the browser window that opened.');
      await must(ctx, claudePath(ctx.sys.home), ['auth', 'login'], 15 * 60_000);
    },
  },
  {
    id: 'account.codex',
    screen: 'accounts',
    alsoOn: ['doctor'],
    title: 'Codex',
    goal: 'Logged in',
    why: 'Signs Codex in with your ChatGPT account. A browser window opens on this Mac.',
    mode: 'action',
    actionLabel: 'Log in to Codex',
    dependsOn: ['tool.codex'],
    commands: () => [`${PATHS.codex} login`],
    async check(ctx) {
      const r = await probe(ctx, PATHS.codex, ['login', 'status']);
      if (r.code === 0) return { ok: true, detail: firstLine(r.stdout) || 'Logged in' };
      return { ok: false, detail: r.code === 127 ? 'Codex is not installed' : 'Not logged in' };
    },
    async apply(ctx) {
      ctx.progress('waiting');
      ctx.log('Finish signing in in the browser window that opened.');
      await must(ctx, PATHS.codex, ['login'], 15 * 60_000);
    },
  },
];
