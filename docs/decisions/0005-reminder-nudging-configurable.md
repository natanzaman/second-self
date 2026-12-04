# 0005: Reminder nudging kept and configurable

## Status
accepted

## Date
2026-11-29

## Context
Reminders nudge 60 minutes apart, three times, then a check-in. Natan: nudging "keep & configurable". Source: `docs/archive/progress-local-setup.md`, "Natan's answers on phase 2" (2026-11-29).

## Options considered
- Keep the nudges, settable in the app.
- Fixed server settings only.

## Decision
We will keep nudging, set per owner in Settings, Reminders, with `REMINDER_NUDGE_MINUTES` and `REMINDER_MAX_NUDGES` as the server defaults.

## Consequences
Migration 005; an out-of-range `REMINDER_*` value stops the server at startup.
