# WS4 audio loudness — status (DONE, 29 Nov 13:30 IST)

## Done
- video/ffmpeg.js: `normalizeLoudness(videoIn, out, {audioSource})` + helpers (`measureLoudness`, `clipStats`,
  `decodePcm`, `clarityProfile`, `loudnormMeasure`, `limiterChain`, `LOUDNESS`). Chain on the lossless WAV:
  1. loudnorm measure (I/TP/LRA/thresh) 2. if +gain would push TP over -1: 4x oversample -> gain -> alimiter at
  ceiling -2 dBFS (1 ms / 20 ms) -> 44.1k, gain re-measured to land on -14 3. loudnorm linear=true pass with the
  measured values (reported normalization_type; 'dynamic' = fallback, flagged) -> AAC 192k, video copied,
  bitexact, `.partial` then rename 4. ebur128 + decoded clip count on the encoded file; AAC overshoot -> lower
  ceiling and redo (max 4). measured_LRA=0 is loudnorm's "unset" sentinel -> passed as 0.1.
- video/audio.js: `MUSIC_GAIN_LOUDNESS = 0.2` (legacy 0.3) used only when `musicGain` is passed (loudness renders).
- video/produce.js: `o.loudness` -> synth with the lower music bed, normalise from WAV (replaces muxAudio), `res.loudness`.
- service/validate.js: `render.loudness` boolean, default true for new requests.
- service/worker.js: `loudness: render.loudness === true` (Season 1 battle.json without it = legacy), report -> runQa.
- main.js: `--loudness` / `--no-loudness`; `--plan battle.json` follows its render.loudness (absent = legacy); prints a Loudness line.
- service/qa.js: group `audio` (only when render.loudness): normalised, integrated -14 +-1, TP <= -0.5, 0 clipped
  samples; `qa.loudness` summary in qa.json. Legacy jobs: no audio checks.
- tests/loudness.test.js (6 tests, ~3.5 s).

## Measured (1080x1920 renders, same sim, legacy vs loudness; scratch pbs_s2/ws4/measure.txt)
| scenario | legacy I / LRA / TP | loudness I / LRA / TP | impact contrast vs music |
|---|---|---|---|
| sword_vs_bow | -22.1 / 1.6 / -1.0 | -14.0 / 0.8 / -1.5 | 8.40 -> 6.09 dB (-2.3) |
| hammer_vs_shield | -20.5 / 2.9 / -0.7 | -14.0 / 1.7 / -1.3 | 11.04 -> 7.38 dB (-3.7) |
| shield_vs_bow | -21.3 / 2.0 / -0.8 | -14.0 / 1.1 / -1.7 | 7.02 -> 4.02 dB (-3.0) |
All: 0 clipped samples, linear final pass, decode clean, video packets identical to legacy. Same-seed re-render
byte-identical; worker job vs `generate --plan` byte-identical (new and legacy). Full suite 267/267.

## Open
- Impacts lose 2.3-3.7 dB of contrast to the limiter (+8 dB lift on a peak-normalised mix). Still 4-7 dB above
  the bed; fire sounds +0.3..0.7 dB. If the user wants more punch: lower MUSIC_GAIN_LOUDNESS (0.15) or a
  slower-release limiter; needs a listening check by the user.
- Merge to live is the parent's job (render.loudness default true changes every new job's audio).
