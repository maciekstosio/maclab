// Mobile packages that need more than one brew or mise call (M3, SPEC §11.2):
// Xcode (xcodes, signed in with an Apple ID through maclab's dialog), the iOS
// Simulator, and the Android SDK (command-line tools, per user).
import type { StepContext, StepDef } from '../types';
import { PATHS, lastLine, probe, run } from '../util';
import { brewCommand, brewRun } from './essentials';

const XCODE_ID = 'kMDItemCFBundleIdentifier == "com.apple.dt.Xcode"';

/** The Xcode an `xcode-select -p` path points into ("/Applications/Xcode-26.2.0.app"), if any. */
export function selectedXcode(developerDir: string): string | null {
  return /^(\/.+?\.app)\/Contents\/Developer\/?$/.exec(developerDir.trim())?.[1] ?? null;
}

/** Any Xcode: the selected one, else the first Spotlight finds. */
async function findXcode(ctx: StepContext): Promise<{ app: string; selected: boolean } | null> {
  const sel = await probe(ctx, PATHS.xcodeSelect, ['-p']);
  const app = sel.code === 0 ? selectedXcode(sel.stdout) : null;
  if (app) return { app, selected: true };
  const found = await probe(ctx, PATHS.mdfind, [XCODE_ID]);
  const first = found.code === 0 ? found.stdout.split('\n').find((l) => l.trim().endsWith('.app')) : undefined;
  return first ? { app: first.trim(), selected: false } : null;
}

/**
 * The root script that installs the latest Xcode with xcodes. The Apple ID and
 * password come from secret files into xcodes' own environment variables (never a
 * command line). xcodes runs under `script` (a terminal, so it asks for the code and
 * flushes its output); its input waits for "$MACLAB_SECRETS/code", which maclab
 * writes when xcodes asks for the two-factor code.
 */
export function xcodesScript(): string {
  return [
    'set -e',
    's="$MACLAB_SECRETS"',
    'export XCODES_USERNAME="$(cat "$s/apple-id")" XCODES_PASSWORD="$(cat "$s/apple-password")"',
    'rm -f "$s/apple-id" "$s/apple-password"',
    // Ends the code wait below once xcodes is done, asked or not.
    'trap \'echo done > "$s/code" 2>/dev/null || true\' EXIT',
    'code() { i=0; while [ ! -s "$s/code" ] && [ $i -lt 900 ]; do sleep 1; i=$((i+1)); done; cat "$s/code" 2>/dev/null; echo; }',
    `${PATHS.script} -q /dev/null ${PATHS.xcodes} install --latest --select --experimental-unxip --empty-trash < <(code)`,
    `${PATHS.xcodebuild} -license accept`,
    `${PATHS.xcodebuild} -runFirstLaunch`,
  ].join('\n');
}

/** xcodes' lines when Apple asks for the two-factor code. */
export const TWO_FACTOR = /two-factor|digit code|verification code/i;

/** `xcrun simctl list runtimes --json`: the newest available iOS runtime's name. */
export function newestIosRuntime(json: string): string | null {
  try {
    const j = JSON.parse(json) as { runtimes?: { platform?: string; name?: string; version?: string; isAvailable?: boolean }[] };
    const ios = (j.runtimes ?? []).filter((r) => r.platform === 'iOS' && r.isAvailable !== false);
    const v = (r: { version?: string }) => (r.version ?? '0').split('.').map(Number);
    ios.sort((a, b) => {
      const [x, y] = [v(a), v(b)];
      for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
      return 0;
    });
    return ios.at(-1)?.name ?? null;
  } catch {
    return null;
  }
}

/** `Pkg.Revision=37.0.3` from an Android package's source.properties. */
export function pkgRevision(props: string | null): string | null {
  return props ? (/^Pkg\.Revision=(.+)$/m.exec(props)?.[1]?.trim() ?? null) : null;
}

/** The last "Error: …" line of sdkmanager / avdmanager output (they print "null" after it). */
export function errorLine(out: string): string | null {
  return (
    out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^error\b/i.test(l))
      .at(-1) ?? null
  );
}

export const androidSdk = (home: string) => `${home}/Library/Android/sdk`;
export const AVD_NAME = 'maclab';

/**
 * Installs the Android SDK for this user: licenses, platform-tools, the emulator,
 * the newest platform and build-tools, an arm64 system image for that platform,
 * one virtual device, and ANDROID_HOME in ~/.zprofile. Java comes from mise.
 * React Native's NDK and CMake versions are left to Gradle (licenses are accepted).
 */
export function androidSdkScript(): string {
  return [
    'set -e',
    `export JAVA_HOME="$(${PATHS.mise} where java)"`,
    `TOOLS=${PATHS.androidCmdlineTools}/bin`,
    'SDK="$HOME/Library/Android/sdk"',
    'mkdir -p "$SDK"',
    'sm() { "$TOOLS/sdkmanager" --sdk_root="$SDK" "$@"; }',
    'yes | sm --licenses >/dev/null || true',
    'list=$(sm --list 2>/dev/null)',
    "platform=$(printf '%s\\n' \"$list\" | grep -oE 'platforms;android-[0-9]+ ' | tr -d ' ' | sort -t- -k2 -n | tail -1)",
    'api=${platform#platforms;android-}',
    "build=$(printf '%s\\n' \"$list\" | grep -oE 'build-tools;[0-9]+\\.[0-9]+\\.[0-9]+ ' | tr -d ' ' | sort -t';' -k2 -V | tail -1)",
    "image=$(printf '%s\\n' \"$list\" | grep -oE \"system-images;android-$api;google_apis;arm64-v8a\" | head -1)",
    '[ -n "$platform" ] && [ -n "$build" ] || { echo "sdkmanager listed no platform or build-tools" >&2; exit 1; }',
    'echo "Installing $platform, $build${image:+, $image}"',
    // The SDK gets its own cmdline-tools: Homebrew's avdmanager only sees images next to itself.
    'sm --install "cmdline-tools;latest" platform-tools emulator "$platform" "$build" ${image:+"$image"}',
    'yes | sm --licenses >/dev/null || true',
    `if [ -n "$image" ] && [ ! -f "$HOME/.android/avd/${AVD_NAME}.ini" ]; then`,
    `  echo no | "$SDK/cmdline-tools/latest/bin/avdmanager" create avd -n ${AVD_NAME} -k "$image"`,
    'fi',
    'if ! grep -q ANDROID_HOME "$HOME/.zprofile" 2>/dev/null; then',
    "  printf '\\n# Android SDK (added by maclab)\\nexport ANDROID_HOME=\"$HOME/Library/Android/sdk\"\\nexport PATH=\"$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH\"\\n' >> \"$HOME/.zprofile\"",
    'fi',
  ].join('\n');
}

export const mobileSteps: StepDef[] = [
  {
    id: 'pkg.xcode',
    screen: 'packages',
    group: 'Mobile',
    title: 'Xcode',
    goal: 'Installed',
    why: "Apple's IDE and SDKs for iOS and macOS apps. maclab installs the latest release with xcodes, which downloads it from Apple with your Apple ID (asked here, with the two-factor code; maclab stores neither). Untick it to install Xcode your own way: any Xcode counts.",
    mode: 'auto',
    password: true,
    appleId: true,
    poll: false,
    dependsOn: ['tool.homebrew'],
    commands: (c, sys, role) => [
      ...brewCommand(['xcodes', 'aria2'])(c, sys, role),
      `sudo env XCODES_USERNAME=<Apple ID> XCODES_PASSWORD=<password> ${PATHS.xcodes} install --latest --select --experimental-unxip --empty-trash   # asks for the two-factor code`,
      `sudo ${PATHS.xcodebuild} -license accept`,
      `sudo ${PATHS.xcodebuild} -runFirstLaunch`,
    ],
    async check(ctx) {
      const x = await findXcode(ctx);
      if (!x) return { ok: false, detail: 'not installed' };
      const v = x.app.startsWith('/Applications/') ? await probe(ctx, PATHS.defaults, ['read', `${x.app}/Contents/Info`, 'CFBundleShortVersionString']) : null;
      const version = v?.code === 0 && v.stdout.trim() ? `Xcode ${v.stdout.trim()}` : x.app;
      return { ok: true, detail: x.selected ? version : `${version} (not selected: xcode-select -s)` };
    },
    async apply(ctx) {
      if (!(await ctx.sys.exists(PATHS.xcodes))) await brewRun(ctx, 'install', ['xcodes', 'aria2'], 'install xcodes');
      if (!ctx.askAppleId || !ctx.askCode) throw new Error('This front end cannot ask for an Apple ID');
      const id = await ctx.askAppleId('download Xcode from Apple');
      if (id === null) throw new Error('Cancelled at the Apple ID prompt');
      ctx.progress('downloading');
      ctx.log('xcodes signs in with your Apple ID, then downloads and installs the latest Xcode (this takes a while).');
      const r = await ctx.sys.execAsAdmin(xcodesScript(), {
        reason: 'install Xcode',
        secrets: { 'apple-id': id.name, 'apple-password': id.password },
        answers: [{ file: 'code', when: TWO_FACTOR, ask: () => ctx.askCode!('finish signing in to Apple') }],
        onLine: (l) => ctx.log(l),
        timeoutMs: 3 * 60 * 60_000,
      });
      if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || 'xcodes failed');
    },
  },
  {
    id: 'pkg.ios-simulator',
    screen: 'packages',
    group: 'Mobile',
    title: 'iOS Simulator',
    goal: 'Installed',
    why: "The iOS runtime Simulator runs apps in. Downloaded by Xcode itself (no Apple ID).",
    mode: 'auto',
    password: true,
    poll: false,
    dependsOn: ['pkg.xcode'],
    commands: () => [`sudo ${PATHS.xcodebuild} -downloadPlatform iOS`],
    async check(ctx) {
      const r = await probe(ctx, PATHS.xcrun, ['simctl', 'list', 'runtimes', '--json']);
      if (r.code !== 0) return { ok: false, detail: 'needs Xcode' };
      const name = newestIosRuntime(r.stdout);
      return name ? { ok: true, detail: name } : { ok: false, detail: 'no iOS runtime' };
    },
    async apply(ctx) {
      ctx.progress('downloading');
      const r = await ctx.sys.execAsAdmin(`${PATHS.xcodebuild} -downloadPlatform iOS`, {
        reason: 'download the iOS Simulator',
        onLine: (l) => ctx.log(l),
        timeoutMs: 2 * 60 * 60_000,
      });
      if (r.code !== 0) throw new Error(lastLine(r.stderr) || lastLine(r.stdout) || 'xcodebuild -downloadPlatform failed');
    },
  },
];

export const androidSteps: StepDef[] = [
  {
    id: 'pkg.android-tools',
    screen: 'packages',
    group: 'Mobile',
    title: 'Android command-line tools',
    goal: 'Installed',
    why: "Google's sdkmanager and avdmanager, which install the Android SDK. No Android Studio.",
    mode: 'auto',
    brew: true,
    poll: false,
    dependsOn: ['tool.homebrew'],
    commands: brewCommand(['--cask', 'android-commandlinetools']),
    async check(ctx) {
      const v = pkgRevision(await ctx.sys.readFile(`${PATHS.androidCmdlineTools}/source.properties`));
      return v ? { ok: true, detail: v } : { ok: false, detail: 'not installed' };
    },
    apply: (ctx) => brewRun(ctx, 'install', ['--cask', 'android-commandlinetools'], 'install the Android command-line tools'),
  },
  {
    id: 'pkg.android-sdk',
    screen: 'packages',
    group: 'Mobile',
    title: 'Android SDK',
    goal: 'Installed, with an emulator',
    why: 'Platform-tools (adb), the newest Android platform and build-tools, the emulator with an arm64 image and one virtual device, in ~/Library/Android/sdk. Enough to build React Native apps and run them on a phone or the emulator. Per account.',
    mode: 'auto',
    poll: false,
    dependsOn: ['pkg.android-tools', 'pkg.java'],
    commands: () => [
      `sdkmanager --licenses; sdkmanager --install platform-tools emulator "platforms;android-<newest>" "build-tools;<newest>" "system-images;android-<newest>;google_apis;arm64-v8a"`,
      `avdmanager create avd -n ${AVD_NAME} -k <that image>`,
      '# ANDROID_HOME and PATH in ~/.zprofile',
    ],
    async check(ctx) {
      const sdk = androidSdk(ctx.sys.home);
      const tools = pkgRevision(await ctx.sys.readFile(`${sdk}/platform-tools/source.properties`));
      const emulator = pkgRevision(await ctx.sys.readFile(`${sdk}/emulator/source.properties`));
      const avd = await ctx.sys.exists(`${ctx.sys.home}/.android/avd/${AVD_NAME}.ini`);
      if (!tools && !emulator) return { ok: false, detail: 'not installed' };
      const missing = [!tools && 'platform-tools', !emulator && 'emulator', !avd && 'virtual device'].filter(Boolean);
      if (missing.length) return { ok: false, detail: `${missing.join(', ')} missing` };
      return { ok: true, detail: `platform-tools ${tools}, emulator ${emulator}` };
    },
    async apply(ctx) {
      const dir = await ctx.sys.makeTempDir();
      const file = `${dir}/android-sdk.sh`;
      await ctx.sys.writeFile(file, androidSdkScript());
      ctx.progress('downloading');
      const r = await run(ctx, PATHS.bash, [file], 2 * 60 * 60_000);
      if (r.code !== 0) throw new Error(errorLine(`${r.stdout}\n${r.stderr}`) || 'sdkmanager failed');
    },
  },
];
