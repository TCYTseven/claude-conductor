#!/usr/bin/env bash
# Installs the conductor CLI into ~/.local/bin and the Claude Code skill into ~/.claude/skills.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin_dir="${CONDUCTOR_BIN_DIR:-$HOME/.local/bin}"
skill_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/conductor"

mkdir -p "$bin_dir" "$(dirname "$skill_dir")"
chmod +x "$here/bin/conductor"
ln -sf "$here/bin/conductor" "$bin_dir/conductor"
if [ -e "$skill_dir" ] && [ ! -L "$skill_dir" ]; then
  echo "A non-symlink $skill_dir already exists; leaving it alone." >&2
else
  ln -sfn "$here/skills/conductor" "$skill_dir"
fi

echo "Installed: $bin_dir/conductor -> $here/bin/conductor"
echo "Installed skill: $skill_dir"
case ":$PATH:" in *":$bin_dir:"*) ;; *) echo "Add $bin_dir to your PATH to run 'conductor'." ;; esac
command -v cmux >/dev/null || echo "Note: cmux not found. Pane control needs cmux (https://cmux.dev)."
