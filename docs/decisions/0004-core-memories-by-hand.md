# 0004: Goals and any point can become core memories by hand

## Status
accepted

## Date
2026-11-29

## Context
Phase 2 asked whether accepting a goal should write a core memory ahead of phase 3. Natan: goals should become core memories, and "even things that arent or wouldnt be considered goals should also be able to be core memoried and points to remember". Source: `docs/archive/progress-local-setup.md`, "Natan's answers on phase 2" (2026-11-29).

## Options considered
- Accepted goals and any moment, plan, thing done or self-description can be made a core memory by the owner.
- Wait for phase 3's memory core.

## Decision
We will let the owner make core memories by hand ("Remember this"), with accepted goals in the same list; nothing is made automatically until phase 3.

## Consequences
Routes under `/api/memories`, contract in `packages/shared/src/memories.ts`. Phase 3 must build on these rows.
