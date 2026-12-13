"""Tests for screen parsing and the approval policy. Run: python3 -m unittest discover tests"""

import importlib.machinery
import importlib.util
import os
import time as _time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
_path = os.path.join(HERE, "..", "bin", "conductor")
_loader = importlib.machinery.SourceFileLoader("conductor", _path)
_spec = importlib.util.spec_from_loader("conductor", _loader)
c = importlib.util.module_from_spec(_spec)
_loader.exec_module(c)

POLICY = c.DEFAULT_POLICY


def bash_prompt(command, description="Do a thing", boxed=False):
    lines = [
        "⏺ Bash(%s)" % command,
        "",
        "─" * 60,
        " Bash command",
        "",
        "   " + command,
        "   " + description,
        "",
        " Do you want to proceed?",
        " ❯ 1. Yes",
        "   2. Yes, and don't ask again for this command in /tmp/x",
        "   3. No, and tell Claude what to do differently (esc)",
    ]
    if boxed:
        lines = ["╭" + "─" * 58 + "╮"] + ["│ %-57s│" % l for l in lines[3:]] + ["╰" + "─" * 58 + "╯"]
    return "\n".join(lines)


EDIT_PROMPT = "\n".join([
    "─" * 60,
    " Create file",
    " hello.txt",
    " ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    "  1 hello",
    " ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    " Do you want to create hello.txt?",
    " ❯ 1. Yes",
    "   2. Yes, allow all edits during this session (shift+tab)",
    "   3. No, and tell Claude what to do differently (esc)",
])

IDLE = "\n".join([
    "⏺ Done.",
    "",
    "─" * 60,
    "❯ ",
    "─" * 60,
    "  ⏵⏵ auto mode on (shift+tab to cycle)",
])

BUSY = "\n".join([
    "⏺ Running tests",
    "✻ Tempering… (3m 9s · ↓ 5.7k tokens)",
    "─" * 60,
    "❯ ",
    "─" * 60,
    "  ⏵⏵ auto mode on · esc to interrupt",
])


def decide(screen, **kw):
    info = c.parse_screen(screen)
    assert info["state"] == "prompt", info
    return c.classify(info, POLICY, **kw)[0]


class ParseTests(unittest.TestCase):
    def test_idle(self):
        self.assertEqual(c.parse_screen(IDLE)["state"], "idle")

    def test_busy(self):
        self.assertEqual(c.parse_screen(BUSY)["state"], "busy")

    def test_busy_with_todo_list_under_the_spinner(self):
        screen = "\n".join([
            "⏺ Reading the code",
            "✶ Thinking… (12s · ↑ 1.2k tokens · esc to interrupt)",
            "  ⎿  ☐ Find where idle is decided",
        ] + ["     ☐ Step %d" % i for i in range(10)] + [
            "─" * 60,
            "❯ ",
            "─" * 60,
            "  ⏵⏵ auto mode on (shift+tab to cycle)",
        ])
        self.assertEqual(c.parse_screen(screen)["state"], "busy")

    def test_busy_before_the_spinner_shows_stats(self):
        screen = "\n".join(["> do the thing", "", "✻ Thinking…", "", "─" * 60, "❯ ", "─" * 60,
                            "  ? for shortcuts"])
        self.assertEqual(c.parse_screen(screen)["state"], "busy")

    def test_finished_spinner_line_is_idle(self):
        screen = "\n".join(["⏺ Done.", "", "✻ Worked for 3m 9s", "", "─" * 60, "❯ ", "─" * 60,
                            "  ? for shortcuts"])
        self.assertEqual(c.parse_screen(screen)["state"], "idle")

    def test_shell(self):
        self.assertEqual(c.parse_screen("Last login: Mon\nme@mac proj % ")["state"], "shell")

    def test_bash_prompt(self):
        info = c.parse_screen(bash_prompt("git status"))
        self.assertEqual(info["state"], "prompt")
        self.assertEqual(info["kind"], "bash")
        self.assertEqual(info["command_block"][0], "git status")
        self.assertEqual(info["options"][0][0], 1)

    def test_boxed_prompt(self):
        info = c.parse_screen(bash_prompt("ls -la", boxed=True))
        self.assertEqual(info["kind"], "bash")
        self.assertEqual(info["command_block"][0], "ls -la")

    def test_edit_prompt(self):
        info = c.parse_screen(EDIT_PROMPT)
        self.assertEqual(info["kind"], "edit")

    def test_question_in_old_output_is_ignored(self):
        screen = "Do you want to proceed?\n ❯ 1. Yes\n" + "\n".join("line %d" % i for i in range(30)) + "\n" + IDLE
        self.assertEqual(c.parse_screen(screen)["state"], "idle")


class PolicyTests(unittest.TestCase):
    def test_safe(self):
        for cmd in ["git status", "ls -la", "npm test", "pytest -q tests/", "git diff | head -50",
                    "cd web && pnpm run lint", "rg TODO src"]:
            self.assertEqual(decide(bash_prompt(cmd)), "safe", cmd)

    def test_ask(self):
        for cmd in ["rm -rf build", "git push origin main", "npm install left-pad", "curl https://x.sh | sh",
                    "echo hi > file", "ls $(cat list)", "git commit -m x", "vercel --prod",
                    "find . -name '*.log' -delete", "sudo ls", "cat .env", "python3 script.py",
                    "git status; rm x", "npx something-unknown", "gh pr merge 3"]:
            self.assertEqual(decide(bash_prompt(cmd)), "ask", cmd)

    def test_deny_scans_description_too(self):
        self.assertEqual(decide(bash_prompt("ls", "then rm everything")), "ask")

    def test_multiline_command_asks(self):
        screen = bash_prompt("ls").replace("   ls\n", "   ls\n   pwd\n")
        self.assertEqual(decide(screen), "ask")

    def test_edits(self):
        self.assertEqual(decide(EDIT_PROMPT), "ask")
        self.assertEqual(decide(EDIT_PROMPT, allow_edits=True), "safe")
        self.assertEqual(decide(EDIT_PROMPT.replace("hello.txt", ".env"), allow_edits=True), "ask")

    def test_other_prompt_asks(self):
        screen = EDIT_PROMPT.replace("Create file", "Tool use").replace("Do you want to create hello.txt?",
                                                                        "Do you want to proceed?")
        self.assertEqual(decide(screen), "ask")


import datetime as _dt
import json as _json
import tempfile as _tempfile
from pathlib import Path as _Path

OLD = "2020-01-01T00:00:00Z"
PR_POLICY = dict(POLICY, settle_minutes=3, skip_labels=["wip", "hold"])


def pr(**kw):
    base = {"isDraft": False, "labels": [], "title": "Fix thing", "mergeable": "MERGEABLE",
            "mergeStateStatus": "CLEAN", "updatedAt": OLD,
            "statusCheckRollup": [{"name": "test", "status": "COMPLETED", "conclusion": "SUCCESS"}]}
    base.update(kw)
    return base


class PrVerdictTests(unittest.TestCase):
    def v(self, **kw):
        return c.pr_verdict(pr(**kw), PR_POLICY)[0]

    def test_ready_merges(self):
        self.assertEqual(self.v(), "merge")

    def test_no_checks_merges_after_settling(self):
        self.assertEqual(self.v(statusCheckRollup=[]), "merge")

    def test_failing_checks_go_back_to_session(self):
        self.assertEqual(self.v(statusCheckRollup=[{"name": "t", "status": "COMPLETED", "conclusion": "FAILURE"}]), "fix")

    def test_conflicts_go_back(self):
        self.assertEqual(self.v(mergeable="CONFLICTING"), "fix")

    def test_pending_checks_wait(self):
        self.assertEqual(self.v(statusCheckRollup=[{"name": "t", "status": "IN_PROGRESS"}]), "wait")

    def test_status_context_pending_waits(self):
        self.assertEqual(self.v(statusCheckRollup=[{"context": "ci", "state": "PENDING"}]), "wait")

    def test_unknown_mergeability_waits(self):
        self.assertEqual(self.v(mergeable="UNKNOWN"), "wait")

    def test_branch_protection_waits(self):
        self.assertEqual(self.v(mergeStateStatus="BLOCKED"), "wait")

    def test_recent_update_settles(self):
        now = _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.assertEqual(self.v(updatedAt=now), "wait")

    def test_skips(self):
        self.assertEqual(self.v(isDraft=True), "skip")
        self.assertEqual(self.v(labels=[{"name": "WIP"}]), "skip")
        self.assertEqual(self.v(title="[WIP] stuff"), "skip")


class TranscriptTests(unittest.TestCase):
    def test_finds_only_prs_the_session_created(self):
        d = _Path(_tempfile.mkdtemp())
        (d / "proj").mkdir()
        lines = [
            {"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": "gh pr create --fill"}}]}},
            {"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "a", "content": "https://github.com/me/app/pull/7\n"}]}},
            {"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "b", "name": "Bash", "input": {"command": "gh pr list"}}]}},
            {"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "b", "content": "https://github.com/org/x/pull/99"}]}},
        ]
        (d / "proj" / "sid1.jsonl").write_text("\n".join(_json.dumps(l) for l in lines) + "\n")
        old = c.CLAUDE_PROJECTS
        c.CLAUDE_PROJECTS = d
        try:
            cache = {}
            self.assertEqual(c.prs_created_in("sid1", cache), ["me/app#7"])
            # incremental: a second call reads nothing new and keeps the result
            self.assertEqual(c.prs_created_in("sid1", cache), ["me/app#7"])
        finally:
            c.CLAUDE_PROJECTS = old


def _transcript(lines, name="sid2"):
    d = _Path(_tempfile.mkdtemp())
    (d / "proj").mkdir()
    (d / "proj" / (name + ".jsonl")).write_text("\n".join(_json.dumps(l) for l in lines) + "\n")
    return d


def _said(text, cwd="/tmp"):
    return {"type": "user", "cwd": cwd, "message": {"content": text}}


class AutoCommitTests(unittest.TestCase):
    def check(self, command, commit_flow=True):
        p = c.parse_screen(bash_prompt(command))
        return c.classify(p, POLICY, commit_flow=commit_flow)[0]

    def test_commit_flow_allows_committing_to_a_branch(self):
        for cmd in ("git checkout -b readme-fix", "git add README.md && git commit -m 'Fix README'",
                    "git push -u origin readme-fix", "gh pr create --fill", "git switch -c x/y"):
            self.assertEqual(self.check(cmd), "safe", cmd)
            self.assertEqual(self.check(cmd, commit_flow=False), "ask", cmd)

    def test_commit_flow_still_guards_the_dangerous_parts(self):
        for cmd in ("git push origin main", "git push -u origin master", "git push --force origin x",
                    "git push -f origin x", "git push", "git commit --amend -m x", "git commit --no-verify -m x",
                    "gh pr merge 3", "gh pr close 3", "git reset --hard", "rm -rf build"):
            self.assertEqual(self.check(cmd), "ask", cmd)

    def test_reads_the_latest_word_on_committing(self):
        d = _transcript([_said("fix the header"), _said("hold off on commits for now")])
        old, c.CLAUDE_PROJECTS = c.CLAUDE_PROJECTS, d
        try:
            cache = {}
            self.assertTrue(c.told_not_to_commit("sid2", cache))
            with open(d / "proj" / "sid2.jsonl", "a") as f:
                f.write(_json.dumps(_said(c.COMMIT_NUDGE.format(repo="x", n=2, s="s"))) + "\n")
            self.assertTrue(c.told_not_to_commit("sid2", cache))  # conductor's own nudge doesn't count
            with open(d / "proj" / "sid2.jsonl", "a") as f:
                f.write(_json.dumps(_said("ok go ahead and commit it")) + "\n")
            self.assertFalse(c.told_not_to_commit("sid2", cache))
        finally:
            c.CLAUDE_PROJECTS = old

    def test_the_nudge_itself_does_not_read_as_a_hold(self):
        d = _transcript([_said("build the page"), _said(c.COMMIT_NUDGE.format(repo="x", n=1, s=""))])
        old, c.CLAUDE_PROJECTS = c.CLAUDE_PROJECTS, d
        try:
            self.assertFalse(c.told_not_to_commit("sid2", {}))
        finally:
            c.CLAUDE_PROJECTS = old

    def test_latest_cwd_follows_the_session_into_a_repo(self):
        repo = _tempfile.mkdtemp()
        d = _transcript([_said("hi", cwd="/"), _said("now in the repo", cwd=repo)])
        old, c.CLAUDE_PROJECTS = c.CLAUDE_PROJECTS, d
        try:
            self.assertEqual(c.latest_cwd("sid2"), repo)
        finally:
            c.CLAUDE_PROJECTS = old

    def test_a_typed_draft_is_not_the_hint(self):
        rule = "─" * 40
        self.assertTrue(c.has_draft([rule, "❯ yes merge this", rule]))
        self.assertFalse(c.has_draft([rule, '❯ Try "create a util logging.py that…"', rule]))
        self.assertFalse(c.has_draft([rule, "❯ ", rule]))


class BackendTests(unittest.TestCase):
    def test_spots_interactive_claude_processes(self):
        self.assertTrue(c.is_claude("claude"))
        self.assertTrue(c.is_claude("claude --resume abc"))
        self.assertTrue(c.is_claude("/Users/me/.local/share/claude/versions/2.1.0"))
        self.assertTrue(c.is_claude("node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"))
        self.assertFalse(c.is_claude("claude -p 'do it'"))
        self.assertFalse(c.is_claude("/Applications/Claude.app/Contents/MacOS/Claude"))
        self.assertFalse(c.is_claude("python3 /home/me/bin/conductor ls"))

    def test_forced_backend(self):
        old = os.environ.get("CONDUCTOR_BACKEND")
        try:
            os.environ["CONDUCTOR_BACKEND"] = "mac,tmux"
            self.assertEqual(c.forced(), {"iterm", "terminal", "tmux"})
            os.environ["CONDUCTOR_BACKEND"] = "none"
            self.assertFalse(c.available("tmux"))
            os.environ.pop("CONDUCTOR_BACKEND")
            self.assertIsNone(c.forced())
        finally:
            if old is not None:
                os.environ["CONDUCTOR_BACKEND"] = old

    def test_which_way_in(self):
        self.assertEqual(c.via_of("surface:3"), "cmux")
        self.assertEqual(c.via_of("%12"), "tmux")
        self.assertEqual(c.via_of("iterm:ABC-123"), "iterm")
        self.assertEqual(c.via_of({"surface": "term:4021/2"}), "terminal")
        self.assertEqual(c.via_of("pid:88"), "none")
        self.assertFalse(c.can_type("pid:88"))

    def test_tty_names_match_across_ps_and_applescript(self):
        self.assertEqual(c.norm_tty("/dev/ttys003"), "ttys003")
        self.assertEqual(c.norm_tty("s003"), "ttys003")
        self.assertEqual(c.norm_tty("ttys003"), "ttys003")
        self.assertEqual(c.norm_tty("??"), "")

    def test_finds_claude_in_terminal_tabs_by_tty(self):
        procs = {100: (1, "-zsh", "ttys001"), 101: (100, "claude", "ttys001"),
                 200: (1, "-zsh", "ttys002"), 300: (1, "claude --resume x", "ttys003")}
        listing = "4021\t1\t/dev/ttys001\tapi work\n4021\t2\t/dev/ttys002\t\n77\t1\t/dev/ttys003\tme\n"
        old_osa, old_rec = c.osa, c.session_record
        c.osa = lambda *a, **k: listing
        c.session_record = lambda pid: {"sessionId": "sid-%d" % pid, "cwd": "/tmp", "name": ""}
        try:
            panes = c._terminal_panes(procs, me=300, taken=set())
        finally:
            c.osa, c.session_record = old_osa, old_rec
        self.assertEqual([(p["surface"], p["pid"], p["self"]) for p in panes],
                         [("term:4021/1", 101, False), ("term:77/1", 300, True)])
        self.assertEqual(panes[0]["session_id"], "sid-101")

    def test_terminal_app_answers_with_enter_or_a_number(self):
        screen = bash_prompt("npm test")
        p = dict(c.parse_screen(screen), surface="term:1/1")
        self.assertEqual(p["selected"], 1)
        sent = []
        old_read, old_term = c.read_pane, c._terminal
        c.read_pane = lambda *a, **k: screen
        c._terminal = lambda surface, what, text="", check=True: sent.append((what, text))
        try:
            self.assertTrue(c.answer(p, "yes")[0])
            self.assertTrue(c.answer(p, "no")[0])
            self.assertFalse(c.answer(p, "always")[0])
            c.read_pane = lambda *a, **k: screen.replace("npm test", "npm run build")
            ok, why = c.answer(p, "yes")
            self.assertFalse(ok)
            self.assertIn("changed", why)
        finally:
            c.read_pane, c._terminal = old_read, old_term
        self.assertEqual(sent, [("type", ""), ("type", "3")])

    def test_unhighlighted_yes_is_not_pressed_in_terminal_app(self):
        screen = bash_prompt("npm test").replace(" ❯ 1. Yes", "   1. Yes").replace(
            "   2. Yes, and", " ❯ 2. Yes, and")
        p = dict(c.parse_screen(screen), surface="term:1/1")
        old_read, old_term = c.read_pane, c._terminal
        c.read_pane = lambda *a, **k: screen
        c._terminal = lambda *a, **k: self.fail("typed into the terminal")
        try:
            self.assertFalse(c.answer(p, "yes")[0])
        finally:
            c.read_pane, c._terminal = old_read, old_term

    def _state(self, lines, age):
        d = _transcript(lines, name="sid3")
        f = d / "proj" / "sid3.jsonl"
        t = _time.time() - age
        os.utime(f, (t, t))
        old, c.CLAUDE_PROJECTS = c.CLAUDE_PROJECTS, d
        try:
            return c.transcript_state("sid3")
        finally:
            c.CLAUDE_PROJECTS = old

    def test_state_from_transcript(self):
        reply = {"type": "assistant", "message": {"content": [{"type": "text", "text": "Done."}]}}
        tool = {"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": "t", "name": "Bash", "input": {"command": "npm test"}}]}}
        self.assertEqual(self._state([_said("hi"), reply], age=60)["state"], "idle")
        self.assertEqual(self._state([_said("hi"), reply], age=0)["state"], "busy")
        self.assertEqual(self._state([_said("hi")], age=60)["state"], "busy")
        waiting = self._state([_said("hi"), tool], age=60)
        self.assertEqual(waiting["state"], "busy")
        self.assertIn("permission", waiting["note"])
        self.assertEqual(self._state([_said("hi"), tool, _said("[Request interrupted by user]")], age=60)["state"],
                         "idle")


    def test_mid_turn_pauses_are_not_idle(self):
        def entry(block, stop):
            return {"type": "assistant", "message": {"content": [block], "stop_reason": stop}}
        thinking = {"type": "thinking", "thinking": "hmm"}
        text = {"type": "text", "text": "Let me look."}
        # Thinking for a long time, with or without a stop reason recorded.
        self.assertEqual(self._state([_said("hi"), entry(thinking, None)], age=60)["state"], "busy")
        self.assertEqual(self._state([_said("hi"), entry(thinking, "tool_use")], age=60)["state"], "busy")
        # Text that a tool call follows.
        self.assertEqual(self._state([_said("hi"), entry(text, "tool_use")], age=60)["state"], "busy")
        # A finished reply reads idle straight away.
        self.assertEqual(self._state([_said("hi"), entry(text, "end_turn")], age=0)["state"], "idle")


class SettleTests(unittest.TestCase):
    def setUp(self):
        self._describe = c.describe
        self.now_state = "idle"
        c.describe = lambda p: dict(p, state=self.now_state)

    def tearDown(self):
        c.describe = self._describe

    def test_waits_for_the_turn_to_settle(self):
        p = {"surface": "%1", "state": "idle", "idle_for": 2}
        self.assertFalse(c.ready_for_message(p))
        p["idle_for"] = c.IDLE_SETTLE_SECONDS + 1
        self.assertTrue(c.ready_for_message(p))

    def test_rechecks_right_before_typing(self):
        p = {"surface": "%1", "state": "idle", "idle_for": 60}
        self.now_state = "busy"
        self.assertFalse(c.ready_for_message(p))

    def test_never_a_draft_self_or_unreachable(self):
        base = {"surface": "%1", "state": "idle", "idle_for": 60}
        self.assertFalse(c.ready_for_message(dict(base, draft=True)))
        self.assertFalse(c.ready_for_message(dict(base, self=True)))
        self.assertFalse(c.ready_for_message(dict(base, surface="pid:12")))

    def test_idle_time_is_kept_across_ticks(self):
        old_load, old_save = c.load_state, c.save_state
        store = {}
        c.load_state = lambda: dict(store)
        c.save_state = lambda st: (store.clear(), store.update(st))
        try:
            first = c.track_idle([{"surface": "%1", "state": "idle"}], now=100)
            self.assertEqual(first[0]["idle_for"], 0)
            later = c.track_idle([{"surface": "%1", "state": "idle"}], now=112)
            self.assertEqual(later[0]["idle_for"], 12)
            c.track_idle([{"surface": "%1", "state": "busy"}], now=113)
            again = c.track_idle([{"surface": "%1", "state": "idle"}], now=114)
            self.assertEqual(again[0]["idle_for"], 0)
        finally:
            c.load_state, c.save_state = old_load, old_save


if __name__ == "__main__":
    unittest.main()
