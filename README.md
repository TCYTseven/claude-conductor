# claude-conductor

Run all your Claude Code sessions from one session.

![The Conductor dashboard: the pinned orchestrator, a prompt waiting for your OK, session cards, and the pull request flow](docs/dashboard.png)

## Install

Paste this into Claude Code:

```
Install claude-conductor for me:
1. Clone https://github.com/TCYTseven/claude-conductor and run ./install.sh from it.
2. Tell me to type: /plugin install conductor --marketplace TCYTseven/claude-conductor
3. Then explain what the conductor plugin does and how to open the dashboard.
```

Or do it yourself:

```bash
git clone https://github.com/TCYTseven/claude-conductor
cd claude-conductor && ./install.sh
```

Then, inside Claude Code:

```
/plugin install conductor --marketplace TCYTseven/claude-conductor
```

You need macOS or Linux and Python 3.9+.

### Where your sessions run

Conductor works with whatever you run Claude Code in, and sessions can be spread across several at once:

| You run sessions in | What conductor can do |
|---|---|
| [cmux](https://cmux.dev) | Everything |
| tmux | Everything |
| iTerm2 (macOS) | Everything |
| Terminal.app (macOS) | Everything except picking "don't ask again" on a prompt |
| Anything else (VS Code, Ghostty, Warp, …) | Watch-only: see the session and what it's doing, merge its PRs, revive it later |

On macOS, the first time conductor talks to iTerm2 or Terminal.app, macOS asks whether your terminal may control it. Say OK (or turn it on later in System Settings > Privacy & Security > Automation).

To limit conductor to some of these, set `CONDUCTOR_BACKEND` to a comma list of `cmux`, `tmux`, `iterm`, `terminal`, `mac` (both Mac apps) or `none`.

## What it does

Type `/conductor-dashboard` and that session becomes the **orchestrator**. It:

- **Shows every session** as a card (working, done, needs you). Click one to jump there.
- **Allows safe prompts** (tests, reads, builds) for you, and asks you about risky ones (pushes, deletes, deploys).
- **Merges your PRs** once checks pass, and sends failing ones back to the session that opened them.
- **Auto-commits** (if you turn it on): a session that finishes with uncommitted work is asked to commit it to a new branch and open a PR, unless you told it not to.
- **Takes orders in plain words**: "stop merging PRs", "ask me about every prompt", "what is the web session doing?"

`/conductor-dashboard stop` turns it off.

## CLI

The dashboard runs on `conductor`, which you can also use directly:

```
$ conductor ls
 1  busy    surface:12   api: auth refactor   f3f8a1ad
 2  prompt  surface:19   scratch test         2bb23946  → edit: Create file hello.txt
 3  idle    surface:7    web: landing page    e2c8e550
```

| Command | What it does |
|---|---|
| `conductor ls` | Every session and its state |
| `conductor peek <t>` | Print a session's screen |
| `conductor approve <t>` / `deny <t>` | Answer its prompt |
| `conductor send <t> "…"` | Give it an instruction |
| `conductor wait <t>` | Wait until it finishes its turn |
| `conductor watch --auto` | Keep approving safe prompts |
| `conductor prs --merge` | Merge PRs your sessions shipped |
| `conductor commits --nudge` | Ask idle sessions to commit their work to a PR |
| `conductor revive <id> "task"` | Give a closed session a new task |
| `conductor log` | Everything conductor has done |

Run `conductor --help` for the rest.

## Safety

- Only commands on the safe list are approved automatically. Pushes, deletes, commits, installs, deploys, secrets and file edits always go to you.
- Conductor only types into a session on its own (a failing PR, a commit reminder) once it has finished its turn and stayed idle for 10 seconds, so it never interrupts one that is still thinking.
- Only PRs your own sessions opened are merged. Labels like `wip` or `hold` block a merge.
- Every action is logged to `~/.local/state/conductor/audit.log`.

Tune it in `~/.config/conductor/policy.json`:

```json
{ "extra_safe_commands": ["uv run pytest"], "edits": "ask", "auto_merge": false }
```

## License

MIT
