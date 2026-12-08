# claude-conductor

Run all your Claude Code sessions from one master session.

`conductor` is a small CLI, plus a Claude Code skill, that lets one Claude session:

- **See** every other session: working, idle, waiting on a permission prompt, or a plain shell
- **Approve or deny** their permission prompts using a safety policy. Safe commands go through automatically. Risky ones come to you.
- **Message** them: types an instruction into a session and submits it
- **Watch** them all, telling you when one finishes or gets stuck
- **Revive** closed sessions: gives a session you closed a new task (`claude -p --resume`) or reopens it in a new pane
- **Merge** the PRs your sessions ship once their checks pass, and send failing ones back to the session that opened them
- **Dashboard**: a live pane inside Claude Code that runs all of this every few seconds. Say "open conductor".

It works through [cmux](https://cmux.dev). It reads each pane's screen and sends keys to it, so it works with sessions that are already running without any changes to them.

```
$ conductor ls
 1  busy    surface:12   api: auth refactor              f3f8a1ad
 2  prompt  surface:19   scratch test                    2bb23946  → edit: Create file hello.txt
 3  idle    surface:7    web: landing page               e2c8e550
 4  shell   surface:9    ~/code/notes

$ conductor check 2
ask: file edits need you (pass --allow-edits or set "edits": "allow")

$ conductor approve 2
Approved on 2 surface:19: Create file hello.txt
```

## The dashboard

```
 Conductor                                              updated 11:52:04
 ● autopilot  ● auto-merge  refresh
╭──────────────────────────────────────────────────────────────────────╮
│ Needs you · 1                                                        │
│ api: auth refactor · bash                                            │
│   git push origin feature/login                                      │
│ [ Approve ] [ Deny ]  matches deny pattern \bgit\s+push\b             │
╰──────────────────────────────────────────────────────────────────────╯
 Sessions
 ◆ prompt api: auth refactor                     f3f8a1ad
 ◐ busy   web: landing page                      e2c8e550
 ○ idle   docs: changelog                        7db7385d

 Pull requests from these sessions                     checked 11:51:40
 ↑ app#42  Add login rate limiting               ready
 … web#18  Hero copy pass                        checks running
 ✗ api#7   Token refresh                         failing checks: test · asked the session to fix it
 ✓ app#41  Order hardening                       merged

 Activity
 11:50 Approved edit in web: landing page: Create file hero.tsx
 11:51 Merged me/app#41 Order hardening
 a autopilot · m auto-merge · r refresh · y/n answer the top prompt
```

Open it by asking Claude to "open conductor", or with `/conduct`. While it's open it:

- runs `conductor tick` every 4 seconds
- **approves** prompts the policy calls safe (when autopilot is on)
- lists the prompts that **need you**, with Approve/Deny buttons (`y`/`n` for the top one), and sends a desktop notification
- **merges** the PRs your live sessions shipped once they're ready (when auto-merge is on), and asks the session that opened a failing PR to fix it

Only one session should have the dashboard open at a time.

## Install

Requirements: macOS or Linux, Python 3.9+, [Claude Code](https://claude.com/claude-code), and [cmux](https://cmux.dev) for controlling panes. Without cmux, `sessions` and `revive` still work.

```bash
git clone https://github.com/TCYTseven/claude-conductor
cd claude-conductor
./install.sh
```

This links `conductor` into `~/.local/bin` and the skill into `~/.claude/skills/conductor`. In any Claude Code session, ask "check on my other sessions" or run `/conductor`.

Then install the dashboard plugin. At the prompt of a Claude Code terminal session:

```
/plugin install conductor --marketplace TCYTseven/claude-conductor
```

Answer `y` to add the marketplace, then pick a scope. From a shell: `claude plugin install conductor --marketplace TCYTseven/claude-conductor`. The plugin needs the `conductor` CLI on your PATH.

## Commands

| Command | What it does |
|---|---|
| `conductor ls [--closed]` | Every pane and its state; `--closed` adds sessions that are no longer open |
| `conductor peek <t>` | Print a pane's screen |
| `conductor check <t>` | What the policy would decide for its prompt, without touching it |
| `conductor approve <t> [--always]` | Yes (or "yes, don't ask again") |
| `conductor deny <t> [--reason "…"]` | No, optionally telling it what to do instead |
| `conductor send <t> "…"` | Type an instruction and submit it |
| `conductor watch [--auto] [--once]` | Watch all panes; `--auto` approves safe prompts; `--once` exits 3 if anything needs you |
| `conductor sessions` | Closed sessions you can revive |
| `conductor revive <id> "task" [--wait]` | Resume a closed session headlessly with a new task |
| `conductor revive <id> --open` | Reopen it in a new cmux workspace |
| `conductor prs [--merge] [--notify]` | PRs your live sessions shipped and what conductor would do with each |
| `conductor merge owner/repo#n` | Merge one PR now |
| `conductor tick [--auto] [--prs] [--merge]` | One full pass as JSON (what the dashboard runs) |
| `conductor log` | Audit log of every approve, deny, send, merge and revive |

`<t>` can be the number from `ls`, a `surface:N` ref, a session id prefix, or a unique piece of the pane title or folder.

## Safety

Approving prompts for another session is powerful, so the defaults are cautious:

- **Auto-approval needs `--auto`.** Without it, `watch` only reports prompts.
- **Bash commands auto-approve only when every part is on the safe list** (`git status`, `ls`, test, lint and build commands, …), split on `&&`, `||`, `;` and `|`.
- **A deny pattern always wins**: `rm`, `push`, `reset`, `commit`, deploys, installs, `curl`, `sudo`, `.env`, secrets, redirects, `$(…)`, backticks, and more. Multi-line commands always go to you.
- **File edits go to you** unless you pass `--allow-edits`. Even then, edits to `.env`, `.ssh`, `.git/` and Claude settings go to you.
- **MCP tools, web fetches and unrecognized prompts always go to you.**
- `send` won't type into a pane showing a prompt (that would answer it) or a plain shell (that would run a command) unless you pass `--force`.
- Every action is logged to `~/.local/state/conductor/audit.log`.

Note that if your Claude settings already allow a tool (for example `"allow": ["Bash"]`), those sessions never show a prompt, so conductor never sees one.

### Pull requests

Conductor only touches **PRs your live sessions shipped**: the PR link a session got back from its own `gh pr create`, or the open PR for the branch a session has checked out. Teammates' PRs, Dependabot's, and anything else in the same repos are never looked at.

A PR merges when it is open and not a draft, has no conflicts, every check is green (or it has none), branch protection allows it, and it hasn't changed for `settle_minutes` (default 3). Failing checks or conflicts are sent back to the session that shipped it, once per commit and only while that session is idle. The labels `wip`, `hold`, `do-not-merge` and `no-automerge`, or a `[WIP]` title, keep a PR from merging. Auto-merge is off in the CLI unless you pass `--merge` or set `"auto_merge": true`.

### Policy file

`~/.config/conductor/policy.json`:

```json
{
  "extra_safe_commands": ["just test", "uv run pytest"],
  "extra_deny_patterns": ["\\bprod\\b"],
  "edits": "ask",
  "auto_merge": false,
  "merge_method": "merge",
  "settle_minutes": 3,
  "pr_scan_seconds": 60
}
```

`safe_commands` and `deny_patterns` replace the defaults; `extra_*` add to them.

## How it works

- **Panes**: `cmux tree --json` lists terminals. `cmux read-screen` gets each screen, which is parsed for Claude's permission dialog (a question followed by `1. Yes …`), the "esc to interrupt" busy footer, the input box, or a shell prompt.
- **Answering**: `cmux send-key` presses `1` (yes), `2` (don't ask again) or `escape` (no). `cmux paste --submit` types messages.
- **Session ids**: matched from cmux's Claude hook records, checking that the process is still alive.
- **Closed sessions**: read from `~/.claude/projects/*/*.jsonl`. `revive` runs `claude -p --resume <id>` in the session's original folder.

Reading the screen is a heuristic. If Claude Code changes its UI, `ls` may show `unknown`. Please open an issue with the `conductor peek` output.

## Tests

```bash
python3 -m unittest discover tests   # CLI: screen parsing, policy, PR rules
claude plugin test plugin            # dashboard pane
```

## License

MIT
