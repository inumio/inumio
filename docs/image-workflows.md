# Image Playground workflows — how one configuration is chosen, checked and run

**Status:** implemented. This document describes the shipped behaviour; the code lives in
`src/image-playground/`, the shared contract in `src/shared/image-playground.ts`, and the
routes in `src/server/app.ts`.

## Product position

Image generation talks to a separate ComfyUI service. Nothing about that service is baked
into the app any more: the checkpoint, the VAE, the resolution, the sampler, the scheduler,
the step count, the CFG, the denoise, the negative prompt, the clip skip and the timeout are
**one saved configuration** that an administrator edits in **Admin → Image Playground**.

Three rules hold the whole feature together:

- **One active configuration.** There is no list of presets to switch between. The saved
  profile is what members generate with, and the admin tab edits that one profile. The
  profile's `label` is what appears on generated images and in the playground header, so an
  administrator can rename it without touching the numbers.
- **Requests never name a graph.** A generation may only use a workflow graph that ships in
  this build (`src/image-playground/templates/*.json`). A browser, a member, or a saved
  profile can pick one of those ids by name, but can never point at a path or upload a graph.
- **Nothing is applied silently.** A refresh that fails is reported, not swallowed into an
  empty dropdown. A recommendation is a suggestion the administrator applies with a click. A
  member's override is remembered for that browser only, and says so. A value that cannot be
  honoured is refused with the field named and the range stated — never clamped away.

SD-family only. The bundled graph is a Stable Diffusion 1.5 / SDXL txt2img graph. A Flux or
SD 3 checkpoint can be selected and is described honestly — the editor says it needs a graph
this build does not ship and generation with it stops with that explanation instead of
producing a corrupted image.

## The administrator's editor

The workflow card is a live editor for the saved profile, not a read-only dump.

**Model list.** *Refresh models* reads ComfyUI's own node definitions
(`/object_info/CheckpointLoaderSimple`, `VAELoader`, `KSampler`, `EmptyLatentImage`) and turns
them into the checkpoint, VAE, sampler and scheduler lists, plus the numeric ranges each node
advertises. Every dropdown is built from those lists. A saved value that the server no longer
offers is still shown, labelled `… — saved, not offered by this ComfyUI`, so the
administrator can see the drift rather than lose it.

**Checkpoint.** The model box is a combobox: type a name or pick one from the list. Choosing
one (or leaving the box after typing) reads that file's shape through ComfyUI's
`/view_metadata` route. The badge next to the box states what was found and **how** it was
found — `modelspec.architecture` in the file's own metadata, or the file name as a fallback —
and the native resolution. Reading the shape never rewrites the knobs; it only makes the
bounds and the suggestion available.

**Suggested settings.** Once a shape is known, *Apply suggestion* offers values this family is
normally sampled with — restricted to what this ComfyUI actually advertises, so a suggestion
never names a sampler the server does not have. Applying it fills the name field too, with a
readable label derived from the file name, which the administrator may overrule before saving.

**Size.** Resolution chips are generated around the model's native area, always on multiples
of 8, and a chip that cannot fit the bounds is left out rather than offered and refused. The
width and height boxes carry the bounds, and the note under them states the pixel ceiling for
this family.

**Clip skip.** The clip-skip help line states what the detected family normally uses — SD 1.5
and SD 2: 2; SDXL: leave it alone, which is `0` — and updates as soon as a checkpoint's shape
is read. A graph that cannot carry a clip skip simply does not list the knob, and a profile
cannot set what its graph does not offer.

**Save and Test.** *Save configuration* is disabled until something is actually changed, and
*Test generation* is disabled while the editor holds unsaved changes — otherwise the test
would describe the old configuration and be read as the new one. Test runs one generation
with the **saved** configuration, stores nothing, and returns ComfyUI's own reason when it
fails, in the same panel, rather than as a bare HTTP error. Only one test may run at a time.

**Facts.** The definition list under the editor states the graph id, the seed range, the
output node the image is read from, and when the model list was last read.

## The member's advanced panel

The playground has a collapsed **Advanced** panel. It is only as wide as the administrator's
configuration allows: the panel is built from the bounds and lists the server sent with the
page, so a member cannot offer ComfyUI something this installation does not use.

Overridable per generation: width, height, steps, CFG, sampler, scheduler, denoise and the
negative prompt. Not overridable: the checkpoint, the VAE, the graph, the clip skip, the
timeout, and the seed box's range.

Choices are remembered **in this browser** (`localStorage`, key `inumio.imagePlayground.overrides`)
so a member who always works at 832 × 1216 does not re-enter it. The summary line says which
state the panel is in — *Admin defaults* or *Custom for this browser* — and *Reset* returns it
to the administrator's values and forgets the stored ones. Overrides are validated on the
server with the same rules the panel was built from; a rejected generation names the field and
the range, and the panel keeps the offending value visible.

While a generation is running the whole panel is inert, so a knob cannot be moved halfway
through a request.

## Bounds

The bounds a value is checked against are the intersection of this build's policy and what
the server advertises, narrowed further by the model family's pixel ceiling.

| Field | Policy range | Also narrowed by |
| --- | --- | --- |
| width, height | 64 – 2048, multiple of 8 | the `EmptyLatentImage` range |
| steps | 1 – 100 | the `KSampler` range |
| cfg | 0 – 20 | the `KSampler` range |
| denoise | 0 – 1 | the `KSampler` range |
| clip skip | 0 – 12 | — |
| timeout | 10 – 900 s | — |
| negative prompt | 2000 characters | — |
| total pixels | 2 097 152 | SD 1.5 / SD 2: 1 048 576 |

An advertised range that contradicts the policy — for example a minimum above the policy
maximum, which a mislabelled custom node produces — is ignored in favour of the policy, so
the editor never shows a form whose bounds cannot be satisfied.

## When something is wrong

Every failure has a place it is stated, and no failure is reported as success.

| Condition | What is shown |
| --- | --- |
| ComfyUI did not answer the model-list request | the issues block names the endpoint and the reason; the dropdowns fall back to the saved values and say the list is unavailable |
| ComfyUI answered but has no `KSampler` (or no `VAELoader`, or no checkpoints) | one line per gap; the affected dropdown is left empty rather than invented |
| ComfyUI answered every endpoint with nothing | an error, not an empty list — an unreachable service and a bare service are different problems |
| the checkpoint's header cannot be read | the shape badge says the family was inferred from the file name, and why |
| the checkpoint is Flux or SD 3 | a banner: this build has no graph for it, generation will stop with an explanation |
| the saved profile names a graph this build does not ship | an issue on the page, and the bundled graph is used so generation still works |
| the saved graph cannot be built as configured | the member's request answers 500 naming the node, and the admin's Test shows the same sentence where they were looking |
| the saved checkpoint is no longer in the model list | generation is refused before anything is queued, and the message says an administrator must choose one that exists |
| ComfyUI rejects the graph | the node id, its class and ComfyUI's own message are carried into the failure text |
| ComfyUI says a model file is missing | the same, plus the cached model list is dropped so the next page load re-reads it |
| the value a member sent is out of bounds | the request is refused with the field and the range; nothing is generated |
| a generation times out | a distinct message and a 504, so a slow service is not confused with a broken one |

## Graph registry, and adding a second workflow

A template is a small descriptor plus a JSON file of ComfyUI's own API-format graph:

```
src/image-playground/templates.ts            descriptor: id, label, file, knobs, node map
src/image-playground/templates/<id>.json     the graph, in ComfyUI's /prompt format
```

`scripts/copy-assets.mjs` copies every `templates/*.json` next to the compiled output, so a
built release carries its graphs.

The descriptor's node map names the node ids the builder writes into, and the output node the
image is read back from. The bundled SDXL graph uses ids `1`–`8` and reserves `9` for the
optional `CLIPSetLastLayer` node; `clipOutput` and `vaeOutput` say which checkpoint outputs
carry the clip and the VAE. `knobs` is the contract: a profile may only set what its graph
lists, so a graph without a VAE loader cannot be given a VAE name.

`buildWorkflowGraph` copies the template, overlays the settings, and applies the two optional
rewrites: an empty VAE deletes the loader node and rewires the decode to the checkpoint's own
VAE; a clip skip above zero inserts node `9` and points both prompts through it. The template
object is never mutated, so one bad save cannot wear down the graph for everyone.

`validateWorkflowGraph` then checks the graph it is about to send: every required node
present, with the expected class, with the inputs the knobs were supposed to fill, and with
every link pointing at a node that exists. It runs inside `buildWorkflowGraph`, so a graph is
checked on the way out of the process that built it — before every generation and before
every test — and a graph that cannot run is named by node and class rather than arriving at
ComfyUI to fail there. A graph problem is never reported as a network problem: the member's
request answers 500 with the node that is wrong, and the admin's Test shows the same sentence
in the panel.

To add a workflow: export the graph from ComfyUI in **API format**, save it as
`templates/<id>.json`, add a descriptor with the node map and the knobs it can carry, and add
a family entry if it needs different bounds or pixel caps. Nothing else in the app changes —
the id appears in the graph dropdown, and requests still cannot name anything outside the
registry.

## Stored image format

New generations are stored as PNG by default. When **Admin → Chat → Chat media → Optimize
Image Upload Size** is enabled, a generated image can instead be stored as WebP before its
file and row are created. Its preview URL, saved gallery entry, download and Community Gallery
share all use that same stored file. The conversion and its failure rules are described in
[docs/image-optimization.md](image-optimization.md).

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /api/image-playground` | member | page data: gallery, the effective settings, and the `options` the advanced panel is built from |
| `POST /api/image-playground/generate` | member | one generation; optional `overrides`, validated against those same `options` |
| `GET`/`PATCH /api/admin/image-playground` | admin | service settings plus the whole editor payload (profile, issues, templates, limits, resources, resources status, shape, recommendation, options) |
| `POST /api/admin/image-playground/check` | admin | reachability verdict for a URL |
| `POST /api/admin/image-playground/resources` | admin | re-read the model lists now; a failure arrives as `resourcesStatus`, not as empty lists |
| `POST /api/admin/image-playground/inspect` | admin | one checkpoint's shape, a recommendation, the bounds, resolution presets and a suggested name |
| `PATCH /api/admin/image-playground/workflow` | admin | save the configuration; on success the payload plus any warnings, on failure every field that is wrong |
| `POST /api/admin/image-playground/test` | admin | one generation with the saved configuration, stored nowhere, result returned as data |

## Caching

The model lists are cached per service URL for 5 minutes and a checkpoint shape for 30; a
failed read is retried after 30 seconds rather than on every page load. Page loads only read
within a small time budget, so a ComfyUI that is down slows the admin tab by that budget and
no more, and says it did. A generation that reports a missing model drops the cached list, so
the next load reflects a model the administrator has just added.

## Tests

`tests/image-workflow.test.ts` covers the graph builder and validator, the save and override
rules with their exact wording, the bounds intersection, the resolution presets, discovery
against a stand-in ComfyUI (including its three historical range formats and its partial
answers), shape detection from metadata and from file names, the recommendation's membership
rule, and the failure text a generation carries back. `tests/image-playground.test.ts` covers
the playground's gallery, saving, and the community gallery paths.
