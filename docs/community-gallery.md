# Community Gallery — product specification and implementation plan

**Status:** approved for implementation. This document specifies the work; it does not
implement it.

## Product position

"Public" here means **everyone approved to use this Inumio**, not the internet. Inumio has
no email-verification or separate trust flag: members only exist after an approved
registration, and pending applicants have no session. An active approved account is a
"verified member", and that boundary is enforced on every request.

Sharing publishes a **reference** to a saved private image, not a copy. One private image
can have one Community Gallery contribution. The card always shows the image's current
title details and its owner's current display name and avatar; an image is never shown
under a stale identity. There is no anonymous URL or copy-link action in this release.

Two rules decide who controls what:

- **The owner controls the source file.** An owner can unpublish an image or delete it
  permanently. An administrator can take an image down without reaching into the owner's
  private gallery and destroying the file.
- **An administrator's take-down sticks.** It also blocks the owner from immediately
  re-sharing that image. A plain unpublish would let a moderated image reappear with one
  click.

The gallery is enabled by default, with member sharing enabled, "Newest" as the default
sort, and a limit of 200 published images. All four are administrator-controlled. Nothing
is published until its owner explicitly shares it, so enabling the feature does not expose
existing private galleries.

## Experience

### Entry point and unread hint

Add a framed-picture/gallery icon immediately to the right of the camera in the top bar,
using the same icon-button and active-page treatment as the camera and Directory. It opens
a real page at `/community-gallery`, with browser history and direct-load support — not a
modal.

Use the Directory's existing "has new" visual treatment: a dot plus an accessible name such
as "Community Gallery, new images", not a numeric badge. The hint appears when there are
published contributions newer than this member's last viewing that they did not publish
themselves. It is per account, survives across browsers and sessions, does not count an
owner's own share, and does not count withheld, unpublished, or deleted images.
Contributions that existed before a new account was created are not "new" for that account.

The page marks images seen only after it has successfully rendered them and the page is
actually visible and focused. A new arrival while the member is looking at the page becomes
seen; one arriving in a background tab does not. A read on one device clears the hint on the
member's other live sessions. A failed load never advances the marker.

### Private gallery

Saved image cards in both the recent section and the full private gallery gain **Share**.
Unsaved generation results and unsaved previews do not. The control reflects three states:

- **Share** — available when the gallery is enabled, this member may contribute, the image
  is saved, and it is not administration-blocked.
- **Shared** — a status plus a way to open the gallery or remove this image from it. Removing
  from the gallery keeps the private image.
- **Hidden by an administrator** — no re-share control. The private image can still be opened
  or permanently deleted.

The first share opens a short confirmation that names the Community Gallery as the only
destination and states exactly what becomes visible: the image, prompt, seed, member name,
and share date. That is important because prompts can contain information the owner did not
realize they were making visible. Sharing is then a direct publication; no destination
picker and no external-link concept.

The existing private-gallery **Remove** remains a permanent delete. When the image is
published, that confirmation must additionally say that the image will disappear from the
Community Gallery. This is a different action from removing it from the gallery while
keeping the private image.

### Gallery page and cards

The page has a compact header, an image count, the sort control, and a responsive grid. Each
card contains:

- the image, opening in the existing image viewer;
- the contributor's avatar and current display name;
- the full prompt, with a readable truncation and accessible full text;
- the seed;
- the date it was added to the Community Gallery, not its generation date;
- a Download action for every viewer;
- Remove for the owner and for administrators.

Images are lazy-loaded, prompt text is rendered as text, and actions remain usable by
keyboard and at narrow widths. A missing image file shows a non-broken placeholder instead
of an endless loader.

The empty state explains that nobody has shared an image and offers a route to the member's
own gallery when they can contribute. Loading, network error with Retry, and "gallery
unavailable" states are separate. New and removed items update live without a full page
reload.

### Voting and popularity

Every Community Gallery card has a small statistics row with a thumbs-up icon and count
and a thumbs-down icon and count. A signed-in member may hold one vote per image: clicking
the other thumb switches it, and clicking the active thumb clears it. The images' tallies
belong to the image rather than to one publication. Unsharing or an administrator's
take-down hides the public card but keeps the statistics row visible on the owner's private
card; sharing the image again resumes the same contribution, and later votes add to the
existing totals. Deleting the private image removes its votes with it.

### Sorting

The page has a four-way control: **Shuffle (random)**, **Newest**, **Oldest**, and
**Popular**. The selected mode is stored against the member on the server, not in a browser,
so it follows that account between sessions and devices. Choosing a mode explicitly pins
it, even if it matches the installation default. Members with no saved choice inherit the
current administrator default; changing that default never overrides somebody's explicit
choice.

"Newest" and "Oldest" order by the Community Gallery added date, with a stable tie-break.
"Popular" orders by the image's net score (thumbs up minus thumbs down), with the newest
added date as the stable tie-break.
Shuffle randomises when the page is opened or when the member chooses Shuffle again through
a small **Reshuffle** affordance. It does not reshuffle on every live update or redraw:
existing cards keep their positions and newly arriving cards are inserted without moving the
others. The saved preference is the mode, not a particular random order.

### Removal, moderation, and permanent deletion

The Remove button opens a house-style alert dialog containing the image and concise
consequences. Actions depend on the relationship to the image:

| Viewer | Safe action | Destructive action |
| --- | --- | --- |
| Owner | Remove from Community Gallery; private copy and file stay | Delete permanently; removes the private image, the public contribution, and the file |
| Administrator who is not the owner | Remove from Community Gallery and block re-sharing; the owner's private copy stays | None |
| Administrator who is also the owner | Same as owner | Same as owner |

For an owner, the dialog offers the two requested choices. Cancel is the initial focus; the
destructive action is visually distinct and states that the image disappears from both
galleries and cannot be recovered. For an administrator acting on somebody else's image, the
dialog states that the owner's private copy is unchanged and that the owner cannot share it
again until an administrator allows it.

An administrator's routine Remove is deliberately not a way to hard-delete somebody's
private source file. Durable take-down plus owner-only deletion protects the promise that
private galleries are private, while still giving moderation a lasting result. An
administrator who needs to remove the account and all of its images already has the
separate, explicit account-deletion path. If hard deletion by an administrator is required
later, it should be a separately named, confirmed, audit-recorded power — not a second
button in this dialog.

A blocked contribution leaves the public page immediately. The owner sees its blocked state
in the private gallery, and an administrator can allow sharing again from the settings tab.
Allowing sharing does **not** publish it again; the owner must choose to share it anew. That
prevents an administrator from accidentally making a removed image public.

An owner deleting from the public dialog uses the existing private-image deletion path, so
the file is removed once and all publication and moderation records go with the image.
Deletions are idempotent from the user's point of view: an already-removed card resolves
cleanly and the page refreshes rather than reporting a contradictory failure.

### Admin → Image Playground

Add a separate **Community Gallery** control group within the existing tab, with its own Save
action and status line so changing it never risks saving half-edited ComfyUI settings:

- **Available** — hides the icon and page and blocks public reads, downloads, and shares when
  off; all contributions, blocking records, and preferences are retained.
- **Members may share** — blocks new member shares while leaving existing cards visible.
  Administrators can still share their own images.
- **Default sort for members without a choice** — Shuffle, Newest, Oldest, or Popular.
- **Maximum published images** — a bounded gallery (1–500, default 200). Lowering it never
  deletes existing cards; it only blocks new shares until there is room. Administrators are
  subject to the limit too.

Below the group, a compact **Removed for moderation** list shows blocked contributions with a
thumbnail, contributor, original share date, and who/when removed. It offers **Allow sharing
again**, which releases the block without republishing. This list is needed so a take-down
can be undone deliberately. It does not expose the rest of anyone's private gallery.

Changes take effect on the server immediately after save. Turning the feature off closes an
open gallery page for members; other changes apply to new shares or on the next page load,
avoiding a sudden reorder while somebody is reading.

## Data, interfaces, and live behavior

Use the existing conventions: a numbered SQLite migration, a small domain module over `db`,
JSON settings in `app_settings`, session-based authorization, and WebSocket invalidation.

### Data

- `community_gallery_items` — one row per image ever shared: contribution id, unique image id
  referencing the private image with cascade deletion, state (`published`, `unpublished`,
  `blocked`), current `added_at`, unpublish/block timestamps, and the blocking administrator.
  Owner is derived from the image, not duplicated. The unique constraint enforces one public
  contribution per image; a transaction handles share/block/unshare races.
  - Sharing a never-shared image creates the row as published.
  - Owner removal sets it unpublished; sharing again republishes the same contribution with
    a new added date.
  - Administrator removal sets it blocked from either published or unpublished state, so an
    administrator's action still holds if the owner unshares concurrently.
  - Releasing sets it unpublished, never published.
  - Image deletion cascades through all of this.
- `community_gallery_preferences` — member id and an explicit sort mode.
- `community_gallery_views` — member id and a server-issued viewing marker. Use the listing
  snapshot the member actually rendered, not a client clock, so an item arriving during the
  load remains unread.
- Settings live in their own `app_settings` record, validated independently of image-generation
  settings.

### Server API

Authenticated and permission-checked endpoints cover status/hint, the published listing,
share, owner withdrawal, sort preference, marking seen, inline image content, and download.
Separate administrator endpoints manage settings, blocking, release, and admin-only previews
of blocked images. The existing private-image DELETE supplies permanent deletion; it gains
awareness of publication so the response and cleanup are correct. Private gallery responses
gain the image's share/block state for the owner.

Public payloads carry only what a card needs: contribution id, image URLs, prompt, seed,
added date, current public profile fields, and viewer capability flags. They omit filesystem
names, paths, email addresses, owner private data, and generation internals. The image
content and download routes recheck account, feature availability, and current published
state on every request; hiding a card client-side is never the control. Download returns the
original bytes as an attachment with a safe generated filename, correct MIME, `nosniff`, and
`private, no-cache` responses with ETag / Last-Modified validators. Browsers keep the bytes
and revalidate them before reuse, so a repeat view answers 304 instead of resending the
image while withdrawal, blocking or expiry still takes effect on the next request.

### Live behavior

A generic gallery-changed event makes open clients refresh their list and hint, and also
communicates availability changes. Seen-state and sort-preference changes sync to the same
account's other sessions. Events carry no image bytes or private data. Reconnection refreshes
from the server, so a dropped message only delays a hint, never changes permissions.

## Implementation slices

1. Migration, domain store, settings, shared types, and store-level tests. Include upgrade and
   cascade behavior.
2. Authenticated/public APIs, administrator APIs, content serving, authorization, event types,
   and the owner-deletion integration. Extend the server routes in `src/server/app.ts` and the
   event union in `src/shared/types.ts`.
3. Shell/navigation/page rendering and private-gallery Share states in `public/index.html`,
   `src/client/app.ts`, and `public/app.css`, including the modal and responsive treatment.
4. Sort persistence, unread marker, live refresh, administrator group, and moderation list.
5. Update the image-sharing paragraph in `README.md`, then run typechecking, the existing
   suite, and manual keyboard, desktop, and narrow-screen checks.

Integration tests should cover two members plus an administrator: own-image sharing only,
rejection of unsaved previews, member isolation and no anonymous access, download and
revoked-content behavior, sort independence, unread rules including own and pre-existing
images, administrator blocking surviving unshare and requiring owner re-share after release,
owner permanent deletion removing the file and every record, settings defaults and overrides,
cap behavior, and account deletion removing public cards. UI checks should verify icon
placement and hint parity with Directory, modal focus and consequences, no HTML injection
through prompts, and no hidden download on mobile.

Out of scope for this increment: external or anonymous share links, copies/snapshots of
images, sharing chat uploads, captions, comments, search, pagination, per-image read
state, report queues, and administrator hard deletion of another member's private image. The
published-image limit keeps the single-page listing bounded without introducing pagination.
