#!/usr/bin/env sh
# Metscode one-command installer for Linux, macOS and Android (Termux).
#
#   curl -fsSL https://raw.githubusercontent.com/hernandeztien51-crypto/metscode/main/install.sh | sh
#
# Or, from a folder that already holds the metscode-*.gz files:   sh install.sh
#
# Linux and macOS: installs one file, `metscode`, to ~/.local/bin (or $METSCODE_BIN).
# Termux: Metscode is a normal Linux (glibc) program and Android's own libc can't run it,
#   so the installer sets up a small Ubuntu with Termux's own proot-distro tool, puts the
#   binary inside it, and adds a `metscode` command to Termux that runs it there. Your
#   Termux home folder is shared, so your projects, keys and settings stay where they are.
#
# Settings (all optional):
#   METSCODE_DOWNLOAD   where the metscode-*.gz files are (default: the latest GitHub release)
#   METSCODE_REPO       owner/name of the GitHub repo (default: hernandeztien51-crypto/metscode)
#   METSCODE_BIN        install folder on Linux/macOS (default: ~/.local/bin)
#   METSCODE_DISTRO     proot-distro to use on Termux (default: ubuntu)
set -eu

repo="${METSCODE_REPO:-hernandeztien51-crypto/metscode}"
download="${METSCODE_DOWNLOAD:-https://github.com/$repo/releases/latest/download}"
say() { printf '%s\n' "$*"; }
die() { printf 'metscode install: %s\n' "$*" >&2; exit 1; }

os=$(uname -s | tr '[:upper:]' '[:lower:]'); arch=$(uname -m)
case "$arch" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  armv7*|armv8l|arm) die "this phone runs 32-bit Android ($arch); Metscode needs a 64-bit (aarch64) device" ;;
  *) die "unsupported CPU: $arch" ;;
esac
case "$os" in linux|darwin) ;; *) die "on Windows run install.ps1 in PowerShell" ;; esac

termux=0
if [ -n "${TERMUX_VERSION:-}" ]; then termux=1; else case "${PREFIX:-}" in *com.termux*) termux=1 ;; esac; fi

name="metscode-$os-$arch.gz"
here=$(cd "$(dirname "$0")" 2>/dev/null && pwd || pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/metscode.XXXXXX"); trap 'rm -rf "$tmp"' EXIT INT TERM

fetch() { # fetch <file> <dest>
  if [ -f "$here/$1" ]; then cp "$here/$1" "$2"; return 0; fi
  command -v curl >/dev/null 2>&1 || { [ "$termux" = 1 ] && pkg install -y curl >/dev/null; } || die "curl is needed"
  say "Downloading $1 ..."
  if curl -fL --progress-bar "${download%/}/$1" -o "$2"; then return 0; fi
  # A private repo needs a signed-in GitHub CLI.
  if command -v gh >/dev/null 2>&1 && gh release download -R "$repo" -p "$1" -O "$2" --clobber 2>/dev/null; then return 0; fi
  why
}

# Say why a download failed, in words, instead of a bare 404.
why() {
  if [ -n "${METSCODE_DOWNLOAD:-}" ]; then die "couldn't download from $download (check METSCODE_DOWNLOAD)"; fi
  code=$(curl -s -o /dev/null -w '%{http_code}' "https://api.github.com/repos/$repo" || echo 000)
  case "$code" in
    404) die "the GitHub repo $repo is private (or doesn't exist), so it can't be downloaded without signing in.
  Either make the repo public on GitHub (Settings > Change visibility), or install the GitHub CLI
  ('pkg install gh' on Termux), run 'gh auth login', and run this installer again." ;;
    200) rel=$(curl -s -o /dev/null -w '%{http_code}' "https://api.github.com/repos/$repo/releases/latest" || echo 000)
      [ "$rel" = 404 ] && die "$repo has no release yet, so there's nothing to download.
  This is a step in your web browser, not here: open https://github.com/$repo/actions/workflows/release.yml
  while signed in to GitHub, tap \"Run workflow\", type a version like 0.7.0, tap the green \"Run workflow\" button,
  wait about 15 minutes for it to finish, then run this install line again."
      die "the latest release of $repo doesn't have $name yet; it may still be building. Try again in a few minutes." ;;
    000) die "couldn't reach GitHub; check your internet connection" ;;
    *) die "GitHub answered $code; try again in a minute" ;;
  esac
}

fetch "$name" "$tmp/$name"
if command -v sha256sum >/dev/null 2>&1 && fetch_sums=$( (fetch SHA256SUMS "$tmp/SHA256SUMS" && cat "$tmp/SHA256SUMS") 2>/dev/null ); then
  want=$(printf '%s\n' "$fetch_sums" | awk -v n="$name" '$2==n || $2=="*"n {print $1}')
  if [ -n "$want" ]; then
    got=$(sha256sum "$tmp/$name" | cut -d' ' -f1)
    [ "$want" = "$got" ] || die "checksum mismatch for $name; not installing"
    say "Checksum OK"
  fi
fi
gunzip -c "$tmp/$name" > "$tmp/metscode"; chmod +x "$tmp/metscode"

if [ "$termux" = 0 ]; then
  bin="${METSCODE_BIN:-$HOME/.local/bin}"
  mkdir -p "$bin"; mv "$tmp/metscode" "$bin/metscode"
  [ "$os" = darwin ] && xattr -d com.apple.quarantine "$bin/metscode" 2>/dev/null || true
  say "Installed $("$bin/metscode" --version 2>/dev/null || echo metscode) to $bin/metscode"
  case ":$PATH:" in *":$bin:"*) ;; *)
    say "Add it to your PATH:  export PATH=\"$bin:\$PATH\""
    for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do
      [ -f "$rc" ] && ! grep -qs "$bin" "$rc" && printf '\nexport PATH="%s:$PATH"\n' "$bin" >> "$rc" && say "(added to $rc)"
    done ;;
  esac
  say "Start with:  metscode        (first start sets everything up)"
  exit 0
fi

# ---------- Termux ----------
distro="${METSCODE_DISTRO:-ubuntu}"
say "Termux found. Metscode will run inside a small $distro set up by proot-distro."
if ! command -v proot-distro >/dev/null 2>&1; then
  say "Installing proot-distro (Termux package) ..."
  pkg install -y proot-distro >/dev/null || die "couldn't install proot-distro; run 'pkg update' and try again"
fi
rootfs="${PREFIX}/var/lib/proot-distro/installed-rootfs/$distro"
if [ ! -d "$rootfs/usr" ]; then
  say "Setting up $distro (one-time download, about 30 MB) ..."
  proot-distro install "$distro" >/dev/null || die "couldn't set up $distro with proot-distro"
fi
# Copy the binary in through a bind mount, so this works whatever folder proot-distro uses.
proot-distro login "$distro" --bind "$tmp:/mnt/metscode-install" -- \
  sh -c 'mkdir -p /usr/local/bin && cp /mnt/metscode-install/metscode /usr/local/bin/metscode && chmod +x /usr/local/bin/metscode' \
  || die "couldn't copy Metscode into $distro"
# Tools the coding agent uses, if they're missing. Quiet and best effort.
proot-distro login "$distro" -- sh -c 'command -v git >/dev/null && command -v rg >/dev/null || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git ripgrep ca-certificates >/dev/null)' 2>/dev/null \
  || say "(couldn't add git and ripgrep inside $distro; Metscode still works without them)"

wrapper="$PREFIX/bin/metscode"
cat > "$wrapper" <<EOF
#!$PREFIX/bin/sh
# Metscode for Termux: runs the Linux build inside proot-distro "$distro".
# Your Termux home is shared (as /root), so projects, keys and settings are the same files.
distro="\${METSCODE_DISTRO:-$distro}"
d=\$(pwd)
extra=""
case "\$d" in
  "\$HOME"|"\$HOME"/*) w="/root\${d#"\$HOME"}" ;;
  *) w="\$d"; extra="--bind \$d:\$d" ;;
esac
set -- /usr/local/bin/metscode "\$@"
# Pass your API keys and Metscode settings through.
for v in \$(env | sed -n 's/^\\([A-Za-z0-9_]*_API_KEY\\|[A-Za-z0-9_]*_TOKEN\\|METSCODE_[A-Za-z0-9_]*\\|OPENCODE_[A-Za-z0-9_]*\\|TERM\\|COLORTERM\\|LANG\\)=.*/\\1/p'); do
  eval "x=\\\${\$v}"; set -- "\$v=\$x" "\$@"
done
exec proot-distro login "\$distro" --termux-home --shared-tmp \$extra --work-dir "\$w" -- /usr/bin/env HOME=/root "\$@"
EOF
chmod +x "$wrapper"
ver=$("$wrapper" --version 2>/dev/null || true)
[ -n "$ver" ] && say "Installed $ver" || say "Installed Metscode (couldn't run it yet; try 'metscode --version')"
say "Start with:  metscode        (first start sets everything up)"
say "Update later with:  metscode update"
