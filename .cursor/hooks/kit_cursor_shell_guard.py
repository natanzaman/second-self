#!/usr/bin/env python3
"""Cursor beforeShellExecution hook: run the kit's git guard on Cursor's hook input.

Part of the claude-config kit (kit/hooks/kit_cursor_shell_guard.py), copied into each project
repo as .cursor/hooks/kit_cursor_shell_guard.py and wired in .cursor/hooks.json, so Cursor
Cloud Agents and the Cursor CLI get the same guard rails as Claude Code sessions. It holds no
rules of its own: it loads .claude/hooks/kit_git_guard.py from the same repo and calls its
decide(), so the rules live in one place.

Input (Cursor): JSON on stdin with `command` and `cwd`. Output (Cursor): one JSON object,
{"permission": "allow"} or {"permission": "deny", "user_message": ..., "agent_message": ...}.
Cursor blocks a permission hook that prints invalid JSON, so this script always prints valid
JSON and exits 0, and allows whenever it cannot read its input or load the guard (the guard
itself fails closed on a command it cannot parse that mentions git).

Not ported: kit_agent_model_check.py. Cursor's subagentStart hook reports the model the
subagent will use but not whether the caller named one, so "inherited" cannot be told from
"chosen"; the model rule stays in docs/agents/core.md.
"""
import importlib.util
import json
import os
import sys

# The guard is loaded from the project's .claude/hooks/; do not let Python leave a
# __pycache__ there (it would show up as an untracked file in the repo).
sys.dont_write_bytecode = True

GUARD = os.path.join(".claude", "hooks", "kit_git_guard.py")


def project_root():
    # <root>/.cursor/hooks/kit_cursor_shell_guard.py
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.dirname(os.path.dirname(here))


def load_guard(root):
    # User level (~/.cursor/hooks/): kit_git_guard.py sits next to this file. Repo level: it is
    # in the project's .claude/hooks/.
    sibling = os.path.join(os.path.dirname(os.path.abspath(__file__)), "kit_git_guard.py")
    path = sibling if os.path.isfile(sibling) else os.path.join(root, GUARD)
    if not os.path.isfile(path):
        raise FileNotFoundError("guard not found at %s" % path)
    spec = importlib.util.spec_from_file_location("kit_git_guard", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def respond(hook_input, guard):
    """Return the JSON-able response for one Cursor beforeShellExecution input dict."""
    if guard is None or not isinstance(hook_input, dict):
        return {"permission": "allow"}
    command = hook_input.get("command")
    if not isinstance(command, str) or not command.strip():
        return {"permission": "allow"}
    code, message = guard.decide(
        {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": hook_input.get("cwd")}
    )
    if code == 0:
        return {"permission": "allow"}
    return {"permission": "deny", "user_message": message, "agent_message": message}


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        data = None
    try:
        response = respond(data, load_guard(project_root()))
    except Exception as e:
        # Fail open (Cursor would block on invalid JSON), but leave a trace for the logs.
        sys.stderr.write("kit_cursor_shell_guard: allowing without the guard: %s: %s\n"
                         % (type(e).__name__, e))
        response = {"permission": "allow"}
    sys.stdout.write(json.dumps(response) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
