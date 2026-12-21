# Inumio update feed

This directory is the signed update index for the browser updater.

- **`stable.json`** is the signed stable-channel feed. It lists the current release,
  its GitHub Release package URL, and the signed package identity. It is refreshed and
  re-signed with each published release, so a feed that is no longer maintained will
  eventually expire and stop being usable.
- **`stable-linux-arm64.json`** is the same stable channel for arm64 hosts (Raspberry Pi
  4/5 and other aarch64 machines). It has its own package sequence starting at 1 and only
  ever lists `linux-arm64` packages. A server picks the feed matching its CPU
  architecture; x86_64 hosts keep using `stable.json`.
- **`update-trust.json`** contains the public release and feed keys used by the root
  bootstrap. Keep it paired with the release it belongs to; it is safe to commit.

The plain-text feed and trust files are published from the public repository at:

- `https://raw.githubusercontent.com/inumio/inumio/main/updates/stable.json`
- `https://raw.githubusercontent.com/inumio/inumio/main/updates/stable-linux-arm64.json`
- `https://raw.githubusercontent.com/inumio/inumio/main/updates/update-trust.json`

Release archives also carry this public trust file under `updates/`. The release installer
runs the root bootstrap by default, using this file and the official feed, so a fresh
production install can install signed releases from the browser. The prompt defaults to yes;
`--disable-updates` leaves the installation check-only. If the feed is unreachable, a signed
package can still be uploaded manually.

The update packages themselves are attached to the matching GitHub Release under
`https://github.com/inumio/inumio/releases`. Package downloads redirect to a GitHub
release-asset host, so the bootstrap needs both `https://github.com` and
`https://release-assets.githubusercontent.com` as asset origins.

The feed is signed by the feed key and every package carries its own signed release
manifest. A repository outage or an unreviewed edit cannot make an unsigned package
installable. Checking the feed never downloads or installs anything; an administrator
still reviews and confirms each update in **Admin → Server**.
