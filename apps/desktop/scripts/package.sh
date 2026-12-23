#!/bin/bash
set -euo pipefail
version=${1:-0.1.0}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
bun run build
node node_modules/electron/install.js
mkdir -p dist/bundle/dist
cp -R assets dist/bundle/
cp -R dist/*.cjs dist/*.mjs dist/renderer dist/bundle/dist/
printf '{"name":"maclab","version":"%s","main":"dist/main.cjs","description":"Mac setup and maintenance","author":"maclab"}\n' "$version" > dist/bundle/package.json
electron-builder --mac dir --arm64 --config electron-builder.yml -c.electronDist="$PWD/node_modules/electron/dist"
cd release
app=mac-arm64/maclab.app
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
zip=maclab-$version-arm64.zip
ditto -c -k --keepParent "$app" "$zip"
shasum -a 256 "$zip" > SHA256SUMS
cp ../../../install.sh .
