# AI models and keys

Last verified: 2026-12-24

## What it does
Chooses which provider and model each pipeline pass uses, and where its key comes from. Full table: "Environment" and "Speech-to-text" in `apps/api/README.md`. The rules on handling keys are in `AGENTS.md` ("Secrets and privacy").

## Models in use
Set with `AI_SPEECH_TO_TEXT`, `AI_VISION`, `AI_LLM`, `AI_EMBEDDING` (`provider:model` or `none`) and per-pass `AI_LLM_SEGMENT|EXTRACT|RESOLVE|SUMMARY|PROPOSE`. With every key present the defaults are: Claude Opus 5.5 for language and handwriting, AssemblyAI for speech (then Deepgram, then whisper-1), Gemini embeddings. All have run live. A cheaper language model that has also run here is `openai:gpt-5.4-mini` (it has no entry in `config/ai_prices.yml`, so its cost is not recorded).

When a long entry needs two or more calls in one extract or segment run, each call is marked `reuse` and Claude keeps the instructions for five minutes (prompt caching): the first call pays 1.25x the input price for them, later ones 0.05x on Opus and Sonnet 5.5 and 5.6 (0.1x on Haiku 5.5). A run of one call is sent as before, and other providers ignore the mark. The run's `usage` then has `cache_creation_input_tokens` and `cache_read_input_tokens` beside `input_tokens`, which counts only the uncached part. Every Claude model in `config/ai_prices.yml` needs a rate for each, or the call's cost is unknown and the monthly budget cannot see it. Instructions under 512 tokens are not cached, with no error.

## Keys
1. Provider keys have `SECOND_SELF_` names: `SECOND_SELF_OPENAI_API_KEY`, `SECOND_SELF_ANTHROPIC_API_KEY`, `SECOND_SELF_GEMINI_API_KEY`, `SECOND_SELF_ASSEMBLYAI_API_KEY`, `SECOND_SELF_DEEPGRAM_API_KEY`. Use them: the owner's `~/.zshrc` is shared with other projects.
2. The generic name (`OPENAI_API_KEY` and so on) is read only as a fallback when the `SECOND_SELF_` one is unset or empty.
3. The Claude key is `SECOND_SELF_ANTHROPIC_API_KEY`, never `ANTHROPIC_API_KEY` (a Claude Code shell uses that name for itself). The app's Claude client takes nothing else from the shell. `SECOND_SELF_ANTHROPIC_WORKSPACE_ID` is needed only for a key that works for every workspace.
4. In the cloud, OpenAI, Gemini, AssemblyAI and Deepgram keys are network secrets (placeholders plus `NODE_USE_ENV_PROXY=1`, see "Gotchas" in `AGENTS.md`).

## Invariants
- Gemini stays on test text until Natan enables billing (decision record `docs/decisions/0002-gemini-embeddings.md`, finding F-2026-11-29-1).
- Deepgram is always called with `mip_opt_out=true`; AssemblyAI transcripts are deleted after reading, `vendor_transcripts` tracks any left.

## Failure modes
- A refused speech key is handled like a missing key, and its error names the variable it was read from.
- After a change of embedding model or size, search by meaning ignores older entries until `npm run pipeline:rerun -- --passes connect` re-embeds them.
