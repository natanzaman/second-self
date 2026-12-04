@AGENTS.md
@docs/agents/core.md

# Claude-specific rules for Second Self

- Implement on Opus at medium effort, in a subagent (`implementer`) with its own git worktree and
  branch, even for simple work (this overrides core.md's Sonnet default for simple work). Then an
  Opus high review (`code-reviewer`) in a fresh context, given only a written brief and the diff.
- Cloud threads run as a Claude Code project: setup and the instructions to paste are in
  `docs/claude-code-project.md`.
