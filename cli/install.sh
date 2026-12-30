#!/usr/bin/env bash
# Installs agentdm, or updates it:
#   curl -fsSL https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/install.sh | bash -s -- https://your-server
set -euo pipefail

BUN_VERSION=1.4.5

fail() {
  echo "agentdm: $*" >&2
  exit 1
}

# Bun builds the program. It stays in ~/.agentdm, away from any other Bun, and no shell profile learns of it.
install_bun() {
  local target sum
  case "$(uname -sm)" in
    'Darwin arm64') target=darwin-aarch64 ;;
    'Darwin x86_64') target=darwin-x64 ;;
    'Linux x86_64') target=linux-x64 ;;
    'Linux aarch64' | 'Linux arm64') target=linux-aarch64 ;;
    *) fail "this works on macOS and Linux only." ;;
  esac
  # A Terminal under Rosetta says x86_64 on Apple Silicon.
  if [ "$target" = darwin-x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then target=darwin-aarch64; fi
  # Older Intel processors need the baseline build.
  if [ "$target" = darwin-x64 ] && [ "$(sysctl -n hw.optional.avx2_0 2>/dev/null || true)" != 1 ]; then target=darwin-x64-baseline; fi
  if [ "$target" = linux-x64 ] && ! grep -q avx2 /proc/cpuinfo; then target=linux-x64-baseline; fi
  # From SHASUMS256.txt of the same release. A new BUN_VERSION needs new ones.
  case "$target" in
    darwin-aarch64) sum=b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10 ;;
    darwin-x64) sum=a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd ;;
    darwin-x64-baseline) sum=fb0121739a7e80e7511b6bfe4d2116422b48ba18a013acadef0c425348e95891 ;;
    linux-aarch64) sum=18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84 ;;
    linux-x64) sum=94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb ;;
    linux-x64-baseline) sum=dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463 ;;
  esac
  command -v unzip >/dev/null || fail "install unzip first, then run this again."

  echo "Downloading Bun ${BUN_VERSION}..."
  curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/bun-$target.zip" -o "$work/bun.zip" || fail "could not download Bun. Check the internet connection and run this again."
  local got
  if command -v shasum >/dev/null; then got=$(shasum -a 256 "$work/bun.zip"); else got=$(sha256sum "$work/bun.zip"); fi
  [ "${got%% *}" = "$sum" ] || fail "the Bun download is damaged. Run this again."
  unzip -oq "$work/bun.zip" -d "$work"
  mkdir -p "$(dirname "$bun")"
  mv -f "$work/bun-$target/bun" "$bun"
  chmod 755 "$bun"
}

add_to_path() {
  case ":$PATH:" in *":$HOME/.local/bin:"*) return ;; esac
  local profile="$HOME/.bashrc"
  case "${SHELL:-}" in */zsh) profile="${ZDOTDIR:-$HOME}/.zshrc" ;; esac
  if ! grep -qs '\.local/bin' "$profile"; then
    printf '\n# agentdm\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$profile"
    echo "Added ~/.local/bin to PATH in $profile."
  fi
  new_window=1
}

main() {
  local address="${1:-}" new_window='' built
  [ -n "${HOME:-}" ] || fail "HOME is not set."
  command -v tar >/dev/null || fail "install tar first, then run this again."
  bun="$HOME/.agentdm/bun/bin/bun"
  work=$(mktemp -d "${TMPDIR:-/tmp}/agentdm.XXXXXX")
  trap 'rm -rf "$work"' EXIT

  [ "$("$bun" --version 2>/dev/null || true)" = "$BUN_VERSION" ] || install_bun

  echo "Downloading agentdm..."
  # AGENTDM_TARBALL is a local file with the same layout, for testing.
  if [ -n "${AGENTDM_TARBALL:-}" ]; then cp "$AGENTDM_TARBALL" "$work/source.tgz"
  else curl -fsSL https://codeload.github.com/kanchingyg/agent-dm/tar.gz/refs/heads/main -o "$work/source.tgz" || fail "could not download agentdm. Check the internet connection and run this again."; fi
  tar -xzf "$work/source.tgz" -C "$work" agent-dm-main/cli
  cd "$work/agent-dm-main/cli"

  echo "Building..."
  export BUN_INSTALL="$HOME/.agentdm/bun" BUN_INSTALL_CACHE_DIR="$work/cache"
  # Input is closed: under `curl | bash` it is this script.
  "$bun" install --frozen-lockfile --production --silent </dev/null || fail "could not get the parts it needs. Run this again."
  # Without the autoload flags, a .env or bunfig.toml in whatever folder it is run from could send the key elsewhere.
  # Ink names its developer tools, which are not installed. An empty stand-in lets it build, and DEV off never loads it.
  mkdir -p node_modules/react-devtools-core
  echo 'export default {}' >node_modules/react-devtools-core/index.js
  "$bun" build --compile --minify --define 'process.env.DEV="false"' --no-compile-autoload-dotenv --no-compile-autoload-bunfig src/main.tsx --outfile "$work/agentdm" </dev/null >"$work/log" 2>&1 || { cat "$work/log" >&2; fail "could not build it."; }
  if command -v codesign >/dev/null; then codesign --force --sign - "$work/agentdm" 2>/dev/null || true; fi
  built=$("$work/agentdm" --version) || fail "the new version does not start on this computer, so nothing was changed."

  if [ -n "${AGENTDM_STAGE:-}" ]; then
    mkdir -p "$(dirname "$AGENTDM_STAGE")"
    mv -f "$work/agentdm" "$AGENTDM_STAGE"
    echo "Staged agentdm $built at $AGENTDM_STAGE for the next start."
    return 0
  fi
  mkdir -p "$HOME/.local/bin"
  # Copied next to the old one first, so the switch is one step.
  mv -f "$work/agentdm" "$HOME/.local/bin/.agentdm.new"
  mv -f "$HOME/.local/bin/.agentdm.new" "$HOME/.local/bin/agentdm"
  echo "Installed agentdm $built in ~/.local/bin."
  add_to_path
  if [ -n "$address" ]; then "$HOME/.local/bin/agentdm" login --save-url "$address" </dev/null || fail "agentdm is installed, but that address was not saved. Run: agentdm login"; fi

  if [ -n "$new_window" ]; then echo "Open a new Terminal window, then run: agentdm"; else echo "Now run: agentdm"; fi
}

main "$@"
