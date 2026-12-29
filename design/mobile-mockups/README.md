# Inumio mobile UI directions

Three static design directions for a dedicated mobile layout, rendered at the real
iPhone viewport (390 × 844). Each board shows a rooms screen and a conversation;
all three share the same information architecture and Inumio identity (brand blue,
Inter, presence green, Ask Inumio pinned).

| Direction | Personality | Best for |
| --- | --- | --- |
| **01 Aperture** | Light, frosted, floating dock | A premium, current iOS feel |
| **02 Paper** | Flat, editorial, zero shadows | Calm and distinctly self-hosted |
| **03 Nightshift** | Dark, saturated, glow accents | The strongest "chat app" read |
| **Aperture on iPad** | Same glass, reflowed for tablet | Rail + room list + conversation in landscape; portrait keeps the rail and gives the conversation the full width |

## Files

- `renders/aperture.png`, `renders/paper.png`, `renders/nightshift.png` — concept boards
- `renders/<direction>-home.png`, `renders/<direction>-chat.png` — 390 × 844 screens
- `renders/aperture-ipad.png` — tablet board (landscape + portrait)
- `renders/aperture-ipad-landscape.png`, `renders/aperture-ipad-portrait.png` — 1180 × 820 and 820 × 1180 screens
- `aperture.html`, `paper.html`, `nightshift.html` — phone source mockups
- `aperture-ipad-board.html`, `aperture-ipad.html` — tablet board and screen source
- `shared.css`, `<direction>.css`, `chrome.js`, `icons.svg` — shared board/phone chrome
- `render.sh` — re-renders everything with headless Chromium

## Renders

Open the HTML files through a local server from the repository root (the font and icon sprite use absolute paths):

```bash
python3 -m http.server 8765 --directory .
# http://127.0.0.1:8765/design/mobile-mockups/aperture.html
```

Add `#home` or `#chat` to a concept URL to render a single 390 × 844 screen.
`./render.sh` writes every board and screen into `renders/`.

These are visual directions, not implementation specs: copy, identities and
attachments are illustrative, and the screens are static.
