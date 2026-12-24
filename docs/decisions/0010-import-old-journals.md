# 0010: Importing old journals: free first, then AI under a limit

## Status
accepted (the import itself by Natan, 2026-12-23; the details below by the building session, for him to change)

## Date
2026-12-24

## Context
Natan accepted importing Day One and Apple Journal, the first of the ranked ideas. Years of entries through the usual passes could cost far more than the $25 month, and would fill the inbox with old plans.

## Options considered
- Run every imported entry through the full pipeline: cost not seen first, stale suggestions.
- Never read them with AI: free, but no people, places or search by meaning.
- Save free, then read on request under a dollar limit.
- Keep the zip after saving: a second copy of every photo on a 10 GB disk.

## Decision
We will save with no model call, and read only when asked, showing an estimate and holding a hard limit inside the monthly budget. Reading never proposes anything. We will delete the uploaded zip once its entries are saved, and tell the owner to keep the export. Undo archives; it never deletes.

## Consequences
Entries have an `ai_mode` (`off`, `quiet`, `full`) that every pass must respect. Files the import leaves out exist only in the owner's own export. In quiet mode an unclear name becomes a separate person instead of a question.

## Revisit if
Real exports show formats the readers miss, or the estimate is far from the real cost.
