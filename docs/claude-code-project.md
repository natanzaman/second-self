# Running Second Self as a Claude Code project

A project is one long-running conversation on claude.ai/code that starts a
thread (its own cloud session) for each task. Every thread loads this
repository's `CLAUDE.md`, so the working rules do not need repeating.

## Set it up once

1. In this session's sidebar menu choose **Continue in project**, or open
   claude.ai/code/projects/browse and choose **New project**.
2. Repository: `natanzaman/second-self`. Environment: `second-self` (it has
   the setup script, the keys and the Claude workspace id).
3. Paste the text below into the project's instructions.

## Project instructions (paste this)

```
This project builds Second Self, Natan's private journal app, in the
repository natanzaman/second-self on the "second-self" cloud environment.

Before any work, read CLAUDE.md, then HANDOFF.md, then the last sections of
progress-local-setup.md. Follow "How Natan wants the work done" in CLAUDE.md
exactly: Opus implements in its own worktree, a fresh-context Opus review,
fixes test-first, checks run by you, merge with --no-ff, log the work.

One thread per piece of work. Keep threads small: when a thread's piece is
merged and logged, it is finished. A thread that can only push to its own
branch pushes there and says which branch, so it can be merged.

Do not start phase 3, 4 or 5, calendar sync, hosting or a TestFlight build
until Natan says so in this project.

Natan reads on a phone. Keep replies short: the result first, then what is
tested and what is not, then any decisions as numbered questions with the
recommended option first.
```

## Good first threads

- "Run my new voice entries through `npm run speech:compare` and tell me
  which service did best." (after recording a few)
- "Read my handwritten page and tell me what it got wrong." (after uploading one)
- "Start phase 3." (when ready; the spec's phase 3 section is the brief)

The simulator run needs the Mac, so it stays a local Claude Code session in
`~/second-self`: "Pull main, read docs/handoff-ios-simulator-check.md and
follow it."
