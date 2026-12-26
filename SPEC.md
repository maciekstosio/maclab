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
  it. Recommended: maclab creates a **standard** account, `agent`, that runs
  the AI tools; admin stays for management (see §11).
- Internet access.

## 3. Flow

```
admin:  1 Preset ─▶ 2 Essentials ─▶ 3 Tailscale ─▶ 4 Remote access ─▶ 5 Agent account
        ├─ Create an agent account ─▶ Ready ("log in as agent to finish")
        └─ Use this account ─▶ 6 Runner ─▶ 7 Accounts ─▶ 8 How to connect ─▶ Ready
agent:  1 Runner ─▶ 2 Accounts ─▶ 3 How to connect ─▶ Ready
```

Machine-wide things (power, firewall, FileVault, Homebrew + essentials,
Tailscale, SSH, Screen Sharing) are set up once by admin. Per-user things
(runner, its "open at login", Claude/Codex logins) are set up by the user who
runs them: the agent logs in (on the Mac or over Screen Sharing) and opens
maclab there.

The **role** comes from `id -Gn` (in the `admin` group or not); `--role
admin|standard` overrides it (test mode defaults to admin). `flowFor(role,
choices)` in the engine gives each wizard; `ViewState.flow` is what the UIs
show. Until the agent choice is made, admin's flow lists every screen. A
standard user's sidebar also lists the machine-wide screens under **Managed by
admin** (TUI `m`): they can look, and change them after **Unlock** (§11.1).
Steps on those screens still gate the agent's steps through `dependsOn`
("Needs Codex first").

Every screen: title, short "why", the items, and a footer with **Back**,
**Skip** (when skipping is safe), and **Next** (enabled when the screen's
checks pass). **Finish** on Ready ends the wizard: from then on maclab opens on
the dashboard's **Doctor** (§11.2); the wizard stays reachable from the sidebar
(TUI `w`). On re-run, completed items render greyed with a ✓ and a tooltip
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
| Screensaver | `defaults -currentHost read com.apple.screensaver idleTime` (per user: agent's Doctor fixes its own) | auto: set `0` |
| FileVault | `fdesetup status` | **guided** (Privacy & Security → FileVault) |
| Automatic login | `defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser` must be the chosen account (§11.3); a standard user accepts any | **guided** (Users & Groups) |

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
| Tailscale (standalone app) | official pkg, downloaded and verified with `brew fetch --cask tailscale-app` | Homebrew |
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

The guide opens automatically. Approve the network extension, allow VPN
configurations, dismiss the background notification and sign in. The check
polls `tailscale status --json` for a Running backend and shows MagicDNS and IPv4.
When the CLI gives no readable status (including exit 128 over SSH), report
that status is unavailable and direct the user to the Mac menu bar.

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

### 3.4a Agent account (admin only)

Two cards: **Create an `agent` account (recommended)** — "AI tools run in a
standard account; this admin account stays for management" — and **Use this
account** (single-user, as before). Stored as `choices.agent: 'create' | 'self'`.

**Its name** is `agent` unless the admin types another under the cards
(`choices.agentName`, null = `agent`; intent `nameAgent`; GUI field, TUI `e`,
`--choose agentName=<name>`). Accepted: a macOS short name — lowercase letters,
digits, `.` `_` `-`, starting with a letter, up to 32; not a reserved name
(root, admin, daemon, nobody, guest…) and not your own account. The full name
is the short name capitalised. Naming an account that already exists as a
standard user makes maclab use it (the check passes; nothing is created).
Below, `agent` stands for the chosen name.

| | |
|---|---|
| Step | `account.agent` (auto, admin) — only with `create` |
| Check | `dscl . -read /Users/agent UniqueID` exists **and** `dseditgroup -o checkmember -m agent admin` says no |
| Apply | asks for the new account's password (typed twice, ≥ 8 characters), then your admin password (maclab's own dialog: sysadminctl needs it), then runs as root: `sysadminctl -addUser agent -fullName Agent -password … -adminUser <you> -adminPassword …` |

Running sysadminctl with an admin's credentials also gives `agent` a FileVault
secure token. The passwords never appear in maclab's own command lines or in the
script text: they go to 0600 files in a private temp folder that the root script
reads (`"$(cat "$MACLAB_SECRETS/new-password")"`) and deletes. **Show commands**
shows `<new password>` / `<your password>`. (sysadminctl itself still gets them
as arguments for the moment it runs — to revisit.) If `agent` exists but is an
admin, maclab says so and doesn't touch it.

Admin's **Ready** then says: log in as **agent** (on the Mac or over Screen
Sharing) and open maclab there to finish (runner, logins, how to connect).

### 3.5 Runner

Choose one: **Orca** or **T3 Code** (cards with one-line descriptions).
On **Get it**: resolve latest GitHub release → download (progress) → verify
checksum → install to `/Applications` (admin) or `~/Applications` (standard
user, no admin needed) → register to open at login → launch. The check counts
an app in `/Applications` as installed for anyone, then looks in `~/Applications`;
a beta build (`T3 Code (Beta).app`) counts too.

| | Orca | T3 Code |
|---|---|---|
| Repo | `stablyai/orca` | `pingdotgg/t3code` |
| Asset | `Orca-<ver>-arm64-mac.zip` | `T3-Code-<ver>-arm64.zip` |
| Verify | sha512 from `latest-mac.yml` | `SHA256SUMS` / `latest-mac.yml` |
| Updates | self-updates; maclab sets updates to auto-install if scriptable | self-updates |

- We install the **desktop app**, not a headless server (see §8).
- Not pinned: runners ship near-daily and self-update. maclab installs latest.
- "Open at login": a user LaunchAgent (`~/Library/LaunchAgents/dev.maclab.runner.plist`,
  `RunAtLoad`, runs `open -a <full path of the installed app>`). Per user; runs
  in the GUI session; needs no Automation permission.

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
  code on the phone. Keep the pairing code private. Relay requires sign-in.
- Laptop (optional): Settings → Remote Orca Servers → Share → Another device →
  pick the `100.x` address → copy the access link.

**T3 Code** — enable T3 Connect under Sharing & access. On the phone use
app.t3.codes with the same account. On a laptop select the environment or
create a one-time network access link over Tailscale. Keep the host window open.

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
`appliesTo(choices)`, `commands(choices, sys, role)` (displayed), `check()`,
`apply()`, `guide`. `alsoOn: ScreenId[] | (choices) => ScreenId[]` shows a step on other screens too (the
Doctor re-lists setup steps that should still hold); there it appears only if its
own screen is one this user has (wizard, managed or dashboard), so an admin who
handed the runner to `agent` sees no runner or logins. `poll: false` keeps a slow
check (brew outdated) out of the 3 s polling. `choice(choices, sys, role)` puts a small
choice in the step's row (`StepView.choice`; intent `choose {id, value}`; `choose()`
returns the new choices) — used for who logs in after a restart. Flags: `admin` (needs admin rights), `password` (its apply
asks for the admin password), `brew` (installs with Homebrew), `newPasswordFor`
(asks for a new account's password first). Steps get a `StepContext` with the
`role` and, for applies, `askNewPassword` / `askPassword` (maclab's prompts).

A step **needs admin** if `admin || password || brew`. For a standard user who
hasn't unlocked, such steps are `managed` in the `StepView`: greyed, "Managed by
admin", skipped by Apply, with an **Unlock** button.

- `auto` — maclab applies it. `admin: true` steps without `apply` are batched:
  their `commands()` run as **one** admin script (one password prompt).
- `guided` — the person does it (System Settings / an app); maclab checks.
- `action` — runs when its button is pressed (Claude/Codex logins, upgrades).
- `info` — maclab only reports it (who is logged in, free disk space); no apply.

Statuses: `unknown | checking | done | missing | queued | running(phase, progress) | failed(reason)`.
A step is done only if its `check()` passes now; failures stay visible until it does.

The **engine** owns screens, statuses, logs, sudo batching, dependency waits
("Needs Homebrew first"; a sign-in on Accounts opens the screen that installs its
tool instead, and Next or Back returns; Apply all runs a screen's steps in dependency order),
polling of guided/action/info steps (3 s) on the visible screen, the password
prompt, and `state.json`. `StepView.screen` is the step's own screen (the Doctor
groups by it). `ViewState.dashboard` lists the dashboard's screens and
`setupDone` says the wizard was finished; a dashboard screen has no Next/Skip,
and `next` on Ready finishes setup. UIs render one `ViewState` and
send `Intent`s (`choosePreset`, `chooseRunner`, `chooseAgent`, `applyAll`,
`runStep`, `retry`, `open`, `refresh`, `next`, `back`, `skip`, `goto`, `unlock`,
`submitPassword`, `cancelPrompt`).

Prompts (`ViewState.prompt`): `password` (this user's admin password),
`new-password` (a new account's password + confirm; the engine refuses < 8
characters or a mismatch and keeps the prompt open with `error`), and
`admin-login` (an administrator's name + password, for Unlock; a wrong one keeps
the prompt open with `error`). All are answered with `submitPassword {password,
confirm?, name?}`.

### 4.2 System interface — the only way to touch the Mac

`exec` (streams lines), `execAsAdmin(script, {reason, password?, secrets?})`,
`unlock(name, password)`, `download` (progress), `sha512Base64`, `fetchText`,
`exists`, `readFile`, `writeFile`, `makeTempDir`, `openUrl`, `now`, `sleep`,
`setPasswordProvider`.

Admin elevation (`NodeSystem.execAsAdmin`):
- **GUI:** `osascript … with administrator privileges` — the native macOS dialog.
- **TUI:** the TUI's own masked prompt → `sudo -k -S` (works over SSH).
- **Credentials** (a standard user after Unlock, in both apps — a standard user
  can't sudo): AppleScript `do shell script "<script>" user name "<admin>"
  password "<pw>" with administrator privileges`, fed to `/usr/bin/osascript`
  on **stdin**, so nothing secret is in `ps`. `unlock()` checks the name +
  password by running `/usr/bin/true` this way and keeps them in memory.
- `password` given (maclab already asked, e.g. account creation): GUI uses the
  credentials mode with this user's name; TUI pipes it to `sudo -S`.
Scripts are written to a 0700 temp folder, removed afterwards; `secrets` are
0600 files there, read by the script via `$MACLAB_SECRETS/<key>`. Passwords are
only ever piped (sudo, osascript stdin) or in those files.

Homebrew never runs as root: a standard user's (unlocked) brew installs run as
one admin script that does `sudo -H -u <owner of /opt/homebrew> brew install …`
(and refuses if the owner is root). Admins run brew directly, as before.
Brew never needs sudo itself (it couldn't ask for the password): Tailscale's cask
is a .pkg, so brew only downloads it and maclab runs `installer` as admin. brew
then doesn't list it; the app updates itself.

All commands use absolute paths (`/opt/homebrew/bin/brew`, …) because an app
launched from Finder has no shell PATH.

### 4.3 Persistence & logs

- `~/.config/maclab/state.json` — `{version: 3, screen, choices: {preset, runner, agent, loginAs?, agentName?}, setupDone}`;
  after setup opens on the Doctor, before it resumes on `screen` if that is in
  the user's wizard. Versions 1–2 still load (agent not chosen, setup not done).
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
  `status`, `defaults read`, `nc -z` on localhost, `id -Gn`, `dscl . -read
  /Users/<name> UniqueID`, `dseditgroup -o checkmember -m <name> admin|access groups`
  for a valid account name,
  `stat -f %Su /dev/console`, `who`, `df -k /`, `pgrep -x <name>`,
  `brew outdated --json=v2`, `mise outdated --json`, `open -a <app>`…), refuses
  admin, downloads and writes (except its own state file), and records refusals.
  Opening System Settings / apps is real in hybrid — it changes nothing.
- **Test isolation:** `NullSystem` touches nothing; any command it gets is a
  recorded violation (tests fail on it).
- **Simulated applies:** log `[simulated] $ <cmd>`, show progress, ask for the
  password where the real step would (any password works, `wrong` fails; a new
  account's password is validated as for real), then honour `fail` /
  `fail-once`, and mark the step done.
- **Simulated Unlock:** any name + password works, password `wrong` fails.
  Unlocked, simulated admin work asks for no more passwords (as for real).
- **Roles:** `--role admin|standard` (test mode: admin unless given; hybrid and
  real read `id -Gn`).
- A **HYBRID** / **TEST** banner is always shown.
- **Timing:** `--speed 0` instant, `1` realistic.
- **Deep links:** `--screen <id>`; TUI `--print` renders one frame and exits.

## 6. Distribution

- `bun run package` builds an ad hoc signed arm64 app using electron-builder.
  With `MACLAB_NOTARY_PROFILE` it is signed with Developer ID (hardened runtime,
  only the JIT entitlement), notarized and stapled.
  The bundled Node entry point stays outside ASAR for ELECTRON_RUN_AS_NODE.
- `install.sh` checks SHA-256 and the app signature before replacing maclab.
  Use `MACLAB_RELEASE_DIR` for private builds. Otherwise it downloads the latest
  release from maciekstosio/maclab.
- Install to /Applications when writable or ~/Applications otherwise.
  ~/.local/bin/maclab starts the TUI and `maclab gui` opens the desktop app.
- The download is one `maclab-<version>-arm64.tar.xz` (about 80 MB; a zip is 116 MB),
  with only Chromium's English files. The app icon is drawn by `scripts/app-icon.ts`.
- The Package maclab workflow signs, notarizes and tests the package on a `v*` tag
  or by hand (`sign=false` for an ad hoc one) and keeps it as an artifact. For a tag,
  a second job publishes it as a GitHub release; only an admin can create `v*` tags.
  The certificate and a notary API key are repository secrets (named in
  `scripts/ci-signing.sh`); no Apple login is stored on GitHub.

## 7. Testing

Layers, cheapest first (`bun test packages`):

1. **Flow tests** (`flow.test.ts`): engine in test mode over overrides — fresh
   flow to Ready, flaky retries, dependency waits, re-run, resume, secure preset,
   admin + create / self, the standard user's flow, new-password validation, Unlock.
2. **Check tests** (`checks.test.ts`): every step's `check()` against **fixtures**
   — real command output captured on real Macs (`packages/testing/fixtures`,
   redacted; synthetic ones say `source: synthetic`).
3. **Apply tests** (`apply.test.ts`): real mode over `RecordingSystem` — asserts
   the exact commands, admin batches and downloads each step issues (account
   creation: no password in any recorded command; runner in ~/Applications;
   brew as its owner after Unlock). `admin.test.ts` checks NodeSystem's admin
   modes with `exec` stubbed: what reaches osascript / sudo, on argv vs stdin.
4. **Read-only / CLI tests**: the hybrid allowlist and flag parsing.

- **Capturing fixtures:** `bun run capture --label <name>` runs only read-only
  commands and public fetches, redacts (emails, UUIDs, tailnet names, IPs,
  user/host names) and writes JSON. Review the diff before committing.
- **GUI:** `bun --cwd apps/desktop scripts/drive.ts` drives the real Electron
  app (test mode) with Playwright through the wizard, Finish, Doctor and Updates
  (also as a standard user) and writes `.shots/drive-*.png`.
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
  `--android` attaches a temporary 24 GiB APFS disk for the shared SDK. The
  stock 50 GB VM runs out of space extracting the Android 37.2 ARM64 image.
  `--keep` retains both the VM and its extra disk.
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
- **admin manages, a standard `agent` user runs the AI tools** (2026-12-07).
  Each user runs their own maclab; admin-level items are greyed out for
  standard users, with Unlock (admin password). Homebrew stays admin-only. See §11.
- **Packages are shared, installed by an admin** (2026-12-07): the admin installs
  once, every account (and every agent account added later) uses them, nothing
  to set up again. mise tools via `mise install --system`, the Android SDK in
  `/opt/android-sdk`; both root-owned, only an admin changes them. Per account:
  Rust (rustup has no system install) and the Android virtual device. See §11.2.
- **The agent account's name is editable**, `agent` by default (2026-12-07). See §3.4a.
- **Xcode via xcodes, signed in through maclab's own dialog** (2026-12-07). See §11.2 Packages.

## 9. Milestones

- **M0 — Spike (done):** Exact evaluated and replaced (see §8).
- **MVP (in progress):** engine, hybrid/test modes, real System, TUI and GUI for all screens — done.
  Remaining: verify the packaged VM run and both phones, record guide GIFs.
- **M1 — Agent account (in progress):** wizard step that creates the standard `agent`
  user; flow split admin / agent; runner per user (`~/Applications`); Unlock
  for admin actions (§11.1). Engine, GUI, TUI and tests done; VM e2e for the
  agent's part and real-Mac verification of sysadminctl + AppleScript
  credentials remain.
- **M2 — Dashboard (in progress):** Doctor, Updates, menu bar icon, GUI + TUI
  (§11.2) — engine, both UIs and tests done. Remaining: verify packaged login after restart, real-Mac check of the update rows, Xcode (M3).
- **M3 — Packages (done, one real check left):** built-in groups Mobile / Web /
  Backend / AI, Xcode via xcodes, iOS Simulator, Android SDK (§11.2), shared by
  every account (third part). VM e2e installs Redis, uv, Java and the Android SDK
  for real as the admin; the agent account uses them with nothing of its own. Remaining: one real
  Xcode install with an Apple ID (can't run in the VM).
- **M4 — Settings per account.**

## 10. Open questions

1. Does Orca reuse CLI logins or need its own account add?
2. Can Orca's "auto-install updates" setting be set without its UI?
3. Exact deep link for the FileVault pane on current macOS (falls back to
   Privacy & Security if the anchor is ignored).

## 11. After setup: agent account and daily use

maclab keeps running after the first setup. Decided 2026-12-07.

### 11.1 Accounts model

- **admin** manages the Mac; **agent** (standard user, no sudo) runs the
  runner and the AI CLIs. Created by a wizard step on the admin side
  (recommended, skippable: "use this account instead").
- **Machine-wide (admin):** system settings, Homebrew + its packages and casks,
  apps in `/Applications`, Xcode + simulators, Tailscale, macOS updates, the
  Packages screen's mise runtimes (system installs) and the Android SDK.
- **Per user:** runner in `~/Applications` + its LaunchAgent, Claude/Codex
  logins, git/SSH keys, Rust, the Android virtual device, and any mise tools an
  account adds for itself (`mise use -g`, no admin needed).
- Agents don't `brew install`; Homebrew stays single-owner (admin). Anything
  only Homebrew has goes through admin (or **Unlock**, below).
- **Each user runs their own maclab** (starts at login). A standard user sees
  admin-level items greyed out ("Managed by admin") with an **Unlock** button
  that asks for an admin's name + password (like System Settings' lock); admin
  work then runs as admin (Homebrew via `sudo -u <owner of /opt/homebrew>`,
  never as root). Unlock lasts until maclab quits.
- The TUI does the same (`u` unlocks; name + password fields).
- Implemented (M1): role detection (§3), the agent screen (§3.4a), per-user
  runner (§3.5), Unlock and the credentials admin mode (§4.2). Covered by
  Unlock: the preset admin batch, Command Line Tools / Homebrew installs, and
  Homebrew packages. Guided items (FileVault, automatic login, Sharing) are not
  greyed: System Settings asks for an admin itself.

### 11.2 Dashboard (after setup)

Opening maclab after setup shows a dashboard instead of the wizard (wizard
still reachable). Sections: **Doctor**, **Updates**, **Packages**, **Settings**,
**Accounts**. GUI and TUI.

- **Doctor** (for the current user): Tailscale connected, SSH, Screen Sharing,
  runner running, essentials installed, Claude/Codex logged in, power settings
  still as the preset set them (updates can reset them), free disk space,
  **who is logged in right now** (console user, other GUI sessions, SSH).
  Each problem has a **Fix** where maclab can fix it.
- **Updates**: outdated Homebrew packages, Xcode, mise runtimes (shared and the
  account's own). Nothing is
  updated automatically; each on a button press. macOS updates are not in
  maclab: you install them in System Settings → Software Update (its restart
  keeps FileVault unlocked). maclab turns off automatic macOS update installs
  (so an unexpected restart can't lock a FileVault Mac).
- **Packages**: built-in groups — **Mobile** (Xcode via xcodes, simulators,
  CocoaPods, watchman, fastlane, Java + Android SDK), **Web** (Node/pnpm/Bun
  via mise, colima), **Backend** (databases, colima…), **AI** (CLIs and local
  model tools). Each item shows installed + version, or **Install**. maclab
  never uninstalls; removing something by hand just updates its status.
  Machine-wide items show "installed by admin" on agent's view. Groups
  approved 2026-12-07; **every item starts checked**.
- **Xcode** (M3, decided 2026-12-07): installed with `xcodes`. Downloading needs
  an Apple ID, so maclab asks in its own dialog, like Unlock: "Sign in to Apple
  Developer" (Apple ID + password), then a two-factor code prompt when xcodes
  asks. Same prompts in the TUI (works over SSH). Credentials go to xcodes on
  stdin / its pty, never on a command line; xcodes keeps the session in the
  Keychain, maclab stores nothing. The step can be **skipped** (install Xcode
  however you like); its check then just looks for any installed Xcode
  (`/Applications/Xcode*.app`) and passes once one is there. maclab does not
  watch Downloads for `.xip` files. **Not** from the Mac App Store (`mas`): no
  version choice, needs a manual App Store sign-in. Simulators:
  `xcodebuild -downloadPlatform iOS` (no Apple ID), once Xcode is installed.
- **Android** (M3, decided 2026-12-07): command-line tools only, no Android
  Studio. `android-commandlinetools` cask, then `sdkmanager` (licenses
  accepted) installs platform-tools (adb), the latest platform, build-tools,
  the emulator and the newest stable Google APIs arm64 image. Parse both legacy
  semicolon IDs and slash paths from Android CLI 24, including minor API levels.
  Select the image independently when it trails the platform. Shared (2026-12-07, "admin only"): one SDK
  in `/opt/android-sdk`, root-owned and readable by everyone, installed by an
  admin; each account creates its own AVD from it. NDK and CMake: Gradle fetches
  the exact versions a React Native project pins, but can't write the shared SDK
  as a standard user, so an admin adds them (`sudo sdkmanager
  --sdk_root=/opt/android-sdk "ndk;<version>"`). (A group-writable SDK with an
  inherited ACL also worked in the VM; not chosen: agents could change what
  other accounts use.) Enough to
  build React Native apps, run them on a USB or Wi-Fi (`adb pair`) device, and on
  the emulator (in the desktop session; `-no-window` over SSH). adb, emulator and
  avdmanager go on everyone's PATH (`/etc/paths.d/android-sdk`); `ANDROID_HOME`
  in each account's `~/.zprofile` (the AVD step).

Implemented (M3, first part):
- Dashboard screen `packages` (`DASHBOARD = ['doctor', 'packages', 'updates']`),
  steps `pkg.<id>` from `PACKAGES` in `steps/packages.ts`, each with `group`
  (Mobile, Web, Backend, AI) and `poll: false`. Items:
  - Mobile: CocoaPods, Watchman, fastlane (brew); Java (mise `java@zulu-17`; any
    mise JDK counts).
  - Web: Node LTS, pnpm, Bun (mise); Docker = colima + docker + docker-compose (brew).
  - Backend: Python, uv, Rust (`rust@stable`, mise); PostgreSQL 17, Redis (brew,
    installed but not started).
  - AI: Gemini CLI (brew), Ollama (cask `ollama-app`).
- Ticks: every item starts ticked; unticked ids are kept per user in
  `choices.packagesOff` (intent `togglePackage`). **Install selected** = Apply
  all over the ticked, missing, not-managed rows; each row also has **Install**.
- Checks: Homebrew items read `/opt/homebrew/opt/<formula>/INSTALL_RECEIPT.json`
  (no brew call; every formula of the item must be there); casks look for the
  app and read its `CFBundleShortVersionString`; mise items run `mise ls
  --installed --json <tool>` (active version, else newest).
- Installs: Homebrew as on Essentials (admin directly, a standard user after
  Unlock as Homebrew's owner). mise items: see the third part (originally `mise
  use -g` per user).
- TUI: `k` Packages, space ticks / unticks.

Implemented (M3, second part):
- `pkg.xcode` (Mobile, admin): check = the Xcode `xcode-select -p` points into
  (version from its Info.plist), else any Xcode Spotlight finds (`mdfind` by bundle
  id; "not selected"). Apply: `brew install xcodes aria2` if needed; maclab's
  **Sign in to Apple Developer** dialog (prompt `apple-id`); one root script:
  Apple ID + password from secret files into `XCODES_USERNAME`/`XCODES_PASSWORD`,
  `script` gives xcodes a terminal with echo disabled for the install, followed by
  `xcodebuild -license accept` and `-runFirstLaunch` on success.
  For interactive admin commands NodeSystem tails a private 0600 output file.
  This lets the GUI and unlocked accounts respond while AppleScript is still
  running. A partial line can trigger the **Two-factor code** prompt once.
  Its answer goes to `$MACLAB_SECRETS/code` by atomic rename. Cancellation
  or a 15-minute timeout from prompt detection stops xcodes. No timeout starts
  for a cached login. The temporary directory is removed after the command.
  Questions maclab can't answer (a refused password, a federated Apple ID, a choice
  of phone number) stop xcodes at once with the reason (`SIGN_IN_DEAD_ENDS`).
  `bun run e2e -- --xcode-auth` uses real sudo, AppleScript and PTYs with
  fake xcodes and xcodebuild in Tart. It supplies the VM admin credentials
  instead of clicking the native authorization dialog. Live Apple login
  and the Xcode download still need a real Apple ID.
- `pkg.ios-simulator` (admin, after Xcode): check `xcrun simctl list runtimes
  --json` (newest available iOS runtime); apply `xcodebuild -downloadPlatform iOS`.
- `pkg.android-tools` (cask `android-commandlinetools`; check its
  `source.properties`) and `pkg.android-sdk` (see the third part).

Implemented (M3, third part: shared packages, decided 2026-12-07 "Admin only"):
- **mise items** (Java, Node, pnpm, Bun, Python, uv) need an admin (`password`,
  so Unlock for a standard user). One root script: mise's own state in
  `/var/root/.maclab-mise` (`HOME`, `MISE_SYSTEM_PACKAGES_SUDO=false`),
  `mise install --system <tool>@<version>` (→ `/usr/local/share/mise/installs`,
  root-owned, readable by all), `<tool> = "<version>"` added under `[tools]` in
  `/etc/mise/config.toml` (every account's default, lowest precedence: an account
  can still `mise use -g` its own version; written by the script, since `mise
  config set --system` refuses the untrusted system config even with
  `MISE_TRUSTED_CONFIG_PATHS`, seen in the VM; readers need no trust), `mise reshim --system`, and
  `/usr/local/share/mise/shims` as the first line of `/etc/paths`. First, not
  `/etc/paths.d`: path_helper appends those after `/usr/bin`, whose `python3` and
  `java` are macOS stubs (seen in the VM). Check: an installed version whose
  `install_path` is under the system dir, and the shims line in `/etc/paths`; an
  install of the account's own only reads "<v> for your account only".
- **Rust** stays per account (`mise use -g rust@stable`, no admin): rustup has no
  system install (`mise install --system rust` installs nothing, seen in the VM).
- **Android**: `pkg.android-sdk` (admin, after the tools and Java): one root script
  (shared Java via mise) into `/opt/android-sdk`, then `chmod -R a+rX` and
  `/etc/paths.d/android-sdk`; check = platform-tools + emulator `source.properties`.
  `pkg.android-emulator` (per account, after the SDK): the newest arm64 image in
  the SDK → `avdmanager create avd -n maclab`, `ANDROID_HOME` in `~/.zprofile`;
  check = `~/.android/avd/maclab.ini`.
- **Updates**: `update.mise-shared` (admin): `mise outdated --json` entries whose
  `source.path` is `/etc/mise/config.toml`; **Upgrade all** = root `mise upgrade`
  (root's mise has no global config: only the shared tools), then `reshim
  --system`. `update.mise` (per account): the other entries; upgrades them by name,
  so mise doesn't try the shared ones (a non-root `mise upgrade` fails on them:
  "automatic system installation currently supports binary-download backends only").
- VM e2e (`bun run e2e -- --android`): the admin installs Redis, uv (shared), and
  with `--android` the tools, Java, the SDK and its AVD, then runs the shared upgrade;
  the agent account finds uv, Java and the SDK installed with no
  `~/.local/share/mise/installs`, runs `uv` from the shims in a login shell, and
  creates its own AVD.
- **Settings**: per user, with admin-level ones greyed out for standard users.
- **Menu bar**: an app icon for both users that opens maclab (a minimal Open / Quit menu).

Implemented (M2):
- Screens `doctor` and `updates` (`DASHBOARD`), not part of `flowFor`. Finishing
  the wizard sets `setupDone` (state v3); maclab then opens on the Doctor.
- **Doctor** re-lists setup steps via `alsoOn: ['doctor']`: preset settings,
  essentials, Tailscale connected, SSH, Screen Sharing, runner + open at login,
  Claude/Codex logins (roles and Unlock as everywhere). Its own steps:
  `doctor.sessions` (info: `stat -f %Su /dev/console` + `who`; SSH = a host in
  parentheses), `doctor.disk` (info: `df -k /`, ≥ 20 GB), `doctor.runner-running`
  (`pgrep -x` the bundle's `CFBundleExecutable`; Fix: `open -a <app>`), and
  `doctor.autoupdate` (admin batch: `defaults write /Library/Preferences/com.apple.SoftwareUpdate
  AutomaticallyInstallMacOSUpdates -bool false`; a missing key counts as on, the
  macOS default; the key is absent on a fresh macOS 26.6.2 VM). Each row's **Fix** is the step's
  own apply / Open / action; **Fix all** = Apply all (auto steps only).
- **Updates**, all on a button press: `update.brew` (`brew outdated --json=v2` with
  `HOMEBREW_NO_AUTO_UPDATE=1`; **Upgrade all** = `brew upgrade`, as Homebrew's
  owner after Unlock); `update.mise` (`mise outdated --json` / `mise upgrade`, per
  user; split into shared and own in M3, see §11.2 Packages). **No macOS row** (decided 2026-12-07): you install macOS updates yourself in
  System Settings → Software Update, which restarts with FileVault unlocked;
  maclab only makes sure macOS doesn't install them by itself (Doctor).
- **Menu bar** (GUI): a template `Tray` icon (`apps/desktop/assets/trayTemplate*.png`,
  drawn by `scripts/tray-icon.ts`); click opens the window, right-click: Open /
  Quit; closing the window hides it. Start at login (`setLoginItemSettings`,
  window hidden when opened at login) only for the packaged app in real mode — in
  dev it is inert.
- TUI: `d` Doctor, `p` Updates, `w` wizard; `a` is Fix all on the Doctor.

Deferred:
- Not planned: installing or listing macOS updates in maclab (on Apple silicon
  `softwareupdate --install` needs the volume owner's password on stdin, and a
  wrong move restarts the Mac). Software Update does it with an authenticated restart.
- Xcode updates: M3 (via xcodes). `brew outdated` may refresh Homebrew's package
  index cache (and `mise outdated` its version cache) — nothing installed changes.
- Packages, Settings and Accounts sections.

### 11.3 After a restart

- **GUI host** (FileVault off): one account logs in automatically. With an agent
  account the admin picks which, in the Automatic login row (agent screen and
  Doctor): **agent** (default — the runner and AI tools are there) or **you**.
  `choices.loginAs`; the check wants that account. Setting it stays guided
  (Users & Groups needs that account's password).
- **Secure** (FileVault on): no automatic login is possible, so nothing to
  choose; you log in over Screen Sharing after unlocking (Tailscale before
  login — to verify).
