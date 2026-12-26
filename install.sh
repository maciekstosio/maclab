#!/bin/sh
set -eu
install_maclab() {
  [ "$(uname -m)" = arm64 ] && [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 26 ] || {
    echo 'maclab requires Apple Silicon and macOS 26 or newer.' >&2
    exit 1
  }
  apps=/Applications
  if [ ! -w "$apps" ] || [ "${MACLAB_USER_INSTALL:-0}" = 1 ]; then apps="$HOME/Applications"; fi
  bin="$HOME/.local/bin"
  mkdir -p "$apps" "$bin"
  work=$(mktemp -d "$apps/.maclab.XXXXXXXX")
  cleanup() {
    if [ -d "$work/previous.app" ] && [ ! -e "$target" ]; then
      mv "$work/previous.app" "$target" || return 1
    fi
    rm -rf "$work"
  }
  trap cleanup EXIT
  base=https://github.com/maciekstosio/maclab/releases/latest/download
  fetch_asset() {
    if [ -n "${MACLAB_RELEASE_DIR:-}" ]; then
      cp "$MACLAB_RELEASE_DIR/$1" "$work/$1"
    else
      curl --proto '=https' -fsSL "$base/$1" -o "$work/$1"
    fi
  }
  fetch_asset SHA256SUMS
  archive=$(awk 'NR==1 {print $2}' "$work/SHA256SUMS")
  printf '%s\n' "$archive" | grep -Eq '^maclab-[0-9]+\.[0-9]+\.[0-9]+-arm64\.tar\.xz$' || exit 1
  fetch_asset "$archive"
  expected=$(awk 'NR==1 {print $1}' "$work/SHA256SUMS")
  (cd "$work" && printf '%s  %s\n' "$expected" "$archive" | shasum -a 256 -c -)
  tar -xJf "$work/$archive" -C "$work"
  codesign --verify --deep --strict "$work/maclab.app"
  target="$apps/maclab.app"
  if [ -e "$target" ]; then
    [ "$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist")" = com.maciekstosio.maclab ] || exit 1
    mv "$target" "$work/previous.app"
  fi
  mv "$work/maclab.app" "$target"
  shim=$(mktemp "$bin/.maclab.XXXXXXXX")
  {
    echo '#!/bin/sh'
    if [ "$apps" = /Applications ]; then echo 'app=/Applications/maclab.app'; else echo 'app="$HOME/Applications/maclab.app"'; fi
    cat <<'SHIM'
if [ "${1:-}" = gui ]; then
  shift
  unset ELECTRON_RUN_AS_NODE
  exec /usr/bin/open -n "$app" --args "$@"
fi
export ELECTRON_RUN_AS_NODE=1
exec "$app/Contents/MacOS/maclab" "$app/Contents/Resources/app/dist/tui.mjs" "$@"
SHIM
  } > "$shim"
  chmod 755 "$shim"
  mv -f "$shim" "$bin/maclab"
  echo "Installed $target and $bin/maclab"
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) echo 'Add this to your shell profile: export PATH="$HOME/.local/bin:$PATH"' ;;
  esac
}
install_maclab
