# Inumio product highlights

Five annotated slides for the Inumio 0.3.0 release.

Inumio is a stand-alone, self-hosted team chat workspace first. It runs as one Node process
with one SQLite file, has no cloud account, no telemetry and no email requirement, and is
suited to trusted-LAN, TLS-proxied and air-gapped installs. Local AI and Image Playground
are optional connections, not dependencies. A medium-sized team fits on 2 vCPU, 2 GB RAM and
40 GB of storage; a Raspberry Pi release is planned for 2027.

No internet connection is needed for the core workspace. Live-update checks and optional web
search are the only features that reach out; a signed update package can also be installed
manually.

- [Chat first](#chat-first)
- [The assistant lives in the room](#the-assistant-lives-in-the-room)
- [Project assets, without the cloud](#project-assets-without-the-cloud)
- [People you approve](#people-you-approve)
- [Signed updates, with a way back](#signed-updates-with-a-way-back)
- [Credits and illustrative content](#credits-and-illustrative-content)

## Chat first

**Your network. Your team. Your AI. Your images.**

The workspace as a chat product first: no AI, image service or internet connection is
required. Local AI and Image Playground are optional. The same screen carries the
one-process/SQLite story and the optional-internet benefits.

![Inumio 0.3.0 — chat first](01-chat-first.png)

## The assistant lives in the room

**Turn it on per room. It remembers the conversation and answers in Markdown.**

The assistant reads the room's conversation, answers when mentioned or on every message, and
renders usable Markdown tables and lists. A local OpenAI-compatible engine keeps AI on the
same network; a remote provider is optional.

![Inumio 0.3.0 — the assistant lives in the room](02-assistant-in-the-room.png)

## Project assets, without the cloud

**Work or play. Type a short prompt; Image Playground makes a royalty-free asset.**

Image Playground is Inumio's built-in image-generation sandbox. A short prompt and an
optional seed produce a project asset inside the workspace. Saved images stay private until
the owner shares them; the workspace Community Gallery is public to everyone approved in the
workspace, with votes and Popular sorting.

![Inumio 0.3.0 — project assets](03-project-assets.png)

## People you approve

**No email. No cloud account. People you approve.**

Accounts use a name and username, never a required email address. An administrator approves
the request before sign-in, and recovery uses one-time codes rather than a mail server.

![Inumio 0.3.0 — people you approve](04-people-you-approve.png)

## Signed updates, with a way back

**Install from the signed feed or upload a package. Review it, confirm with your password,
and keep the old release within reach.**

The updater offers the signed feed or a manual signed package, verifies the release, and
keeps a restore path. An administrator reviews and confirms the update. A failed admission
restores the previous release automatically.

![Inumio 0.3.0 — signed updates](05-signed-updates.png)

## Using these images in the front-page README

The top-level README embeds the first slide as the hero image and lists all five highlights.
Each file can also be embedded independently; all five are 1600 × 1000 PNGs at the repository
`promo/` root.

## Credits and illustrative content

These are real Inumio screens from an illustrative workspace on the 0.3.0 line. The
workspace name, people, messages, avatars, prompts and generated images are fictional. AI
answers are real assistant output from that setup. The update-wizard base on the
signed-updates slide is an earlier capture from the 0.3.0 line; its version and check-time
labels are left as captured.
