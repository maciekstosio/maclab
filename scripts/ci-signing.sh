#!/bin/bash
# CI only: puts the Developer ID certificate in a temporary keychain and the
# notary API key in a file, both under $RUNNER_TEMP, for package.sh.
# Changes the keychain search list, so it refuses to run on a personal Mac.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'Runs on GitHub Actions only' >&2; exit 1; }
for name in MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD NOTARY_KEY_P8 NOTARY_KEY_ID NOTARY_ISSUER_ID; do
  [ -n "${!name:-}" ] || { echo "Missing the repository secret $name" >&2; exit 1; }
done
umask 077
keychain=$RUNNER_TEMP/maclab-signing.keychain-db
p12=$RUNNER_TEMP/maclab-signing.p12
key=$RUNNER_TEMP/maclab-notary.p8
trap 'rm -f "$p12"' EXIT
printf %s "$MACOS_CERTIFICATE_P12" | base64 -D > "$p12"
printf '%s\n' "$NOTARY_KEY_P8" > "$key"
password=$(openssl rand -hex 24)
# `security -i` reads commands from stdin, so no password shows up in `ps`.
quote() { local s=${1//\\/\\\\}; printf '"%s"' "${s//\"/\\\"}"; }
security -i > /dev/null <<COMMANDS
create-keychain -p $password "$keychain"
set-keychain-settings -lut 7200 "$keychain"
unlock-keychain -p $password "$keychain"
import "$p12" -k "$keychain" -f pkcs12 -P $(quote "$MACOS_CERTIFICATE_PASSWORD") -T /usr/bin/codesign
set-key-partition-list -S apple-tool:,apple:,codesign: -s -k $password "$keychain"
COMMANDS
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
security find-identity -v -p codesigning "$keychain" | grep 'Developer ID Application' || {
  echo 'MACOS_CERTIFICATE_P12 has no valid Developer ID Application certificate with its private key, or MACOS_CERTIFICATE_PASSWORD is wrong' >&2
  exit 1
}
echo "MACLAB_NOTARY_KEY=$key" >> "$GITHUB_ENV"
