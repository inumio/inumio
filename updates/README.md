# Inumio update feed

This directory is the signed update index for the browser updater.

- **`stable.json`** is the signed stable-channel feed. It lists the current release,
  its GitHub Release package URL, and the signed package identity. It is refreshed and
  re-signed with each published release, so a feed that is no longer maintained will
  eventually expire and stop being usable.
- **`update-trust.json`** contains the public release and feed keys used by the root
  bootstrap. Keep it paired with the release it belongs to; it is safe to commit.

The plain-text feed and trust files are published from the public repository at:

- `https://raw.githubusercontent.com/inumio/inumio/main/updates/stable.json`
- `https://raw.githubusercontent.com/inumio/inumio/main/updates/update-trust.json`

Release archives also carry this public trust file under `updates/`, so a fresh production
install can check the official feed with no host configuration. Installing a checked
release from the browser still requires the one-time root bootstrap.

The update packages themselves are attached to the matching GitHub Release under
`https://github.com/inumio/inumio/releases`. Package downloads redirect to a GitHub
release-asset host, so the bootstrap needs both `https://github.com` and
`https://release-assets.githubusercontent.com` as asset origins.

The feed is signed by the feed key and every package carries its own signed release
manifest. A repository outage or an unreviewed edit cannot make an unsigned package
installable. Checking the feed never downloads or installs anything; an administrator
still reviews and confirms each update in **Admin → Server**.
