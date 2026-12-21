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
# The archive declares its CPU target; check it before anything runs the bundled
# runtime, which cannot execute on the wrong architecture.
[ -f BUILD-INFO.json ] || die "BUILD-INFO.json is missing; the archive is incomplete."
build_target="$(sed -n 's/.*"target"[[:space:]]*:[[:space:]]*"\(linux-[a-z0-9]*\)".*/\1/p' BUILD-INFO.json | head -n 1)"
case "$build_target" in
  linux-x64) expected_arch=x86_64 ;;
  linux-arm64) expected_arch=aarch64 ;;
  *) die "This release declares an unsupported build target: ${build_target:-none}." ;;
esac
[ "$(uname -m)" = "$expected_arch" ] || die "This release is built for $expected_arch; this host is $(uname -m)."
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required to verify the release."
[ -f SHA256SUMS ] || die "SHA256SUMS is missing; the archive is incomplete."
sha256sum -c --quiet SHA256SUMS || die "The release files do not match SHA256SUMS."

# shellcheck source=../network-prompt.sh
. "$here/network-prompt.sh"

runtime="$here/runtime/node"
[ -x "$runtime" ] || die "The bundled Node runtime is missing or not executable."
"$runtime" --version >/dev/null 2>&1 || die "The bundled Node runtime cannot start; this host is missing a required base library."

if [ "$expected_arch" = "aarch64" ]; then
  official_feed="https://raw.githubusercontent.com/inumio/inumio/main/updates/stable-linux-arm64.json"
else
  official_feed="https://raw.githubusercontent.com/inumio/inumio/main/updates/stable.json"
fi
official_github="https://github.com"
official_release_assets="https://release-assets.githubusercontent.com"

show_help=0
for arg in "$@"; do
  if [ "$arg" = "--help" ]; then
    show_help=1
  fi
done

if [ "$show_help" = 1 ]; then
  "$runtime" --disable-warning=ExperimentalWarning "$here/dist/installer/cli.js" --help
  printf '%s\n' \
    '' \
    'Live update options:' \
    '  --enable-updates     Enable live updates without prompting (the default)' \
    '  --disable-updates    Install without the root update controller' \
    '' \
    'Resource options:' \
    '  --max-heap <MB>      Cap the server heap; use 768 on 2 GB hosts such as a' \
    '                       Raspberry Pi 4 (default: no cap)' \
    '' \
    'A signed release enables live updates by default. Without a terminal, the default' \
    'is used unless --disable-updates is given. If the update feed is unreachable, an' \
    'administrator can still upload a signed package from Admin -> Server.'
  exit 0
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
  if [ "$expected_arch" = "aarch64" ]; then
    case "${ID:-}" in
      raspbian|debian)
        case "${VERSION_ID:-}" in
          12|13) ;;
          *) echo "Warning: the arm64 release is validated on Raspberry Pi OS and Debian 12 and 13; this is ${VERSION_ID:-an unknown release}." >&2 ;;
        esac
        ;;
      ubuntu)
        case "${VERSION_ID:-}" in
          22.04|24.04) ;;
          *) echo "Warning: Inumio is validated on Ubuntu 22.04 and 24.04; this is ${VERSION_ID:-an unknown Ubuntu release}." >&2 ;;
        esac
        ;;
      *) die "The arm64 release is supported on Raspberry Pi OS / Debian 12 or 13 and Ubuntu 22.04 or 24.04 LTS; this host is ${PRETTY_NAME:-unknown}." ;;
    esac
  else
    if [ "${ID:-}" != "ubuntu" ]; then
      die "This x86_64 release is supported on Ubuntu 22.04 or 24.04 LTS; this host is ${PRETTY_NAME:-unknown}."
    fi
    case "${VERSION_ID:-}" in
      22.04|24.04) ;;
      *) echo "Warning: Inumio is validated on Ubuntu 22.04 and 24.04; this is ${VERSION_ID:-an unknown Ubuntu release}." >&2 ;;
    esac
  fi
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

# Decide whether to enable browser updates and remove the two install-only flags from
# the arguments passed to the compiled installer. A signed release asks on a terminal;
# the default is enabled.
updates_prompt "$here" "$@"

instance="inumio"
prev=""
for arg in "${UPDATE_ARGS[@]}"; do
  if [ "$prev" = "--instance" ]; then instance="$arg"; fi
  case "$arg" in
    --instance=*) instance="${arg#--instance=}" ;;
  esac
  prev="$arg"
done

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
"$release_dir/runtime/node" --disable-warning=ExperimentalWarning "$release_dir/dist/installer/cli.js" "${NETWORK_ARGS[@]}" "${UPDATE_ARGS[@]}"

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

if [ "$UPDATES_ENABLED" = 1 ]; then
  if ! health_url="$("$release_dir/runtime/node" -e '
    const fs = require("node:fs");
    const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    let host = String(manifest.host ?? "127.0.0.1");
    if (host === "0.0.0.0") host = "127.0.0.1";
    if (host === "::") host = "::1";
    if (host.includes(":")) host = `[${host}]`;
    process.stdout.write(`http://${host}:${manifest.port}`);
  ' "/etc/inumio/$instance.json")"; then
    printf '%s\n' 'Live updates could not be enabled: the installer manifest could not be read.' >&2
    exit 1
  fi
  printf '\nEnabling live updates...\n'
  if ! "$release_dir/runtime/node" --disable-warning=ExperimentalWarning \
    "$release_dir/dist/updater/bootstrap-main.js" \
    --instance "$instance" \
    --trust "$release_dir/updates/update-trust.json" \
    --feed "$official_feed" \
    --asset-origin "$official_github" \
    --asset-origin "$official_release_assets" \
    --health-url "$health_url"; then
    printf '%s\n' 'Live updates could not be enabled. The base installation and launcher are in place.' >&2
    printf '%s\n' 'Inspect the error above, then rerun the root bootstrap described in INSTALL.md.' >&2
    exit 1
  fi
  printf '%s\n' 'Live updates: enabled.'
  printf '%s\n' 'If the update feed is unreachable, upload a signed package from Admin -> Server.'
else
  if [ "$UPDATES_AVAILABLE" = 1 ]; then
    printf '%s\n' 'Live updates: disabled. Check-only update notifications remain available; browser installation is off.'
    printf '%s\n' 'Run the root bootstrap from INSTALL.md to enable browser installation later.'
  else
    printf '%s\n' 'Live updates: unavailable (this release package cannot run the updater bootstrap).'
  fi
fi
