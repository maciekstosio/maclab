# maclab

maclab sets up a fresh Mac as a homelab / AI runner (GUI session kept, for
macOS and mobile development). **Read [SPEC.md](SPEC.md) first** — it is the
source of truth for flow, step model, mock mode and milestones. Update it when
a decision changes.

## Layout

- `SPEC.md` — product + architecture spec.
- `app/` — the Exact app (GUI on macOS, web build is mock-only). The TUI will be a separate Bun binary (SPEC §9 M0). Its own
  `app/AGENTS.md` covers Exact's workflow; run Exact commands from `app/`.
- Planned (SPEC §4): `packages/core` (pure TS engine), `packages/mock`.

Exact checkout: `/Users/agent/projects/exact` (linked as `app/.exact/checkout`).
Exact is pre-1.0 and changes daily. Built and tested against commit
`7f9ba110b518c05d51802dcb2d685cf9bc499f35`; don't `git pull` it casually.

To see real (read-only) probes on macOS through the driver:
`bun exact.mjs agent macos --process all=real "clock data" "screenshot .exact/mac.png window"`
(without `--process`, the driver runs no child processes).

## Mock mode — use it while developing

Never run real setup steps (sudo, installs, System Settings changes) on the
development Mac to test the UI. Use mock mode:

```sh
cd app
bun exact.mjs test web                                   # tests, mock data
bun exact.mjs agent web "tap refresh" "screenshot .exact/web.png"   # drive + look
bun exact.mjs web                                        # live dev loop for a person
```

The web host has no child processes, so app.ts answers from mock data there.
On macOS (`bun exact.mjs mac --run`) the app is **real**: only read-only
probes (`--version`, status checks) are allowed until the engine's mock
switch (SPEC §5) exists.

## Rules

- All logic that touches the Mac goes through the `System` interface (SPEC §4.2);
  never call child-process directly from UI-facing code once `packages/core` exists.
- Every program the app starts needs a literal grant line in `app/app.ts`'s
  `grants` (a literal array `.join('\n')`; computed grants are refused).
- Exact feedback notes (`bun exact.mjs feedback note`) may be sent to Expo;
  don't enable sending without the user's OK.
