# maclab — spec (MVP)

maclab sets up a fresh Mac (typically a Mac mini) as a homelab / AI runner you
delegate work to from your phone. It targets macOS and mobile development, so
the machine runs **with a logged-in GUI session** (Xcode, Simulator, UI tests,
keychain signing all need one).

It has two front ends over one engine: a **GUI** (Electron window) and a
**TUI** (terminal, Ink) — both shipped in one self-contained `maclab.app`, so a
vanilla macOS account needs nothing else installed. Both have **hybrid** and **test** modes that change nothing on the Mac, so the
UI can be developed, reviewed by coding agents, and tested by hand.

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

Stack: **TypeScript everywhere; Electron + React (GUI) + Ink (TUI)**. Bun is the
dev toolchain only; at runtime everything runs on Electron's bundled Node.

```
packages/core/         pure TS: types, step catalog, engine. No Node/browser imports
                       (runs in Electron main, the TUI and tests). Also the CLI
                       parser shared by both apps (cli.ts).
packages/system-node/  NodeSystem (real: child_process, fetch, fs, crypto) and
                       ReadOnlySystem (hybrid: allowlisted read-only commands).
packages/testing/      NullSystem, RecordingSystem, redacted fixtures of real
                       command output, capture script, all tests.
apps/tui/              Ink UI + CLI entry.
apps/desktop/          Electron: main (owns engine + System), preload (IPC bridge),
                       renderer (React). scripts/build.ts also bundles the TUI
                       into dist/tui.mjs.
```

**One app, both modes.** The TUI runs on the app's own binary as Node:
`ELECTRON_RUN_AS_NODE=1 maclab.app/Contents/MacOS/maclab …/dist/tui.mjs`.
A `maclab` shim on PATH does exactly that (VS Code's `code` uses the same trick).
It needs no window server, so it works in Terminal and over SSH.

**Logic in TS, commands in shell.** The engine (state machine, dependency
graph, progress, JSON, retries, overrides) is TS. Each step's actual work is a few
literal commands, shown in the UI under **Show commands** so nothing is hidden.

### 4.1 Step model (`packages/core/src/types.ts`)

Each step has `id`, `screen`, `title`, `why`, `mode`, optional `dependsOn`,
`appliesTo(choices)`, `commands()` (displayed), `check()`, `apply()`, `guide`.

- `auto` — maclab applies it. `admin: true` steps without `apply` are batched:
  their `commands()` run as **one** admin script (one password prompt).
- `guided` — the person does it (System Settings / an app); maclab checks.
- `action` — runs when its button is pressed (Claude/Codex logins).

Statuses: `unknown | checking | done | missing | queued | running(phase, progress) | failed(reason)`.
A step is done only if its `check()` passes now; failures stay visible until it does.

The **engine** owns screens, statuses, logs, sudo batching, dependency waits
("Needs Homebrew first"), polling of guided/action steps (3 s) on the visible
screen, the password prompt, and `state.json`. UIs render one `ViewState` and
send `Intent`s (`choosePreset`, `chooseRunner`, `applyAll`, `runStep`, `retry`,
`open`, `refresh`, `next`, `back`, `skip`, `goto`, `submitPassword`, `cancelPrompt`).

### 4.2 System interface — the only way to touch the Mac

`exec` (streams lines), `execAsAdmin`, `download` (progress), `sha512Base64`,
`fetchText`, `exists`, `readFile`, `writeFile`, `makeTempDir`, `openUrl`,
`now`, `sleep`, `setPasswordProvider`.

Admin elevation:
- **GUI:** `osascript … with administrator privileges` — the native macOS dialog.
- **TUI:** the TUI's own masked prompt → `sudo -k -S` (works over SSH).
Scripts are written to a 0700 temp file; the password is only ever piped to sudo.

All commands use absolute paths (`/opt/homebrew/bin/brew`, …) because an app
launched from Finder has no shell PATH.

### 4.3 Persistence & logs

- `~/.config/maclab/state.json` — `{version, screen, choices}`; resumes there.
  Hybrid and test modes use `hybrid-state.json` / `test-state.json` (test mode
  keeps it in memory).
- Per-step logs are kept in memory (last 200 lines) and shown in the UI.
- Real mode also writes each run's logs to `~/Library/Logs/maclab/<date>_<time>/`
  (UTC): `<step>.log` (timestamped output of that step's installs) and
  `session.log` (each install starting / finishing / failing). The folder is
  created on the first install, so opening maclab or checking writes nothing.
  GUI "Open logs", TUI `l`. Hybrid and test modes never write logs.

## 5. Modes and overrides

Anyone — you, Claude, Codex — can run the full UI with realistic behaviour and
**zero side effects**. There is no fake Mac: checks are either real or overridden.

| Mode | Flag | Checks | Applies | System |
|---|---|---|---|---|
| real | (none) | real | real | `NodeSystem` |
| hybrid | `--hybrid` | real, read-only | simulated | `ReadOnlySystem` |
| test | `--test` | overrides only (default `fresh`) | simulated | `NullSystem` |

- **Overrides** per step: `done | missing | fail | fail-once` (null = real).
  From the CLI: `--as <fresh|partial|done|flaky>` (a set), `--override id=value`
  (repeatable); in the UI: the **Overrides** panel (GUI "Show overrides", TUI `o`,
  `--panel` opens it), which shows each step's real status next to its override.
  Tests pass the same overrides to `new Engine(sys, { overrides })`.
- **Hybrid isolation:** `ReadOnlySystem` runs only commands on an exact
  allowlist (`isReadOnlyCommand` in `util.ts`: `pmset -g`, `--version`,
  `status`, `defaults read`, `nc -z` on localhost, `open -a <app>`…), refuses
  admin, downloads and writes (except its own state file), and records refusals.
  Opening System Settings / apps is real in hybrid — it changes nothing.
- **Test isolation:** `NullSystem` touches nothing; any command it gets is a
  recorded violation (tests fail on it).
- **Simulated applies:** log `[simulated] $ <cmd>`, show progress, ask for the
  password where the real step would (any password works, `wrong` fails), then
  honour `fail` / `fail-once`, and mark the step done.
- A **HYBRID** / **TEST** banner is always shown.
- **Timing:** `--speed 0` instant, `1` realistic.
- **Deep links:** `--screen <id>`; TUI `--print` renders one frame and exits.

## 6. Distribution

- `curl -fsSL <url>/install.sh | sh` → unpacks `maclab.app` into
  `/Applications` and writes the `maclab` shim into `~/.local/bin`. A
  curl-downloaded app isn't quarantined, so no notarization needed for MVP.
- `maclab` → TUI; `maclab gui` / opening the app → GUI.
- TODO: electron-builder packaging, the shim, install.sh, release workflow.
- Later: Developer ID signing + notarization for browser downloads; auto-update.

## 7. Testing

Layers, cheapest first (`bun test packages`):

1. **Flow tests** (`flow.test.ts`): engine in test mode over overrides — fresh
   flow to Ready, flaky retries, dependency waits, re-run, resume, secure preset.
2. **Check tests** (`checks.test.ts`): every step's `check()` against **fixtures**
   — real command output captured on real Macs (`packages/testing/fixtures`,
   redacted; synthetic ones say `source: synthetic`).
3. **Apply tests** (`apply.test.ts`): real mode over `RecordingSystem` — asserts
   the exact commands, admin batches and downloads each step issues.
4. **Read-only / CLI tests**: the hybrid allowlist and flag parsing.

- **Capturing fixtures:** `bun run capture --label <name>` runs only read-only
  commands and public fetches, redacts (emails, UUIDs, tailnet names, IPs,
  user/host names) and writes JSON. Review the diff before committing.
- **GUI:** `bun --cwd apps/desktop scripts/drive.ts` drives the real Electron
  app (test mode) with Playwright and writes `.shots/drive-*.png`.
  Single screens: `MACLAB_SCREENSHOT=out.png electron apps/desktop --test --as done --screen connect`.
- **TUI:** `maclab --test --as flaky --screen essentials --print`.
- **Real machine:** `bun run e2e` (`packages/testing/e2e/`). Clones a clean
  Tart image (`macos-tahoe-vanilla`, admin/admin, SSH on), copies in compiled
  `maclab-e2e` + `maclab-capture` binaries (a fresh Mac has no Node), captures
  fixtures, runs the whole flow in **real** mode — the binary plays the person
  for guided steps and refuses to run unless `kern.hv_vmm_present` is 1 —
  captures again, copies back `report.json` + fixtures to `e2e/results/`, deletes
  the VM. Tailscale and logins need accounts, so they're only checked as
  "missing". The host app running it needs **Local Network** permission.
  Fresh-VM captures replace the synthetic fixtures.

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
- **No version pinning.** Essentials install current versions (brew / vendor
  installers); runners install the latest GitHub release and self-update.
  Integrity comes from checksums (runners: sha512 from `latest-mac.yml`).
- **GitHub releases for runners; brew for essentials** (Homebrew itself from
  its GitHub `.pkg`).
- **Electron + React + Ink, not Exact** (2026-12-06). The Exact spike (commit
  `aa78f38`) worked for GUI and web mock, but Exact's terminal host can't run
  TS logic, so it couldn't deliver "one app, TUI + GUI". Electron can, via
  `ELECTRON_RUN_AS_NODE`, on a vanilla Mac with nothing installed.
- **TS for logic, shell for commands**, all commands visible (see §4).

## 9. Milestones

- **M0 — Spike (done):** Exact evaluated and replaced (see §8).
- **MVP (in progress):** engine, hybrid/test modes, real System, TUI and GUI for all screens — done.
  Remaining: packaging + shim + install.sh (issue #1);
  verify T3 Code pairing copy; record guide GIFs.
- **M1 — Packages:** Mobile package (Xcode via xcodes, simulators, CocoaPods,
  watchman, fastlane, Android SDK?), plus a package picker.
- **M2 — Accounts:** create extra (standard) users for agents. Note: Homebrew
  is single-owner (`/opt/homebrew` belongs to whoever installed it), so a
  second account can't `brew install` — M2 must design around that.

## 10. Open questions

1. Does Orca reuse CLI logins or need its own account add?
2. Can Orca's "auto-install updates" setting be set without its UI?
3. T3 Code pairing steps for the connect screen (current copy is a placeholder).
4. Where `install.sh` and release builds are hosted (GitHub repo name?).
5. Exact deep link for the FileVault pane on current macOS (falls back to
   Privacy & Security if the anchor is ignored).
