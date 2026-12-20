# shellcheck shell=bash
# Shared installer questions for the development and release install entry points.
# They only choose arguments; they never install or start anything.

network_prompt() {
  NETWORK_ARGS=()
  local arg
  local has_choice=0
  for arg in "$@"; do
    case "$arg" in
      --new-setup-link|--help) return 0 ;;
      --url|--url=*|--host|--host=*|--lan|--allow-http) has_choice=1 ;;
    esac
  done
  if [ "$has_choice" = 1 ]; then
    return 0
  fi
  if [ ! -t 0 ]; then
    printf '%s\n' \
      'Network access needs a choice, but stdin is not a terminal.' \
      'Pass --url https://your.fqdn for an existing FQDN/reverse proxy, --lan for direct LAN HTTP,' \
      'or --url http://127.0.0.1:3300 for loopback only.' >&2
    return 1
  fi

  local answer public_url
  printf '%s' 'Is Inumio already served at a hostname (FQDN) through a reverse proxy? [y/N] ' >&2
  read -r answer || answer=''
  case "$answer" in
    [yY]*)
      printf '%s\n' 'If the reverse proxy is on this server, Inumio stays on 127.0.0.1 and the proxy must serve that public URL.' >&2
      while :; do
        printf '%s' 'Public URL (for example https://chat.example.com): ' >&2
        read -r public_url || public_url=''
        if [ -n "$public_url" ]; then
          break
        fi
        printf '%s\n' 'A URL is required for the FQDN mode.' >&2
      done
      case "$public_url" in
        *://*) ;;
        *) public_url="https://$public_url" ;;
      esac
      NETWORK_ARGS+=(--url "$public_url")
      printf '%s' 'Is that reverse proxy on this same server? [Y/n] ' >&2
      read -r answer || answer=''
      case "$answer" in
        [nN]*)
          printf '%s\n' 'Binding the HTTP port on all IPv4 interfaces so the remote proxy can connect.' >&2
          NETWORK_ARGS+=(--host "0.0.0.0")
          ;;
      esac
      ;;
    *)
      printf '%s' 'Use direct access on the LAN over unencrypted HTTP? This binds the HTTP port on all IPv4 interfaces. [Y/n] ' >&2
      read -r answer || answer=''
      case "$answer" in
        [nN]*) ;;
        *) NETWORK_ARGS+=(--lan) ;;
      esac
      ;;
  esac
  return 0
}

# Choose whether the release installer runs the root updater bootstrap.
# Usage: updates_prompt <release-dir> [installer arguments...]
# Sets UPDATE_ARGS (the compiled installer's arguments with update options removed),
# UPDATES_AVAILABLE (1 when this archive can be bootstrapped) and UPDATES_ENABLED.
# The default is enabled: a signed release asks on a terminal and otherwise enables.
updates_prompt() {
  local release_dir="$1"
  shift
  UPDATE_ARGS=()
  local enable=0
  local disable=0
  local arg
  for arg in "$@"; do
    case "$arg" in
      --enable-updates) enable=1 ;;
      --disable-updates) disable=1 ;;
      --enable-updates=*|--disable-updates=*)
        printf '%s\n' '--enable-updates and --disable-updates do not take a value.' >&2
        return 1
        ;;
      *) UPDATE_ARGS+=("$arg") ;;
    esac
  done
  if [ "$enable" = 1 ] && [ "$disable" = 1 ]; then
    printf '%s\n' '--enable-updates and --disable-updates cannot be combined.' >&2
    return 1
  fi
  UPDATES_AVAILABLE=0
  if [ -f "$release_dir/inumio-release.json" ] &&
     [ -f "$release_dir/updates/update-trust.json" ] &&
     [ -x "$release_dir/runtime/node" ] &&
     [ -f "$release_dir/dist/updater/bootstrap-main.js" ]; then
    UPDATES_AVAILABLE=1
  fi
  if [ "$UPDATES_AVAILABLE" = 0 ]; then
    UPDATES_ENABLED=0
    if [ "$enable" = 1 ]; then
      printf '%s\n' 'Live updates require a signed release package with the updater bootstrap; this archive is not one.' >&2
      return 1
    fi
    return 0
  fi
  if [ "$enable" = 1 ]; then
    UPDATES_ENABLED=1
    return 0
  fi
  if [ "$disable" = 1 ]; then
    UPDATES_ENABLED=0
    return 0
  fi
  if [ ! -t 0 ]; then
    UPDATES_ENABLED=1
    return 0
  fi
  local answer
  printf '%s\n' 'Live signed updates are installed from Admin -> Server. If the feed is unreachable, a signed package can still be uploaded.' >&2
  printf '%s' 'Enable live updates from signed releases? [Y/n] ' >&2
  read -r answer || answer=''
  case "$answer" in
    [nN]*) UPDATES_ENABLED=0 ;;
    *) UPDATES_ENABLED=1 ;;
  esac
  return 0
}
