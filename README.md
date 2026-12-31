# Inumio

> **Live demo — try it now at [www.inum.io](https://www.inum.io)**

Inumio is a self-hosted chat server and web client ideal for a LAN or private network. Your
data stays on your equipment, not someone else’s infrastructure. It requires very  little
hardware. Load tested with 200 concurrent active members resulted in a peak 48% utilization 
of a 2 vCPU / 2 GB RAM / 40GB SSD virtual machine. Run it on a server, your desktop, and old 
laptop- pretty much anything. Raspberry Pi 4/5 (64-bit, arm64) is supported since 0.3.1.

There is no cloud account, no telemetry, and no email required or used for account access —
Lost Passwords use **one-time recovery codes** instead of email. The self-contained release 
is suited to **air-gapped installs** compatible with a **low threat surface** and a **stable and robust** 
operating model. AI is optional and uses the engine you configure. Channels, direct messages, 
presence, read receipts, files, search, notifications and an administration surface are built in.

**Version:** `0.4.0-rc.23`.
**Status:** release candidate

## At a glance

**Chat first** — the stand-alone workspace, with local AI and image generation optional.

![Inumio 0.4.0-rc.5 — chat first](promo/01-chat-first.png)

**The assistant lives in the room** — room memory, per-room modes and Markdown answers.

![Inumio 0.4.0-rc.5 — the assistant lives in the room](promo/02-assistant-in-the-room.png)

**Project assets, without the cloud** — Image Playground and the public workspace gallery.

![Inumio 0.4.0-rc.5 — project assets](promo/03-project-assets.png)

**No email. No cloud account. People you approve** — approval before sign-in and one-time
recovery codes.

![Inumio 0.4.0-rc.5 — people you approve](promo/04-people-you-approve.png)

**Signed updates, with a way back** — feed or manual package, review and restore.

![Inumio 0.4.0-rc.5 — signed updates](promo/05-signed-updates.png)


## Run from source

Node 22.5 or newer is required.

```bash
npm ci
npm run build
INUMIO_ADMIN_PASSWORD='choose-a-long-password' npm run seed   # local demo database
npm run start                                                  # http://127.0.0.1:3300
```

`npm run seed` is for a local demonstration database only. It refuses an installation that
has already completed the browser setup flow. A deployed installation uses the release
installer described in [docs/install.md](docs/install.md).

For a development loop:

```bash
npm run dev
```

The process listens on `127.0.0.1:3300` by default. Set `HOST` and `PORT` to change that.

## Sign-in and optional passkeys

Username and password sign-in stays the default way into a workspace. After signing in,
open **My Account → Password & recovery → Passkeys** to register a passkey on the
current device. The sign-in page then offers **Sign in with a passkey**, so a fingerprint,
face or security key can open a session without typing the password; the password keeps
working and is still required to add or remove a passkey. Browsers that support passkey
AutoFill can also offer the saved passkey directly in the username field; selecting it
signs in without the password or the button.

When public registration is enabled, the registration form also offers an optional
**Add a passkey** step. The credential waits with the pending registration and starts
working only after an administrator approves the account; declining the request discards
it. The first-run setup wizard offers the same optional passkey creation while the
administrator account is being created.

Passkeys need an HTTPS domain name, or `http://localhost`; browsers do not accept a raw
IP address as the WebAuthn relying-party id. The button stays hidden on a plain-HTTP LAN
address. The installer writes `INUMIO_PUBLIC_ORIGIN` into the service environment for the WebAuthn origin;
unusual reverse-proxy layouts can also set `INUMIO_WEBAUTHN_RP_ID` and
`INUMIO_WEBAUTHN_ORIGIN`. Changing your own password keeps your passkeys, while a
recovery-code sign-in, an administrator password reset, or account deletion retires them.

## Assistant and optional services

Configure an OpenAI-compatible engine and, if wanted, a web-search provider from
**Admin → AI**. For a source checkout, the same values can be
supplied through `state/ai.env`; [docs/ai-env.example](docs/ai-env.example) lists the
variables. Keep that file private, mode 600, and out of version control. 

The chat server itself does not need an AI service. Vision, web search, and the assistant
remain disabled until explicitly configured.

Image generation is separate from chat and is off by default. Configure the ComfyUI service
and turn generation on in **Admin → Image Playground**. The camera icon beside the Directory
globe opens the Image Playground: enter a prompt, optionally set a seed (leave it empty for a
random seed), generate, and press **Save** to keep an image in your private gallery.

The admin tab edits the one saved workflow rather than showing a fixed one: refresh the
checkpoint, VAE, sampler and scheduler lists from ComfyUI, choose a checkpoint and read its
model family and native size, apply the suggested settings for that family, pick a resolution,
and set steps, CFG, denoise, clip skip, negative prompt and timeout. **Test generation** runs
one image with the saved configuration and stores nothing. Members see an **Advanced** panel
with the same knobs bounded by what the administrator configured; their choices are remembered
in their own browser and can be reset. Only Stable Diffusion 1.5 and SDXL checkpoints can
generate — a Flux or SD 3 checkpoint is listed and explained, not silently attempted. The tab
also sets the per-user private gallery limit. See
[docs/image-workflows.md](docs/image-workflows.md).

**Admin → Chat → Chat media** has an off-by-default **Optimize Image Upload Size** switch
that also covers new Image Playground generations. When worthwhile, it converts new chat
images to WebP at quality 80 and limits camera and camera-metadata photographs to 2048 px
while leaving screenshot resolution alone. The conversion is best-effort, server-side, and
runs before the file is stored. See [docs/image-optimization.md](docs/image-optimization.md).

Each gallery is private to its owner. Saved images can also be **shared** to the Community
Gallery from the private gallery: sharing publishes a reference to the saved image (not a
copy) and shows its image, prompt, seed, current display name and avatar, and the share
date to every approved member. 

The framed-picture icon opens the Community Gallery page, with server-stored Shuffle, Newest, 
Oldest and Popular sorting, an unread hint, and live updates. **Admin → Image Playground** has a 
separate Community Gallery group for availability, member sharing, the default sort, the 
1–500 published-image limit, and a moderation list that can allow sharing again. The feature 
is on by default and nothing is published until an owner shares it.

## Signed updates and rollback

The release includes an offline-verifiable updater. The fresh-install installer runs the
root updater bootstrap by default (the interactive prompt defaults to yes; pass
`--disable-updates` to keep the installation check-only), wiring the official signed feed so
administrators can install signed releases from the browser. If the feed is unreachable, a
signed package can still be uploaded manually. Updates stop the application behind a
maintenance page, snapshot the database and uploads, run the signed migration path, switch
releases, and restore the previous release automatically if admission fails.
The updater keeps the active release and the one the instance was serving before it, plus
the three newest update restore points and the newest rollback safety copy. Administrators
can restore a retained point or reinstate a rollback safety copy; if an older restore
point's release was pruned, the update wizard downloads that exact signed release from the
feed or verifies an uploaded package before continuing the restore.
Automatic checks are off by default; an administrator can enable periodic signed-feed
checks, and Inumio then notifies administrators in the app when a newer release is
available. Checking never downloads or installs anything: the administrator still
reviews the release and confirms the update.

## Installation

The supported deployment path is the self-contained release archive on Ubuntu 22.04 or
24.04 LTS (x86_64), or Raspberry Pi OS / Debian 12 or 13 (arm64, 64-bit), with systemd.
The installer asks about the network mode, installs the service, and prints a one-time
browser setup link. No default administrator password is created. On a 2 GB Raspberry Pi 4
pass `--max-heap 768` to the installer.

Read [docs/install.md](docs/install.md) before installing. It covers requirements, the
network choices, the setup flow, service operation, and the limits of this release.
The supported release is fresh-install only.

## Security and data

- No default password and no unauthenticated first-run takeover.
- `state/`, `uploads/`, `*.env`, databases, and logs are ignored by Git.
- Provider keys can be supplied from the environment or saved write-only from **Admin → AI**.
- The browser UI and API never return saved provider keys.
- Session cookies are HttpOnly; use the installer's URL/reverse-proxy choices for TLS.

If you find a security problem, contact the Inumio maintainers privately rather than
opening a public issue with exploit details.

## Online backup hook

In production builds the server also exposes a local, socket-only snapshot hook
for the hosted backup service. It takes an online SQLite copy and stages
write-once uploads under a short file-mutation fence; it does not encrypt or
send anything. The socket, its operations, the update-gate refusal, and the
security boundary are documented in [docs/backup-hook.md](docs/backup-hook.md).

## License

Inumio is licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) and
[NOTICE](NOTICE).

## Third-party material

The standard emoji artwork and metadata, notification sounds, font, and runtime
dependencies retain their own licences and notices. The relevant notices are beside the
assets under `public/` and in the generated release package. Inumio does not include
third-party chat-server code.

## Development notes

The source tree is intentionally small: TypeScript, plain CSS, no front-end framework and
no ORM. SQLite is accessed through Node's built-in SQLite binding.
