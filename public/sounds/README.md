# Notification sounds

Five MP3 files used by the desktop notification picker. They are **CC0 1.0 Universal**
sounds by [Qvantor](https://freesound.org/people/Qvantor/), published on Freesound. CC0
requires no attribution; the source links are recorded here for provenance.

The files are committed, served in place by the `/sounds/` static branch in
`src/server/app.ts`, and cached immutably for a day. Nothing here is generated at build
time.

## Sources

| File | Label | Freesound source | Pack |
|---|---|---|---|
| `blip.mp3` | Blip | [UI Hover Digital Blip](https://freesound.org/s/878246/) | Synthesized UI Sounds |
| `toast.mp3` | Toast | [UI Toast Notification](https://freesound.org/s/878254/) | Synthesized UI Sounds |
| `chime.mp3` | Chime | [UI Modal Open Chime](https://freesound.org/s/878249/) | Synthesized UI Sounds |
| `kalimba.mp3` | Kalimba | [Kalimba Notification](https://freesound.org/s/879789/) | Notification Sounds and Chimes |
| `service-bell.mp3` | Service bell | [Service Bell Ding](https://freesound.org/s/879808/) | Notification Sounds and Chimes |

The packs are [Synthesized UI Sounds: Clicks, Hovers and Pop-ups](https://freesound.org/people/Qvantor/packs/46659/)
and [Notification Sounds and Chimes: Dings, Bells, Doorbells and Ringtones](https://freesound.org/people/Qvantor/packs/46730/).
The licence deed is [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/).
The source links, processing, and digests are recorded below.

## Processing and digests

The source audio was the high-quality Freesound preview for each sound (stereo MP3, 48 kHz,
163–256 kbps; the original WAV download requires a Freesound login). Each preview was
downmixed to mono 44.1 kHz, trimmed of trailing silence, capped at 1.50 s decoded, faded,
peak-normalised to about -3 dBFS and encoded as MP3 at 96 kbps.

| File | Bytes | Duration | SHA-256 |
|---|---:|---:|---|
| `blip.mp3` | 3 761 | 0.313 s | `2a9ec79c491ee9cbe833b56897dc758b0266770ba5559887152fbc5ddc53b517` |
| `toast.mp3` | 6 896 | 0.575 s | `03a4b8134d84d89c0135d193b0ec7aa0bfbaad280f6a3bd64a39fc82c048ffd2` |
| `chime.mp3` | 10 031 | 0.836 s | `5598903620420a4337d329208b999eba629c47572b49b5ca933647e4728711b5` |
| `kalimba.mp3` | 12 538 | 1.045 s | `f5789fe8537e653b2277e911e80fadfce1490ff38516142bf601648bf90fb2da` |
| `service-bell.mp3` | 18 808 | 1.567 s | `d7960d48fd0eeaf376bdbcffd8db931153f042547a6593517e6eb03163a0e3df` |

All five are MPEG-1 Layer III, 44 100 Hz, mono. Durations were measured by walking the MP3
frame headers — the same figures are the `durationMs` and `bytes` values in
[`src/shared/sounds.ts`](../../src/shared/sounds.ts), and `tests/notifications.test.ts`
asserts the files on disk still match. The picker rounds the length to one decimal, so
1.567 s shows as `1.6 s`.

The picker's sixth choice, **None**, has no file here: it stores the string `none` in the
settings and plays nothing, so a person can keep the bell while silencing the audio.
`isSoundChoice` accepts it next to the five ids; there is deliberately no `none.mp3`.

## Changing a sound

Replace the file, then update `durationMs` and `bytes` in `src/shared/sounds.ts` and bump
`SOUND_VERSION` so a browser that cached the old URL fetches the new bytes; the test fails if
the measurements drift. Adding a sixth sound needs a code change in that file only; the
database column has no check constraint on purpose. Saved settings from the earlier set are
mapped by [`migrations/021_notification_sounds.sql`](../../migrations/021_notification_sounds.sql).
