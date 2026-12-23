// Mobile packages that need more than one brew or mise call (M3, SPEC §11.2):
// Xcode (xcodes, signed in with an Apple ID through maclab's dialog), the iOS
// Simulator, and the Android SDK (shared, installed by an administrator) with
// each account's own virtual device.
import type { StepContext, StepDef } from '../types';
import { MISE_AS_ROOT, PATHS, lastLine, probe, run } from '../util';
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
    // Keep the PTY open while waiting. A terminal interrupt alone can be
    // ignored, so the shell that owns xcodes also stops it on cancellation.
    'trap \'touch "$s/done"\' EXIT',
    'code() {',
    '  while [ -d "$s" ] && [ ! -f "$s/done" ] && [ ! -s "$s/code" ]; do sleep 0.2; done',
    '  if [ -s "$s/code" ] && [ "$(cat "$s/code")" != cancel ]; then cat "$s/code"; echo; fi',
    '}',
    'export MACLAB_SECRETS',
    'status=0',
    `${PATHS.script} -q /dev/null ${PATHS.bash} -c '`,
    `  ${PATHS.stty} -echo || exit 1`,
    '  exec 3<&0',
    '  "$@" <&3 & pid=$!',
    '  while kill -0 "$pid" 2>/dev/null; do',
    '    if [ ! -d "$MACLAB_SECRETS" ] || [ -s "$MACLAB_SECRETS/code" ]; then',
    '      if [ ! -d "$MACLAB_SECRETS" ] || [ "$(cat "$MACLAB_SECRETS/code")" = cancel ]; then',
    '        kill -TERM "$pid" 2>/dev/null; sleep 0.2; kill -KILL "$pid" 2>/dev/null',
    '      fi',
    '      break',
    '    fi',
    '    sleep 0.2',
    '  done',
    '  wait "$pid"',
    `' maclab ${PATHS.xcodes} install --latest --select --experimental-unxip --empty-trash < <(code) || status=$?`,
    'if [ -f "$s/code" ] && [ "$(cat "$s/code")" = cancel ]; then echo "Two-factor authentication cancelled or timed out" >&2; exit 1; fi',
    '[ "$status" = 0 ] || exit "$status"',
    `${PATHS.xcodebuild} -license accept`,
    `${PATHS.xcodebuild} -runFirstLaunch`,
  ].join('\n');
}

/** xcodes' prompt for the two-factor code itself (not its "two-factor is enabled" line: a phone-number question can follow that). */
export const TWO_FACTOR = /digit code|verification code/i;

/** Questions xcodes asks that maclab can't answer: it would wait for hours, so maclab stops it and says why. */
export const SIGN_IN_DEAD_ENDS: { when: RegExp; reason: string }[] = [
  { when: /entering your password again|^Apple ID( Password.*)?:/i, reason: 'Apple refused this Apple ID or password. Try again.' },
  {
    when: /federated authentication|paste the URL here/i,
    reason: "This Apple ID signs in through your organization's website, which maclab can't do. Use another Apple ID, or install Xcode yourself.",
  },
  {
    when: /trusted phone numbers:|select a trusted phone number/i,
    reason: "Apple wants you to pick a phone number for the code, which maclab can't do. Sign in to this Apple ID on another Apple device first, or install Xcode yourself.",
  },
];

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

export const AVD_NAME = 'maclab';

/**
 * Runs as root (an administrator's password): installs the shared Android SDK
 * into /opt/android-sdk (root-owned, readable by everyone): licenses,
 * platform-tools, the emulator, the newest platform and build-tools, and the newest
 * stable arm64 system image. Puts adb and the emulator on everyone's
 * PATH (/etc/paths.d). Java is the shared one from mise. Virtual devices are
 * per account (pkg.android-emulator). React Native's NDK and CMake versions are
 * left to Gradle, which can't write here: an administrator adds them with sdkmanager.
 */
export function androidSdkScript(): string {
  const sdk = PATHS.androidSdk;
  return [
    'set -e',
    MISE_AS_ROOT,
    `export JAVA_HOME="$(${PATHS.mise} where java)"`,
    `TOOLS=${PATHS.androidCmdlineTools}/bin`,
    `SDK=${sdk}`,
    'install -d -m 755 "$SDK"',
    'sm() { "$TOOLS/sdkmanager" --sdk_root="$SDK" "$@"; }',
    'yes | sm --licenses >/dev/null || true',
    // Android CLI 24 lists slash-separated paths. Both generations accept semicolons on install.
    'list=$(sm --list)',
    `ids=$(printf '%s\\n' "$list" | awk '{print $1}' | tr / ';')`,
    `platform=$(printf '%s\\n' "$ids" | grep -E '^platforms;android-[0-9]+([.][0-9]+)?$' | sort -V | tail -1)`,
    `build=$(printf '%s\\n' "$ids" | grep -E '^build-tools;[0-9]+[.][0-9]+[.][0-9]+$' | sort -V | tail -1)`,
    `image=$(printf '%s\\n' "$ids" | grep -E '^system-images;android-[0-9]+([.][0-9]+)?;google_apis;arm64-v8a$' | sort -V | tail -1)`,
    '[ -n "$platform" ] && [ -n "$build" ] && [ -n "$image" ] || { echo "Error: sdkmanager listed no stable platform, build tools or arm64 image" >&2; exit 1; }',
    'echo "Installing $platform, $build, $image"',
    // The SDK gets its own cmdline-tools: Homebrew's avdmanager only sees images next to itself.
    'sm --install "cmdline-tools;latest" platform-tools emulator "$platform" "$build" "$image"',
    'yes | sm --licenses >/dev/null || true',
    // Follow the SDK root if it lives on another volume, never symlinks inside it.
    'chmod -RH a+rX "$SDK"',
    `printf '%s\\n' "$SDK/platform-tools" "$SDK/emulator" "$SDK/cmdline-tools/latest/bin" > /etc/paths.d/android-sdk`,
    'chmod 644 /etc/paths.d/android-sdk',
  ].join('\n');
}

/**
 * This account's virtual device, from the newest arm64 image in the shared SDK,
 * and ANDROID_HOME in ~/.zprofile (Gradle and React Native read it).
 */
export function androidEmulatorScript(): string {
  const sdk = PATHS.androidSdk;
  return [
    'set -e',
    `export JAVA_HOME="$(${PATHS.mise} where java)"`,
    `SDK=${sdk}`,
    'image=$(cd "$SDK" && ls -d system-images/android-*/google_apis/arm64-v8a 2>/dev/null | sort -V | tail -1)',
    '[ -n "$image" ] || { echo "The shared Android SDK has no arm64 system image" >&2; exit 1; }',
    `if [ ! -f "$HOME/.android/avd/${AVD_NAME}.ini" ]; then`,
    `  echo no | ANDROID_HOME="$SDK" "$SDK/cmdline-tools/latest/bin/avdmanager" create avd -n ${AVD_NAME} -k "$(printf '%s' "\${image%/}" | tr / ';')"`,
    'fi',
    'if ! grep -q ANDROID_HOME "$HOME/.zprofile" 2>/dev/null; then',
    `  printf '\\n# Android SDK, shared (added by maclab)\\nexport ANDROID_HOME=${sdk}\\n' >> "$HOME/.zprofile"`,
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
      let deadEnd: string | null = null;
      const r = await ctx.sys.execAsAdmin(xcodesScript(), {
        reason: 'install Xcode',
        secrets: { 'apple-id': id.name, 'apple-password': id.password },
        answers: [
          // null reaches the script as "cancel", which stops xcodes.
          ...SIGN_IN_DEAD_ENDS.map((d) => ({ file: 'code', when: d.when, ask: async () => ((deadEnd = d.reason), null) })),
          { file: 'code', when: TWO_FACTOR, ask: () => ctx.askCode!('finish signing in to Apple') },
        ],
        onLine: (l) => ctx.log(l),
        timeoutMs: 3 * 60 * 60_000,
      });
      if (deadEnd) throw new Error(deadEnd);
      if (r.code !== 0) throw new Error(lastLine(r.stdout) || lastLine(r.stderr) || 'xcodes failed');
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
    goal: 'Installed for every account',
    why: `Platform-tools (adb), the newest Android platform and build-tools, the emulator and an arm64 image, in ${PATHS.androidSdk}: installed once by an administrator, used by every account. Enough to build React Native apps and run them on a phone or the emulator. Extra pieces Gradle asks for (an NDK, CMake) need an administrator: sudo sdkmanager --sdk_root=${PATHS.androidSdk} "ndk;<version>".`,
    mode: 'auto',
    password: true,
    poll: false,
    dependsOn: ['pkg.android-tools', 'pkg.java'],
    commands: () => [
      `sudo sdkmanager --sdk_root=${PATHS.androidSdk} --licenses`,
      `sudo sdkmanager --sdk_root=${PATHS.androidSdk} --install "cmdline-tools;latest" platform-tools emulator "platforms;android-<newest>" "build-tools;<newest>" "system-images;android-<newest>;google_apis;arm64-v8a"`,
      '# adb, emulator and avdmanager on everyone\'s PATH: /etc/paths.d/android-sdk',
    ],
    async check(ctx) {
      const sdk = PATHS.androidSdk;
      const tools = pkgRevision(await ctx.sys.readFile(`${sdk}/platform-tools/source.properties`));
      const emulator = pkgRevision(await ctx.sys.readFile(`${sdk}/emulator/source.properties`));
      if (!tools && !emulator) return { ok: false, detail: 'not installed' };
      const missing = [!tools && 'platform-tools', !emulator && 'emulator'].filter(Boolean);
      if (missing.length) return { ok: false, detail: `${missing.join(', ')} missing` };
      return { ok: true, detail: `platform-tools ${tools}, emulator ${emulator}` };
    },
    async apply(ctx) {
      ctx.progress('downloading');
      const r = await ctx.sys.execAsAdmin(androidSdkScript(), { reason: 'install the Android SDK for every account', onLine: (l) => ctx.log(l), timeoutMs: 2 * 60 * 60_000 });
      if (r.code !== 0) throw new Error(errorLine(`${r.stdout}\n${r.stderr}`) || 'sdkmanager failed');
    },
  },
  {
    id: 'pkg.android-emulator',
    screen: 'packages',
    group: 'Mobile',
    title: 'Android virtual device',
    goal: 'Created',
    why: `Your own emulator device ("${AVD_NAME}"), from the shared SDK's image, and ANDROID_HOME in ~/.zprofile. Per account, takes seconds, no administrator needed.`,
    mode: 'auto',
    poll: false,
    dependsOn: ['pkg.android-sdk'],
    commands: () => [`avdmanager create avd -n ${AVD_NAME} -k "system-images;android-<newest>;google_apis;arm64-v8a"`, `# export ANDROID_HOME=${PATHS.androidSdk} in ~/.zprofile`],
    async check(ctx) {
      return (await ctx.sys.exists(`${ctx.sys.home}/.android/avd/${AVD_NAME}.ini`)) ? { ok: true, detail: AVD_NAME } : { ok: false, detail: 'not created' };
    },
    async apply(ctx) {
      const dir = await ctx.sys.makeTempDir();
      const file = `${dir}/android-emulator.sh`;
      await ctx.sys.writeFile(file, androidEmulatorScript());
      const r = await run(ctx, PATHS.bash, [file], 10 * 60_000);
      if (r.code !== 0) throw new Error(errorLine(`${r.stdout}\n${r.stderr}`) || 'avdmanager failed');
    },
  },
];
