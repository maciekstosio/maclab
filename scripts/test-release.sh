#!/bin/bash
set -euo pipefail
export MACLAB_RELEASE_DIR="$PWD/apps/desktop/release"
export MACLAB_USER_INSTALL=1
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
export HOME="$home"
sh "$MACLAB_RELEASE_DIR/install.sh"
"$HOME/.local/bin/maclab" --test --as done --screen connect --choose runner=t3code --print | grep -F 'T3 Connect'
mkdir "$home/corrupt"
cp "$MACLAB_RELEASE_DIR/SHA256SUMS" "$home/corrupt/"
archive=$(awk 'NR==1 {print $2}' "$MACLAB_RELEASE_DIR/SHA256SUMS")
echo invalid > "$home/corrupt/$archive"
if MACLAB_RELEASE_DIR="$home/corrupt" sh "$MACLAB_RELEASE_DIR/install.sh"; then exit 1; fi
"$HOME/.local/bin/maclab" --test --screen essentials --print | grep -F 'Xcode Command Line Tools'
echo 'PASS packaged TUI and corrupt archive rejection'
