# Aperture on phone and tablet — plan and spec

**Status:** proposal for review.
**Design source:** the Aperture boards in [`design/mobile-mockups`](../design/mobile-mockups/index.html) (phone 01, iPad variant).
**Handoff prompt:** [`docs/aperture-handoff.md`](aperture-handoff.md).
**Scope:** the existing Inumio web client on phones and tablets.
**Not in scope:** native apps, Play/App Store work, PWA push/offline, a desktop redesign, dark mode.

The goal is one web client with one DOM and one state model. A `data-layout` attribute on
`<html>` selects the visual presentation — `phone`, `tablet`, or `desktop`. Desktop keeps
its current interface. Phone and tablet get Aperture.

## Before writing code

Please confirm or correct these; the defaults are what I will proceed with.

1. **Support target.** Current and previous major versions of Safari on iOS/iPadOS and
   Chrome on Android; current desktop browsers. Older OS versions are not a support
   target. QA hardware is a Moto G on current Android/Chrome for phone and an iPad Air 3
   for tablet. The iPad Air 3 is older hardware but still supports iPadOS 26, so it can
   be used for real-device tablet QA; use current-device emulation for the newest sizes.
2. **Desktop stays as it is** for this pass.
3. **Phone landing.** I propose the phone opens on the Chats list rather than
   auto-opening a room; deep links to `/channel/...` and `/direct/...` still open directly.
4. **Mockup-only content.** The mockups contain a few things the product does not have
   today. Recommendations below; confirm which to include:
   - *Last-message previews and times* — include. Times already exist; previews need a
     small server addition.
   - *Filter chips (All / Unread / Rooms / Direct)* — optional. Client-side only; I would
     do it after the core layout ships.
   - *The pinned “Ask Inumio” card* — leave the pinned shortcut out for now. “Ask Inumio”
     is an admin-created channel and remains in the normal channels list, like any other
     room. The mockup card is a separate pinned shortcut above the list. If you want it at
     the top in v1, the existing Favorite mechanism already does that; a dedicated
     assistant pin can come later.
   - *The heart reaction shown in the mockup* — leave out. Reactions are not a feature.
5. **Navigation destinations.** Directory and Gallery map to today’s surfaces. The Gallery
   tab opens the private Image Playground, where the existing link reaches the Community
   Gallery; hide the tab if neither is available. Settings opens a small Aperture settings
   hub covering My Account, Active sessions, Admin and Log out, reusing the current actions.
6. **Admin scope.** Make the admin surface usable on a phone (full-screen sheet, forms
   stack, nothing clipped); it does not need a bespoke visual redesign.

## What exists today

The client is a static shell with a large TypeScript entry point:

- `public/index.html` — login, app shell, 20+ modals.
- `public/styles.css` — about 12,900 lines, desktop measured; a 640 px drawer and about
  forty component breakpoints.
- `src/client/app.ts` — about 17,400 lines; rooms, messages, panes, modals and routing.
- Separate pages: `setup.html`, `register.html`, `ai-setup.html`, `not-found.html`,
  `updating.html`; all already collapse to one column at 820 px.
- Static assets are explicitly routed in `src/server/app.ts` (`/styles.css` has its own
  branch); the release packager copies `public/` wholesale.
- Client routing uses History: `/channel/:id`, `/direct/:id`, `/directory`,
  `/image-playground`, `/community-gallery`, `/`.
- Existing `tests/mobile-layout.test.ts` and `tests/tablet-layout.test.ts` mostly assert
  the current drawer/sidebar measurements; `tests/asset-cache.test.ts` covers static
  serving.

Useful facts for this work:

- The root font size is scaled by the page font-size control (`--font-scale`, 100–150%),
  and type is already largely in `rem`. Aperture must use `rem` for text and flexible
  heights so the existing preference still works.
- The room list (`#room-list`) is rendered by `renderRooms()`. It groups Favorites,
  Channels and Direct Messages. `Room` has counts, `lastMessageAt`, favorites and DM
  `otherUser`, but no last-message text. Unread and mention badges already exist.
- The room header has Favorite, Files, Room info, Prune, Notifications, Members, Search
  and Leave actions. Message actions (Edit/Delete/More) are only shown on
  `:hover`/`:focus-within`; that does not work on touch.
- There is no reactions or replies feature in the data model.
- The AI bot is a user named “Inumio”. Rooms can be configured so it answers in them, and
  a room such as “Ask Inumio” is an ordinary admin-created channel — there is no built-in
  assistant room or assistant DM.
- The app currently has no orientation/VisualViewport handling for the shell. The shell
  is fixed and uses `100dvh` with a `100vh` fallback.

## Layout modes and selection

One pure resolver decides `phone`, `tablet` or `desktop`:

| Mode | Rule (roughly) | Examples |
| --- | --- | --- |
| `phone` | width ≤ 700, or height ≤ 480, or touch with short side < 640 | iPhone portrait/landscape, narrow desktop window, tablet Split View third |
| `tablet` | touch, short side ≥ 640, 900 ≤ long side ≤ 1400 | current iPad portrait/landscape (820×1180 / 1180×820); iPad Air 3 (834×1112); 13-inch iPad Pro (~1032×1376); Split View half-width |
| `desktop` | everything else | normal desktop browsers |

Evaluate the tablet rule first, then phone, otherwise desktop, so a 700 px-wide Stage
Manager window on a tablet stays tablet rather than flipping to phone.

Implementation notes:

- Touch is `navigator.maxTouchPoints > 0` or a coarse pointer. A very large touchscreen laptop
  (long side over 1400 px) stays desktop; the device override covers the rest.
- **Do not recompute layout mode from keyboard-driven height changes.** Android can fire
  resize when the keyboard opens; iPad Safari can change the visual viewport. Recompute on
  orientation, window resize when an editable field is not focused / no keyboard is open,
  and on an explicit preference change. Use `visualViewport` for composer/sheet placement,
  not for choosing the mode.
- The tablet breakpoint that shows the room list beside the conversation is width ≥ 980
  (the mockup’s rule). Below that, a tablet is rail + conversation and the room list is an
  overlay.
- Phone layout is one screen at a time even in landscape. Landscape phones get the phone
  structure with compact-height spacing, not the tablet panes.
- A preference is stored per browser in `localStorage` under `inumio.layout`:
  `auto` (default), `phone`, `tablet`, `desktop`. It is per device, like
  `inumio.font-size`, not account state. Toggling it applies immediately; the state
  (room, draft, scroll) is not reloaded. A “Reset to automatic” option is included.
- Phone/tablet mode must be applied before first paint to avoid a flash of the desktop
  layout. Add a small blocking head script (`/layout-boot.js`) that reads the preference
  and sets `data-layout`; the client module keeps it current after load. The boot script
  and the typed resolver implement the same rules; a test runs both against the same
  viewport matrix so they cannot drift.
- A visible Display tab in My Account holds the Layout control and the existing font-size
  control.

## Navigation and information architecture

The mockup’s dock/rail is app navigation. The mapping to existing functionality:

| Aperture control | What it opens |
| --- | --- |
| Chats | Phone: Chats list. Tablet: room list/conversation. |
| Directory | Existing `/directory` pane |
| Gallery | Existing `/image-playground`; its existing switch link reaches `/community-gallery` |
| Settings | New small settings hub: My Account, Active sessions, Admin (if admin), Log out |
| Room row | Phone: pushes the conversation. Tablet: selects it in the conversation pane. |
| Back (phone) | Returns to the Chats list, using history where possible. |
| Rail/list button (tablet portrait) | Opens the room-list overlay |
| Search (Chats header) | Existing global search modal |
| Plus (Chats header) | Existing new-direct-message flow |
| Avatar | Opens the settings hub |
| Bell (tablet rail) | Existing notifications modal |
| Room header Search | Existing in-room message search |
| Room header “…” | New room-actions sheet: Favorite, Files, Room info, Members, Notifications, Prune (when offered), Leave |
| Message “…” / long-press | Existing message actions made touch-accessible |

The user menu, font-size button, top-bar icons and old mobile drawer stay in the desktop
DOM and logic. They are hidden in Aperture mode. New controls call the same functions as
the existing buttons, not simulated clicks on hidden elements.

Phone view state:

- Chats list (top-level; dock visible), conversation (dock hidden), and app panes
  (Directory / Gallery) are separate views. The conversation gets a leading Back button.
- Selecting a room pushes a history entry; browser/hardware back and the Back button both
  return to the list. Direct links still open a conversation, with Back going to the list.
- A room draft, room selection and scroll intent survive rotation and switching panes.

Tablet view state:

- Landscape (≥ 980): rail + room list + conversation, all visible.
- Portrait/narrow (below 980): rail + conversation. The room list is a focus-managed
  overlay, opened by the header control or the Chats tab when a conversation is showing.
  Selecting a room closes it.
- Switching to Directory/Gallery replaces the conversation area; the room list stays in
  landscape. Returning to Chats restores the last open room.

## What the mockups add

| Mockup element | Current product | Plan |
| --- | --- | --- |
| Two-line room rows with preview + time | Time exists; no preview | Add a short plain-text preview to the room list API. Server work in M2. |
| Filter chips | Favorites/Channels/DMs sections only | Client-side; after the core layout |
| Ask Inumio pinned card | “Ask Inumio” is an admin-created channel in the normal list | The channel stays; the pinned shortcut is deferred. Favorite the room if you want it at the top (existing Favorites group). |
| Heart reaction | Not a feature | Out |
| Presence dots in DMs | Presence exists | Include using current DM presence |
| Bottom dock / tablet rail | Top-bar icons + user menu | Build as Aperture chrome mapped above |
| New send button | Current composer sends without an explicit button | Add for touch, using the same submit path |
| Download/attachment cards, AI styling | Attachments and AI messages exist | Restyle within the system |

Room-preview details if approved: the list endpoint gains a truncated plain-text snippet
for the latest non-deleted message (attachment-only messages get “Photo”/“Video”/“File”),
respecting existing room membership. No schema migration. Show the author for group rooms.
Truncate server-side and escape/render as text. Do not include deleted or pruned messages.

## Technical design

### New and changed files

| File | Purpose |
| --- | --- |
| `src/shared/layout.ts` | Pure layout types, thresholds and `resolveLayout` |
| `src/client/layout.ts` | DOM wiring: attribute, listeners, preference, keyboard guard |
| `public/layout-boot.js` | Tiny blocking pre-paint script that sets `data-layout` |
| `public/aperture.css` | Tokens, phone/tablet layouts and restyled components |
| `src/client/app.ts` | Import layout; new nav/view state; display tab; touch actions; room previews rendering |
| `public/index.html` | Aperture nav, Chats header, room actions menu, settings hub, Display tab, viewport-fit |
| `public/{setup,register,ai-setup,not-found,updating}.html` | Boot script, Aperture stylesheet, viewport-fit |
| `src/server/app.ts` | Explicit routes for `/aperture.css` and `/layout-boot.js` |
| `src/server/store.ts`, `src/shared/types.ts` | Optional room-preview field |
| tests | Resolver, boot parity, CSS contracts, asset routes, room previews |
| docs | This plan |

Avoid a second client or duplicate page templates. New Aperture chrome is additive and
hidden on desktop; existing desktop elements are hidden in Aperture. The server routes must
be added because static root files are allow-listed one by one. Release packaging already
copies `public/`, so no release-tool changes are expected.

### CSS approach

- Load `styles.css` first and `aperture.css` second on every page that renders the client
  or auth.
- Scope every new rule under `html[data-layout="phone"]` and/or
  `html[data-layout="tablet"]`. Do not touch desktop rules. The legacy 640 px drawer rules
  stay in place for forced-desktop/fallback use.
- Target modern Safari/Chrome. Current CSS features (container queries, `:has`, `dvh`,
  `@layer`) are available where they simplify the work; still use `rem` for all text and
  flexible heights so the font-size control (150%) still works. Keep a non-glass fallback
  so the interface is readable without backdrop-filter.
- Use tokens (`--ap-*`) for the Aperture palette, radii, glass treatment and type scale.
  Reuse the warning/success/danger colors already used by the app rather than inventing
  new ones.
- The mockup device chrome (status bar, dynamic island, home indicator, device bezel) is
  reference only. Use the real browser viewport, `viewport-fit=cover`, and
  `env(safe-area-inset-*)` for notched phones and iPad home-indicator space.
- Keep blur expensive elements limited to fixed chrome and panels; message bubbles and
  rows should use translucent fills without per-item backdrop blur. Provide a
  `@supports` fallback to solid/opaque surfaces where backdrop-filter is unavailable.
- Respect `prefers-reduced-motion`; no essential information may depend on hover.

### Phone shell

- `.sidebar` becomes the full-screen Chats screen; `.main` holds the conversation or an
  app pane. A view attribute/class on the app controls which is shown. Add a phone Back
  control in the room header.
- New Aperture Chats header (title, plus, avatar, search, optional filters and previews)
  and dock (`Chats`, `Directory`, `Gallery`, `Settings`). Dock is hidden in a conversation.
- New settings hub (a sheet) is the source for My Account, Active sessions, Admin and Log
  out; My Account gains a Display tab. The legacy user menu can remain hidden.
- The old drawer (`#mobile-nav-button`, `#mobile-backdrop`) is hidden in Aperture mode; it
  stays for forced-desktop at narrow widths.

### Tablet shell

- Rail (68 px, brand, four tabs, bell, avatar) + room list panel (330 px) + conversation.
  Use one nav element whose CSS presentation is dock on phone and rail on tablet, so the
  same state and hooks serve both.
- A room-list overlay below 980 px, with a backdrop, focus management and dismissal by
  selection, Escape, or backdrop tap.
- The tablet conversation header keeps Back/rooms, room identity, Search and the room
  actions sheet.

### Conversation

- Restyle existing messages rather than rebuild them: incoming/outgoing bubbles,
  grouping, date dividers, unread divider and jump/mark-read controls, edited/deleted
  states, read receipts, system messages, AI bot messages, attachments (image/video/file),
  markdown/code, mentions and error/retry states.
- Message actions must be reachable without hover (visible affordance or tap/long-press
  with the same menu). Message “Info” and read-by still work.
- Add an explicit touch Send button to the composer; keep the existing keyboard path.
  Composer input gets `enterkeyhint="send"`. Place the composer above the keyboard using
  `visualViewport`; keep the last message visible when the keyboard resizes the view.
- Emoji picker, mention menu and mini-profile popovers position against the visible
  viewport and do not fall off-screen.
- Inputs, textareas and selects use at least 16 px (1 rem) text on phone/tablet so iOS does
  not zoom on focus. This applies to search, auth, admin and composer fields.
- Composer is above safe-area inset; room header and nav are fixed/sticky as designed.
- Use a minimum 44 px hit area for every control; icon-only controls have accessible names.

### Modals and panes

Apply a small set of mobile presentations through CSS/classes rather than rewriting every
modal:

- **Full-screen sheet:** search, new DM, upload/camera, room info, admin, account,
  members/add members, files, prune, sessions, notifications, most settings-related
  modals. Sticky header/actions, scrolling body, safe-area padding.
- **Bottom sheet or compact dialog:** short confirmations (delete/prune/rollback/remove/
  share/force password) and small pickers.
- **Image viewer:** existing full-screen viewer, with safe-area placement and touch-size
  controls.

Audit each modal id in `public/index.html` against those categories. Admin tabs become a
horizontally scrollable tab strip. Image Playground and Directory panes get Aperture
headers and full-width content on phone; the nav dock remains on top-level panes.

### Auth pages

Use the same boot script and stylesheet on `/setup`, `/register`, `/ai-setup`, `/login`
(inside `index.html`), `/updating` and the not-found page. Keep the existing forms and
validation. On phone, the dark marketing rail becomes a compact brand header and the form
gets the full width. On tablet, use a centered card (or the existing two-column layout at
wide landscape if it reads better). The setup progress indicator sits at the top on phone.
Test a complete first-run setup on both devices.

### Routing and state

- Preserve `/channel/:id`, `/direct/:id`, `/directory`, `/image-playground`,
  `/community-gallery`, `/` and existing join links.
- Phone root `/` is the Chats list. A room route opens the conversation. Opening a room
  from the list pushes history; browser/hardware Back and the visible Back control return
  to the list. Handle `popstate` for all of these.
- Tablet ignores the phone list/conversation split with the room list visible; below 980
  it uses the overlay. Rotation, Split View and Stage Manager resizing recompute the mode
  and view without reloading.
- Existing pane functions keep their state semantics; add the minimal view-state helper
  needed to drive the phone screen and restore focus.

### Local data

Layout and font preferences are client-local; no account or server preference is added.
The only possible server data change is the optional room-preview field (additive; no
migration).

## Testing and QA

### Automated

- `tests/layout.test.ts`: resolver matrix (current phone portrait/landscape, current iPad
  portrait/landscape, 13-inch iPad Pro, Android tablet, desktop, narrow desktop, Split
  View), preferences, keyboard guard.
- Boot-script parity: execute `/layout-boot.js` in a VM and compare with `resolveLayout`
  for the same matrix.
- CSS contract tests, in the style of the existing layout tests: Aperture selectors are
  scoped; the tablet sidebar threshold is 980; safe-area and `-webkit-backdrop-filter`
  fallback exist; no desktop selectors are changed.
- Server tests: `/aperture.css` and `/layout-boot.js` are served (including before setup
  is complete), with expected cache headers; `npm run check-secrets` still passes.
- If room previews are included: tests for deleted messages, attachment-only rows,
  truncation, membership isolation and empty rooms.
- Run `npm run typecheck`, `npm test`, `npm run build`.
- A lightweight browser screenshot suite is optional. The project has no browser-test
  dependency today; manual device checks are the primary gate. If we add one, keep it
  dev-only and cover representative phones and tablets, e.g. 393×852, 430×932, 844×390,
  820×1180, 1180×820, 834×1112, 1112×834, 1032×1376 and 1376×1032.

### Real-device matrix

- **Phone (Moto G, current Chrome/Android):** portrait and landscape; keyboard
  open/closed; send, attachments, emoji and mention menus; scroll and jump-to-unread; back
  gesture; search; settings/display; browser chrome; safe areas. This is also the budget
  Android performance check.
- **Tablet (iPad Air 3 on the latest iPadOS it supports; plus current-device emulation):**
  both orientations; Split View half/third and Stage Manager resize; external keyboard
  (focus, Esc, tab order); room-list overlay; rotation mid-draft; VoiceOver and larger
  text; Safari toolbars and scrolling. Keep an eye on blur performance and scrolling.
  Use emulation for current-generation iPad sizes (e.g. 820×1180, 1032×1376).
- **Desktop regression:** standard desktop widths; the existing layout and controls are
  unchanged; existing tests still pass.
- **Auth:** complete setup/login/registration/recovery on both devices.
- **Settings:** layout preference Auto/Phone/Tablet/Desktop, reset, font-size 100–150%,
  persistence across reloads and devices.
- Test over the LAN from the real devices (`HOST=0.0.0.0`); note that notification
  permission and any secure-context features need HTTPS, but the layout itself does not.

## Milestones

Rough sizes, not a calendar commitment.

| Milestone | Work | Exit criteria |
| --- | --- | --- |
| **M0 — confirm** | Settle the decisions above and record the QA script and acceptance checklist. | Support policy and scope confirmed. |
| **M1 — foundation** (S) | Layout resolver + boot script + preference storage; Aperture CSS file and server routes; page links/viewport meta; tests. No visual redesign. | Correct `data-layout` in a viewport matrix; override persists; desktop unchanged; assets/test pass. |
| **M2 — phone core** (L) | Aperture tokens/chrome; phone dock and Chats screen; conversation, composer, send button, keyboard/safe area; room actions; message actions on touch; core sheets; auth pages; Display tab/settings hub; room previews if approved. | Phone conversation and Chats use real data; phone happy path passes on the device; sheets usable; auth flow passes. |
| **M3 — tablet** (M/L) | Rail + room list + conversation; portrait overlay; rotation/Split View; tablet header/actions; QA. | Tablet landscape/portrait flows pass; resize preserves state; no horizontal overflow. |
| **M4 — rest of app** (L) | Directory, Image Playground, Community Gallery, account/sessions/admin, remaining modals, update wizards, error/empty/connection states. | Every existing surface reachable and usable on phone; admin tabs/forms not clipped; no lost functionality. |
| **M5 — release QA** (M) | Accessibility, performance, 150% text, device matrix, docs, release candidate. | Definition of done below; real-device sign-off; desktop regression check. |

Start with M2’s phone Chats + conversation slice as soon as possible — a real-data visual
check on the phone is the fastest way to confirm the mockup translates. Tablet reuses the
same components, so it follows.

## Risks and mitigations

- **Mobile Safari performance and battery.** Limit backdrop blur to chrome and panels, use
  solid fallbacks, and test scrolling on the Moto G and the iPad Air 3. Keep the glass
  treatment bounded; don't let the oldest hardware alone dictate the visual design.
- **Scope creep from mockup extras.** Previews/filters/the Ask Inumio pin/reactions are
  product changes; the table above keeps them separate from the layout.
- **Navigation regressions.** Phone Back, deep links, popstate, rotation and tablet
  overlays touch existing routing. Add routing tests and keep the existing pane functions as
  the source of truth.
- **Single-entry client.** Most work is in the large `app.ts` and `index.html`; use a small
  layout module and central view helpers rather than scattering breakpoint checks.
- **Text scaling.** 150% can clip fixed-height desktop chrome; Aperture heights must be
  flexible, and the QA script must include 150%.
- **Desktop regression.** Scope all Aperture CSS and add a desktop smoke test.
- **Touch-only gaps.** Hover-revealed message actions and menus are easy to miss; audit
  every interaction for a touch path.

## Definition of done

- Phone and tablet layouts match the Aperture direction without a flash of the wrong
  layout; automatic detection works and the per-device override is available.
- A phone user can sign in, browse rooms, open/leave conversations, read/send messages,
  attach files, search, change settings and sign out without zooming, horizontal scrolling,
  hover-only controls or clipped sheets.
- A tablet user gets rail + list + conversation in landscape, rail + conversation with a
  rooms overlay in portrait, and keeps state across rotation and window resizing.
- Text at 100% and 150%, at 320 px width, and with the device's accessibility settings is
  not clipped; touch targets are at least 44 px; all icon buttons have names; focus is
  visible and managed for overlays and screen changes.
- The existing desktop layout is unchanged.
- `npm run typecheck`, `npm test` and `npm run build` pass; new tests cover the layout
  resolver, static routes and any room-preview server change.
- The release includes `/aperture.css` and `/layout-boot.js` and works from a clean
  install.
- The admin-created “Ask Inumio” channel is still present in the normal rooms list (or
  Favorites if favorited); the layout neither hides it nor adds a special pinned card.
- The real-device checklist is signed off on the Moto G and the iPad Air 3, with
  current-device profiles (simulator/emulation) covering newer iPad/iPhone sizes.

## Appendix — Aperture implementation targets

Visual reference: the Aperture boards. Proposed tokens (convert type to `rem`):

- **Canvas:** light blue gradient from `#f5f9ff` to `#e8f1ff`, with soft blue/violet
  radial washes. Ink `#0c1b33`, muted `#5f718a`, hairline `rgba(12,27,51,.06)`.
- **Accent:** Inumio blue `#0163eb`, gradient end `#3f8cff`; presence green `#2de0a5`.
- **Surfaces:** white glass gradients from about 0.5–0.8 alpha, 1 px white borders,
  shadows in the navy family. Fallback: opaque white/very light surfaces.
- **Shape:** panels 28 px, rail 34 px, dock 32 px, composer 28 px, bubbles 20 px with one
  7 px corner, avatars 40–44 px. Phone dock 64 px high; tablet rail 68 px wide; room list
  panel 330 px; tablet list threshold 980 px.
- **Type:** title 32–34 px/760; row names and bubbles 15 px; previews 13 px; meta/times
  11 px; section labels 11 px uppercase tracked; composer and all inputs at least 16 px on
  touch. All in `rem` so the font-size control is respected.
- **Targets and motion:** 44 px minimum hit areas; transitions respect
  `prefers-reduced-motion`; no critical content behind hover.

The mockup frames use a fixed 390 × 844 phone and 1180 × 820 / 820 × 1180 iPad. The
implementation uses the real viewport, browser bars, safe areas and keyboard, so exact
vertical spacing may shift; the tokens, hierarchy and layout structure are the contract.
