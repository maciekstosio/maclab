#!/bin/bash
# Builds release/maclab-<version>-arm64.tar.xz.
#   package.sh [version]                                      ad hoc signed (tests, CI)
#   MACLAB_NOTARY_PROFILE=<profile> package.sh [version]      Developer ID signed, notarized and stapled
# The profile holds the Apple login, in the Keychain: xcrun notarytool store-credentials <profile>
# CI has no profile: MACLAB_NOTARY_KEY=<AuthKey.p8> APPLE_API_KEY_ID=… APPLE_API_ISSUER=… (scripts/ci-signing.sh)
# MACLAB_SIGN=1 signs with Developer ID without notarizing.
set -euo pipefail
version=${1:-0.1.0}
notary=
if [ -n "${MACLAB_NOTARY_KEY:-}" ]; then
  notary=(--key "$MACLAB_NOTARY_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
elif [ -n "${MACLAB_NOTARY_PROFILE:-}" ]; then
  notary=(--keychain-profile "$MACLAB_NOTARY_PROFILE")
fi
sign=${MACLAB_SIGN:-${notary:+1}}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
bun run build
node node_modules/electron/install.js
mkdir -p dist/bundle/dist
cp -R assets dist/bundle/
cp -R dist/*.cjs dist/*.mjs dist/renderer dist/bundle/dist/
printf '{"name":"maclab","version":"%s","main":"dist/main.cjs","description":"Mac setup and maintenance","author":"maclab"}\n' "$version" > dist/bundle/package.json
build=(electron-builder --mac dir --arm64 --config electron-builder.yml -c.electronDist="$PWD/node_modules/electron/dist")
app=release/mac-arm64/maclab.app
archive=maclab-$version-arm64.tar.xz
zip=notary.zip # what Apple's service takes; removed afterwards
rm -rf release
if [ -n "$sign" ]; then
  identity=$(security find-identity -v -p codesigning | sed -n 's/.*"Developer ID Application: \(.*\)"$/\1/p' | head -1)
  [ -n "$identity" ] || { echo 'No Developer ID Application certificate in the Keychain' >&2; exit 1; }
  "${build[@]}" -c.mac.identity="$identity" -c.mac.hardenedRuntime=true -c.mac.notarize=false \
    -c.mac.entitlements=entitlements.mac.plist -c.mac.entitlementsInherit=entitlements.mac.plist
else
  "${build[@]}"
  codesign --force --deep --sign - "$app"
fi
codesign --verify --deep --strict "$app"
if [ -n "$notary" ]; then
  ditto -c -k --keepParent "$app" "release/$zip"
  xcrun notarytool submit "release/$zip" "${notary[@]}" --wait --timeout 60m | tee release/notary.log || true
  if ! grep -q 'status: Accepted' release/notary.log; then
    # Apple's log names each file it refused and why.
    xcrun notarytool log "$(awk '$1 == "id:" {print $2; exit}' release/notary.log)" "${notary[@]}" >&2 || true
    exit 1
  fi
  # The ticket goes inside the app, so it opens offline too.
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose "$app"
  rm "release/$zip" release/notary.log
fi
cd release
# xz makes the download about 30% smaller than a zip, and macOS opens it the same way.
COPYFILE_DISABLE=1 tar --no-xattrs --options xz:compression-level=9 -cJf "$archive" -C mac-arm64 maclab.app
shasum -a 256 "$archive" > SHA256SUMS
cp ../../../install.sh .
