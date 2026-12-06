# maclab

maclab sets up a fresh Mac as a homelab / AI runner (GUI session kept, for
macOS and mobile development). **Read [SPEC.md](SPEC.md) first** — it is the
source of truth for flow, step model, mock mode and milestones. Update it when
a decision changes.

## Layout

- `packages/core` — pure TS engine + step catalog (no Node/browser imports).
- `packages/mock` — fake Mac (`MockSystem`), scenarios, and the flow tests.
- `packages/system-node` — the real `System` (child_process, fetch, fs).
- `apps/tui` — Ink TUI. `apps/desktop` — Electron main/preload/renderer.

Stack: TypeScript, Electron + React + Ink. Bun is the dev toolchain (`bun install`).

## Mock mode — use it while developing

Never run real setup steps (sudo, installs, System Settings changes) on the
development Mac. Use mock mode:

```sh
bun test packages                                        # engine flow tests
bun run tui:mock                                         # TUI, scenario fresh
bun apps/tui/src/main.tsx --mock=flaky --screen essentials --print   # one frame, for agents
bun run gui:mock                                         # Electron GUI, mock
bun run gui:web                                          # GUI in a browser, ?mock=<scenario>&screen=<id>
bun --cwd apps/desktop scripts/drive.ts                  # click through the GUI, screenshots in apps/desktop/.shots
MACLAB_SCREENSHOT=/tmp/x.png apps/desktop/node_modules/.bin/electron apps/desktop --mock=done --screen connect
```

Scenarios: fresh, partial, done, flaky, secure, offline. Real mode (`bun run tui`,
`bun run gui`) only *checks* until you press Apply / Set up / a step button —
don't press them on the dev Mac.

## Rules

- All logic that touches the Mac goes through the `System` interface; steps use
  absolute command paths (`PATHS` in `packages/core/src/util.ts`).
- When a step runs a new command, teach `MockSystem.run` that command too, and
  cover it in `packages/mock/src/flow.test.ts`.
- `packages/core` must stay free of Node and DOM imports.
- Run `bun test packages` and `bun run typecheck` before committing.
