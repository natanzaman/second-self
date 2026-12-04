# 0001: Claude for language and handwriting

## Status
accepted

## Date
2026-11-29

## Context
Phase 2 asked which model reads entries (gpt-5.5 recommended; the mini model did worse). Natan answered: "i think we'll just use claude please. unless openai has an edge in certain areas", then approved recording it in the spec's Decision log ("yes please"). Source: `docs/archive/progress-local-setup.md`, "Natan's answers on phase 2" and "live checks Natan asked for" (2026-11-29).

## Options considered
- Claude for every language and handwriting pass.
- OpenAI gpt-5.5 (ran well) or gpt-5.4-mini (cheaper, visibly worse calls).

## Decision
We will default language and handwriting passes to Claude (claude-opus-5-5) when its key is present, with OpenAI as the fallback and per-pass overrides (`AI_LLM_<PASS>`).

## Consequences
Claude needs `SECOND_SELF_ANTHROPIC_API_KEY` (and a workspace id for an all-workspaces key). See `docs/how-it-works/03-models-and-keys.md`.

## Revisit if
OpenAI shows an edge in a specific area (Natan's own condition).
