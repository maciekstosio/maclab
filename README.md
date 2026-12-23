# maclab

Set up an Apple Silicon Mac running macOS 26 or newer as a GUI development host.
Start in the administrator account. Keep local access through the first restart.

## Try the private build

On the build Mac, run `bun install --frozen-lockfile` and `bun run package`.
Copy **install.sh**, **SHA256SUMS** and **maclab-0.1.0-arm64.zip** from
`apps/desktop/release` together to a trusted folder on the test Mac.
From that folder run

```sh
MACLAB_RELEASE_DIR="$PWD" sh install.sh
export PATH="$HOME/.local/bin:$PATH"
maclab --test --screen essentials --print
maclab gui --test
```

Quit the test instance from the menu bar. Run `maclab gui` for real setup
or `maclab` for the terminal wizard. The GUI registers itself at login in real mode.
The installer uses /Applications when writable, otherwise ~/Applications.
The terminal command is per user. Open the shared app from Finder as the agent.

Only use trusted builds. SHA-256 checks transfer integrity. The app is ad hoc
signed and has not been notarized. Gatekeeper may block browser downloads.
A private GitHub release needs authenticated download before offline installation.

## Verification and releases

- `bun test packages`, `bun run typecheck`, then `bun run package` and
  `bash scripts/test-release.sh` for an isolated install and checksum failure test.
- `bun run e2e -- --xcode-auth` tests interactive Xcode authentication in Tart
  for an admin and an unlocked standard account. It uses a fake xcodes and
  requires no Apple credentials.
- With Tart and Local Network access, `bun run e2e -- --release` tests the installer
  and packaged test-mode TUI in a fresh VM. Separately, `bun run e2e -- --android`
  exercises real setup in a disposable VM, including the agent account.
  Allow an extra 24 GiB for its temporary Android SDK disk.
- Run the Package maclab workflow manually for a private artifact. A tag such
  as `v0.1.0` publishes the tested files to GitHub Releases. The installer's
  default download URL requires public release assets.
