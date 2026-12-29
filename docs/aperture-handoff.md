# Handoff — Aperture phone + tablet build

Copy the prompt below into a new session working in the Inumio repository.

```text
You are working in the Inumio repository.

Implement the Aperture phone and tablet layouts for the Inumio web client, following the plan at docs/aperture-mobile.md.

Read first:
- docs/aperture-mobile.md — the authoritative plan/spec. Build in milestone order.
- design/mobile-mockups/renders/aperture.png and aperture-ipad.png — the chosen direction. Use the HTML source in the same folder for detail.
- Existing client: public/index.html, public/styles.css, src/client/app.ts. Static routes and asset serving live in src/server/app.ts.

Settled decisions:
- Direction: Aperture. Phone and tablet get Aperture; the desktop UI stays unchanged for this pass.
- Support target: current and previous major iOS/iPadOS Safari and Android Chrome; current desktop browsers. Older OS versions are not a support target.
- QA hardware: Moto G on current Android/Chrome for the phone; iPad Air 3 (834 × 1112 CSS px, still iPadOS 26-capable) for real tablet testing; use current-device emulation for newer sizes. The iPad Air 3 is older hardware, a test device, not the design target.
- No native apps, app stores, PWA push/offline, or dark mode.
- Ask Inumio is an ordinary admin-created channel and must remain in the normal rooms list. Do not add the mockup's pinned Ask Inumio card now. No reactions or replies features.
- The phone opens on the Chats list; /channel/... and /direct/... deep links still open the conversation directly. Layout auto-selects per device with a per-device override.
- Use the plan's defaults for the remaining content additions: room previews in M2, filters after the core layout. If a product choice blocks progress, ask only then.

Start with M1 (layout foundation), then the phone Chats + conversation slice. Pause and report after that first usable phone slice so I can check it on the Moto G. If it looks right, continue through M2/M3/M4 unless I say otherwise.

Constraints:
- One web client, one DOM, one state model. Do not fork the client or rewrite the desktop UI.
- Scope Aperture CSS under html[data-layout="phone|tablet"]; load it after styles.css. Add /aperture.css and /layout-boot.js to the server's explicit static routes and to all relevant page heads.
- Keep the plan's accessibility bar: 44 px hit targets, 16 px inputs on touch, 150% font-scale support, touch-accessible message actions, safe areas, VisualViewport keyboard handling.
- Preserve existing deep links, pane state, and desktop behavior. Add tests for the layout resolver, boot-script parity, CSS scope, asset routes, and any room-preview server change.
- Run `npm run typecheck`, `npm test`, and `npm run build` before reporting.

Report back with: what changed, test results, what is still open, and any device-specific observations. Do not start with the deferred Ask Inumio pin or reactions.
```
