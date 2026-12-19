#!/usr/bin/env bash
# Install this Inumio release on a systemd Ubuntu host. It never invokes npm or the
# host's Node, modifies a reverse proxy, or takes over an existing data directory.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$here"
umask 022

die() {
  echo "$*" >&2
  exit 1
}

[ "$(uname -s)" = "Linux" ] || die "This release supports Linux only."
[ "$(uname -m)" = "x86_64" ] || die "This release supports x86_64 only; this host is $(uname -m)."
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required to verify the release."
[ -f SHA256SUMS ] || die "SHA256SUMS is missing; the archive is incomplete."
sha256sum -c --quiet SHA256SUMS || die "The release files do not match SHA256SUMS."

# shellcheck source=../network-prompt.sh
. "$here/network-prompt.sh"

runtime="$here/runtime/node"
[ -x "$runtime" ] || die "The bundled Node runtime is missing or not executable."
"$runtime" --version >/dev/null 2>&1 || die "The bundled Node runtime cannot start; this host is missing a required base library."

if [ "${1:-}" = "--help" ]; then
  exec "$runtime" --disable-warning=ExperimentalWarning "$here/dist/installer/cli.js" --help
fi

for arg in "$@"; do
  if [ "$arg" = "--new-setup-link" ]; then
    die "Use the installed 'inumio --new-setup-link' command for a managed installation; this archive only performs a fresh install."
  fi
done

[ "$(id -u)" = "0" ] || die "Run this installer as root (for example: sudo ./install.sh)."
[ -d /run/systemd/system ] || die "systemd is not running; this release supports systemd hosts only."
command -v systemctl >/dev/null 2>&1 || die "systemctl was not found."

if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${ID:-}" != "ubuntu" ]; then
    die "This release is supported on Ubuntu 22.04 or 24.04 LTS; this host is ${PRETTY_NAME:-unknown}."
  fi
  case "${VERSION_ID:-}" in
    22.04|24.04) ;;
    *) echo "Warning: Inumio 0.3.0-rc.2.19 is validated on Ubuntu 22.04 and 24.04; this is ${VERSION_ID:-an unknown Ubuntu release}." >&2 ;;
  esac
fi

version="$("$runtime" -e 'const p=require(process.argv[1]); if (p.name !== "inumio") process.exit(2); process.stdout.write(String(p.version));' "$here/package.json")" || die "The package identity is invalid."
[ -n "$version" ] || die "The package version is missing."
release_root="/opt/inumio"
release_dir="$release_root/releases/$version"

if [ -e "$release_root/current" ] || [ -L "$release_root/current" ] || [ -e "$release_dir" ]; then
  die "An Inumio installation already exists at $release_root. This release is fresh-install only; it will not overwrite an installation."
fi
if [ -d "$release_root/releases" ] && find "$release_root/releases" -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
  die "An Inumio release already exists under $release_root/releases. This release is fresh-install only."
fi

if [ -e /usr/local/bin/inumio ] && ! grep -Fqx '# Managed by the Inumio installer.' /usr/local/bin/inumio 2>/dev/null; then
  die "/usr/local/bin/inumio already exists and is not the Inumio launcher."
fi

# Ask about a published FQDN and LAN access before copying anything. Explicit flags
# (--url, --host, --lan or --allow-http) skip the questions.
network_prompt "$@"

install -d -m 755 "$release_root" "$release_root/releases"
staging="$(mktemp -d "$release_root/releases/.${version}.XXXXXX")"
trap 'rm -rf "$staging"' EXIT

cp -a "$here/." "$staging/"
chown -R root:root "$staging"
chmod -R u=rwX,go=rX "$staging"
mv "$staging" "$release_dir"
trap - EXIT

# The compiled installer creates the account, data directory, unit, pending setup and
# the one-time link. It runs under the bundled runtime, so the host still needs no Node.
"$release_dir/runtime/node" --disable-warning=ExperimentalWarning "$release_dir/dist/installer/cli.js" "${NETWORK_ARGS[@]}" "$@"

if [ ! -e "$release_root/current" ] && [ ! -L "$release_root/current" ]; then
  ln -s "$release_dir" "$release_root/current"
fi
launcher_tmp="$(mktemp /usr/local/bin/.inumio.XXXXXX)"
cat > "$launcher_tmp" <<'EOF'
#!/bin/sh
# Managed by the Inumio installer.
release="$(readlink -f /opt/inumio/current)"
exec "$release/runtime/node" --disable-warning=ExperimentalWarning "$release/dist/installer/cli.js" "$@"
EOF
chmod 755 "$launcher_tmp"
mv -f "$launcher_tmp" /usr/local/bin/inumio
