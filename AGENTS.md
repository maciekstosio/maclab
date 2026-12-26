# maclab

maclab sets up a fresh Mac as a homelab / AI runner (GUI session kept, for
macOS and mobile development). **Read [SPEC.md](SPEC.md) first** — it is the
source of truth for flow, step model, modes and milestones. Update it when
a decision changes.

## Layout

- `packages/core` — pure TS engine, step catalog, CLI parser (no Node/browser imports).
- `packages/system-node` — `NodeSystem` (real) and `ReadOnlySystem` (hybrid).
- `packages/testing` — `NullSystem`, `RecordingSystem`, fixtures, capture script, all tests.
- `apps/tui` — Ink TUI. `apps/desktop` — Electron main/preload/renderer.

Stack: TypeScript, Electron + React + Ink. Bun is the dev toolchain (`bun install`).

## Develop in hybrid or test mode

Never run real setup steps (sudo, installs, System Settings changes) on the
development Mac.

- `--hybrid`: real read-only checks of this Mac, simulated applies.
- `--test`: nothing on the Mac is read or changed; every step reads its override.
- Overrides: `--as fresh|partial|done|flaky`, `--override tool.gh=fail-once`
  (`done|missing|fail|fail-once`), or the Overrides panel (`--panel`, GUI
  "Show overrides", TUI `o`).
- Roles: `--role admin|standard` (test mode defaults to admin; hybrid/real read
  `id -Gn`). Simulated Unlock and passwords: anything works, `wrong` fails.

```sh
bun test packages                                         # all tests
bun run tui:hybrid                                        # TUI, real checks
bun apps/tui/src/main.tsx --test --as flaky --screen essentials --print   # one frame, for agents
bun apps/tui/src/main.tsx --test --role standard --screen essentials --print   # a standard user's view
bun apps/tui/src/main.tsx --test --as partial --screen doctor --print   # the dashboard (doctor, packages, updates)
bun run gui:hybrid -- --panel                             # Electron GUI with overrides panel
bun --cwd apps/desktop scripts/drive.ts                   # click through the GUI (wizard, Doctor, Updates), screenshots in apps/desktop/.shots
bun --cwd apps/desktop scripts/tray-icon.ts               # redraw the menu bar icon (assets/trayTemplate*.png)
bun --cwd apps/desktop scripts/app-icon.ts                # redraw the app icon (icon.icns, docs/icon.png)
MACLAB_SCREENSHOT=/tmp/x.png apps/desktop/node_modules/.bin/electron apps/desktop --test --as done --screen connect
MACLAB_SCREENSHOT=/tmp/d.png MACLAB_SCREENSHOT_HEIGHT=1500 …electron apps/desktop --test --as done --choose preset=gui-host,agent=create --screen doctor   # choices + a tall window
bun run capture --label <name>                            # record read-only command output as fixtures
bun run e2e                                               # real run in a throwaway Tart VM (needs tart + Local Network access)
bun run e2e -- --record                                   # same, plus a video of the VM window in e2e/results/<run>/
bun run e2e -- --android                                  # also install Java + the shared Android SDK for real (a few GB)
bun run pr-shots <pr> <files…>                            # publish screenshots for a PR, prints Markdown to paste
```

Real mode (`bun run tui`, `bun run gui`) only *checks* until you press Apply /
Set up / Fix / Upgrade all / a step button — don't press them on the dev Mac.
After the wizard's Finish, maclab opens on the Doctor (`setupDone` in state.json).
TUI keys: `d` Doctor, `k` Packages, `p` Updates, `w` back to the wizard, `a` apply / fix all /
install selected, space ticks a package. `--override` takes one `id=value` per flag.
The GUI lives in the menu bar: closing the window hides it; quit from the icon's menu.

## Rules

- All logic that touches the Mac goes through the `System` interface; steps use
  absolute command paths (`PATHS` in `packages/core/src/util.ts`).
- When a step's check runs a new command, add it to `isReadOnlyCommand` (only if
  it truly changes nothing), capture a fixture for it, and cover it in
  `checks.test.ts`. When a step's apply changes, update `apply.test.ts`.
- A setup step that should keep holding goes on the Doctor with `alsoOn: ['doctor']`;
  don't copy it. New step ids need a sensible value in every `OVERRIDE_SETS` entry.
- Fixtures come from real Macs and must be redacted: review every captured file
  for names, emails, hostnames, IPs, tokens before committing.
- `packages/core` must stay free of Node and DOM imports.
- Packages are shared: an admin installs them once for every account (root
  script, e.g. `mise install --system`, `/opt/android-sdk`), never into one
  account's home, unless the tool can't be shared (Rust, the Android virtual device).
- Never put a password on a command line (it shows in `ps`): pass it on stdin
  or as `execAsAdmin(…, { secrets })`, and show `<password>` in `commands()`.
  Homebrew never runs as root (`sudo -u <owner of /opt/homebrew>`).
- Run `bun test packages` and `bun run typecheck` before committing.

## Show the change (PRs and the reply after a task)

The person reviewing must be able to *see* what changed without running
anything. So every PR description **and** your final reply when a task is done
carry visual evidence of the change:

- **UI changes (GUI):** screenshots of every screen the change touches, in test
  mode (`bun --cwd apps/desktop scripts/drive.ts`, or
  `MACLAB_SCREENSHOT=<file>.png … electron apps/desktop --test --as <set> --screen <id>`).
  Show the states that matter (e.g. admin and standard, done and needs-attention).
- **TUI changes:** a `--print` frame in a code block.
- **Behaviour without UI (engine, steps, e2e):** the evidence it works: the
  relevant e2e lines (`ok …` / `PASS`), a TUI frame showing the new status,
  or a before/after of command output. Not just "tests pass".
- **PR:** publish screenshots with `bun run pr-shots <pr> <files…>` (pushes them
  to the `pr-assets` branch, never the code branches) and paste the Markdown it
  prints into the description under a **Screenshots** heading.
- **Reply:** embed the same images with Markdown image syntax and absolute
  local paths (`![Doctor](/abs/path/doctor.png)`), so they show inline.
- Only test-mode screenshots go into PRs: hybrid ones show this Mac's real
  state (user names, disk, tools). Look at every image before publishing it.
