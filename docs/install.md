# Install Inumio

This is the operator path for a **new** Ubuntu or Raspberry Pi OS systemd host. The release archive carries
the application, its production dependencies and its own Node runtime. The server needs no
Node, npm, compiler, package-registry access or network while installing.

This guide does not configure a reverse proxy, TLS, DNS or a firewall, and it does not
migrate an existing Inumio installation.

## Requirements

- Ubuntu 22.04 or 24.04 LTS on x86_64, or Raspberry Pi OS / Debian 12 or 13 on arm64
  (aarch64, 64-bit), with systemd running. The archive name says which one it is:
  `inumio-<version>-linux-x64.tar.gz` or `inumio-<version>-linux-arm64.tar.gz`.
- Root for installation. The service itself runs as an unprivileged account.
- The normal distribution base libraries (glibc 2.35 or newer). The archive checks that its
  bundled Node runtime can start; unsupported architectures and releases are refused.
- A browser on another machine for first-run setup. The server can be headless.
- For an FQDN: a working DNS name and an operator-managed reverse proxy with TLS, either on
  this host or on another reachable host. The installer only uses the URL to form setup
  links and does not edit the proxy or its firewall.
- For direct LAN access: a trusted network. Direct LAN mode binds the HTTP port on all IPv4
  interfaces and is unencrypted.

The archive does not carry glibc, libstdc++, systemd, the kernel, nginx or certificates.
Those remain part of the distribution and the host.

## Hardware starting points

These are sizing guidance for the chat server, with the AI engine and image generator left
on their separate hosts. They are not installer refusals and are not a measured load test.

| Tier | CPU | RAM | Disk | Use |
|---|---:|---:|---:|---|
| Minimum, pilot | 1 vCPU | 1 GB plus swap | 20 GB SSD | A handful of users, mostly text |
| Balanced | 2 vCPU | 2 GB | 40 GB SSD | Normal small team; practical starting point |
| Recommended | 2–4 vCPU | 4 GB | 80–100 GB SSD | Production headroom, image activity and growth |
| Raspberry Pi 4 (2 GB) or Pi 5, arm64 | 4 cores | 2 GB+ with swap | USB SSD | Small team; pass `--max-heap 768` on 2 GB boards |

Inumio is one Node process with SQLite, so vertical scaling and RAM matter more than
adding cores. The download is roughly 67 MB and the extracted release is roughly 175 MB,
of which the bundled Node runtime is about 120 MB; Ubuntu itself needs several gigabytes.
Uploads dominate disk growth (by default 10 MB per file and up to 10 files per message;
administrators can raise the per-file limit up to the operator's `MAX_UPLOAD_BYTES`
ceiling, 100 MB by default), while messages are comparatively small. Put the database and
uploads on local SSD, not NFS, and keep backups off the host. The chat server needs no
GPU. If AI inference is co-located, its RAM/VRAM requirements are a separate calculation.

A load test with 200 concurrently active members peaked at about 48% CPU on the Balanced
tier (2 vCPU / 2 GB / 40 GB SSD). No load test has established capacity beyond roughly
200–300 concurrently active users. Use the recommended tier and measure before making a
larger capacity claim.

## Install

Download the archive and its checksum from the trusted release channel. Verify the outer
checksum before extracting and running anything:

```bash
sha256sum -c inumio-0.4.0-rc.21-linux-x64.tar.gz.sha256
tar -xzf inumio-0.4.0-rc.21-linux-x64.tar.gz
cd inumio-0.4.0-rc.21-linux-x64
sudo ./install.sh
```

On a 64-bit Raspberry Pi (or any arm64 host) use the arm64 archive instead, and on a 2 GB
board cap the server heap so the OS keeps room:

```bash
sha256sum -c inumio-0.4.0-rc.21-linux-arm64.tar.gz.sha256
tar -xzf inumio-0.4.0-rc.21-linux-arm64.tar.gz
cd inumio-0.4.0-rc.21-linux-arm64
sudo ./install.sh --lan --max-heap 768
```

On an interactive terminal the installer asks two network questions and one live-update
question before copying anything:

1. **Is Inumio already served at a hostname (FQDN) through a reverse proxy?** Answer yes
   only when DNS and the proxy are setup and resolving your domain name. Enter the public
   origin, for example `https://chat.example.com`. The installer then asks whether that
   proxy is on this same server:
   - **Same host:** Inumio stays on loopback and the setup output offers the FQDN link.
   - **Another host:** Inumio binds the HTTP port on all IPv4 interfaces so the remote
     proxy can reach it. The setup link remains the public FQDN. The proxy's host firewall
     must allow it to reach this server on port 3300; this installer does not edit that
     firewall.
2. **No FQDN:** the installer asks whether to use direct LAN access. The default is yes.
   This binds the HTTP port on all IPv4 interfaces and offers both a `This host` link and
   the `LAN` link. It is unencrypted; use it only on a trusted network. Answer no to stay
   loopback-only and use an SSH tunnel or a later proxy.
3. **Enable live updates from signed releases?** The default is yes. The installer then
   runs the root updater bootstrap so administrators can install signed releases from
   **Admin → Server**. Answer no, or pass `--disable-updates`, to leave the browser
   installer off. `--enable-updates` skips this question. An unsigned release package
   cannot enable live updates. The installer does not contact the update feed here; if the
   feed is unreachable later, an administrator can still upload a signed package through
   **Update Inumio…**.

The FQDN and direct-LAN routes are alternatives. A TLS proxy publishes a Secure cookie, so
a direct LAN HTTP link would not be usable for setup; the installer does not advertise it.
Remote-proxy mode still uses the FQDN only for setup; it binds the port but advertises no
direct LAN link. Restrict that port to the proxy's address.

For unattended installation, pass the network choice explicitly; the installer refuses to
guess when stdin is not a terminal. For a signed release, live updates are then enabled by
default; pass `--disable-updates` to keep the installation check-only, or
`--enable-updates` to make the choice explicit:

```bash
sudo ./install.sh --url https://chat.example.com                     # FQDN with a local proxy
sudo ./install.sh --url https://chat.example.com --host 0.0.0.0      # FQDN with a remote proxy
sudo ./install.sh --lan                                             # direct LAN HTTP
sudo ./install.sh --url http://127.0.0.1:3300                        # loopback only
```

A public URL must be an origin: no path, query, fragment or credentials. Point the proxy at
the loopback upstream, preserve the `Host` header and enable WebSocket upgrade. The
installer does not edit that proxy.

`install.sh` verifies its own payload `SHA256SUMS` before using the bundled Node, checks the
host and existing installation, then copies the release to `/opt/inumio`. It invokes the
compiled installer with the bundled runtime. On success it prints **Inumio is installed and
waiting for first-run setup.** followed by every setup link that can use the same one-time
token, labelled `This host`, `LAN` or `Public`. These are terminal-clickable links when the
terminal supports it and plain full URLs otherwise. Unless live updates were disabled, the
installer then performs the root updater bootstrap from the signed release. No administrator
password is accepted or stored.

### Options

| Option | Meaning |
|---|---|
| `--instance <name>` | systemd unit and managed-file name; default `inumio`. Use unique name, port, URL and data directory for a second instance. |
| `--host <address>` | bind address; default `127.0.0.1`. Use `0.0.0.0` for a reverse proxy on another host. |
| `--port <number>` | bind port; default `3300`. |
| `--url <url>` | public origin for an existing FQDN/reverse proxy, or an explicit local URL. Required for a non-loopback bind unless `--lan` is used. |
| `--lan` | direct HTTP on all IPv4 interfaces; prints `This host` and `LAN` links. Cannot be combined with `--host`, `--url` or `--allow-http`. |
| `--data-dir <path>` | private SQLite/uploads directory. |
| `--user <name>` | system-mode service account; default is the instance name. |
| `--allow-http` | permit a non-loopback plain-HTTP public URL. Use only on a trusted network. |
| `--max-heap <MB>` | cap the server heap via `NODE_OPTIONS=--max-old-space-size`. Use `768` on 2 GB hosts such as a Raspberry Pi 4; default is no cap. |
| `--enable-updates` | enable live signed updates without prompting; this is the default for a signed release. |
| `--disable-updates` | skip the root updater bootstrap and keep the installation check-only. |
| `--help` | usage. |

Passing any of `--url`, `--host`, `--lan` or `--allow-http` skips the two network questions.
The live-update question is skipped by `--enable-updates` or `--disable-updates`; without a
terminal it uses the default (enabled) unless `--disable-updates` is present. For a remote
proxy, use `--host 0.0.0.0 --url https://…`; for a local proxy, omit `--host`.

The packaged entry point installs only a system service; `--mode user` is not part of the
release path. Use `inumio --new-setup-link` after installation to recover a pending link.
The old development-checkout installer remains available to contributors but is not the
release installation path.

## What is installed

| Item | Default |
|---|---|
| Code | signed release tree under `/opt/inumio/releases/`, selected by `/opt/inumio/current` |
| Service | `/etc/systemd/system/inumio.service` |
| Configuration | `/etc/inumio/inumio.env` and `/etc/inumio/inumio.json` |
| Data | `/var/lib/inumio` (SQLite, uploads, optional `ai.env` and the production `backup-hook.sock`) |
| Runtime | `/opt/inumio/current/runtime/node` |
| Update controller | `/etc/systemd/system/inumio-updater.service` and `/etc/inumio/inumio-updater.json` when live updates are enabled |
| Update state | `/var/lib/inumio-updater/inumio` (jobs and restore points; when live updates are enabled) |
| Maintenance front | `/etc/systemd/system/inumio-maintenance.service` (holds the public port during updates; when live updates are enabled) |
| Manager command | `/usr/local/bin/inumio` |

The manager command is a small launcher for the bundled installer's host operations. The
documented one is:

```bash
sudo inumio --new-setup-link
```

The unit runs as the unprivileged service account (default `inumio`), reads the versioned
release and writes only its data directory. It uses `INUMIO_RESTART_MODE=exit`, so **Admin
→ Server → Restart server** exits and systemd restarts it. The code and runtime are
root-owned and not writable by the service.

The environment file is mode 600. No password is stored there. AI secrets belong in the
operator-controlled `ai.env` in the data directory (mode 600); the server reads it without
putting it in the unit.

## Finish setup in the browser

Open any one of the printed setup links. It has this shape:

```
https://chat.example.com/setup#token=…
```

The fragment is not sent to the server. The page exchanges it for an HttpOnly, Strict setup
cookie, removes it from the address bar and keeps the flow across a refresh. The credential
is a secret: it works for **24 hours**, can be opened more than once before completion, and
stops working when setup completes. It is stored only as a SHA-256 and is never written to
a log.

The four steps are:

1. Create the administrator. The shared username and password rules apply; the AI's reserved
   username is refused.
2. Name the starter channel and choose whether it is private. The installer does not seed a
   demo channel.
3. Choose the workspace **timezone**, whether **File attachments** are allowed and whether
   **Detailed read receipts** are on. All stay editable in **Admin**; upload types and
   size limits are tuned in **Admin → Chat → Chat media**.
4. Review and finish. The administrator, channel and settings are one transaction. The
   browser then enters the signed-in workspace.

While setup is pending, the normal login and application APIs are unavailable and the chat
routes lead to the setup page. This is deliberate: a fresh deployment has no usable account
until the host-authorized link is completed. The setup page is not a public sign-up form.

### Optional passkeys

Password sign-in is unchanged. After setup, any account can add an optional passkey from
**My Account → Password & recovery → Passkeys**; the sign-in page then shows **Sign in with
a passkey**. Browsers that support passkey AutoFill can also offer the saved passkey in
the username field; selecting it signs in without the password. Public registration also
offers an optional passkey step; that credential is
held with the pending registration and becomes usable only after administrator approval.
The first-run setup wizard can create an optional passkey for the administrator too.
Passkeys require an HTTPS domain name (or `http://localhost`); browsers do
not accept a raw IP address as the WebAuthn relying-party id, so a direct plain-HTTP LAN
address will not offer them. The installer records the chosen public URL as
`INUMIO_PUBLIC_ORIGIN` for WebAuthn. If the proxy presents a different public origin or a
parent-domain relying party, set `INUMIO_WEBAUTHN_ORIGIN` and
`INUMIO_WEBAUTHN_RP_ID` in the service environment. Both must reflect the browser-facing
origin; the relying-party id must equal or be a parent of the origin's hostname.

## Optional: set up the AI agent

The success view offers **Set up the AI agent** when setup signed this browser in. It is
optional: skipping it leaves the workspace without an agent and nothing else changes. The
same wizard is always available later from **Admin → AI** as the **AI Agent Setup** button
before the AI settings.

The five steps connect an OpenAI-compatible engine, choose its model, give the agent its
screen name and optional mention aliases, enable vision, and send a test message (plus an
optional vision test). The final **Finish setup** turns on Inumio Intelligence with vision;
the connection, model, name and every other setting remain editable in **Admin → AI**.
Per-room behaviour stays in **Room info → Inumio Intelligence**. A web-search provider can
be configured separately in **Admin → AI**; vision and web search stay disabled until
configured.

Image generation is not part of this wizard and is no longer a chat feature. Configure the
ComfyUI service URL and turn generation on in **Admin → Image Playground**. The admin tab
edits the one saved workflow: refresh the checkpoint, VAE, sampler and scheduler lists
from ComfyUI, choose a checkpoint and read its model family and native size, apply the
suggested settings for that family, pick a resolution, and set steps, CFG, denoise, clip
skip, negative prompt and timeout. **Test generation** runs one image with the saved
configuration and stores nothing. Only Stable Diffusion 1.5 and SDXL checkpoints can
generate; a Flux or SD 3 checkpoint is listed and explained, not silently attempted. The
tab also sets the per-user private gallery limit. See
[docs/image-workflows.md](image-workflows.md).

Users open **Image Playground** from the camera icon beside the Directory globe, generate
from a prompt, optionally set a seed, and save results to their private gallery. Members
see an **Advanced** panel with the same knobs bounded by what the administrator
configured; their choices are remembered in their own browser and can be reset. Images
are never generated by chat commands, message prose, or the assistant.

Saved images can be **shared** to the **Community Gallery** from the private gallery.
Sharing publishes a reference to the saved image (not a copy): its image, prompt, seed,
current display name and avatar, and the share date are visible to every approved member.
The framed-picture icon opens the Community Gallery page, with server-stored Shuffle,
Newest, Oldest and Popular sorting, an unread hint and live updates. The gallery is on by
default and nothing is published until an owner shares it; **Admin → Image Playground**
has a Community Gallery group for availability, member sharing, the default sort, the
1–500 published-image limit and a moderation list. See
[docs/community-gallery.md](community-gallery.md).

**Admin → Chat → Chat media** has an off-by-default **Optimize Image Upload Size** switch
that also covers new Image Playground generations: when worthwhile, it converts new chat
images to WebP at quality 80 and limits camera and camera-metadata photographs to 2048 px
while leaving screenshot resolution alone. The conversion is best-effort and server-side,
and runs before the file is stored. See [docs/image-optimization.md](image-optimization.md).

## Recover a pending setup link

The service account's database still has the same pending workspace; only the credential
is replaced:

```bash
sudo inumio --new-setup-link --instance inumio
```

The command prints every applicable link (This host, LAN or Public) with the new token.
The previous link and its browser setup cookie stop working immediately. This does not
restart the service. A completed installation refuses the command and nothing is reopened.

Inspect a failed service with:

```bash
systemctl status inumio.service
journalctl -u inumio.service -n 80 --no-pager
```

Fix the cause, restart the unit, then issue another link. The installer will not print a
valid-looking link if health or the pending-state check fails.

## Live updates (root bootstrap)

The release installer enables live updates by default. It asks on a terminal (default yes)
and then runs the root bootstrap after the base service is healthy; use `--disable-updates`
to keep the installation check-only, or `--enable-updates` to make the choice explicit. The
bootstrap verifies the signed current release, installs it under its signed release id, and
creates the root controller, maintenance unit, socket and protected state directories. The
installer uses the trust file shipped under `updates/`, the official GitHub feed and its two
package origins; it does not contact the feed during installation.

Without the bootstrap, Inumio can still check the official feed with the trust file shipped
under `updates/`, enable periodic checks and notify administrators, but it cannot install a
release from the browser. If the update feed is unreachable later, a controller-enabled
installation can still install a signed package uploaded through **Update Inumio…**; version
checking reports the feed failure, but the upload path remains available.

The manual commands below enable live updates after a check-only install, change the feed, or
re-run the bootstrap after a failure. If the automatic bootstrap fails, the installer exits
with the error after creating the base installation and launcher.

Prerequisites:

- a system-mode installation with the systemd unit and installer manifest created by
  this installer;
- a release tree that already contains a signed `inumio-release.json` whose release key
  is in the supplied trust file. The bootstrap refuses an unsigned current release and
  never creates or reads a release private key;
- a trust file installed by the release manager. A feed is optional: with no feed,
  administrators can still install uploaded signed packages. A feed requires HTTPS in
  production and a feed-role key in the trust file.

Run a dry run first:

```bash
sudo /opt/inumio/current/runtime/node \
  /opt/inumio/current/dist/updater/bootstrap-main.js \
  --trust /path/to/update-trust.json --dry-run
```

Then apply it:

```bash
sudo /opt/inumio/current/runtime/node \
  /opt/inumio/current/dist/updater/bootstrap-main.js \
  --trust /path/to/update-trust.json
```

Add `--feed https://your-authority.example/stable.json` and, if package downloads use a
different host, one or more `--asset-origin https://assets.example` options.

The bootstrap:

- verifies the signed current release and installs it in the releases store under its
  signed release id, then makes the stable `current` link point there;
- rewrites the installer-managed app unit to run through `current` and adds the updater
  socket, staging, gate, trust, feed and asset-origin environment;
- sets `INUMIO_MIGRATION_MODE="verify"` so an updater-managed app refuses to migrate at
  boot;
- updates the installer manifest to the stable current release and Node paths;
- creates the root controller configuration and unit, the unprivileged maintenance-front
  unit (`inumio-maintenance.service`) that owns the public port while the app is stopped,
  protected state and socket directories, then reloads systemd and restarts the
  application and controller;
- keeps the previous unit, environment, manifest and trust files in a root-only backup
  directory under `/etc/inumio/`.

### Official GitHub feed

The public Inumio repository publishes a signed stable feed and its public trust file.
There is one feed per CPU architecture; the installer and the server pick the right one
automatically:

- x86_64 feed: `https://raw.githubusercontent.com/inumio/inumio/main/updates/stable.json`
- arm64 feed: `https://raw.githubusercontent.com/inumio/inumio/main/updates/stable-linux-arm64.json`
- trust: `https://raw.githubusercontent.com/inumio/inumio/main/updates/update-trust.json`

The release installer performs this bootstrap by default with the trust file shipped under
`updates/` in the release, the official feed and the two release-asset origins. To re-run
the bootstrap or replace the feed on an existing installation, download the public trust
file and use these commands; use `--dry-run` first.

```bash
curl -fsSL -o /tmp/inumio-update-trust.json \
  https://raw.githubusercontent.com/inumio/inumio/main/updates/update-trust.json
sudo /opt/inumio/current/runtime/node \
  /opt/inumio/current/dist/updater/bootstrap-main.js \
  --trust /tmp/inumio-update-trust.json \
  --feed https://raw.githubusercontent.com/inumio/inumio/main/updates/stable.json \
  --asset-origin https://github.com \
  --asset-origin https://release-assets.githubusercontent.com \
  --dry-run
```

Remove `--dry-run` to apply. The updater fetches the feed and packages
without credentials; it never sends GitHub credentials, cookies or a workspace
identifier. The public repository and its release assets must therefore be readable
without authentication. The two origins cover the initial package URL and GitHub's
release-asset redirect. The feed is refreshed and re-signed with each published release,
and its signed expiry is part of the check; an installation that cannot verify a current
feed will not treat an expired or rewritten index as a release.

After the bootstrap succeeds, sign in as an administrator and open **Admin → Server**. If the
bootstrap omitted `--feed`, **Update Inumio…** accepts a signed package upload but version
checking stays unavailable; rerun it with `--feed` to add one. If the feed is unreachable,
version checking reports the failure while the signed-package upload path remains available.
With a feed, run the explicit check
first and the wizard can download the checked release. Automatic checks
are off by default; toggling **Check for new versions automatically** runs one check and
then checks about every six hours (`INUMIO_UPDATE_AUTO_CHECK_HOURS` overrides the
interval). When a newer release appears, Inumio notifies administrators in the app;
checking never downloads or installs anything. The update and restore jobs are visible
from the same panel.

During an update the maintenance front starts alongside the application and shares the
public address through `SO_REUSEPORT`. The updater releases the application only after the
front owns a listener and releases the front only after the new release owns one, so the
address stays bound across the handoff; the page reloads until the new release is healthy.
An installation updating from a release that cannot share the port still performs a brief
exclusive handoff for that step. If the controller or app must be repaired while the
maintenance front is holding the port, the recovery command stops that front before
starting the application.

Prepared trees are removed as soon as a successful update finishes. Failed jobs keep
theirs for 24 hours for diagnosis, and interrupted/recovery jobs keep theirs until the
operator resolves them. Abandoned upload/download temporaries are removed by the
application after 24 hours. The controller's `stagingTtlMs` config value overrides the
failed/unreferenced prepared-tree window.

Restore points are bounded by count: by default the three newest update restore points
and the newest rollback safety copy are kept, and terminal job records are kept for 365
days. `snapshotMaxAgeMs` optionally adds a maximum age. The controller also keeps only
the active release and the release this instance was serving immediately before it;
bridge intermediates and older releases are removed. Set the overrides in the root-owned
`/etc/inumio/inumio-updater.json`:

```json
"retention": { "snapshotKeepLatest": 3, "jobHistoryMs": 31536000000 }
```

Snapshots for active/interrupted/recovery jobs are always retained, every retained restore
point keeps the job record that reaches it, and the browser hides a Restore/Reinstate
action once its snapshot files are gone. The rollback endpoint refuses a removed restore
point independently. The active release and the immediately previous release are never
removed while a job or recovery is unfinished.

Check the controller with:

```bash
systemctl status inumio-updater.service
journalctl -u inumio-updater.service -n 80 --no-pager
```

The package build can seal a release and emit its public trust file. Run it from a clean
committed checkout with the offline release key:

```bash
npm run package:runtime -- \
  --signing-key /secure/release-key.json \
  --release-id release-0.4.0 \
  --channel stable \
  --trust-out state/release-trust.json
```

Create the two offline/online keys with `npm run update:keygen` and keep the key files
owner-only and outside version control. Build each package as above, then publish a signed
channel index that points at the package URLs:

```bash
npm run feed:build -- \
  --feed-key /secure/feed-key.json \
  --release-trust path/to/release-trust.json \
  --sequence 4 --channel stable \
  --release path/to/inumio-0.4.0.tar.gz https://your-authority.example/downloads/inumio-0.4.0.tar.gz \
  --output state/channel-stable.json \
  --trust-out state/update-trust.json
```

For an isolated host, build a signed offline kit for a chosen starting version instead of
hosting a feed:

```bash
npm run kit:build -- --feed-key /secure/feed-key.json \
  --release-trust path/to/release-trust.json --current 0.3.0 --target 0.5.0 \
  --output /media/inumio-offline-kit --release pkg-0.4.0.tar.gz --release pkg-0.5.0.tar.gz
```

The command verifies every package, resolves the declared chain, copies only the required
packages and writes a signed `inumio-offline-kit.json` plus upload instructions. Upload the
packages in order through the browser's normal update control; the kit is a signed carrier,
not a bypass of package or current-target checks.

The feed builder extracts and verifies each package against the release trust, copies
version/release id/notes/direct-from from the signed manifest, pins outer size and SHA-256,
signs the index with the feed key and emits a merged public trust file for the bootstrap.
Keep the sequence monotonic and choose an expiry. The actual hosting address, key custody
and clean signed release build remain operator tasks; a locally hosted feed is only for
development.

Sealing options requiring a release identity are only accepted with `--signing-key`;
builds without it remain unsigned and the updater bootstrap refuses them. The generated
trust file contains only the release key; a feed key must be merged into the trust file
separately. The release key is read only from an owner-only file and is never copied
into the package, trust file or stage.

## Upgrade across multiple releases

A signed target release may declare the installed version directly in
`upgrade.directFrom`; building with repeated `--from <version>` options records that
compatibility. If a direct edge is not declared, the release channel can provide bridge
releases so that each successive signed release declares the previous one.

The offline planner reads sealed release trees, verifies their manifests and prints a
shortest chain of declared direct steps:

```bash
npm run release:path -- \
  --trust /path/to/update-trust.json \
  --current 0.3.1 \
  --target 0.4.0-rc.21 \
  /path/to/sealed-0.4.0-rc.6 /path/to/sealed-0.4.0-rc.7 ... /path/to/sealed-0.4.0-rc.21
```

The official stable feed currently declares 0.3.0 and 0.3.1 → 0.4.0-rc.6 as direct steps
and bridges 0.4.0-rc.6 through 0.4.0-rc.21, so a 0.3.x installation can follow that chain
to the current release entirely through signed steps.

Apply those signed releases in order through the browser's **Update Inumio…** upload
control. Each step performs the normal preflight, migration, health and rollback checks
and keeps its own safety snapshot. When the signed feed advertises the same direct chain,
**Check for new versions** followed by the wizard's feed source downloads every package,
shows the bridge and applies all intermediate migrations under one maintenance gate, with
one pre-bridge restore point. Intermediate application code is not started; only the
migrations run. A target that declares the installed version can still update directly in
one transaction.

## Restore an update or reinstate its safety copy

After a completed update, **Admin → Server** offers **Restore vX** for the previous
release. The browser asks for the current password, shows the data-loss warning and keeps
a safety copy of the version and data being replaced. A restore is deliberately stepwise:
the selected snapshot must target the running release, so later data cannot be skipped.
After a restore and reload, earlier compatible restore points remain available one at a
time. Because only the active and immediately previous releases stay installed, an older
restore point whose release was pruned opens the update wizard in restore mode: it
downloads that exact signed release from the feed or accepts an uploaded package, verifies
it against the restore point, and then continues to the password confirmation.

**Update history** lists every retained update and restore; an entry targeting the running
version offers the same restore action from there. A completed rollback also exposes
**Reinstate vX** for its retained safety copy. This is a
separate deliberate action that restores the version and data that existed before that
rollback; it records another safety copy of the current state. It is not a package
downgrade and does not bypass the signed-release or current-target checks.

## Recover an interrupted update

An interrupted or failed update blocks further updates until a root operator inspects the
installation. The application may be unavailable, so use the host command:

```bash
sudo /opt/inumio/current/runtime/node \
  /opt/inumio/current/dist/updater/recovery-main.js inspect
```

The report shows the signed current release, service state, health version, whether the
update gate is still held, the durable jobs and any job requiring recovery. It changes
nothing. Inspect the database and uploads separately if the interrupted transaction was
mid-migration.

After deciding that the current release and data are the state to keep, release the gate
and clear that job's recovery block:

```bash
sudo /opt/inumio/current/runtime/node \
  /opt/inumio/current/dist/updater/recovery-main.js \
  resolve <job-id> --confirm
```

The command refuses while the controller still runs a job or the current release does not
verify and become healthy at its signed version. It starts the app if needed, waits for
the expected health version, releases the gate through the normal admission check, marks
the job recovered with operator/time attribution and restarts the controller. It does not
resume the half-finished transaction and does not choose a rollback for you. Use the
browser restore control instead when the current state should be rolled back.

## Operate

```bash
systemctl status inumio.service
systemctl restart inumio.service
systemctl stop inumio.service
journalctl -u inumio.service -n 80 --no-pager
```

The installed release is immutable. Signed releases can be updated after the root
bootstrap above; without it, the installation is fresh-install only. Node security updates
are carried by a new Inumio release; host Ubuntu updates remain the operator's work. The
installer leaves automatic update checks off; an administrator can opt in from
**Admin → Server**, and checking alone never downloads or installs an update.

Production builds also expose a local, socket-only online backup hook for a hosted backup
service: it takes an online SQLite copy and stages uploads under a short file-mutation
fence, and it does not encrypt, send or schedule anything. The socket, its operations and
the security boundary are documented in [docs/backup-hook.md](backup-hook.md).

This release is fresh-install only. It refuses an existing target and does not adopt an
old checkout, an old service or an existing data directory. It has no
automatic uninstall. To remove it manually, first stop and disable the `inumio`,
`inumio-updater` and `inumio-maintenance` units, then remove
`/etc/systemd/system/inumio.service`, `/etc/systemd/system/inumio-updater.service`,
`/etc/systemd/system/inumio-maintenance.service`, `/etc/inumio`, `/opt/inumio`,
`/usr/local/bin/inumio`, `/var/lib/inumio-updater` and the service account, and run
`systemctl daemon-reload`. Delete `/var/lib/inumio` only after confirming that you have a
backup of the database and uploads. The service account default is `inumio`; a custom
install may use another account.

## Limits and safety notes

- Supported target: fresh Ubuntu 22.04 or 24.04 LTS on x86_64, or Raspberry Pi OS / Debian
  12 or 13 on arm64 (aarch64, 64-bit), with systemd. Docker, Kubernetes, musl, 32-bit ARM
  (armv7l), macOS/Windows services, package repositories and unattended upgrades are out of
  scope.
- No default password, demo channel or copied installation data. The public URL is used only
  for the setup link; room invite links use the browser's own origin.
- A plain-HTTP public URL is refused unless `--allow-http` is explicit. `--lan` is the
  explicit trusted-network choice for direct HTTP on all IPv4 interfaces.
- The setup credential is a bearer secret. Treat terminal output like a password; use
  `inumio --new-setup-link` if it may have been copied into a log or chat.
- The archive carries Node and the runtime dependencies, not the operating system. The base
  distribution userland, reverse proxy, TLS, DNS and backups remain host responsibilities.
- The production backup hook is local-only: one Unix socket with fixed operations. It
  does not replace off-host backups.
- This package does not migrate or take over an existing installation.
- The browser updater requires sealed releases. A package built without `--signing-key`
  remains unsigned; the release installer leaves live updates off for it, and the root
  bootstrap refuses it. No release private key is ever accepted from the browser, feed or
  package.
