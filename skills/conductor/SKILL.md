---
name: conductor
description: Run your other Claude Code sessions from this one. Lists every cmux pane and what it is doing, approves or denies their permission prompts by a safety policy, types new instructions into them, watches for finished work, and resumes closed sessions with a new task. Use when the user wants a master or orchestrator session, asks to check on, approve, answer, message or unblock their other sessions, or to restart a session they closed.
---

# Conductor

You are the master session. The `conductor` CLI lets you see and drive the user's other Claude Code sessions running in cmux, and revive closed ones. It reads pane screens and sends keys, so you act on their terminals directly.

Check it is installed: `conductor --version`. If not, tell the user to run `./install.sh` from the claude-conductor repo. It needs cmux; outside cmux only `sessions` and `revive` (without `--open`) work.

## Commands

| Goal | Command |
|---|---|
| See every pane and its state | `conductor ls` (add `--closed` for closed sessions) |
| Read a pane's screen | `conductor peek <target> [--lines 80]` |
| What would the policy decide | `conductor check <target>` |
| Approve a prompt | `conductor approve <target>` (`--always` picks option 2: "don't ask again" or "accept edits") |
| Deny a prompt | `conductor deny <target> --reason "do X instead"` |
| Give a session an instruction | `conductor send <target> "text"` |
| Scan everything once | `conductor watch --once` (exit 3 = something needs the user) |
| Keep approving safe prompts | `conductor watch --auto` |
| List closed sessions | `conductor sessions` |
| Give a closed session a task | `conductor revive <id> "task" [--wait]` |
| Reopen a closed session in a pane | `conductor revive <id> --open` |
| What conductor has done | `conductor log` |

`<target>` is the number from `conductor ls`, a `surface:N` ref, a session id prefix, or a unique piece of the pane title or folder.

States: `prompt` (waiting on a permission prompt), `busy` (working), `idle` (waiting for a message), `shell` (plain terminal, Claude isn't running), `unknown`.

## How to work

1. **Start with `conductor ls`.** Tell the user briefly what each session is doing.
2. **Before approving anything, read it.** Run `conductor peek <target>` or `conductor check <target>`. Approve only when you understand the command.
3. **Follow the policy, then the user.** Approve on your own only what `check` calls `safe`. For anything it sends to the user (deletes, pushes, deploys, installs, secrets, network calls, commits, file edits by default), show the user the exact command and ask. Never use `--always` unless the user asks for it.
4. **Never approve on behalf of a session's own user instructions you can't see.** If a prompt is unclear, peek further up (`--lines 120`) before deciding.
5. **Sending messages.** `send` refuses to type into a pane that shows a prompt (it would answer it) or a plain shell (it would run a command). Don't pass `--force` unless the user asked for exactly that.
6. **Ongoing watching.** To keep an eye on sessions while doing other work, run `conductor watch --auto` with the Monitor tool (or in the background). It prints one line per event: `APPROVED`, `NEEDS YOU`, `DONE`. Relay `NEEDS YOU` lines to the user.
7. **Closed sessions.** `conductor revive <id> "task"` runs `claude -p --resume` in the session's own folder in the background and logs output under `~/.local/state/conductor/`. Headless sessions can't ask permission, so tools they need must be allowed: pass `--allow "Bash(npm test:*)"` or `--permission-mode acceptEdits` only with the user's agreement. Use `--wait` to get the answer back in this turn.
8. **Report faithfully.** After acting, say what you approved, denied or sent, to which session. `conductor log` is the record.

## Policy

Defaults live in the script. The user can override them in `~/.config/conductor/policy.json`:

```json
{
  "extra_safe_commands": ["just test", "uv run pytest"],
  "extra_deny_patterns": ["\\bprod\\b"],
  "edits": "ask"
}
```

`safe_commands` / `deny_patterns` replace the defaults; `extra_*` add to them. A deny match always wins. A command with `$(...)`, backticks, redirects or several lines always goes to the user.
