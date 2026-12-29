# Image optimization — chat uploads and Image Playground

**Status:** implemented. The policy lives in `src/server/image-optimize.ts`, the setting in
`src/server/chat-media.ts`, and the two callers in `src/server/app.ts`.

## The switch

**Admin → Chat → Chat media → Optimize Image Upload Size** is off by default. When it is on,
new images uploaded into chat and new Image Playground generations are considered for
optimization before they are stored. Existing images are never rewritten, and existing upload
URLs stay immutable.

The switch is one boolean in the existing `chat_media` setting. Chat uploads read it for each
upload. Image Playground reads it after ComfyUI returns and before the generated file and its
row are created.

## What gets converted

The target is WebP at quality 80, with high-quality chroma subsampling. When an image is
replaced, its original format and bytes are not kept.

The analysis uses positive photographic signals rather than guessing from whether the image
contains text:

| Source | Longest edge | What counts as the source |
| --- | --- | --- |
| Photographic | at most 2048 px | A capture from the in-app camera, a file whose EXIF names a camera Make or Model, or an Image Playground generation |
| Text-safe | original | Everything else, including screenshots, copied graphics, and files with no camera metadata |

The camera marker is sent by the normal client when it uploads a photo taken through its
camera UI. It is classification, not access control. An image the browser uploads as a file
without camera metadata keeps its dimensions even if it is a photograph; it is still
recompressed if that makes a meaningful saving. The current implementation does not use OCR,
an image classifier, or the prompt to try to detect text.

Generated images can contain lettering, so they use WebP's text encoder preset. Their
resolution is already bounded by the Image Playground workflow limits.

## What “optimized” means

A file is only replaced when the result is at least 16 KiB and 10% smaller. Otherwise the
original bytes are kept exactly. A conversion:

- applies EXIF orientation before any resize;
- never enlarges an image;
- preserves transparency and the colour profile where present;
- strips EXIF, GPS and other metadata;
- changes both the filename extension and the stored MIME type to WebP.

Animated GIF/WebP/APNG, SVG, unreadable input, and formats the server decoder cannot read are
left alone. In particular, the Sharp build used here advertises AVIF but not HEIC as a HEIF
input; a HEIC file that reaches the server is not optimized by this build.

The final stored size is the size used against **Max embed size**, so an image that becomes
smaller can start embedding inline.

## Why there is no browser-side compression

The optimization is deliberately server-side only.

- The admin switch is enforced for every upload regardless of the browser.
- One encoder and one policy produce the same result on desktop, Android, iPhone and iPad.
- The server still has the original when it decides to keep it.
- There is no browser encoder matrix, no WebAssembly, and no CSP change. Safari's canvas
  cannot encode WebP, so a uniform browser-side implementation would have been impossible
  without adding a separate encoder.

The cost is that the original bytes still travel to the server. Upload bandwidth and mobile
data are not reduced. A file rejected by the pre-optimization upload limit is not rescued by
compression.

## Failure behaviour and safety

Optimization is best-effort. A failed conversion leaves the accepted upload or generated image
as it was, rather than failing the operation. The server bounds work with a 100-megapixel input
limit, a 10-second processing timeout, and a two-conversion concurrency limit. A pending
optimization holds only the upload request; the write still happens under the existing
single-file mutation gate.

Image Playground writes the optimized file with the same generated-image id, so its preview,
saved gallery entry, download and Community Gallery share all refer to the same optimized
file. If optimization is skipped, the existing PNG path is used.

## Tests

`tests/image-optimize.test.ts` covers the size and quality policy, camera EXIF detection,
orientation, metadata removal, transparency, and pass-through of animated, SVG, tiny and
unreadable input. `tests/chat-media.test.ts` covers the admin setting, the stored bytes and
dimensions, and the camera marker through the upload route. `tests/image-playground.test.ts`
covers generated and saved Image Playground images.
