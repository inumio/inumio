# Inumio promo images

Inumio is a self-hosted team chat ideal for a **LAN or private network**: one process, one SQLite
file, no cloud account, no telemetry, and no email required or used — accounts use
**one-time recovery codes** instead. Run it on a trusted LAN or behind your TLS proxy; the
self-contained runtime is suited to **air-gapped installs**, with a **low threat surface**
and a **stable and robust** operating model. AI is optional and uses the engine you
configure.

Meet Inumio:

- [Admin flow](#admin-flow)
  - [Install and first-run setup](#install-and-first-run-setup)
  - [AI setup](#ai-setup)
  - [Admin screens and room-based AI config](#admin-screens-and-room-based-ai-config)
  - [Updating](#updating)
- [Client flow](#client-flow)
  - [User registration](#user-registration)
  - [Account and AI features](#account-and-ai-features)
- [Using these images in the front-page README](#using-these-images-in-the-front-page-readme)
- [Credits and illustrative content](#credits-and-illustrative-content)

## Admin flow

The admin path starts at the first-run setup and ends with the update history. The top-level
README can embed any of these files independently.

### Install and first-run setup

**01 · First-run administrator**  
The first-run setup creates the first administrator without an email step.

![First-run administrator](admin/01-install-setup-first-administrator.png)

**02 · Review and finish**  
Review the administrator, starter channel and defaults before the one atomic finish.

![Review and finish](admin/02-install-setup-review-and-finish.png)

**03 · Setup ready**  
The workspace is ready. AI stays optional until the admin connects an engine.

![Setup ready](admin/03-install-setup-ready.png)

### AI setup

**04 · Connect the engine**  
Point Inumio at an OpenAI-compatible engine on the admin's LAN or secure server. The key is
write-only and masked in the capture.

![AI setup — connect](admin/04-ai-setup-connect.png)

**05 · Name the agent**  
The assistant gets one identity and `@handle`, with optional mention aliases.

![AI setup — name the agent](admin/05-ai-setup-agent.png)

**06 · AI ready**  
The engine, agent and vision settings are confirmed. Room-level gating is next.

![AI setup — ready](admin/06-ai-setup-ready.png)

### Admin screens and room-based AI config

**07 · Admin rooms**  
The room board the admin uses to create and manage channels and membership.

![Admin rooms](admin/07-admin-rooms.png)

**08 · Room-based AI config — gated**  
The Room info modal sets this room's AI to **On / Only when mentioned**. This room-based
configuration modal is separate from the Admin pages around it.

![Room-based AI config — gated](admin/08-room-based-ai-config-gated.png)

**09 · Room-based AI config — every message**  
The Room info modal sets Inumio Lounge to **On / Every message**.

![Room-based AI config — every message](admin/09-room-based-ai-config-every-message.png)

**10 · Admin users**  
The approval queue and account management.

![Admin users](admin/10-admin-users.png)

**11 · Custom emoji**  
The admin's custom emoji library and editor.

![Custom emoji](admin/11-admin-emoji.png)

### Updating

**12 · Update overview**  
Admin → Server is where the update flow starts.

![Update overview](admin/12-update-overview.png)

**13 · Review the update**  
The verified plan is shown before installation.

![Update review](admin/13-update-review.png)

**14 · Update success**  
The green success screen after the update completes.

![Update success](admin/14-update-success.png)

**15 · Rollback**  
The restore-previous-version confirmation and its data-rollback warning.

![Update rollback](admin/15-update-rollback.png)

**16 · Update history**  
The recorded update, rollback and reinstatement jobs.

![Update history](admin/16-update-history.png)

---

**Breakpoint:** the admin flow ends here. The client flow starts with registration.

## Client flow

The client path starts at User Registration, then continues through the account and Inumio
Intelligence features a member sees.

### User registration

**01 · User registration**  
The client signs up with a name and username; no email is required.

![User registration](client/01-user-registration.png)

**02 · Recovery codes**  
Ten one-time recovery codes are generated in the browser. The mockup capture redacts the
codes.

![Registration recovery codes](client/02-registration-recovery-codes.png)

**03 · Awaiting approval**  
The account is saved, but no sign-in is possible until an administrator approves it.

![Awaiting approval](client/03-registration-awaiting-approval.png)

### Account and AI features

**04 · User account**  
The member's profile, status, presence and security controls in My Account.

![User account](client/04-user-account.png)

**05 · Gated single-turn AI**  
In Ask Inumio, the room is set to **Only when mentioned**. The client addresses `@Inumio`
and gets one direct answer.

![Gated single-turn AI](client/05-ai-gated-single-turn.png)

**06 · Every-message conversation**  
In Inumio Lounge, the room is set to **Every message**. Inumio answers ordinary prompts
without a mention and remembers the conversation; the final answer compares the 90- and
60-minute plans.

![Every-message conversation](client/06-ai-every-message-conversation.png)

## Credits and illustrative content

These are real Inumio 0.3.0-rc.2.11 screens from an illustrative workspace. The workspace
name, people, messages and personas are fictional. AI answers are real assistant output
from that setup.
