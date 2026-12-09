#!/usr/bin/env bash
# Installs the conductor CLI into ~/.local/bin and the Claude Code skill into ~/.claude/skills.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin_dir="${CONDUCTOR_BIN_DIR:-$HOME/.local/bin}"
skills_root="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
skill_dir="$skills_root/cmux-conductor"
# Older installs linked the skill as "conductor", which made a /conductor command. Remove that link.
old="$skills_root/conductor"
if [ -L "$old" ] && [ "$(readlink "$old")" = "$here/skills/conductor" ]; then rm "$old"; fi

mkdir -p "$bin_dir" "$(dirname "$skill_dir")"
chmod +x "$here/bin/conductor"
ln -sf "$here/bin/conductor" "$bin_dir/conductor"
if [ -e "$skill_dir" ] && [ ! -L "$skill_dir" ]; then
  echo "A non-symlink $skill_dir already exists; leaving it alone." >&2
else
  ln -sfn "$here/skills/cmux-conductor" "$skill_dir"
fi

echo "Installed: $bin_dir/conductor -> $here/bin/conductor"
echo "Installed skill: $skill_dir"
case ":$PATH:" in *":$bin_dir:"*) ;; *) echo "Add $bin_dir to your PATH to run 'conductor'." ;; esac
if [ "$(uname)" != "Darwin" ] && ! command -v cmux >/dev/null && ! command -v tmux >/dev/null; then
  echo "Note: neither cmux nor tmux found. Conductor will run watch-only (it sees your sessions and merges"
  echo "their PRs, but can't answer prompts or message them). Run sessions in tmux or cmux for full control."
fi
