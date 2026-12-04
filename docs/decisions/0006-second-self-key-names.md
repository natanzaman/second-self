# 0006: SECOND_SELF_ names for provider keys, plain names as fallback

## Status
accepted

## Date
2026-11-30

## Context
Natan keeps keys in a shared `~/.zshrc`; plain names collide with other projects. "He chose to keep the plain names as a fallback." Source: `docs/archive/progress-local-setup.md`, "2026-11-30: SECOND_SELF_ names for every provider key".

## Options considered
- `SECOND_SELF_` names first, plain names as fallback.
- `SECOND_SELF_` names only.

## Decision
We will read each provider key from its `SECOND_SELF_` name first and fall back to the plain name when that is unset or blank. On the Mac and in Claude Code shells, set `SECOND_SELF_ANTHROPIC_API_KEY`, never `ANTHROPIC_API_KEY` (Claude Code uses that name for itself).

## Consequences
Key names are listed in `docs/how-it-works/03-models-and-keys.md`.
