# 0003: AssemblyAI for speech, Deepgram to compare

## Status
accepted

## Date
2026-11-29

## Context
`whisper-1` shuts down 2027-02-26 and gives no per-word confidence (`docs/research/report-speech-to-text.md`). Natan approved: "AssemblyAI, with Deepgram to compare ... sounds good to me please. def wanna use a good speech service as muhc as possible". Source: `docs/archive/progress-local-setup.md`, "live checks Natan asked for" (2026-11-29).

## Options considered
- AssemblyAI `assemblyai-stt-3-7` first, Deepgram `nova-3` to compare.
- Stay on `whisper-1` until its shutdown.

## Decision
We will default speech to AssemblyAI, then Deepgram, then whisper-1, and keep `npm run speech:compare` to compare them on real recordings.

## Consequences
Deepgram is always called with `mip_opt_out=true`; AssemblyAI transcripts are deleted after reading (`vendor_transcripts`).

## Revisit if
Real recordings (docs/OPEN_ITEMS.md OI-4) show another service doing better.
