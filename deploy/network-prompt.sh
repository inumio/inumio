# shellcheck shell=bash
# Shared network-mode questions for the development and release install entry points.
# Sets NETWORK_ARGS for the compiled installer. It never installs anything itself.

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
