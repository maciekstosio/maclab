# maclab

Turn a fresh Mac into an always-on machine for AI coding agents that you control
from your phone. maclab walks you through the setup, does what macOS allows it to
do, and shows you exactly where to click for the rest.

![The Packages screen in test mode](docs/packages.png)

## What it does

- **Keeps the Mac running:** no sleep, restart after a power cut, firewall on.
  Choose automatic login so it recovers by itself, or FileVault for an encrypted disk.
- **Installs the essentials:** Xcode Command Line Tools, Homebrew, GitHub CLI, mise,
  Tailscale, Claude Code and Codex.
- **Sets up remote access:** Tailscale, SSH and Screen Sharing.
- **Separates the agents:** AI tools can run in their own standard account, away from
  your admin account.
- **Connects your phone:** installs [Orca](https://github.com/stablyai/orca) or
  [T3 Code](https://github.com/pingdotgg/t3code) and helps you pair it.
- **Adds developer tools:** pick what you need for mobile (Xcode, iOS Simulator,
  Android SDK), web, backend and AI.
- **Looks after it later:** Doctor finds and fixes settings that changed, and Updates
  upgrades the tools from Homebrew and mise.

Use it as a menu bar app or in the terminal. Every step checks the Mac first, so you
can stop and run it again at any time. **Show commands** lists what a step will run.

## Install

You need an Apple Silicon Mac with macOS 26 or newer, and an administrator account.

There is no ready-made download yet. To build it, install [Bun](https://bun.sh), then:

```sh
git clone https://github.com/maciekstosio/maclab.git && cd maclab
bun install --frozen-lockfile
bun run package
MACLAB_RELEASE_DIR="$PWD/apps/desktop/release" sh install.sh
```

Open **maclab** from Applications, or run `~/.local/bin/maclab` for the terminal version.
Keep a screen and keyboard connected until the Mac has restarted once and you can reach
it remotely.

To look around first, start it in test mode, which reads and changes nothing:

```sh
~/.local/bin/maclab gui --test
```

## Develop

```sh
bun run gui:test       # the app in test mode
bun run tui:test       # the terminal version in test mode
bun test packages
bun run typecheck
```

[SPEC.md](SPEC.md) explains how maclab works, and [CLAUDE.md](CLAUDE.md) has the
project layout, more commands and the rules for changes.
