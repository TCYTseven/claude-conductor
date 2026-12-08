# claude-conductor

Run all your Claude Code sessions from one master session.

`conductor` is a small CLI, plus a Claude Code skill, that lets one Claude session:

- **See** every other session: working, idle, waiting on a permission prompt, or a plain shell
- **Approve or deny** their permission prompts using a safety policy. Safe commands go through automatically. Risky ones come to you.
- **Message** them: types an instruction into a session and submits it
- **Watch** them all, telling you when one finishes or gets stuck
- **Revive** closed sessions: gives a session you closed a new task (`claude -p --resume`) or reopens it in a new pane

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

## Install

Requirements: macOS or Linux, Python 3.9+, [Claude Code](https://claude.com/claude-code), and [cmux](https://cmux.dev) for controlling panes. Without cmux, `sessions` and `revive` still work.

```bash
git clone https://github.com/TCYTseven/claude-conductor
cd claude-conductor
./install.sh
```

This links `conductor` into `~/.local/bin` and the skill into `~/.claude/skills/conductor`. In any Claude Code session, ask "check on my other sessions" or run `/conductor`.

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
| `conductor log` | Audit log of every approve, deny, send and revive |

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

### Policy file

`~/.config/conductor/policy.json`:

```json
{
  "extra_safe_commands": ["just test", "uv run pytest"],
  "extra_deny_patterns": ["\\bprod\\b"],
  "edits": "ask"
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
python3 -m unittest discover tests
```

## License

MIT
