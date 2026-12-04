#!/usr/bin/env python3
"""PreToolUse hook (matcher "Agent|Task"): ad-hoc subagents must name a model.

Part of the claude-config kit (kit/hooks/kit_agent_model_check.py), copied into each
project repo as .claude/hooks/kit_agent_model_check.py. Input: the hook JSON on stdin
(tool_name, tool_input). Exit 0 = allow; exit 2 with the reason on stderr = block.

Blocks an Agent or Task call whose subagent_type is missing or is an ad-hoc type
(general-purpose, Explore, Plan, claude; any case) when tool_input.model is empty, so an
ad-hoc agent never inherits the session's expensive model. Custom agents (their own
frontmatter names the model) and any call with a model pass.

No-op when ~/.claude/hooks/agent-model-check.py exists: Natan's local hook enforces this
on his machine and must stay the only check there.
"""
import json
import os
import sys

LOCAL_HOOK = "~/.claude/hooks/agent-model-check.py"
AD_HOC = {"general-purpose", "explore", "plan", "claude"}  # compared casefolded and stripped
MESSAGE = ("kit_agent_model_check: set model (haiku for searches, sonnet when the task needs "
           "judgment)")


def decide(hook_input):
    """Return (exit code, stderr message) for one hook input dict."""
    if hook_input.get("tool_name") not in ("Agent", "Task"):
        return 0, ""
    tool_input = hook_input.get("tool_input")
    if not isinstance(tool_input, dict):
        return 0, ""  # malformed: allow (see main)
    subagent_type = tool_input.get("subagent_type")
    if isinstance(subagent_type, str) and subagent_type.strip():
        ad_hoc = subagent_type.strip().casefold() in AD_HOC
    else:
        ad_hoc = True  # missing: the tool falls back to general-purpose
    model = tool_input.get("model")
    model = model.strip() if isinstance(model, str) else ""
    if model.casefold() == "inherit":
        model = ""  # "inherit" runs on the session's model, the case this hook prevents
    if ad_hoc and not model:
        return 2, MESSAGE
    return 0, ""


def main():
    if os.path.exists(os.path.expanduser(LOCAL_HOOK)):
        return 0  # Natan's local agent-model-check.py is the only check on his machine
    try:
        data = json.load(sys.stdin)
    except Exception:
        # Malformed input: allow. A hook that cannot read its input must not lock the
        # session out of every agent call.
        return 0
    if not isinstance(data, dict):
        return 0
    code, err = decide(data)
    if code:
        sys.stderr.write(err + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
