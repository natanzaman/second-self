# 0002: Gemini embeddings for search by meaning

## Status
accepted

## Date
2026-11-29

## Context
The cloud session added Gemini embeddings (task 1 of `docs/archive/handoff-gemini-embeddings-speech-research.md`) and recommended `gemini-embedding-2`; Natan approved recording "Gemini embeddings" in the spec's Decision log ("yes please"). Source: `docs/archive/progress-local-setup.md`, "Gemini embeddings and speech-to-text research" and "live checks Natan asked for" (2026-11-28/29).

## Options considered
- Gemini `gemini-embedding-2@1536` when its key is present.
- OpenAI `text-embedding-3-small`.

## Decision
We will default embeddings to Gemini when its key is present, else OpenAI; `AI_EMBEDDING` overrides.

## Consequences
The key is on the free tier (docs/FINDINGS.md F-2026-11-29-1): no real journal text through it until billing is on (docs/OPEN_ITEMS.md OI-2). A model or size change needs `npm run pipeline:rerun -- --passes connect`.

## Revisit if
Billing is not enabled before real entries: switch to `AI_EMBEDDING=openai:text-embedding-3-small`.
