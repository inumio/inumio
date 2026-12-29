#!/usr/bin/env bash
# Render the mockup boards and individual 390x844 screens with headless Chromium.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"

CHROME="${CHROME:-$HOME/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell}"
PORT="${PORT:-8765}"
PAGES=("$@")
if [ ${#PAGES[@]} -eq 0 ]; then PAGES=(aperture paper nightshift); fi

python3 -m http.server "$PORT" --directory "$ROOT" >/tmp/mockups-http.log 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT
sleep 0.7

shoot() { # size, out, url
  "$CHROME" --no-sandbox --disable-gpu --hide-scrollbars --disable-dev-shm-usage \
    --force-device-scale-factor=2 --virtual-time-budget=3000 \
    --window-size="$1" --screenshot="$2" "$3" >/dev/null 2>&1
}

for page in "${PAGES[@]}"; do
  shoot "1600,1040" "$PWD/renders/$page.png" "http://127.0.0.1:$PORT/design/mobile-mockups/$page.html"
  for screen in home chat; do
    shoot "390,844" "$PWD/renders/$page-$screen.png" "http://127.0.0.1:$PORT/design/mobile-mockups/$page.html#$screen"
  done
  echo "rendered $page"
done

# Aperture tablet variant: landscape screen, portrait screen, and the board.
shoot "1180,820" "$PWD/renders/aperture-ipad-landscape.png" "http://127.0.0.1:$PORT/design/mobile-mockups/aperture-ipad.html"
shoot "820,1180" "$PWD/renders/aperture-ipad-portrait.png" "http://127.0.0.1:$PORT/design/mobile-mockups/aperture-ipad.html"
shoot "1600,1200" "$PWD/renders/aperture-ipad.png" "http://127.0.0.1:$PORT/design/mobile-mockups/aperture-ipad-board.html"
echo "rendered aperture-ipad"
