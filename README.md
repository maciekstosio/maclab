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

A notarized build opens normally however you copied it. An ad hoc build
(plain `bun run package`) is blocked by macOS if it came through a browser or
AirDrop: copy it with `scp`. SHA-256 checks transfer integrity only.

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
- The Package maclab workflow tests, signs, notarizes and packages maclab on a
  `v*` tag, or by hand from the Actions tab. Turn "sign" off for an ad hoc build,
  which needs no secrets.

To release:

```sh
git tag v0.1.0 && git push origin v0.1.0
gh run watch                       # pick the Package maclab run
gh run download <run id> -n maclab-arm64 -D release-0.1.0
cd release-0.1.0 && gh release create v0.1.0 --generate-notes maclab-0.1.0-arm64.zip SHA256SUMS install.sh
```

The workflow needs these repository secrets:

| Secret | Value |
| --- | --- |
| `CSC_LINK` | Developer ID Application certificate with its private key, exported from Keychain Access as .p12, in base64 |
| `CSC_KEY_PASSWORD` | the password chosen for that export; leave the secret out if there is none |
| `APPLE_API_KEY` | contents of the App Store Connect team API key (`AuthKey_….p8`, Developer role) |
| `APPLE_API_KEY_ID` | its Key ID |
| `APPLE_API_ISSUER` | the Issuer ID shown above the list of team keys |

To build the same package on a Mac that has the certificate:

```sh
xcrun notarytool store-credentials maclab-notary    # once: Apple ID, team ID, app-specific password
MACLAB_NOTARY_PROFILE=maclab-notary bun run package 0.1.0
bash scripts/test-release.sh
```

`install.sh`'s default download URL works without a login only if the release is public.
