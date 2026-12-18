#!/usr/bin/env python3
"""PreToolUse hook (matcher "Bash"): block git commands that rewrite or sweep history.

Part of the agent-config kit (kit/hooks/kit_git_guard.py), copied into each project repo
as .claude/hooks/kit_git_guard.py so cloud sessions get the same guard rails as Natan's
machine. Input: the hook JSON on stdin (tool_name, tool_input.command, cwd). Exit 0 = allow;
exit 2 with the reason on stderr = block.

Blocked (each message says what to run instead):
- git push without both --force-with-lease (any form) and --force-if-includes; --force/-f,
  a +refspec, --mirror, --no-force-* (cancels the lease), --prune,
  --recurse-submodules=on-demand|only; --delete/-d or :branch deletes of main,
  master, dev or product (refs/ and heads/ prefixes are stripped first).
- git push to main, master, dev or product when the pushed source (HEAD by default) does not
  contain that branch's remote-tracking tip (`git merge-base --is-ancestor <remote>/<b> <src>`):
  the push would not be a fast-forward. Allowed when <remote>/<b> does not exist locally;
  blocked when git cannot answer. This stands in for the local pre-push hook. A refspec
  with a variable or substitution: one wholly unknown word with no colon is taken as HEAD
  (`-u origin "$(git branch --show-current)"`); otherwise it is split at its last colon, an
  unknown destination that could name main, master, dev or product is blocked, and so is an unknown
  source pushed to one of them.
- git add -A / --all / --no-ignore-removal / -u or --update with no pathspec / a whole-tree
  pathspec (. ./ :/ * $(pwd) $(git rev-parse --show-toplevel) ...) / only exclusion
  pathspecs (:!x :^x :(exclude)x); git commit -a / --all / the same pathspecs.
- git filter-branch, filter-repo, replace, update-ref -d.
- --no-verify (and git commit -n) as an option of any git command (abbreviated down to
  --no-veri, or --no-v for git am, which has no other --no-v option); core.hooksPath set by -c,
  --config-env, git config or GIT_CONFIG_* environment words (GIT_CONFIG_GLOBAL and
  GIT_CONFIG_SYSTEM too); alias.*, include.*, includeIf.*, help.autocorrect, push.*,
  remote.*.push and remote.*.mirror set by -c, --config-env or git config, and
  git config --edit (each can hide or change a blocked command).
- Setting a key or variable whose value git runs as a command (core.editor, sequence.editor,
  core.sshCommand, core.pager, core.fsmonitor, core.askPass, credential[.<url>].helper,
  diff.external, gpg[.<fmt>].program, *.textconv, filter.*.clean|smudge|process, pager.*,
  interactive.diffFilter by -c, --config-env, git config or a section rename; GIT_EDITOR,
  GIT_SEQUENCE_EDITOR, GIT_SSH, GIT_SSH_COMMAND, GIT_PAGER, GIT_EXTERNAL_DIFF, GIT_ASKPASS as
  a NAME=value word before the command word, or an argument of env, export, declare,
  typeset, readonly or local), unless the value is one plain word (vim, cat, true), a plain
  program that is not a shell followed only by option words (less -R, code --wait) with no
  shell characters and no word containing `command`, or GIT_SSH_COMMAND is `ssh <options>`
  with no shell characters and no *Command option.
- git <sub> when git is the command word and <sub> is not a git builtin or an installed
  git-<sub> program: git would run an alias.

How the command is read: quotes, backslashes and comments as the shell reads them;
$(...) and backquote substitutions, and here-documents fed to a shell, are checked as
commands of their own; quoted strings are checked again as commands when the segment's
command word (after env, sudo, nohup, timeout ... wrappers) runs a shell (sh -c, bash -c,
eval, ssh, ...), when a pipeline ends in such a shell (echo '...' | sh), and for env -S,
alias, git submodule foreach, git rebase -x/--exec, git bisect run and git difftool -x.
<< inside ((..)) and $((..)) is a shift, not a here-document. The rest is split on
; && || | & ( ) and newlines and tokenised with shlex; redirections (> f, 2>&1) are
skipped. Unquoted braces are expanded as bash and zsh do (`git commit {-n,-q}`,
`git push ... origin :{main,x}`): a simple command holding them is checked as written and
once per expansion (with and without the empty words zsh keeps); quoted or escaped braces,
${...} and groups with no comma or sequence stay literal; a word with more than BRACE_MAX
results blocks when its command could hold a git or gh word.
Every word that is `git` (or ends in /git, any case) starts a git call, wherever it
stands (after env, VAR=value, sudo, xargs ...). A command that mentions git and cannot be
parsed, or whose here-document never ends and mentions git, is blocked (fail closed).
Known gaps: git reached through a variable ($G push), a script file, or another language
(python -c ...); a variable holding a whole src:dst refspec ("$SPEC"); a plain-word editor
or pager that is itself a script; aliases already in a git config file under a builtin-looking name;
push.default=upstream or matching already in a config file (the protected-push check
assumes a push with no refspec goes to the current branch's own name); a whole refspec held
in a variable or substitution with no visible colon ("$B" where B=old:main) is read as HEAD
to the current branch; `cd` is followed only for a plain `cd <dir>` at the top level.

Release guard (opt-in per repo): when kit_guard_config.json next to this script holds
{"release_guard": true} (kit/sync.py writes it for repos with "release_guard": true in
kit/repos.json; a missing, unreadable or invalid file means false), a published release, a
version tag and the prd branch are Natan's alone, and these are blocked as well:
- gh release <anything but view|list|download|verify|verify-asset> (create, edit, delete,
  delete-asset, upload); gh workflow run|enable|disable naming a workflow with "release" in its
  name; gh api with a non-GET method (-X/--method, or -f/-F/--field/--raw-field/--input, which
  imply POST) on a path with /releases, on /actions/workflows/*release*, or on /git/refs or
  /git/tags naming tags/v<digit> or heads/prd; gh alias set|import (an alias can hide these).
- git tag that creates, moves or deletes a tag named v<digit>... (git tag -l/--list/-v and
  git tag <other name> pass); git update-ref of refs/tags/v<digit>...
- git push of --tags or --follow-tags, of a tag named v<digit>... (v1.2.3, refs/tags/v1.2.3,
  tags/v1.2.3, a refs/tags/ wildcard), and to the branch prd (prd, HEAD:prd, :prd, +x:prd,
  --delete prd, refs/heads/prd; HEAD, no refspec and --all while the current branch or a local
  branch is prd; a destination with a variable that could name prd or a version tag). A bare
  v<digit>... destination is read as a tag; refs/heads/v<digit>... is a branch and passes.
  --mirror is blocked for every repo already.
The commands are found much as the git checks find git: any word `gh` (or a path ending in /gh), or a
command word that is one substitution mentioning gh ($(which gh)), in a segment, after env, sudo, xargs ..., in $(...), in bash -c strings. A command that mentions
gh and cannot be parsed is blocked while the rule is on. Known gaps: gh reached through a
variable or a script, `gh workflow run <numeric id>`, `gh run rerun <id>` (a failed release run
can be re-run; the control is a required reviewer on the production environment), gh api graphql
mutations, curl with `gh auth token`, gh aliases already in gh's config file, gh extensions,
`gh pr merge` into prd (the ruleset stops it), a release made in the web UI.

No-op when ~/.claude/hooks/repo-guard.py exists: Natan's local hook enforces these rules
on his machine and must stay the only check there (it has no release rules, so the release
guard does not cover his local Claude Code sessions; the Cursor wrapper never steps aside).
"""
import json
import os
import re
import shlex
import shutil
import subprocess
import sys

LOCAL_HOOK = "~/.claude/hooks/repo-guard.py"
CONFIG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "kit_guard_config.json")

OPS = "();<>|&\n"
_PH = {c: chr(0xE000 + i) for i, c in enumerate(OPS)}  # quoted operator chars, restored later
_UNPH = str.maketrans({v: k for k, v in _PH.items()})
# Unquoted { } , as _scan leaves them (brace expansion), undone by _brace_variants.
_BRACE_OPEN, _BRACE_CLOSE, _BRACE_COMMA = chr(0xE020), chr(0xE021), chr(0xE022)
_BRACE_MARK = {"{": _BRACE_OPEN, "}": _BRACE_CLOSE, ",": _BRACE_COMMA}
_BRACE_UNMARK = str.maketrans({_BRACE_OPEN: "{", _BRACE_CLOSE: "}", _BRACE_COMMA: ","})
BRACE_MAX = 4096  # results of one word
BRACE_WORK = 1 << 21  # characters built for one simple command's words
BRACE_DEPTH = 64  # nested comma groups in one word
# A sequence body: integers (bash 3.2 and zsh; a step, zero padding) or single characters
# (zsh takes any two characters, `{1..a}` and `{-..0}` too; bash letters only).
_BRACE_SEQ_RE = re.compile(r"([+-]?\d+)\.\.([+-]?\d+)(?:\.\.([+-]?\d+))?\Z"
                           r"|(.)\.\.(.)(?:\.\.[+-]?\d+)?\Z", re.S)
_BRACE_CHAR_SEQ_RE = re.compile(r"\{(.)\.\.(.)", re.S)
_SUB_RE = re.compile("(\\d+)")  # a $(...) or `...` substitution, by index
MAX_DEPTH = 8
GIT_TIMEOUT = 5  # seconds, for the read-only git calls of the protected-push check
PROTECTED = {"main", "master", "dev", "product"}  # exact names, as the guard reads them
# Words that run a string or standard input as shell code: their quoted words and
# here-documents are checked as commands too.
INTERPRETERS = {"sh", "bash", "zsh", "dash", "ksh", "mksh", "fish", "csh", "tcsh", "eval",
                "ssh", "su", "source", "watch"}
# Commands that run their standard input as shell code (the end of a pipeline).
STDIN_RUNNERS = (INTERPRETERS - {"eval", "watch"}) | {"."}
_INTERP_RE = re.compile(r"(?:^|[\s;&|(/])(?:" + "|".join(sorted(INTERPRETERS)) + r")(?=$|[\s;&|)])")
_OP_RE = re.compile(r"<<<|<<-|<<|>>|&>>|&>|>&|<&|<>|>\||&&|\|\||\|&|;;&|;;|;&|[()<>;|&\n]")
_REDIRECTS = {"<<<", "<<-", "<<", ">>", "&>>", "&>", ">&", "<&", "<>", ">|", "<", ">"}
_PIPES = {"|", "|&"}
_GIT_OPTS_WITH_VALUE = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env",
                        "--super-prefix", "--attr-source"}
_GIT_LOCATION_OPTS = {"-C", "--git-dir", "--work-tree"}  # passed on to the check's git calls
_TREE_PARTS = {"", ".", "..", "*", "**", "$PWD", "${PWD}"}
_PWD_SUBS = {"pwd", "pwd -P", "pwd -L", "/bin/pwd", "git rev-parse --show-toplevel"}
_GIT_CONFIG_ENV_RE = re.compile(
    r"^GIT_CONFIG(?:_COUNT|_PARAMETERS|_GLOBAL|_SYSTEM|_KEY_\w*|_VALUE_\w*)?=")
_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*\+?=")
_REMOTE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_PUSH_VALUE_OPTS = (("--repo", "--rep"), ("--receive-pack", "--rece"), ("--exec", "--e"),
                    ("--push-option", "--pu"), ("--recurse-submodules", "--recu"))
_COMMIT_SHORT_VALUE = set("mFCct")  # take a value (attached or next word)
_COMMIT_SHORT_OPTIONAL = set("Su")  # optional value, attached only
_COMMIT_LONG_VALUE = {"--message", "--file", "--reuse-message", "--reedit-message", "--template",
                      "--author", "--date", "--cleanup", "--fixup", "--squash", "--trailer"}
# Options of other git commands whose value may be the next word (for the --no-verify check).
_SHORT_VALUE = set("mFsXxoCe")
_LONG_VALUE = {"--message", "--file", "--strategy", "--strategy-option", "--exec", "--onto",
               "--push-option", "--repo", "--receive-pack", "--template", "--author", "--date",
               "--trailer", "--cleanup", "--into-name", "--grep", "--format", "--pretty",
               "--extcmd", "--tool", "--reuse-message", "--reedit-message"}
_CONFIG_VALUE_OPTS = {"-f", "--file", "--blob", "--type", "--default", "--comment", "--value",
                      "--url"}
_CONFIG_READ_ACTIONS = {"--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l",
                        "--get-color", "--get-colorbool"}
_CONFIG_WRITE_ACTIONS = {"--add": "write", "--replace-all": "write", "--unset": "write",
                         "--unset-all": "write", "--rename-section": "section",
                         "--remove-section": "section", "--edit": "edit", "-e": "edit"}
_CONFIG_SUBCOMMANDS = {"get": "read", "list": "read", "set": "write", "unset": "write",
                       "rename-section": "section", "remove-section": "section", "edit": "edit"}
_CONFIG_SECTIONS = {"alias", "include", "includeif", "push", "help"}
# Config sections and environment variables whose values git runs as commands (a rename of a
# section into one of these sections can create such a key too).
_CODE_SECTIONS = {"sequence", "credential", "diff", "gpg", "filter", "pager", "interactive"}
_CODE_KEYS = {"core.editor", "sequence.editor", "core.sshcommand", "core.pager", "core.fsmonitor",
              "core.askpass", "credential.helper", "diff.external", "gpg.program",
              "interactive.difffilter"}
_CODE_ENV_RE = re.compile(r"^(GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_SSH|GIT_SSH_COMMAND|GIT_PAGER|"
                          r"GIT_EXTERNAL_DIFF|GIT_ASKPASS)\+?=(.*)\Z", re.S)
_PLAIN_VALUE_RE = re.compile(r"[A-Za-z0-9_./@%+:,~-]*\Z")  # one word, no shell characters
# An option word after a plain program name: -x, --name=value, or key=value.
_PLAIN_OPTION_RE = re.compile(r"(?:-[A-Za-z0-9_./@%+:,~=-]+"
                              r"|[A-Za-z0-9_.@%+:,~-]+=[A-Za-z0-9_./@%+:,~=-]*)\Z")
# Commands whose arguments are NAME=value assignments that take effect.
_ASSIGNERS = {"env", "export", "declare", "typeset", "readonly", "local"}
_SSH_BAD_CHARS = set(";|&$`#\n()<>")
# Parts of a word the shell fills in: ${...}, $NAME, $1, $@ ..., and $(...) / backquote markers.
_UNKNOWN_RE = re.compile(r"\$\{[^}]*\}?|\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@*#?$!-]|"
                         + _SUB_RE.pattern)
# Words before the command word: reserved words, and wrappers with the options of theirs that
# take a value as the next word (timeout also takes a duration).
_RESERVED = {"!", "{", "}", "if", "then", "elif", "else", "while", "until", "do", "done", "fi"}
_WRAPPERS = {
    "env": {"-u", "--unset", "-C", "--chdir"},
    "sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T", "-R", "--user",
             "--group", "--chdir", "--prompt", "--other-user", "--host"},
    "doas": {"-u", "-C"},
    "timeout": {"-s", "--signal", "-k", "--kill-after"},
    "nice": {"-n", "--adjustment"},
    "ionice": {"-c", "-n", "-p", "--class", "--classdata", "--pid"},
    "xargs": {"-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a", "--max-args", "--max-procs",
              "--delimiter", "--arg-file", "--max-lines", "--max-chars", "--eof", "--replace"},
    "stdbuf": {"-i", "-o", "-e"},
    "exec": {"-a"},
    "nohup": set(), "command": set(), "builtin": set(), "time": set(), "setsid": set(),
    "caffeinate": {"-t", "-w"}, "unbuffer": set(),
}

# Builtins of git 2.49 (--list-cmds=builtins): always real. Other names are real only when
# their git-<name> program exists (PATH or git --exec-path), else git runs an alias.
_GIT_BUILTINS = frozenset("""
    add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file
    check-attr check-ignore check-mailmap check-ref-format checkout checkout-index cherry
    cherry-pick clean clone column commit commit-graph commit-tree config count-objects
    credential credential-cache credential-store describe diagnose diff diff-files diff-index
    diff-tree difftool fast-export fast-import fetch fetch-pack fmt-merge-msg for-each-ref
    for-each-repo format-patch fsck fsck-objects gc get-tar-commit-id grep hash-object help
    hook index-pack init init-db interpret-trailers log ls-files ls-remote ls-tree mailinfo
    mailsplit maintenance merge merge-base merge-file merge-index merge-ours merge-recursive
    merge-recursive-ours merge-recursive-theirs merge-subtree merge-tree mktag mktree
    multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id pickaxe
    prune prune-packed pull push range-diff read-tree rebase receive-pack reflog refs remote
    remote-ext remote-fd repack replace replay rerere reset restore rev-list rev-parse revert rm
    send-pack shortlog show show-branch show-index show-ref sparse-checkout stage stash status
    stripspace switch symbolic-ref tag unpack-file unpack-objects update-index update-ref
    update-server-info upload-archive upload-pack var verify-commit verify-pack verify-tag
    version whatchanged worktree write-tree""".split())
# git 2.49 --list-cmds=main,others, plus lfs and filter-repo.
_GIT_SUBCOMMANDS = _GIT_BUILTINS | frozenset("""
    archimport credential-netrc credential-osxkeychain cvsexportcommit cvsimport cvsserver
    daemon filter-branch filter-repo http-backend http-fetch http-push imap-send instaweb lfs
    merge-octopus merge-one-file merge-resolve mergetool p4 quiltimport remote-ftp remote-ftps
    remote-http remote-https request-pull send-email shell submodule subtree""".split())
_EXEC_PATH = []  # filled once, lazily

LEASED_PUSH = "git push --force-with-lease --force-if-includes <remote> <branch>"
MSG = {
    "unleased": "kit_git_guard: every push must carry both --force-with-lease and "
                "--force-if-includes. Run `" + LEASED_PUSH + "` instead.",
    "force": "kit_git_guard: --force/-f, a +refspec, --mirror and --no-force-* are blocked: they "
             "overwrite remote commits. Run `" + LEASED_PUSH + "`; to undo a commit, add a new "
             "one (`git revert <sha>`) instead of rewriting history.",
    "submodules": "kit_git_guard: --recurse-submodules=on-demand|only pushes submodules without "
                  "the lease. Push each submodule itself with `" + LEASED_PUSH + "`.",
    "delete": "kit_git_guard: deleting main, master, dev or product on a remote is blocked. Ask the "
              "user to do it.",
    "prune": "kit_git_guard: git push --prune deletes remote branches that have no local "
             "copy. Push named branches with `" + LEASED_PUSH + "`; ask the user before "
             "deleting remote branches.",
    "behind": "kit_git_guard: this push to {b} does not contain {remote}/{b}, so it would not be "
              "a fast-forward. Run `git fetch {remote}` and `git rebase {remote}/{b}`, rerun the "
              "checks, then push again.",
    "no_answer": "kit_git_guard: could not check that this push to {b} contains {remote}/{b} "
                 "(git failed). Run `git fetch {remote}` and `git rebase {remote}/{b}` in the "
                 "repository, then push again.",
    "add_all": "kit_git_guard: `git add -A`, `--all`, `-u` with no path, `.`, `:/` and "
               "exclusion-only pathspecs stage files other agents may own. Run "
               "`git status --short`, then `git add <path> <path>` with your own files.",
    "commit_all": "kit_git_guard: `git commit -a`/`--all` (or a whole-tree or exclusion-only "
                  "pathspec) commits files other agents may own. Run `git add <path> <path>`, "
                  "then `git commit` without -a.",
    "rewrite": "kit_git_guard: git filter-branch, filter-repo, replace and update-ref -d rewrite "
               "or delete history. Fix forward with a new commit (`git revert <sha>`), or ask "
               "the user.",
    "no_verify": "kit_git_guard: --no-verify (and `git commit -n`) skips the git hooks. Run the "
                 "command without it and fix what the hook reports.",
    "hooks_path": "kit_git_guard: changing core.hooksPath (by -c, --config-env or git config) or "
                  "the config files git reads (GIT_CONFIG_* variables such as GIT_CONFIG_GLOBAL) "
                  "disables the git hooks. Run the git command without it.",
    "config": "kit_git_guard: setting alias.*, include.*, includeIf.*, help.autocorrect, "
              "push.*, remote.<name>.push or remote.<name>.mirror (by -c, --config-env or "
              "git config), or editing the config with git config --edit, can hide or change a "
              "blocked command. Run the git subcommand directly, without it.",
    "unknown_ref": "kit_git_guard: this push names its destination with a variable or "
                   "substitution ({ref}), so the guard cannot tell whether it goes to main, "
                   "master, dev or product. Write the branch name out: `" + LEASED_PUSH + "`.",
    "code_config": "kit_git_guard: {what} holds a command, and git runs that command, which "
                   "can hide a blocked git command. Set it only to one plain program name (for "
                   "example -c core.editor=vim, GIT_PAGER=cat, GIT_SSH_COMMAND='ssh -i <key>'), "
                   "or run the git command without it.",
    "unknown": "kit_git_guard: `git {sub}` is not a git builtin or an installed git command, so "
               "git would run an alias, which can hide a blocked command. Run the real git "
               "subcommand.",
    "release": "kit_git_guard: {what} is blocked: production releases (a published release, a "
               "v<N> tag, the prd branch) are Natan's alone in this repo. Do not retry another "
               "way; ask Natan.",
    "parse": "kit_git_guard: could not parse this command ({}), and it mentions git. Simplify "
             "it: one git call per Bash call, no nested quotes or substitutions.",
}


def release_guard_enabled():
    """The release guard is on only when CONFIG_PATH holds a JSON object with
    "release_guard": true. A missing, unreadable or invalid file means off; never raises."""
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return False
    return isinstance(data, dict) and data.get("release_guard") is True


class ParseError(Exception):
    pass


class Blocked(Exception):
    pass


def _git(cwd, opts, *args):
    """Run a read-only git command; return (exit code, stdout), or (None, "") on failure."""
    try:
        res = subprocess.run(["git"] + list(opts) + list(args), cwd=cwd or None,
                             capture_output=True, text=True, timeout=GIT_TIMEOUT)
    except Exception:
        return None, ""
    return res.returncode, res.stdout


class _State:
    """One _analyse call: its substitutions, the code strings found to check next, and the
    shared context (cwd)."""

    def __init__(self, ctx):
        self.subs, self.code, self.ctx = [], [], ctx


def _ph(text):
    return "".join(_PH.get(c, c) for c in text)


def _marker(subs, inner):
    subs.append(inner)
    return "%d" % (len(subs) - 1)


def _sub_paren(s, i, depth, subs):
    """s[i:] follows `$(`; return (marker, index after the matching `)`)."""
    if depth >= MAX_DEPTH:
        raise ParseError("substitutions nested too deeply")
    _, end = _scan(s, i, depth + 1, [], stop_paren=True)
    return _marker(subs, s[i:end]), end + 1


def _arith(s, i, depth, subs):
    """s[i:] starts with `((`. When it is arithmetic closed by `))`, add the substitutions
    inside it to subs and return the index after it; else return None."""
    if depth >= MAX_DEPTH:
        raise ParseError("substitutions nested too deeply")
    tmp = []
    try:
        _, end = _scan(s, i + 1, depth + 1, tmp, stop_paren=True, arith=True)
    except ParseError:
        return None
    if s[end - 1] != ")":
        return None
    subs.extend(tmp)
    return end + 1


def _sub_tick(s, i, subs):
    """s[i:] follows a backquote; return (marker, index after the closing backquote)."""
    inner = []
    n = len(s)
    while i < n:
        c = s[i]
        if c == "\\" and i + 1 < n:
            inner.append(s[i + 1] if s[i + 1] in "`$\\" else s[i:i + 2])
            i += 2
            continue
        if c == "`":
            return _marker(subs, "".join(inner)), i + 1
        inner.append(c)
        i += 1
    raise ParseError("unclosed backquote")


def _expansions(body, depth, subs):
    """Collect the $(...) and backquote substitutions of an unquoted here-document body."""
    i, n = 0, len(body)
    while i < n:
        if body[i] == "\\":
            i += 2
        elif body.startswith("$(", i):
            _, i = _dollar_paren(body, i, depth, subs)
        elif body[i] == "`":
            _, i = _sub_tick(body, i + 1, subs)
        else:
            i += 1


def _read_word(s, i):
    """Read a here-document delimiter word; return (text, quoted, next index)."""
    out, quoted, n = [], False, len(s)
    while i < n:
        c = s[i]
        if c in "'\"":
            j = s.find(c, i + 1)
            if j < 0:
                raise ParseError("unclosed quote in here-document delimiter")
            out.append(s[i + 1:j])
            quoted, i = True, j + 1
        elif c == "\\" and i + 1 < n:
            out.append(s[i + 1])
            quoted, i = True, i + 2
        elif c.isspace() or c in OPS:
            break
        else:
            out.append(c)
            i += 1
    return "".join(out), quoted, i


def _dollar_paren(s, i, depth, subs):
    """s[i:] starts with `$(`: an arithmetic $((..)) (becomes the word 0) or a command
    substitution (becomes a marker). Return (text, next index)."""
    if s.startswith("$((", i):
        end = _arith(s, i + 1, depth, subs)
        if end is not None:
            return "0", end
    return _sub_paren(s, i + 2, depth, subs)


def _scan(s, i, depth, subs, stop_paren, arith=False, bash=False):
    """Rewrite shell text for shlex: operator chars inside quotes or after a backslash become
    placeholders, substitutions become markers (their text goes to subs), comments and
    here-document bodies are dropped (bodies that run as code go to subs).

    Returns (flat text, index). With stop_paren, stops at the `)` that closes a `$(`.
    With arith (inside ((..)) or $((..))), << is a shift, not a here-document.
    With bash, a bare `{` inside ${...} does not nest: bash ends the expansion at the first
    unquoted `}` (`${x:-{}`), zsh's nesting is the other reading (review of 378e8ff,
    problem d; _analyse checks both).
    """
    out, paren, heredocs, line_start, n = [], 0, [], 0, len(s)
    param = 0  # depth inside ${...}, whose braces and commas are not a brace expansion
    while i < n:
        c = s[i]
        if c == "\\":
            if i + 1 >= n:
                raise ParseError("trailing backslash")
            nxt = s[i + 1]
            if nxt != "\n":  # backslash-newline is a line continuation
                out.append(_PH[nxt] if nxt in _PH else "\\" + nxt)
            i += 2
        elif c == "'":
            j = s.find("'", i + 1)
            if j < 0:
                raise ParseError("unclosed single quote")
            out.append("'" + _ph(s[i + 1:j]) + "'")
            i = j + 1
        elif c == "$" and s.startswith("$'", i):  # ANSI-C quoting: \' does not end it
            j, buf = i + 2, []
            while j < n and s[j] != "'":
                if s[j] == "\\" and j + 1 < n:
                    buf.append(s[j + 1] if s[j + 1] in "'\\" else s[j:j + 2])
                    j += 2
                else:
                    buf.append(s[j])
                    j += 1
            if j >= n:
                raise ParseError("unclosed $'...' quote")
            text = "".join(buf).replace("\\", "\\\\").replace('"', '\\"')
            out.append('"' + _ph(text) + '"')
            i = j + 1
        elif c == '"':
            buf, i = ['"'], i + 1
            while True:
                if i >= n:
                    raise ParseError("unclosed double quote")
                c = s[i]
                if c == '"':
                    buf.append('"')
                    i += 1
                    break
                if c == "\\" and i + 1 < n:
                    nxt = s[i + 1]
                    if nxt in '"\\':
                        buf.append("\\" + nxt)
                    elif nxt in "$`":
                        buf.append(nxt)
                    elif nxt != "\n":
                        buf.append("\\" + _PH.get(nxt, nxt))
                    i += 2
                elif s.startswith("$(", i):
                    mark, i = _dollar_paren(s, i, depth, subs)
                    buf.append(mark)
                elif c == "`":
                    mark, i = _sub_tick(s, i + 1, subs)
                    buf.append(mark)
                else:
                    buf.append(_PH.get(c, c))
                    i += 1
            out.append("".join(buf))
        elif s.startswith("$(", i):
            mark, i = _dollar_paren(s, i, depth, subs)
            out.append(mark)
        elif c == "`":
            mark, i = _sub_tick(s, i + 1, subs)
            out.append(mark)
        elif c == "#" and (not out or out[-1][-1:].isspace() or out[-1][-1:] in OPS):
            j = s.find("\n", i)
            i = n if j < 0 else j  # a comment runs to the end of the line
        elif c == "(" and not arith and s.startswith("((", i) and _arith(s, i, depth, []):
            i = _arith(s, i, depth, subs)  # an arithmetic command runs nothing itself
            out.append(" ; ")
        elif c == "(":
            paren += 1
            out.append(c)
            i += 1
        elif c == ")":
            if stop_paren and paren == 0:
                return "".join(out), i
            paren = max(paren - 1, 0)
            out.append(c)
            i += 1
        elif not arith and s.startswith("<<", i) and not s.startswith("<<<", i):
            j = i + 2
            strip = j < n and s[j] == "-"
            j += strip
            while j < n and s[j] in " \t":
                j += 1
            delim, quoted, j = _read_word(s, j)
            if not delim:
                raise ParseError("here-document without a delimiter")
            heredocs.append((delim, strip, quoted))
            out.append(" << '" + _ph(delim.replace("'", "")) + "' ")
            i = j
        elif c == "\n":
            out.append(c)
            i += 1
            if heredocs:
                runs = bool(_INTERP_RE.search("".join(out[line_start:]).translate(_UNPH)))
                for delim, strip, quoted in heredocs:
                    lines, found = [], False
                    while i < n:
                        j = s.find("\n", i)
                        j = n if j < 0 else j
                        line, i = s[i:j], min(j + 1, n)
                        if (line.lstrip("\t") if strip else line) == delim:
                            found = True
                            break
                        lines.append(line)
                    body = "\n".join(lines)
                    if not found and _mentions_git(body):
                        raise ParseError("here-document delimiter %r never found" % delim)
                    if runs:
                        subs.append(body)
                    elif not quoted:
                        _expansions(body, depth, subs)
                heredocs = []
            line_start = len(out)
        elif s.startswith("${", i):
            param += 1
            out.append("${")
            i += 2
        elif param and c in "{}":
            param += -1 if c == "}" else 0 if bash else 1
            out.append(c)
            i += 1
        else:
            out.append(_BRACE_MARK.get(c, c))  # an unquoted { } , (brace expansion)
            i += 1
    if stop_paren:
        raise ParseError("unclosed $(")
    return "".join(out), i


def _mark_free(word):
    return word.translate(_BRACE_UNMARK)


def _brace_sequence(s, a, b):
    """The words of the sequence body s[a:b] ({1..3}, {01..10..2}, {a..e}), None when it is
    not one, False when it has more than BRACE_MAX words."""
    m = _BRACE_SEQ_RE.match(s, a, b)
    if m is None:
        return None
    if m.group(1) is not None:
        lo, hi = int(m.group(1)), int(m.group(2))
        step = abs(int(m.group(3) or 1)) or 1
        if abs(hi - lo) // step >= BRACE_MAX:
            return False
        ends = (m.group(1).lstrip("+-"), m.group(2).lstrip("+-"))
        pad = max(map(len, ends)) if any(e.startswith("0") for e in ends) else 0
        nums = range(lo, hi + 1, step) if lo <= hi else range(lo, hi - 1, -step)
        return [("-" if k < 0 else "") + str(abs(k)).zfill(pad) for k in nums]
    lo, hi = ord(m.group(4)), ord(m.group(5))
    if abs(hi - lo) >= BRACE_MAX:
        return False
    return [chr(k) for k in (range(lo, hi + 1) if lo <= hi else range(lo, hi - 1, -1))]


def _brace_expand(s, budget):
    """The words the marked word s expands to (marks undone), or None past BRACE_MAX results,
    the shared budget (characters built) or BRACE_DEPTH nested comma groups. A group needs a
    top-level comma or a sequence body; others stay literal ({}, {x}, {ma..x}), as do
    unmatched braces."""
    match, commas, stack = {}, {}, []
    for k, c in enumerate(s):
        if c == _BRACE_OPEN:
            stack.append(k)
            commas[k] = []
        elif c == _BRACE_CLOSE and stack:
            match[stack.pop()] = k
        elif c == _BRACE_COMMA and stack:
            commas[stack[-1]].append(k)

    def words(a, b, depth=0):
        if depth > BRACE_DEPTH:
            return None
        results, lit, i = [""], a, a
        while i < b:
            k = match.get(i) if s[i] == _BRACE_OPEN else None
            alts = None
            if k is not None:
                if commas[i]:
                    alts = []
                    bounds = [i] + commas[i] + [k]
                    for x, y in zip(bounds, bounds[1:]):
                        part = words(x + 1, y, depth + 1)
                        if part is None or len(alts) + len(part) > BRACE_MAX:
                            return None
                        alts.extend(part)
                else:
                    alts = _brace_sequence(s, i + 1, k)
                    if alts is False:
                        return None
            if alts is None:
                i += 1
                continue
            prefix = _mark_free(s[lit:i])
            if len(results) * len(alts) > BRACE_MAX:
                return None
            results = [r + prefix + alt for r in results for alt in alts]
            budget[0] -= sum(len(r) + 1 for r in results)
            if budget[0] < 0:
                return None
            i = lit = k + 1
        tail = _mark_free(s[lit:b])
        return [r + tail for r in results]

    return words(0, len(s))


def _may_make_git(word):
    """An expansion of word could be `git` or `gh` or end in /git or /gh: g and i and t, or g
    and h, appear in that order (any case), or it holds a character sequence ({f..h}: not
    two digits)."""
    low = word.lower()
    rest = iter(low)
    if all(c in rest for c in "git"):
        return True
    rest = iter(low)
    if all(c in rest for c in "gh"):
        return True
    return any(not (m.group(1).isdigit() and m.group(2).isdigit())
               for m in _BRACE_CHAR_SEQ_RE.finditer(word))


def _brace_variants(seg):
    """bash and zsh expand unquoted braces before git sees the words (`git commit {-n,-q}`
    runs git commit -n -q; review of 7d6ed02, finding 2). The segments to check for one
    simple command whose words hold brace marks (_scan): the words as written (marks undone),
    and the words after expansion, with the empty words zsh keeps and without them (bash
    drops them). A word past the expander's limits blocks when any word of its command
    could make a git or gh word (_may_make_git); else the command, which then holds neither
    and runs no git, is checked as written."""
    plain = [_mark_free(w) for w in seg]
    if not any(_BRACE_OPEN in w for w in seg):
        return [plain]
    budget = [BRACE_WORK]
    keep, drop = [], []
    for w, p in zip(seg, plain):
        res = _brace_expand(w, budget) if _BRACE_OPEN in w else [p]
        if res is None:
            if any(map(_may_make_git, plain)):
                raise Blocked(MSG["parse"].format("a brace expansion too large to check"))
            return [plain]
        keep.extend(res)
        drop.extend(r for r in res if r)
    return [plain, keep] + ([drop] if drop != keep else [])


def _pipelines(flat):
    """Split flat text into pipelines: lists of simple commands (lists of words), with
    redirections dropped. A pipeline ends at any separator other than | |& or `)`. A simple
    command with unquoted braces comes once per _brace_variants list."""
    lex = shlex.shlex(flat, posix=True, punctuation_chars=OPS)
    lex.whitespace = lex.whitespace.replace("\n", "")
    lex.whitespace_split = True
    lex.commenters = ""
    try:
        tokens = list(lex)
    except ValueError as e:
        raise ParseError(str(e))
    groups, group, cur, skip = [], [], [], False

    def end_segment(sep):
        nonlocal cur, group
        if cur:
            group.extend(_brace_variants(cur))
        cur = []
        if sep not in _PIPES and sep != ")" and group:
            groups.append(group)
            group = []

    for tok in tokens:
        if tok and all(ch in OPS for ch in tok):
            for op in _OP_RE.findall(tok):
                if op in _REDIRECTS:
                    if cur and cur[-1].isdigit():
                        cur.pop()  # the fd of 2>&1
                    skip = True
                else:
                    end_segment(op)
                    skip = False
        elif skip:
            skip = False
        else:
            cur.append(tok.translate(_UNPH))
    end_segment(None)
    return groups


def _resub(word, subs):
    return _SUB_RE.sub(lambda m: "$(" + subs[int(m.group(1))] + ")", word)


def _base(word):
    return word.rsplit("/", 1)[-1]


def _is_git(word, subs):
    if _base(word).lower() == "git":
        return True
    return any(re.search(r"(?i)git", subs[int(m.group(1))]) for m in _SUB_RE.finditer(word))


def _is_gh(word, subs, command_word):
    """word is gh, or (as the command word) one substitution that mentions gh: $(which gh)."""
    if _base(word).lower() == "gh":
        return True
    m = _SUB_RE.fullmatch(word)
    return bool(command_word and m and re.search(r"(?i)\bgh\b", subs[int(m.group(1))]))


def _plain_git(word, subs):
    """word names git itself: `git`, a path ending in /git, or one whole substitution."""
    return _base(word).lower() == "git" or bool(_SUB_RE.fullmatch(word))


def _command(seg):
    """Return (index of the command word or None, code strings run by env -S)."""
    i, n = 0, len(seg)
    while i < n:
        w = seg[i]
        base = _base(w)
        if _ASSIGN_RE.match(w) or w in _RESERVED:
            i += 1
            continue
        if base not in _WRAPPERS:
            return i, []
        values, durations = _WRAPPERS[base], int(base == "timeout")
        i += 1
        while i < n:
            a = seg[i]
            if a == "--":
                i += 1
                break
            if base == "env" and _ASSIGN_RE.match(a):
                i += 1
                continue
            if base == "env" and (a == "--split-string" or a.startswith("--split-string=")):
                value = a.partition("=")[2] if "=" in a else " ".join(seg[i + 1:i + 2])
                rest = seg[i + (1 if "=" in a else 2):]
                return None, [" ".join([value] + rest)]
            if base == "env" and a.startswith("-") and not a.startswith("--"):
                for k, ch in enumerate(a[1:]):
                    if ch in "uC":
                        break  # the rest, or the next word, is the value
                    if ch == "S":
                        value = a[k + 2:]
                        rest = seg[i + 1:] if value else seg[i + 2:]
                        value = value or " ".join(seg[i + 1:i + 2])
                        return None, [" ".join([value] + rest)]
            if a.startswith("-") and len(a) > 1:
                i += 2 if a in values else 1
                continue
            if durations:
                durations -= 1
                i += 1
                continue
            break
    return None, []


def _abbrev(tok, option, shortest):
    return len(tok) >= len(shortest) and option.startswith(tok)


def _pwd_sub(text):
    """The substitution prints the current directory: pwd, git rev-parse --show-toplevel,
    or realpath / readlink -f of `.`."""
    words = text.split()
    if " ".join(words) in _PWD_SUBS:
        return True
    return (len(words) >= 2 and words[-1] in (".", "./")
            and (_base(words[0]) == "realpath" and all(w.startswith("-") for w in words[1:-1])
                 or _base(words[0]) == "readlink" and words[1:-1] in (["-f"], ["-e"], ["-m"])))


def _whole_tree(word, subs):
    word = _SUB_RE.sub(lambda m: "$PWD" if _pwd_sub(subs[int(m.group(1))]) else m.group(0), word)
    if word.startswith(":("):
        close = word.find(")")
        if close > 0:
            attrs = {a.strip() for a in word[2:close].split(",")}
            word = word[close + 1:]
            if word == "" and "top" in attrs:
                return True
    elif word.startswith(":/"):
        word = word[2:]
        if word == "":
            return True
    if word == "~+" or word.startswith("~+/"):
        word = "$PWD" + word[2:]
    parts = word.split("/")
    if not any(parts):
        return False  # "" or "/"
    kept = []  # the path with `.` and empty parts dropped and `x/..` pairs removed
    for p in parts:
        if p in ("", "."):
            continue
        if p == ".." and kept and kept[-1] not in _TREE_PARTS:
            kept.pop()
        else:
            kept.append(p)
    return all(p in _TREE_PARTS for p in kept)


def _is_exclusion(word):
    """:!x, :^x, :(exclude)x and short-magic mixes such as :/!x."""
    if word.startswith(":("):
        close = word.find(")")
        return close > 0 and "exclude" in {a.strip().lower() for a in word[2:close].split(",")}
    if word.startswith(":"):
        j = 1
        while j < len(word) and word[j] in "/!^":
            j += 1
        return "!" in word[1:j] or "^" in word[1:j]
    return False


def _check_paths(paths, subs, key):
    if any(_whole_tree(p, subs) for p in paths) or (paths and all(map(_is_exclusion, paths))):
        raise Blocked(MSG[key])


def _branch_name(ref):
    ref = ref.lstrip("+")
    for prefix in ("refs/", "heads/"):
        if ref.startswith(prefix):
            ref = ref[len(prefix):]
    return ref


def _protected(ref):
    return _branch_name(ref.rsplit(":", 1)[-1]) in PROTECTED


def _current_branch(cwd, opts, remote):
    rc, out = _git(cwd, opts, "symbolic-ref", "--quiet", "--short", "HEAD")
    if rc == 0:
        return out.strip()
    if rc == 1:
        return None  # detached HEAD: a push with no refspec fails by itself
    raise Blocked(MSG["no_answer"].format(b="the current branch", remote=remote))


def _check_contains(cwd, opts, remote, b, src, need_local):
    """Block unless src contains refs/remotes/<remote>/<b> (or that ref does not exist)."""
    args = dict(b=b, remote=remote)
    if need_local:
        rc, _ = _git(cwd, opts, "rev-parse", "--verify", "--quiet", src)
        if rc == 1:
            return  # no local branch: --all or a wildcard pushes nothing to b
        if rc != 0:
            raise Blocked(MSG["no_answer"].format(**args))
    tip = "refs/remotes/%s/%s" % (remote, b)
    rc, _ = _git(cwd, opts, "rev-parse", "--verify", "--quiet", tip)
    if rc == 1:
        return  # no remote-tracking ref here: nothing to compare with
    if rc != 0:
        raise Blocked(MSG["no_answer"].format(**args))
    rc, _ = _git(cwd, opts, "merge-base", "--is-ancestor", tip, src)
    if rc == 1:
        raise Blocked(MSG["behind"].format(**args))
    if rc != 0:
        raise Blocked(MSG["no_answer"].format(**args))


def _printable(text, limit=60):
    return "".join(ch for ch in text[:limit] if ch.isprintable())


def _last_literal_colon(ref):
    """Index of the last `:` outside ${...} and substitutions (git splits a refspec at its
    last colon), or -1."""
    spans = [m.span() for m in _UNKNOWN_RE.finditer(ref)]
    for i in range(len(ref) - 1, -1, -1):
        if ref[i] == ":" and not any(a <= i < b for a, b in spans):
            return i
    return -1


def _may_be_protected(ref):
    """ref, with its unknown parts standing for any text, could name main, master, dev or product."""
    pattern, pos = [], 0
    for m in _UNKNOWN_RE.finditer(ref):
        pattern += [re.escape(ref[pos:m.start()]), ".*"]
        pos = m.end()
    pattern.append(re.escape(ref[pos:]))
    regex = re.compile("".join(pattern), re.S)
    return any(regex.fullmatch(prefix + b) for b in PROTECTED
               for prefix in ("", "heads/", "refs/", "refs/heads/"))


def _check_protected_targets(positional, all_branches, cwd, opts, subs):
    remote = positional[0] if positional else "origin"
    if not _REMOTE_NAME_RE.match(remote):
        remote = "origin"  # a URL or path: compare with origin's tracking refs
    targets = []  # (branch, source, the source must exist locally)
    every = [(b, "refs/heads/" + b, True) for b in sorted(PROTECTED)]
    refspecs = positional[1:]
    if all_branches:
        targets += every
    elif not refspecs:
        refspecs = ["HEAD"]
    for r in refspecs:
        if "*" in r:
            targets += every
            continue
        r = r.lstrip("+")
        colon = _last_literal_colon(r)
        if colon < 0:
            if not _UNKNOWN_RE.sub("", r):
                r = "HEAD"  # one unknown word, as in -u origin "$(git branch --show-current)"
            src = dst = r
            if src in ("HEAD", "@"):
                dst = _current_branch(cwd, opts, remote) or ""
        else:
            src, dst = r[:colon], r[colon + 1:]
        if _UNKNOWN_RE.search(dst):
            if _may_be_protected(dst):
                raise Blocked(MSG["unknown_ref"].format(ref=_printable(_resub(r, subs))))
            continue
        b = _branch_name(dst)
        if not src or b not in PROTECTED:
            continue  # a :main delete is checked in _check_push
        if _UNKNOWN_RE.search(src):
            raise Blocked(MSG["no_answer"].format(b=b, remote=remote))
        targets.append((b, src, False))
    seen = set()
    for b, src, need_local in targets:
        if (b, src) not in seen:
            seen.add((b, src))
            _check_contains(cwd, opts, remote, b, src, need_local)


def _check_push(args, st, opts):
    lease = includes = dashdash = delete = all_branches = tags = False
    skip, positional, repo_opt = None, [], False
    for a in args:
        if dashdash:
            positional.append(a)
            continue
        if skip:
            if skip == "--recurse-submodules" and a in ("on-demand", "only"):
                raise Blocked(MSG["submodules"])
            skip = None
            continue
        if a == "--":
            dashdash = True
        elif a in ("-h", "--help"):
            return  # prints the usage only
        elif a.startswith("--"):
            name, eq, value = a.partition("=")
            if name == "--force-with-lease":
                lease = True
            elif a == "--force-if-includes":
                includes = True
            elif name.startswith("--no-for") or _abbrev(name, "--force", "--f") or _abbrev(
                    name, "--mirror", "--m"):
                raise Blocked(MSG["force"])
            elif _abbrev(name, "--prune", "--pru"):
                raise Blocked(MSG["prune"])
            elif _abbrev(name, "--delete", "--de"):
                delete = True
            elif _abbrev(name, "--all", "--al") or _abbrev(name, "--branches", "--br"):
                all_branches = True
            elif _abbrev(name, "--tags", "--ta") or _abbrev(name, "--follow-tags", "--fol"):
                tags = True
            else:
                for opt, shortest in _PUSH_VALUE_OPTS:
                    if _abbrev(name, opt, shortest):
                        repo_opt = repo_opt or opt == "--repo"
                        if opt == "--recurse-submodules" and value in ("on-demand", "only"):
                            raise Blocked(MSG["submodules"])
                        if not eq:
                            skip = opt
                        break
        elif a.startswith("-") and len(a) > 1:
            for idx, ch in enumerate(a[1:]):
                if ch == "f":
                    raise Blocked(MSG["force"])
                if ch == "d":
                    delete = True
                if ch == "o":
                    if idx == len(a) - 2:
                        skip = "-o"  # the value is the next word
                    break
        else:
            positional.append(a)
    if st.ctx.get("release_guard"):
        _check_release_push(positional[0 if repo_opt else 1:], tags, all_branches, delete, st, opts)
    for p in positional:
        if p.startswith("+") and len(p) > 1:
            raise Blocked(MSG["force"])
        if (delete or p.startswith(":")) and _protected(p):
            raise Blocked(MSG["delete"])
    if not (lease and includes):
        raise Blocked(MSG["unleased"])
    if not delete:
        _check_protected_targets(positional, all_branches, st.ctx["cwd"], opts, st.subs)


# ---------------------------------------------------------------- release guard (opt-in)

_VERSION_TAG_RE = re.compile(r"v\d")  # a tag named v<digit>...
_PUSH_TAG_RE = re.compile(r"v[\d*?\[]|[*?\[]")  # the part after tags/: a version tag or wildcard
# Destinations an unknown part (a variable) could stand for: prd, or a version tag.
_RELEASE_SAMPLES = ("prd", "heads/prd", "refs/heads/prd", "v0", "tags/v0", "refs/tags/v0")
_GH_READ_RELEASE = {"view", "list", "download", "verify", "verify-asset"}
_GH_VALUE_OPTS = {"-R", "--repo", "--hostname"}
_GH_WORKFLOW_VALUE_OPTS = _GH_VALUE_OPTS | {"-F", "--field", "-f", "--raw-field", "-r", "--ref"}
_GH_API_SHORT_VALUE = set("XfFHqtp")  # -X method, -f/-F field, -H header, -q jq, -t, -p
_GH_API_LONG_VALUE = {"--hostname", "--cache", "--header", "--jq", "--template", "--preview"}
_GH_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_TAG_LONG_VALUE = {"--message", "--file", "--local-user", "--cleanup", "--sort", "--format",
                   "--trailer"}
_TAG_LIST_LONG = ("--contains", "--no-contains", "--merged", "--no-merged", "--points-at")


def _release_block(what):
    return Blocked(MSG["release"].format(what=what))


def _unknown_fits(ref, candidates):
    """ref, with its unknown parts standing for any text, could be one of candidates."""
    pattern, pos = [], 0
    for m in _UNKNOWN_RE.finditer(ref):
        pattern += [re.escape(ref[pos:m.start()]), ".*"]
        pos = m.end()
    pattern.append(re.escape(ref[pos:]))
    regex = re.compile("".join(pattern), re.S)
    return any(regex.fullmatch(c) for c in candidates)


def _release_dest(d):
    """What a push destination names: "prd", "tag" (a version tag or a tags/ wildcard), "wild"
    (a wildcard that may cover the prd branch) or None."""
    if d.startswith("refs/"):
        d = d[5:]
    if d.startswith("tags/"):
        return "tag" if _PUSH_TAG_RE.match(d[5:]) else None
    full = d
    explicit = d.startswith("heads/")
    if explicit:
        d = d[6:]
    if d == "prd":
        return "prd"
    if not explicit and _VERSION_TAG_RE.match(d):
        return "tag"
    if "*" in d or "?" in d:
        glob = "".join(".*" if ch in "*?" else re.escape(ch)
                       for ch in re.sub(r"\[[^\]]*\]", "?", full))
        if re.fullmatch(glob, "tags/v0", re.S):
            return "tag"  # a wildcard that covers version tags (refs/*:refs/*)
        return "wild"
    return None


def _may_be_release_target(dst):
    """dst has unknown parts that could make it prd or a version tag."""
    return _unknown_fits(dst, _RELEASE_SAMPLES) or any(
        _release_dest(_UNKNOWN_RE.sub(fill, dst)) in ("prd", "tag") for fill in ("", "0"))


def _check_release_push(refspecs, tags, all_branches, delete, st, opts):
    if tags:
        raise _release_block("git push --tags / --follow-tags")
    cwd = st.ctx["cwd"]
    head = not delete and not refspecs  # no refspec: the current branch is pushed
    wild = all_branches
    for p in refspecs:
        r = p.lstrip("+")
        colon = _last_literal_colon(r)
        if colon < 0:
            if not delete and (r in ("HEAD", "@") or not _UNKNOWN_RE.sub("", r)):
                head = True  # HEAD, or one unknown word taken as HEAD
                continue
            dst = r
        else:
            dst = r[colon + 1:]
            if not dst and colon == 0:
                wild = True  # a bare ":" pushes every matching branch
                continue
        if _UNKNOWN_RE.search(dst):
            if _may_be_release_target(dst):
                raise _release_block("a push to a destination that may be prd or a version tag (%s)"
                                     % _printable(_resub(r, st.subs)))
            continue
        kind = _release_dest(dst)
        if kind == "prd":
            raise _release_block("git push to the prd branch")
        if kind == "tag":
            raise _release_block("git push of a version tag (v<N>)")
        wild = wild or kind == "wild"
    if head and _current_branch(cwd, opts, "origin") == "prd":
        raise _release_block("git push of the prd branch")
    if wild:
        rc, _ = _git(cwd, opts, "rev-parse", "--verify", "--quiet", "refs/heads/prd")
        if rc == 0:
            raise _release_block("git push that would include the local prd branch")
        if rc != 1:
            raise Blocked(MSG["no_answer"].format(b="prd", remote="origin"))


def _check_tag(args, st):
    """git tag: block creating, moving or deleting a tag named v<digit>..."""
    delete = listing = dashdash = skip = False
    names = []
    for a in args:
        if skip:
            skip = False
        elif dashdash:
            names.append(a)
        elif a == "--":
            dashdash = True
        elif a.startswith("--"):
            name, eq, _ = a.partition("=")
            if _abbrev(name, "--delete", "--d"):
                delete = True
            elif _abbrev(name, "--list", "--li") or _abbrev(name, "--verify", "--ve") \
                    or name in _TAG_LIST_LONG:
                listing = True
            elif name in _TAG_LONG_VALUE and not eq:
                skip = True
        elif a.startswith("-") and len(a) > 1:
            for idx, ch in enumerate(a[1:]):
                if ch == "d":
                    delete = True
                elif ch in "lvn":
                    listing = True
                    if ch == "n":
                        break  # -n[<num>]
                elif ch in "mFu":
                    skip = idx == len(a) - 2  # the value is the next word
                    break
        else:
            names.append(a)
    if listing and not delete:
        return
    for name in (names if delete else names[:1]):
        if _VERSION_TAG_RE.match(name) or (
                _UNKNOWN_RE.search(name) and (
                    _unknown_fits(name, ("v0",)) or _VERSION_TAG_RE.match(_UNKNOWN_RE.sub("0", name)))):
            raise _release_block("git tag %s" % ("-d of a version tag" if delete
                                                 else "creating or moving a version tag"))


def _gh_words(args, value_opts):
    """The non-option words of gh arguments as (index, word); an option in value_opts takes
    the next word as its value."""
    out, i, n = [], 0, len(args)
    while i < n:
        a = args[i]
        if a == "--":
            out += list(enumerate(args[i + 1:], i + 1))
            break
        if a.startswith("-") and len(a) > 1:
            i += 2 if a in value_opts else 1
        else:
            out.append((i, a))
            i += 1
    return out


def _gh_api_write(args):
    """(is a write call, endpoint, every other word) for the arguments after `gh api`."""
    method, fields, endpoint, rest = None, False, None, []
    i, n = 0, len(args)

    def value(a, take_next):
        nonlocal i
        if take_next:
            i += 1
            return args[i] if i < n else ""
        return None

    while i < n:
        a = args[i]
        if a == "--":
            rest += args[i + 1:]
            endpoint = endpoint if endpoint is not None else (args[i + 1] if i + 1 < n else None)
            break
        if a.startswith("--"):
            name, eq, val = a.partition("=")
            take = not eq
            if name == "--method":
                method = val if eq else value(a, take)
            elif name in ("--field", "--raw-field", "--input"):
                fields = True
                v = val if eq else value(a, take)
                rest.append(v or "")
            elif name in _GH_API_LONG_VALUE and take:
                rest.append(value(a, take) or "")
        elif a.startswith("-") and len(a) > 1:
            for idx, ch in enumerate(a[1:]):
                if ch in _GH_API_SHORT_VALUE:
                    attached = a[idx + 2:]
                    if attached.startswith("="):
                        attached = attached[1:]  # -X=POST is accepted by gh
                    v = attached if attached else value(a, True)
                    if ch == "X":
                        method = v
                    elif ch in "fF":
                        fields = True
                        rest.append(v or "")
                    break
        else:
            if endpoint is None:
                endpoint = a
            else:
                rest.append(a)
        i += 1
    write = fields if method is None else (
        method.strip().upper() not in ("GET", "HEAD") or bool(_UNKNOWN_RE.search(method)))
    return write, endpoint, rest


def _check_gh(args, st):
    """gh commands that publish, change or delete releases or run a release workflow."""
    words = _gh_words(args, _GH_VALUE_OPTS)
    group = words[0][1] if words else ""
    action = words[1][1] if len(words) > 1 else ""
    if group == "release":
        if action and action not in _GH_READ_RELEASE:
            raise _release_block("gh release %s" % _printable(action, 20))
    elif group == "workflow" and action in ("run", "enable", "disable"):
        after = args[words[1][0] + 1:]
        for _, w in _gh_words(after, _GH_WORKFLOW_VALUE_OPTS):
            if "release" in w.lower():
                raise _release_block("gh workflow %s of a release workflow" % action)
    elif group == "alias" and action in ("set", "import"):
        raise _release_block("gh alias %s (an alias can hide a release command)" % action)
    elif group == "api":
        write, endpoint, rest = _gh_api_write(args[words[0][0] + 1:])
        if not write or endpoint is None:
            return
        path = _resub(endpoint, st.subs).lower()
        if not _UNKNOWN_RE.sub("", endpoint):
            raise _release_block("a gh api write call to an endpoint the guard cannot read")
        everything = [path] + [_resub(w, st.subs).lower() for w in rest]
        if "/releases" in path and not path.rstrip("/").endswith("/releases/generate-notes"):
            raise _release_block("a gh api write call on releases")
        if "/actions/workflows/" in path and "release" in path.split("/actions/workflows/", 1)[1]:
            raise _release_block("a gh api write call on a release workflow")
        if ("/git/refs" in path or "/git/tags" in path) and any(
                re.search(r"(?:^|[=/])tags/v\d|heads/prd(?![\w-])", w) for w in everything):
            raise _release_block("a gh api write call on a version tag or the prd branch")


def _check_add(args, subs):
    update = dashdash = False
    paths = []
    for a in args:
        if dashdash:
            paths.append(a)
        elif a == "--":
            dashdash = True
        elif a.startswith("--"):
            name = a.split("=", 1)[0]
            if (_abbrev(name, "--all", "--a")
                    or _abbrev(name, "--no-ignore-removal", "--no-ignore-r")
                    or _abbrev(name, "--pathspec-from-file", "--pathspec-fr")):
                raise Blocked(MSG["add_all"])
            if _abbrev(name, "--update", "--u"):
                update = True
        elif a.startswith("-") and len(a) > 1:
            if "A" in a[1:]:
                raise Blocked(MSG["add_all"])
            update = update or "u" in a[1:]
        else:
            paths.append(a)
    _check_paths(paths, subs, "add_all")
    if update and not paths:
        raise Blocked(MSG["add_all"])


def _check_commit(args, subs):
    skip = dashdash = False
    paths = []
    for a in args:
        if skip:
            skip = False
        elif dashdash:
            paths.append(a)
        elif a == "--":
            dashdash = True
        elif a.startswith("--"):
            if a.startswith("--no-veri"):
                raise Blocked(MSG["no_verify"])
            if a == "--all" or _abbrev(a.split("=", 1)[0], "--pathspec-from-file",
                                       "--pathspec-fr"):
                raise Blocked(MSG["commit_all"])
            skip = a in _COMMIT_LONG_VALUE
        elif a.startswith("-") and len(a) > 1:
            for idx, ch in enumerate(a[1:]):
                if ch == "a":
                    raise Blocked(MSG["commit_all"])
                if ch == "n":
                    raise Blocked(MSG["no_verify"])
                if ch in _COMMIT_SHORT_VALUE:
                    skip = idx == len(a) - 2  # the value is the next word
                    break
                if ch in _COMMIT_SHORT_OPTIONAL:
                    break
        else:
            paths.append(a)
    _check_paths(paths, subs, "commit_all")


def _no_verify_prefix(sub):
    """The shortest abbreviation of --no-verify git accepts for sub: git am has no other
    option starting --no-v, so --no-v is --no-verify there (a name git does not list, an
    alias, gets it too); commit, merge, push and the rest also have --no-verbose or
    --no-verify-signatures, so they need --no-veri."""
    return "--no-v" if sub == "am" or sub not in _GIT_SUBCOMMANDS else "--no-veri"


def _check_no_verify(args, sub):
    """--no-verify among the option words; option values and words after -- do not count."""
    skip = False
    prefix = _no_verify_prefix(sub)
    for a in args:
        if skip:
            skip = False
        elif a == "--":
            return
        elif a.startswith("--"):
            if a.startswith(prefix):
                raise Blocked(MSG["no_verify"])
            skip = a in _LONG_VALUE
        elif a.startswith("-") and len(a) > 1:
            for idx, ch in enumerate(a[1:]):
                if ch in _SHORT_VALUE:
                    skip = idx == len(a) - 2  # the value is the next word
                    break


def _config_key_message(key):
    k = key.strip().lower()
    if k == "core.hookspath":
        return MSG["hooks_path"]
    if (k.startswith(("alias.", "include.", "includeif.", "push.")) or k == "help.autocorrect"
            or (k.startswith("remote.") and k.endswith((".push", ".mirror")))):
        return MSG["config"]
    return None


def _runs_code(key):
    """git runs the value of this config key as a command."""
    k = key.strip().lower()
    return (k in _CODE_KEYS or k.startswith("pager.") or k.endswith(".textconv")
            or (k.startswith("gpg.") and k.endswith(".program"))
            or (k.startswith("filter.") and k.endswith((".clean", ".smudge", ".process")))
            or (k.startswith("credential.") and k.endswith(".helper")))


def _plain_ssh(value):
    """`ssh <options>` with no shell characters, substitutions or *Command options."""
    return (value.startswith("ssh ") and not _SSH_BAD_CHARS & set(value)
            and not _SUB_RE.search(value) and "command" not in value.lower())


def _plain_with_options(value):
    """A plain program name followed only by option words (-R, --wait, --x=y, k=v), with no
    shell characters, no shell as the program and no word containing `command`."""
    words = value.split(" ")
    return (len(words) > 1 and all(words) and words[0] and _PLAIN_VALUE_RE.match(words[0])
            and not words[0].startswith("-") and _base(words[0]) not in INTERPRETERS
            and all(_PLAIN_OPTION_RE.match(w) for w in words[1:])
            and "command" not in value.lower())


def _check_code_value(what, value, ssh=False):
    """Block a command-running setting unless its value is one plain word, a plain program
    with option words (less -R, code --wait), or, for GIT_SSH_COMMAND, a plain ssh call.
    value None: unknown until the shell runs."""
    if value is not None and (_PLAIN_VALUE_RE.match(value) or _plain_with_options(value)
                              or (ssh and _plain_ssh(value))):
        return
    raise Blocked(MSG["code_config"].format(what=_printable(what)))


def _check_config_key(kv, from_env=False):
    """kv: key=value from -c, or key=ENVVAR from --config-env (then the value is unknown)."""
    key, _, value = kv.partition("=")
    message = _config_key_message(key)
    if message:
        raise Blocked(message)
    if _runs_code(key):
        _check_code_value(key, None if from_env else value)


def _check_config(rest):
    action, positional, i, n, unset = None, [], 0, len(rest), False
    while i < n:
        a = rest[i]
        if a == "--":
            positional += rest[i + 1:]
            break
        if a.startswith("-") and len(a) > 1:
            name = a.split("=", 1)[0]
            if a in _CONFIG_VALUE_OPTS:
                i += 2
                continue
            if name in _CONFIG_READ_ACTIONS:
                action = action or "read"
            else:
                writes = [w for w in _CONFIG_WRITE_ACTIONS if w == name or (
                    name.startswith("--") and len(name) >= 4 and w.startswith(name))]
                if writes:
                    unset = unset or all(w.startswith("--unset") for w in writes)
                    kinds = {_CONFIG_WRITE_ACTIONS[w] for w in writes}
                    action = "edit" if "edit" in kinds else (
                        "section" if "section" in kinds else "write")
            i += 1
            continue
        if not positional and action is None and a in _CONFIG_SUBCOMMANDS:
            action, unset = _CONFIG_SUBCOMMANDS[a], a == "unset"
        else:
            positional.append(a)
        i += 1
    if action is None:
        action = "write" if len(positional) >= 2 else "read"
    if action == "edit":
        raise Blocked(MSG["config"])
    if action == "section":
        for section in positional:
            top = section.lower().split(".", 1)[0]
            if top == "core":
                raise Blocked(MSG["hooks_path"])
            if top in _CONFIG_SECTIONS or "$" in section or _SUB_RE.search(section):
                raise Blocked(MSG["config"])
            if top in _CODE_SECTIONS:
                raise Blocked(MSG["code_config"].format(what="the config section " +
                                                        _printable(section)))
    if any("core.hookspath" in a.lower() for a in rest):
        if not (rest[-1].lower() == "core.hookspath" and action == "read"
                and len(positional) == 1):
            raise Blocked(MSG["hooks_path"])
    if action == "write" and positional:
        key = positional[0]
        if "$" in key or _SUB_RE.search(key):
            raise Blocked(MSG["config"])  # unknown until the shell runs
        _check_config_key(key)
        if _runs_code(key) and len(positional) >= 2 and not unset:
            _check_code_value(key, positional[1])


def _argv_code(words, subs):
    """Code run from an argument list: the words joined, and each word holding spaces."""
    words = [_resub(w, subs) for w in words]
    return [" ".join(words)] + [w for w in words if any(ch.isspace() for ch in w)]


def _option_code(rest, subs, short, long_name, long_shortest, short_values):
    """Values of a code-running option (-x <cmd>, --exec=<cmd>) in git arguments."""
    code, take = [], False
    for a in rest:
        if take:
            code.append(_resub(a, subs))
            take = False
        elif a == "--":
            break
        elif a.startswith("--"):
            name, eq, value = a.partition("=")
            if _abbrev(name, long_name, long_shortest):
                if eq:
                    code.append(_resub(value, subs))
                else:
                    take = True
        elif a.startswith("-") and len(a) > 1:
            for idx, ch in enumerate(a[1:]):
                if ch == short:
                    value = a[idx + 2:]
                    if value:
                        code.append(_resub(value, subs))
                    else:
                        take = True
                    break
                if ch in short_values:
                    break
    return code


def _real_subcommand(sub):
    """sub is a git builtin, or a git-<sub> program exists (so git runs it, not an alias)."""
    if sub in _GIT_BUILTINS:
        return True
    if sub not in _GIT_SUBCOMMANDS or "/" in sub:
        return False
    if shutil.which("git-" + sub):
        return True
    if not _EXEC_PATH:
        try:
            _EXEC_PATH.append(subprocess.run(["git", "--exec-path"], capture_output=True,
                                             text=True, timeout=GIT_TIMEOUT).stdout.strip())
        except Exception:
            _EXEC_PATH.append("")
    return bool(_EXEC_PATH[0]) and os.path.exists(os.path.join(_EXEC_PATH[0], "git-" + sub))


def _check_git(args, st, at_command):
    """args: the words after a `git` word, to the end of its simple command. at_command: that
    word is the command word, so git runs args[i] as a subcommand."""
    i, n, opts = 0, len(args), []
    while i < n:
        a = args[i]
        if a in ("-c", "--config-env"):
            if i + 1 < n:
                _check_config_key(args[i + 1], from_env=a == "--config-env")
            i += 2
        elif a.startswith("--config-env="):
            _check_config_key(a[len("--config-env="):], from_env=True)
            i += 1
        elif a.startswith("-c") and len(a) > 2:
            _check_config_key(a[2:])
            i += 1
        elif a in _GIT_LOCATION_OPTS:
            opts += args[i:i + 2]
            i += 2
        elif a.startswith(("--git-dir=", "--work-tree=")):
            opts.append(a)
            i += 1
        elif a in _GIT_OPTS_WITH_VALUE:
            i += 2
        elif a.startswith("-"):
            i += 1
        else:
            break
    if i >= n:
        return
    sub, rest = args[i], args[i + 1:]
    if sub in ("filter-branch", "filter-repo", "replace"):
        raise Blocked(MSG["rewrite"])
    if at_command and not _real_subcommand(sub):
        raise Blocked(MSG["unknown"].format(sub=_printable(sub, 40)))
    if sub == "commit":
        _check_commit(rest, st.subs)
    else:
        _check_no_verify(rest, sub)
    if sub == "push":
        _check_push(rest, st, opts)
    elif sub == "tag":
        if st.ctx.get("release_guard"):
            _check_tag(rest, st)
    elif sub in ("add", "stage"):
        _check_add(rest, st.subs)
    elif sub == "update-ref":
        if st.ctx.get("release_guard"):
            for a in rest:
                if re.match(r"(?:refs/)?tags/v\d", a) or (
                        _UNKNOWN_RE.search(a) and _unknown_fits(
                            a, ("refs/tags/v0", "tags/v0"))):
                    raise _release_block("git update-ref of a version tag")
            if "--stdin" in rest:
                raise _release_block("git update-ref --stdin")
        skip = False
        for a in rest:
            if skip:
                skip = False
            elif a == "-m":
                skip = True
            elif a.startswith("-") and not a.startswith("--") and "d" in a[1:]:
                raise Blocked(MSG["rewrite"])
    elif sub == "config":
        _check_config(rest)
    elif sub == "submodule":
        k = 0
        while k < len(rest) and rest[k].startswith("-"):
            k += 1
        if k < len(rest) and rest[k] == "foreach":
            k += 1
            while k < len(rest) and rest[k].startswith("-"):
                k += 1
            st.code += _argv_code(rest[k:], st.subs)
    elif sub == "rebase":
        st.code += _option_code(rest, st.subs, "x", "--exec", "--ex", "sXCS")
    elif sub == "bisect":
        if rest[:1] == ["run"]:
            st.code += _argv_code(rest[1:], st.subs)
    elif sub == "difftool":
        st.code += _option_code(rest, st.subs, "x", "--extcmd", "--ext", "t")


def _mentions_git(text):
    """`git` as a word (any case) once quotes and backslashes are removed (g"i"t counts)."""
    plain = re.sub(r"[\"'\\]", "", text)
    return re.search(r"(?i)(?<![a-z0-9])git(?![a-z0-9])", plain) is not None


def _mentions_gh(text):
    """`gh` as a word (any case) once quotes and backslashes are removed."""
    plain = re.sub(r"[\"'\\]", "", text)
    return re.search(r"(?i)(?<![a-z0-9])gh(?![a-z0-9])", plain) is not None


def _has_space(word):
    return any(ch.isspace() or ch in OPS for ch in word)


def _assignment_words(seg, ci):
    """Words of seg where a NAME=value assignment takes effect: the words before the command
    word (prefix assignments, env ...), and the arguments of env, export, declare and the like.
    With no command word found (only assignments, or env -S), every word."""
    if ci is None:
        return seg
    if _base(seg[ci]) in _ASSIGNERS:
        return seg
    return seg[:ci]


def _analyse(command, depth=0, ctx=None, bash=False):
    """Raise Blocked for a blocked git call in command, ParseError when unreadable. Without
    bash, a command whose ${...} bash reads differently (_scan) is analysed again as bash
    reads it. An analysis that passed is not run again for the same command, depth, reading
    and cwd (review of 8149611, problem f: each level started both readings of every nested
    command again, so the work grew 4x to 8x per level and a hook timeout fails open)."""
    if depth > MAX_DEPTH:
        raise ParseError("commands nested too deeply")
    # every placeholder and brace mark _scan uses (U+E000-U+E007, U+E020-U+E022) and the rest
    # of their block (review of 378e8ff, problem c: the brace marks were outside the range)
    if any("" <= ch <= "" for ch in command):
        raise ParseError("private-use characters in the command")
    ctx = ctx if ctx is not None else {"cwd": os.getcwd()}
    if "release_guard" not in ctx:
        ctx["release_guard"] = release_guard_enabled()
    passed = ctx.setdefault("passed", set())  # shared with the dict(ctx) copy below
    key = (command, depth, bash, ctx["cwd"])
    if key in passed:
        return
    st = _State(ctx)
    flat, _ = _scan(command, 0, depth, st.subs, stop_paren=False, bash=bash)
    if not bash and "${" in command and _scan(command, 0, depth, [], False, bash=True)[0] != flat:
        _analyse(command, depth, dict(ctx), bash=True)  # problem d: bash's reading too
    groups = _pipelines(flat)
    mentions_git = _mentions_git(command)
    for group in groups:
        for seg in group:
            if mentions_git and any(_GIT_CONFIG_ENV_RE.match(w) for w in seg):
                raise Blocked(MSG["hooks_path"])
            ci, code = _command(seg)
            for w in _assignment_words(seg, ci):  # GIT_EDITOR=..., env/export GIT_PAGER=...
                m = _CODE_ENV_RE.match(w)
                if m:
                    value = None if w[len(m.group(1))] == "+" else m.group(2)  # += appends
                    _check_code_value(m.group(1), value, ssh=m.group(1) == "GIT_SSH_COMMAND")
            st.code += code
            for k, word in enumerate(seg):
                if _is_git(word, st.subs):
                    _check_git(seg[k + 1:], st, k == ci and _plain_git(word, st.subs))
                if ctx["release_guard"] and _is_gh(word, st.subs, k == ci):
                    _check_gh(seg[k + 1:], st)
            if ci is None:
                continue
            cmd, args = _base(seg[ci]), seg[ci + 1:]
            if cmd in INTERPRETERS:
                st.code += [_resub(w, st.subs) for w in args if _has_space(w)]
            elif cmd == "alias":
                st.code += [_resub(w.partition("=")[2], st.subs) for w in args]
            elif cmd == "cd" and depth == 0:
                dirs = [w for w in args if not w.startswith("-")]
                if len(dirs) == 1 and "$" not in dirs[0] and not _SUB_RE.search(dirs[0]):
                    ctx["cwd"] = os.path.normpath(
                        os.path.join(ctx["cwd"], os.path.expanduser(dirs[0])))
        last, _ = _command(group[-1])
        if len(group) > 1 and last is not None and _base(group[-1][last]) in STDIN_RUNNERS:
            for seg in group[:-1]:
                st.code += [_resub(w, st.subs) for w in seg if _has_space(w)]
    for code in st.code:
        if code.strip():
            _analyse(code, depth + 1, ctx)
    for sub in st.subs:
        _analyse(sub, depth + 1, ctx)
    passed.add(key)


def decide(hook_input):
    """Return (exit code, stderr message) for one hook input dict."""
    tool_name = hook_input.get("tool_name")
    if tool_name not in (None, "Bash"):
        return 0, ""
    tool_input = hook_input.get("tool_input")
    command = tool_input.get("command") if isinstance(tool_input, dict) else None
    if not isinstance(command, str) or not command.strip():
        return 0, ""
    cwd = hook_input.get("cwd")
    try:
        _analyse(command, ctx={"cwd": cwd if isinstance(cwd, str) and cwd else os.getcwd()})
    except Blocked as e:
        return 2, str(e)
    except Exception as e:  # ParseError, or a bug here: fail closed when git is mentioned
        if _mentions_git(command) or (release_guard_enabled() and _mentions_gh(command)):
            return 2, MSG["parse"].format(e or type(e).__name__)
    return 0, ""


def main():
    if os.path.exists(os.path.expanduser(LOCAL_HOOK)):
        return 0  # Natan's local repo-guard.py is the only check on his machine
    try:
        data = json.load(sys.stdin)
    except Exception:
        # Malformed input: allow. A hook that cannot read its input must not lock the
        # session out of every Bash call.
        return 0
    if not isinstance(data, dict):
        return 0
    code, err = decide(data)
    if code:
        sys.stderr.write(err + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
