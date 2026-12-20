# Inumio

Inumio is a self-hosted chat server and web client ideal for a **LAN or private network**. It runs
as one Node process with SQLite storage, a small browser client, and WebSocket updates. There
is no cloud account, no telemetry, and no email required or used for account access —
accounts use **one-time recovery codes** instead. Run it on your secure server, a trusted LAN,
or behind your TLS proxy; the self-contained release is suited to **air-gapped installs**,
with a **low threat surface** and a **stable and robust** operating model. AI is optional and
uses the engine you configure. Channels, direct messages, presence, read receipts, files,
search, notifications and an administration surface are built in.

**Version:** `0.3.0`.
**Status:** stable release; supported installs remain fresh-install only.

## At a glance

![The Inumio workspace: Inumio Lounge with an in-progress conversation and the Inumio assistant](promo/inumio-workspace.jpg)

A clean look at the workspace.

## Visual walk

The admin flow runs from first-run setup through AI setup, admin screens and updates. The
client flow starts at registration and continues through the account and Inumio Intelligence
features.

| Admin flow — setup to updates | Client flow — registration to AI |
| --- | --- |
| [![First-run administrator](promo/admin/01-install-setup-first-administrator.png)](promo/admin/01-install-setup-first-administrator.png) | [![User registration](promo/client/01-user-registration.png)](promo/client/01-user-registration.png) |
| [![AI setup ready](promo/admin/06-ai-setup-ready.png)](promo/admin/06-ai-setup-ready.png) | [![Gated AI in Ask Inumio](promo/client/05-ai-gated-single-turn.png)](promo/client/05-ai-gated-single-turn.png) |
| [![Update history](promo/admin/16-update-history.png)](promo/admin/16-update-history.png) | [![Every-message AI in Inumio Lounge](promo/client/06-ai-every-message-conversation.png)](promo/client/06-ai-every-message-conversation.png) |

**The admin flow ends at update history. The client flow starts at registration.**

[Browse the full visual walk →](promo/)

## What is here

This repository is the source tree for the application:

- `src/` — server, browser client, shared logic, installer, and assistant integration
- `public/` — the browser shell, stylesheet, standard emoji, sounds, and brand assets
- `migrations/` — numbered SQLite migrations, applied at boot
- `tests/` — the automated suite
- `seed/` — custom-emoji fixture images used by the test suite
- `deploy/` — the development-checkout installer and the release installer
- `docs/install.md` — the operator installation guide
- `promo/` — annotated product screenshots and the full visual walk

This repository is the public release source. The self-contained Linux release package is
built from a clean tagged commit of it and published separately; it is not committed here.
The same signed source feeds the optional browser updater.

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

## Markdown in chat

Messages from people and the assistant render Markdown: headings, emphasis, lists, task
items, blockquotes, fenced code, links and tables with aligned columns. Raw HTML stays
text, and only `http:`, `https:` and `mailto:` targets become links. An administrator can
turn parsing off under **Admin → Chat → Markdown**; messages then show their literal
characters, while bare web addresses stay clickable.

## Assistant and optional services

The assistant is off by default. No AI engine or image-service endpoint is prefilled.
Configure an OpenAI-compatible engine and, if wanted, a web-search provider from
**Admin → AI**. For a source checkout, the same values can be
supplied through `state/ai.env`; [docs/ai-env.example](docs/ai-env.example) lists the
variables. Keep that file private, mode 600, and out of version control. Never commit real
provider keys.

The chat server itself does not need an AI service. Vision, web search, and the assistant
remain disabled until explicitly configured.

Image generation is separate from chat and is off by default. Configure the ComfyUI service
and turn generation on in **Admin → Image Playground**. The camera icon beside the Directory
globe opens the Image Playground: enter a prompt, optionally set a seed (leave it empty for a
random seed), generate, and press **Save** to keep an image in your private gallery. The
admin tab also shows the bundled ComfyUI workflow, model, and generation settings, and sets
the per-user gallery limit.

Images are never generated from chat messages, `/ai` commands, or assistant tools. The
assistant cannot create images; it can still read images when vision is enabled. Each
gallery is private to its owner. Saved images can also be **shared** to the Community
Gallery from the private gallery: sharing publishes a reference to the saved image (not a
copy) and shows its image, prompt, seed, current display name and avatar, and the share
date to every approved member. Each card has a thumbs-up/thumbs-down statistics row with
counts; one member holds one vote per image, and the tallies stay with the image when it is
unshared or taken down, so they remain on the private card and add up again after a
re-share. A share requires confirmation the first time. Owners can
remove their own image from the Community Gallery without deleting the private file, or
delete it permanently; an administrator can take an image down and block re-sharing
without touching the owner's private gallery. The framed-picture icon opens the Community
Gallery page, with server-stored Shuffle, Newest, Oldest and Popular sorting, an unread
hint, and live updates. **Admin → Image Playground** has a separate Community Gallery group for
availability, member sharing, the default sort, the 1–500 published-image limit, and a
moderation list that can allow sharing again. The feature is on by default and nothing is
published until an owner shares it.

## Signed updates and rollback

The release includes an offline-verifiable updater. The fresh-install installer runs the
root updater bootstrap by default (the interactive prompt defaults to yes; pass
`--disable-updates` to keep the installation check-only), wiring the official signed feed so
administrators can install signed releases from the browser. If the feed is unreachable, a
signed package can still be uploaded manually. Updates stop the application behind a
maintenance page, snapshot the database and uploads, run the signed migration path, switch
releases, and restore the previous release automatically if admission fails.
Administrators can manually restore a retained point or reinstate a rollback safety copy.
Automatic checks are off by default; an administrator can enable periodic signed-feed
checks, and Inumio then notifies administrators in the app when a newer release is
available. Checking never downloads or installs anything: the administrator still
reviews the release and confirms the update.

Release packages are built only from this clean tagged source with
`npm run package:runtime` and an offline release key.

## Build, test, and package

```bash
npm run build            # compile the server/client and copy generated assets
npm run typecheck
npm test                 # runs the local secret-pattern check first
npm run package:runtime  # build the Linux x64 release package from a clean tag into ignored release/
```

`npm test` runs entirely locally and does not require a browser. The release packaging
step needs the pinned Node runtime tarball, from its local cache or the official Node
download.

## Installation

The supported deployment path is the self-contained release archive on Ubuntu 22.04 or
24.04 LTS, x86_64, with systemd. The installer asks about the network mode, installs the
service, and prints a one-time browser setup link. No default administrator password is
created.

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

## Project links

- Company: <https://www.inumio.net>
- Infrastructure and hosting: <https://www.inum.io>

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
