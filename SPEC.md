# maclab — spec (MVP)

maclab sets up a fresh Mac (typically a Mac mini) as a homelab / AI runner you
delegate work to from your phone. It targets macOS and mobile development, so
the machine runs **with a logged-in GUI session** (Xcode, Simulator, UI tests,
keychain signing all need one).

It has two front ends over one engine: a **GUI** (native macOS window) and a
**TUI** (terminal). Both have a **mock mode** that changes nothing on the Mac,
so the UI can be developed, reviewed by coding agents, and tested by hand.

---

## 1. Principles

1. **One engine, two front ends.** All logic lives in a plain TypeScript
   package with no UI or platform imports. GUI and TUI only render its state
   and send it user intents.
2. **Every step is check-first.** Each step can always answer "is this done?"
   by inspecting the machine. That powers re-runs (done steps show as done),
   resume after reboot, and the live status on guided screens.
3. **Automate what macOS allows; guide the rest.** Steps blocked by
   TCC/System Settings get a guided screen (why + how + a button that opens
   the exact Settings pane + a live status check), never a silent failure.
4. **Never run as root.** maclab runs as the admin user and elevates only
   individual commands via the native password prompt.
5. **The machine is the source of truth.** `state.json` remembers progress and
   choices, but a step is "done" only if its check passes now.

## 2. Assumptions

- Apple Silicon, macOS 26+.
- User created an **admin** account during macOS setup and runs maclab from
  it. One user in MVP; additional accounts are milestone 2.
- Internet access.

## 3. Flow

```
1 Preset ─▶ 2 Essentials ─▶ 3 Tailscale (guided) ─▶ 4 Remote access (guided)
        ─▶ 5 Runner ─▶ 6 Accounts ─▶ 7 How to connect ─▶ Ready
```

Every screen: title, short "why", the items, and a footer with **Back**,
**Skip** (when skipping is safe), and **Next** (enabled when the screen's
checks pass). On re-run, completed items render greyed with a ✓ and a tooltip
("Done — checked just now: FileVault is off").

### 3.1 Preset

User picks one preset. Each card has an ⓘ popover explaining the consequences
in plain language. Picking a preset shows the exact list of changes before
anything is applied.

| Setting | **GUI host** (default) | **Secure** |
|---|---|---|
| FileVault | Off | On |
| Automatic login | On | Off (impossible with FileVault) |
| Restart after power failure | On | On (stops at FileVault unlock) |
| System sleep | Never | Never |
| Display sleep / screensaver | Allowed / off | Allowed / off |
| Require password after screensaver | Off | On |
| Firewall | On | On, stealth mode |

Popover copy must state the trade-off explicitly, e.g.:
- *GUI host:* "After a power cut the Mac boots straight into your session and
  your runner starts again by itself. Anyone with physical access to the Mac
  can read its disk."
- *Secure:* "The disk is encrypted. After a power cut the Mac waits at the
  unlock screen and **nothing is reachable from your phone** until you unlock
  it (locally, or over SSH if your macOS supports FileVault unlock over SSH)."

Per-item mechanics (verify each during implementation):

| Item | Check | Apply |
|---|---|---|
| Sleep | `pmset -g` → `sleep 0` | auto, sudo: `pmset -a sleep 0 disksleep 0` |
| Restart after power fail | `pmset -g` → `autorestart 1` | auto, sudo: `pmset -a autorestart 1` |
| Firewall | `socketfilterfw --getglobalstate` (+ `--getstealthmode`) | auto, sudo: `--setglobalstate on` |
| Screensaver | `defaults -currentHost read com.apple.screensaver idleTime` | auto: set `0` |
| FileVault | `fdesetup status` | **guided** (Privacy & Security → FileVault) |
| Automatic login | `defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser` | **guided** (Users & Groups) |

Sudo items are batched into **one** password prompt per screen
(`osascript … with administrator privileges` running a single generated
script).

### 3.2 Essentials

Lists what will be installed, each row with **name, version, size, status**.
One **Set up all** button installs in dependency order; each row shows a
progress bar (real downloads) or spinner + live log tail (brew/softwareupdate),
and on failure an error summary + **Retry** (row) + **Show log**.

Row states: `checking → missing | installed(version) → queued → downloading(%)
→ installing → done | failed(reason)`.

| Tool | Source | Depends on |
|---|---|---|
| Xcode Command Line Tools | `softwareupdate` | — |
| Homebrew | official `.pkg` from GitHub releases (Homebrew/brew) | CLT |
| git | from CLT | CLT |
| gh | brew | Homebrew |
| mise | brew | Homebrew |
| Tailscale (standalone app) | brew cask `tailscale-app` or official pkg | Homebrew |
| Claude Code CLI | official installer | — |
| Codex CLI | GitHub releases (openai/codex) or brew | Homebrew |

Versions: shown as "will install X" (from `brew info --json` / release API)
and "installed X". No pinning in MVP (brew can't pin cleanly); downloads that
publish checksums are verified.

Xcode, xcodes, simulators and other mobile tooling are **not** here — that's
the Mobile package (milestone 1).

### 3.3 Guided: Tailscale

Why: "Tailscale gives this Mac a private address reachable from your phone
anywhere, without opening ports."

Sub-items, each with status + **Open** button + **Refresh** (also auto-polled
every 3 s while the screen is visible):
1. Open Tailscale and allow its system/network extension.
2. Sign in to your tailnet.
3. (Recommended) Disable key expiry for this machine in the admin console
   (link).

Check: `tailscale status --json` → `BackendState == "Running"`; show the
machine's MagicDNS name and `100.x` IP once connected.

### 3.4 Guided: Remote access

Why: "For maintenance: SSH for terminal access, Screen Sharing to see and
control the desktop."

1. **Remote Login (SSH)** — open General → Sharing; check: port 22 accepts
   connections on localhost.
2. **Screen Sharing** — open General → Sharing; check: port 5900 listening.
3. Tip (no check): "Running without a monitor? Use an HDMI dummy plug so
   Screen Sharing gets a sensible resolution."

Each guided item has a **media slot** (GIF/video recorded later; placeholder
image until then) and step-by-step text.

### 3.5 Runner

Choose one: **Orca** or **T3 Code** (cards with one-line descriptions).
On **Get it**: resolve latest GitHub release → download (progress) → verify
checksum → install to `/Applications` → register to open at login → launch.

| | Orca | T3 Code |
|---|---|---|
| Repo | `stablyai/orca` | `pingdotgg/t3code` |
| Asset | `Orca-<ver>-arm64-mac.zip` | `T3-Code-<ver>-arm64.zip` |
| Verify | sha512 from `latest-mac.yml` | `SHA256SUMS` / `latest-mac.yml` |
| Updates | self-updates; maclab sets updates to auto-install if scriptable | self-updates |

- We install the **desktop app**, not a headless server (see §8).
- Not pinned: runners ship near-daily and self-update. maclab installs latest.
- "Open at login": a user LaunchAgent (`~/Library/LaunchAgents/dev.maclab.runner.plist`,
  `RunAtLoad`, runs `open -a <App>`). Runs in the GUI session; needs no
  Automation permission.

### 3.6 Accounts

Buttons **Log in to Claude** and **Log in to Codex**, each with a live status.
They run the CLIs' own login flows (browser on this Mac — the user is at the
screen or on Screen Sharing during setup). Checks: `codex login status`;
Claude Code's equivalent auth-status command (confirm during implementation).

Open question to verify: whether Orca picks up CLI logins or needs its own
"Add account" (`orca account add --agent claude|codex`). If the latter, the
Orca path gets an extra guided item.

### 3.7 How to connect

Runner-specific guided screen. Always shows the Mac's Tailscale name and IP.

**Orca**
- Phone: QR code to the Orca mobile app → in Orca on this Mac open the account
  menu → **Pair** → choose Relay (or this Mac's Tailscale address) → enter the
  code on the phone. Codes expire after 10 minutes, so maclab can't pre-make one.
- Laptop (optional): Settings → Remote Orca Servers → Share → Another device →
  pick the `100.x` address → copy the access link.

**T3 Code** — equivalent steps for T3 Code's pairing (to be written from its
docs during implementation).

On the **Secure** preset, a warning: "After a power cut this Mac is
unreachable until FileVault is unlocked."

**Ready!** closes the app; state is saved.

## 4. Architecture

```
maclab/
  packages/core/      # pure TS: steps, engine, manifest, state. No I/O imports.
  packages/system/    # System interface + real impl (via @exact/child-process)
  packages/mock/      # Mock System + scenarios
  app/                # Exact app: GUI (macOS) entry + terminal entry
```

### 4.1 Step model

```ts
type Status =
  | { kind: "unknown" }
  | { kind: "done"; detail: string }          // tooltip text
  | { kind: "missing"; detail?: string }
  | { kind: "running"; phase: "downloading" | "installing" | "applying";
      progress?: number; logTail?: string[] }
  | { kind: "failed"; reason: string; logPath: string; retryable: boolean };

interface Step {
  id: string;                    // "preset.firewall", "tool.homebrew", ...
  screen: ScreenId;
  title: string;
  why: string;                   // ⓘ popover / guided explanation
  dependsOn: string[];
  mode: "auto" | "guided";
  needsSudo?: boolean;
  check(sys: System): Promise<Status>;
  apply?(sys: System, report: (s: Status) => void): Promise<void>; // auto only
  guide?: { settingsUrl?: string; media?: string; instructions: string[] };
}
```

The **engine** owns: step graph, run queue, batching sudo, retries, polling
checks on the visible screen, and persisting `state.json`. Front ends consume a
single `ViewState` and send `Intent`s (`choosePreset`, `runAll`, `retry(id)`,
`openSettings(id)`, `refresh`, `chooseRunner`, `next`, `back`, `skip`).

### 4.2 System interface (the only way to touch the Mac)

```ts
interface System {
  exec(cmd: string, args: string[], opts?): Promise<ExecResult>;
  execStream(cmd, args, onLine): Promise<ExecResult>;
  execAsAdmin(script: string): Promise<ExecResult>;     // one password prompt
  download(url, dest, onProgress): Promise<void>;
  sha(path, algo): Promise<string>;
  readFile / writeFile / exists;
  openUrl(url: string): Promise<void>;                  // x-apple.systempreferences:… too
  fetchJson(url: string): Promise<unknown>;             // GitHub release API
  now(): number; sleep(ms): Promise<void>;              // injectable clock
}
```

Real impl uses `@exact/child-process` with explicit `process.spawn` grants for
each program (`/usr/bin/osascript`, `/usr/bin/curl`, `/usr/sbin/softwareupdate`,
`/usr/bin/pmset`, brew, …).

### 4.3 Persistence & logs

- `~/.config/maclab/state.json` — preset, runner choice, screen reached,
  per-step last result. Schema-versioned.
- `~/Library/Logs/maclab/<date>/<step>.log` — full output per step.

## 5. Mock mode

Goal: anyone — you, Claude, Codex — can run the full UI with realistic
behaviour and **zero side effects**, deterministically.

- **Enable:** `maclab --mock[=<scenario>]` (GUI or TUI) or `MACLAB_MOCK=…`.
  The **web build is mock-only** (child processes don't exist there), which
  gives agents a browser target for Exact's driver (`tree`, `screenshot`,
  `tap`, `clock`).
- **Isolation:** mock mode constructs `MockSystem` and never constructs the
  real one. A persistent **MOCK** banner is shown. State goes to
  `~/.config/maclab/mock/` (or memory), never the real state file.
- **Scenarios** (`packages/mock/scenarios/*.json`): a set of machine "facts"
  plus behaviours.
  - `fresh` — brand-new Mac, nothing done.
  - `partial` — preset applied, Homebrew + gh installed, Tailscale missing.
  - `done` — everything configured (tests the re-run/greyed-out view).
  - `flaky` — Homebrew download fails twice then succeeds; Codex install fails
    permanently; sudo prompt cancelled once.
  - `secure` — FileVault on; exercises Secure-preset warnings.
  - `offline` — every network call fails.
- **Facts drive checks.** Mock commands mutate facts (`pmset` sets
  `sleep=0`, etc.), so check-after-apply is exercised for real.
- **Guided steps** complete either after a configurable delay (simulates the
  user doing it) or via the dev panel.
- **Timing** uses the injected clock: realistic progress at normal speed,
  instant with `--mock-speed=0`, and fully deterministic under Exact's driven
  clock for agent screenshots and tests.
- **Dev panel** (mock only, toggle with a shortcut / `--dev`): switch
  scenario, jump to any screen, flip any fact, inject a failure into the next
  step, reset.
- **Deep links:** `--screen <id>` opens a screen directly, for screenshots.

## 6. Distribution

- `curl -fsSL <url>/install.sh | sh` → downloads `maclab.app` to
  `/Applications` and links `maclab` (TUI) into `~/.local/bin`. A
  curl-downloaded app isn't quarantined, so no notarization needed for MVP.
- `maclab` → TUI; `maclab gui` / opening the app → GUI.
- Later: Developer ID signing + notarization for browser downloads.

## 7. Testing

- `core`: unit tests against `MockSystem` for every scenario (step ordering,
  retries, sudo batching, resume, re-run detection).
- UI: Exact `verify` on the mock web/macOS build; snapshot every screen in
  `fresh`, `partial`, `done`, `flaky`.
- Real-machine pass: a throwaway macOS VM (Tart/UTM) before each release.

## 8. Decisions log

- **Desktop runners, not headless servers.** Headless doesn't break iOS/macOS
  work by itself — a process started as a user LaunchAgent in the logged-in
  session can run Xcode and Simulator fine. What breaks it is a server running
  outside the GUI session (LaunchDaemon/root/SSH-only), which can't reach
  WindowServer, Simulator UI, or the login keychain. The desktop apps
  guarantee the right session, have the best pairing UX (Orca's mobile pairing
  lives in its app), and Orca's docs recommend the desktop app for a Mac left
  signed in. Headless `t3` / `orca serve` can be revisited later.
- **Presets instead of free toggles** — FileVault/auto-login/auto-boot conflict.
- **GitHub releases for runners; brew for essentials.**
- **Exact for UI, logic outside Exact**, so a failed Exact bet only costs the
  front ends.

## 9. Milestones

- **M0 — Spike (done 2026-12-06, Exact `7f9ba11`):** `app/` probes the
  essentials (`<tool> --version` via `@exact/child-process`).
  - ✅ macOS GUI: real probes work (driven with `agent macos --process all=real`).
  - ✅ Web: mock-only build works; tests pass; agents can screenshot it.
  - ❌ Terminal: Exact's terminal host runs no TypeScript data module (only
    none, or Rust compiled in), and child-process lists only macOS/Linux GUI
    executors. **TUI therefore uses the fallback:** the same `packages/core`
    engine under a Bun-compiled single binary with a TS terminal UI library
    (Ink/OpenTUI), not Exact. Revisit if Exact gains TS data in the terminal.
  - ⏭ LaunchAgent "open at login" not tested yet (needs a write to
    `~/Library/LaunchAgents`; do it in a VM or mock).
- **MVP:** this document.
- **M1 — Packages:** Mobile package (Xcode via xcodes, simulators, CocoaPods,
  watchman, fastlane, Android SDK?), plus a package picker.
- **M2 — Accounts:** create extra (standard) users for agents.

## 10. Open questions

1. ~~Does Exact's terminal host support `@exact/child-process`?~~ No (see M0).
   Pick the TUI library (Ink vs OpenTUI) when starting the TUI.
2. Exact Claude Code auth-status command; Codex: `codex login status`.
3. Does Orca reuse CLI logins or need its own account add?
4. Can Orca's "auto-install updates" setting be set without its UI?
5. T3 Code pairing steps for the connect screen.
6. Where `install.sh` and release builds are hosted (GitHub repo name?).
