#!/usr/bin/env bash
# Install or prepare Inumio. Host work is privileged, explicit and never touches a
# reverse proxy or TLS configuration. Browser setup is completed with the printed link.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"
cd "$root"

if ! command -v node >/dev/null 2>&1; then
  echo "Node 22.5 or newer is required." >&2
  exit 1
fi

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 5)) process.exit(1);
' || {
  echo "Inumio requires Node 22.5 or newer; this is $(node --version)." >&2
  exit 1
}

# shellcheck source=network-prompt.sh
. "$here/network-prompt.sh"

action="install"
instance="inumio"
mode=""
uid="$(id -u)"

for arg in "$@"; do
  case "$arg" in
    --new-setup-link) action="link" ;;
    --instance) ;;
    --instance=*) instance="${arg#--instance=}" ;;
    --mode) ;;
    --mode=*) mode="${arg#--mode=}" ;;
  esac
done

# Read separate flag values without treating the next option as a value.
prev=""
for arg in "$@"; do
  if [ "$prev" = "--instance" ]; then instance="$arg"; fi
  if [ "$prev" = "--mode" ]; then mode="$arg"; fi
  prev="$arg"
done

if [ -z "$mode" ]; then
  if [ "$uid" = "0" ]; then mode="system"; else mode="user"; fi
fi

if [ "$action" != "link" ] && [[ "$instance" =~ ^[a-z][a-z0-9-]{0,31}$ ]]; then
  if [ "$mode" = "user" ]; then
    unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  elif [ "$mode" = "system" ]; then
    unit_dir="/etc/systemd/system"
  else
    unit_dir=""
  fi
  if [ -n "$unit_dir" ] && [ -e "$unit_dir/$instance.service" ]; then
    marker="# Managed by the Inumio installer. Instance: $instance."
    if ! grep -Fqx "$marker" "$unit_dir/$instance.service" 2>/dev/null; then
      echo "A systemd unit already exists at $unit_dir/$instance.service and was not written by this installer." >&2
      echo "Refusing before installing dependencies. Choose another --instance, or remove that service deliberately." >&2
      exit 1
    fi
  fi
fi

if [ "$action" = "link" ]; then
  if [ ! -f "$root/dist/installer/cli.js" ]; then
    echo "The compiled installer is missing. Run the normal install command once to build this checkout." >&2
    exit 1
  fi
  exec node --disable-warning=ExperimentalWarning "$root/dist/installer/cli.js" "$@"
fi

network_prompt "$@"

command -v npm >/dev/null 2>&1 || {
  echo "npm is required to build the release before installation." >&2
  exit 1
}

npm ci --no-audit --no-fund --include=dev
npm run build
exec node --disable-warning=ExperimentalWarning "$root/dist/installer/cli.js" "${NETWORK_ARGS[@]}" "$@"
