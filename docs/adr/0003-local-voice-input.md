# 0003: Voice input runs whisper.cpp on the Byx engine

Date: 2026-12-18. Status: accepted.

## Context

Every message box gets a microphone button: tap to record, tap to stop, and the words go into the box at the cursor (never sent on their own). The speech has to be turned into text locally and cheaply: no cloud service, no GPU, and it has to work from a phone browser, a desktop browser and Byx Desktop.

We measured four ways on a 6 vCPU Linux server with no GPU, using an 11 s spoken clip (best of 3, box under load):

| Way | Model | 11 s clip | Memory | Install |
|---|---|---|---|---|
| whisper.cpp `whisper-cli` on the engine | base.en q8_0 | 1.1 s (-t 4) | ~220 MB while running, 0 idle | ~5 MB binary + 82 MB model |
| whisper.cpp, tiny.en q8_0 | | 0.6 s | 140 MB | 44 MB model, drops commas |
| whisper.cpp, small.en q8_0 | | 3.3 s | 540 MB | 264 MB model |
| faster-whisper (Python, CTranslate2 int8) | base.en | 1.2 s warm, +1-2 s load | ~590 MB | ~360 MB venv + model |
| transformers.js in the browser (WASM) | tiny.en q8 | 1.1 s desktop Chromium; phones unmeasured, likely 3-10x slower | 600-750 MB in the tab | 27 MB wasm + 40 MB model per device |
| Web Speech API | | n/a | n/a | Chrome sends the audio to Google unless it is asked to work locally; Safari may use Apple's servers; cannot take recorded audio |

Accuracy: base.en and small.en got the clip word for word with punctuation; tiny.en dropped the commas.

## Decision

The engine runs whisper.cpp's `whisper-cli` once per recording with the `ggml-base.en-q8_0.bin` model and 4 threads. The browser records with MediaRecorder (iOS Safari gives audio/mp4, others webm/opus), decodes and resamples to 16 kHz mono 16-bit WAV itself (AudioContext), and uploads the WAV to `POST /api/v2/voice/transcribe` with the same checks as a file upload. The engine checks the WAV header and length (0.3 s to 120 s, 4 MB at most), runs one transcription at a time and deletes the audio straight after.

The binary is looked up as `BYX_WHISPER_BIN`, then `<data>/voice/bin/whisper-cli`, then `whisper-cli` on PATH; the model is `BYX_VOICE_MODEL` or `<data>/voice/models/ggml-base.en-q8_0.bin`. Settings › Voice input shows the state and downloads the model (pinned size and SHA-256). Without them the mic button says in one line that voice input is not set up.

## Live words while speaking

Added later. While the person speaks, the words already show in the box. About once a second the browser sends the part not yet settled to `whisper-cli` (`?partial=1`). Where the optional `sherpa-onnx-node` module and a streaming model are installed, a helper process (`v2/voice-live.js`) runs NVIDIA's Nemotron 3.5 ASR streaming 0.6B (320 ms, int8) instead: words appear after about half a second and its text is the final one. It takes about 1 GB of memory while loaded and unloads after 10 idle minutes.

## Building it yourself

1. `npm ci` (installs `sherpa-onnx-node`, an optional dependency).
2. Build or download [whisper.cpp](https://github.com/ggml-org/whisper.cpp)'s `whisper-cli` and put it on PATH, at `<data>/voice/bin/whisper-cli`, or name it in `BYX_WHISPER_BIN`.
3. Start Byx and press **Download model** in Settings, Voice input (the whisper model, 82 MB). That is enough for voice input to work.
4. Optional, for the faster live words. Byx does not download this model yet: fetch [the archive](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-320ms-int8-2026-06-11.tar.bz2) (about 475 MB) and unpack it into `<data>/voice/models/` (or point `BYX_LIVE_MODEL_DIR` at the folder). Read the model's licence on [its page](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) before you ship it.

## Why

- Cheapest and fastest of the local options here, and nothing stays in memory between recordings (spawn per request costs about 0.2 s of model load).
- One small native binary with no Python, no ffmpeg (the WAV is made in the browser) and an MIT licence (code and weights).
- Phones do no heavy work: a mid-range phone running Whisper in WASM would be slow and use most of a tab's memory.
- Byx Desktop runs the same engine, so the same route works there once `whisper-cli.exe` is beside it (whisper.cpp's Windows x64 release zip); until then the button says it is not set up.

## Consequences

- English only with the `.en` model. A multilingual model is a later setting (`BYX_VOICE_MODEL`).
- A Server needs the binary installed once (built from source on Linux, the release zip on Windows); the model downloads from Settings.
- The Permissions-Policy header now allows the microphone for the console's own origin (`microphone=(self)`).
- Recordings are capped at 2 minutes; longer speech needs several takes.
