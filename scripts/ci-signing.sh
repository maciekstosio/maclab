#!/bin/bash
# CI only: puts the Developer ID certificate in a temporary keychain and the
# notary API key in a file, both under $RUNNER_TEMP, for package.sh.
# Changes the keychain search list, so it refuses to run on a personal Mac.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'Runs on GitHub Actions only' >&2; exit 1; }
# CSC_KEY_PASSWORD may be empty: a .p12 can be exported without one.
for name in CSC_LINK APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER; do
  [ -n "${!name:-}" ] || { echo "Missing the repository secret $name" >&2; exit 1; }
done
umask 077
keychain=$RUNNER_TEMP/maclab-signing.keychain-db
p12=$RUNNER_TEMP/maclab-signing.p12
key=$RUNNER_TEMP/maclab-notary.p8
trap 'rm -f "$p12"' EXIT
printf %s "$CSC_LINK" | base64 -D > "$p12" || { echo "CSC_LINK is not a base64 .p12 file" >&2; exit 1; }
# The .p8 as is, or in base64.
case $APPLE_API_KEY in
  *'BEGIN PRIVATE KEY'*) printf '%s\n' "$APPLE_API_KEY" > "$key" ;;
  *) printf %s "$APPLE_API_KEY" | base64 -D > "$key" || true ;;
esac
grep -q 'BEGIN PRIVATE KEY' "$key" || { echo 'APPLE_API_KEY is not the contents of an AuthKey .p8 file' >&2; exit 1; }
password=$(openssl rand -hex 24)
# `security -i` reads commands from stdin, so no password shows up in `ps`.
quote() { local s=${1//\\/\\\\}; printf '"%s"' "${s//\"/\\\"}"; }
security -i > /dev/null <<COMMANDS
create-keychain -p $password "$keychain"
set-keychain-settings -lut 7200 "$keychain"
unlock-keychain -p $password "$keychain"
import "$p12" -k "$keychain" -f pkcs12 -P $(quote "${CSC_KEY_PASSWORD:-}") -T /usr/bin/codesign
set-key-partition-list -S apple-tool:,apple:,codesign: -s -k $password "$keychain"
COMMANDS
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
security find-identity -v -p codesigning "$keychain" | grep 'Developer ID Application' || {
  echo 'CSC_LINK has no valid Developer ID Application certificate with its private key, or CSC_KEY_PASSWORD is wrong' >&2
  exit 1
}
echo "MACLAB_NOTARY_KEY=$key" >> "$GITHUB_ENV"
