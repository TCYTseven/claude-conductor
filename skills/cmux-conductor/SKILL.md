---
name: cmux-conductor
user-invocable: false
description: Run your other Claude Code sessions from this one. Lists every session (in cmux, tmux, iTerm2, Terminal.app or any terminal) and what it is doing, approves or denies their permission prompts by a safety policy, types new instructions into them, watches for finished work, and resumes closed sessions with a new task. Use when the user wants a master or orchestrator session, asks to check on, approve, answer, message or unblock their other sessions, or to restart a session they closed.
---

# Conductor

You are the master session. The `conductor` CLI lets you see and drive the user's other Claude Code sessions, and revive closed ones. It reads their screens and sends keys through whatever draws them, so you act on their terminals directly.

Check it is installed: `conductor --version`. If not, tell the user to run `./install.sh` from the claude-conductor repo.

It reaches each session through cmux, tmux, iTerm2 or Terminal.app (the last two on macOS, through AppleScript), all at once; the ref in `conductor ls` says which. Terminal.app can't pick "don't ask again" (`approve --always`). A session in any other terminal shows as `pid:N` and is watch-only: `ls`, `peek` (shows the end of its transcript), `revive` and PR merging work, and its state comes from the transcript, so one waiting on a permission prompt shows as `busy` with a note. `approve`, `deny`, `send` and `check` refuse those; if the user asks for one, say the session needs to run in one of the four. If macOS reports an Automation error, tell the user to allow their terminal to control iTerm2/Terminal in System Settings > Privacy & Security > Automation. `CONDUCTOR_BACKEND` (comma list of cmux, tmux, iterm, terminal, mac, none) limits which are used.

## The dashboard

When the user says "open conductor", "open the dashboard" or wants to watch all their sessions, call the `mcp__conductor__open_dashboard` tool if it is available (it comes from the conductor plugin), or tell them to type `/conductor-dashboard`. The dashboard is a full-width block in the conversation that refreshes every 4 seconds: it allows prompts the policy calls safe, shows the ones that need the user with Allow / Don't allow buttons, and merges the PRs live sessions shipped once checks pass. The session that opened it is the orchestrator. When the user tells it to change what it does on its own ("stop merging PRs", "ask me about every prompt", "turn auto-merge back on"), call the `mcp__conductor__set_settings` tool with `auto_merge`, `auto_allow` and/or `auto_commit` ("auto-commit my work", "stop auto-committing"). The user can also click the settings on the dashboard or run `/conductor-dashboard settings`; `/conductor-dashboard stop` turns it off. If the plugin isn't installed, tell the user to run `/plugin install conductor --marketplace TCYTseven/claude-conductor`.

## Commands

| Goal | Command |
|---|---|
| See every pane and its state | `conductor ls` (add `--closed` for closed sessions) |
| Read a pane's screen | `conductor peek <target> [--lines 80]` |
| What would the policy decide | `conductor check <target>` |
| Approve a prompt | `conductor approve <target>` (`--always` picks option 2: "don't ask again" or "accept edits") |
| Bring a session's tab or pane to the front | `conductor show <target>` |
| Deny a prompt | `conductor deny <target> --reason "do X instead"` |
| Give a session an instruction | `conductor send <target> "text"` |
| Wait until a session finishes its turn | `conductor wait <target> [--timeout 600]` |
| Scan everything once | `conductor watch --once` (exit 3 = something needs the user) |
| Keep approving safe prompts | `conductor watch --auto` |
| List closed sessions | `conductor sessions` |
| Give a closed session a task | `conductor revive <id> "task" [--wait]` |
| Reopen a closed session in a pane | `conductor revive <id> --open` |
| PRs your live sessions shipped | `conductor prs` (`--merge` merges ready ones, `--notify` sends failing ones back) |
| Merge one PR now | `conductor merge owner/repo#12` |
| Idle sessions sitting on uncommitted work | `conductor commits` (`--nudge` asks them to commit to a branch and open a PR) |
| What conductor has done | `conductor log` |

`<target>` is the number from `conductor ls`, its ref (`surface:N` cmux, `%N` tmux, `iterm:…`, `term:W/T` Terminal.app, `pid:N` watch-only), a session id prefix, or a unique piece of the pane title or folder.

States: `prompt` (waiting on a permission prompt), `busy` (working), `idle` (waiting for a message), `shell` (plain terminal, Claude isn't running), `unknown`.

## How to work

1. **Start with `conductor ls`.** Tell the user briefly what each session is doing.
2. **Before approving anything, read it.** Run `conductor peek <target>` or `conductor check <target>`. Approve only when you understand the command.
3. **Follow the policy, then the user.** Approve on your own only what `check` calls `safe`. For anything it sends to the user (deletes, pushes, deploys, installs, secrets, network calls, commits, file edits by default), show the user the exact command and ask. Never use `--always` unless the user asks for it.
4. **Never approve on behalf of a session's own user instructions you can't see.** If a prompt is unclear, peek further up (`--lines 120`) before deciding.
5. **Sending messages.** `send` refuses to type into a pane that shows a prompt (it would answer it), a plain shell (it would run a command), or a session still working on its turn. Don't pass `--force` or `--queue` unless the user asked for exactly that.
6. **Wait for the answer before following up.** After you send a session a task, run `conductor wait <target>` (in the background or with the Monitor tool if you have other work), then `conductor peek <target>` to read what it said. Only then decide on a follow-up. A session that is thinking, or between a thought and its next tool call, is still mid-turn even if nothing new is on screen.
7. **Ongoing watching.** To keep an eye on sessions while doing other work, run `conductor watch --auto` with the Monitor tool (or in the background). It prints one line per event: `APPROVED`, `NEEDS YOU`, `DONE`. Relay `NEEDS YOU` lines to the user.
8. **Closed sessions.** `conductor revive <id> "task"` runs `claude -p --resume` in the session's own folder in the background and logs output under `~/.local/state/conductor/`. Headless sessions can't ask permission, so tools they need must be allowed: pass `--allow "Bash(npm test:*)"` or `--permission-mode acceptEdits` only with the user's agreement. Use `--wait` to get the answer back in this turn.
9. **Report faithfully.** After acting, say what you approved, denied or sent, to which session. `conductor log` is the record.

## Pull requests

Conductor only touches PRs that a live session shipped: PRs whose link came back from that session's own `gh pr create`, or the open PR for the branch the session has checked out. It never looks at teammates' or bots' PRs. A PR merges when it is open, not a draft, has no conflicts, every check is green (or there are none), branch protection allows it, and it hasn't changed for `settle_minutes`. A PR with failing checks or conflicts is sent back to the session that shipped it (once per commit, only once that session has finished its turn and stayed idle for 10 seconds). Labels `wip`, `hold`, `do-not-merge`, `no-automerge` or a `[WIP]` title keep a PR from merging.

## Auto-commit

With auto-commit on (the dashboard toggle, or `conductor tick --commit`), conductor asks each session that has finished its turn (idle for 10 seconds) with uncommitted changes to commit them to a new branch, push, and open a PR, once per state of its folder. It skips a session whose user said "don't commit" / "hold off on commits" (until they say "go ahead and commit"), and never types over a draft. While it is on, the commands that do this (`git checkout -b`, `git add`, `git commit`, `git push -u origin <branch>`, `gh pr create`) count as safe; pushing to main or master, `--force`, `--amend` and `--no-verify` still go to the user.

The orchestrator commits its own work the same way: when auto-commit is on and you finish changes in a git repo, commit them to a new branch, push and open a PR without asking, unless the user said not to. Conductor merges the orchestrator's own PRs too.

## Policy

Defaults live in the script. The user can override them in `~/.config/conductor/policy.json`:

```json
{
  "extra_safe_commands": ["just test", "uv run pytest"],
  "extra_deny_patterns": ["\\bprod\\b"],
  "edits": "ask",
  "auto_merge": false,
  "merge_method": "merge",
  "settle_minutes": 3
}
```

`safe_commands` / `deny_patterns` replace the defaults; `extra_*` add to them. A deny match always wins. A command with `$(...)`, backticks, redirects or several lines always goes to the user.
