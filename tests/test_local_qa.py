"""Exercise the local QA updater without touching a running dashboard."""

import os
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import Mock, patch

TOOLS = Path(__file__).resolve().parents[1] / "scripts/local_qa"
with patch.object(sys, "path", [str(TOOLS), *sys.path]):
    import start as qa
    from qa_evidence import screenshot_evidence
    from qa_pinned import PINNED_LABEL, order_cards


class LocalQAScreenshotEvidenceTests(unittest.TestCase):
    def test_gallery_and_criteria_share_the_same_scenario_evidence(self):
        captures = {
            "overview.png": {
                "caption": "Nach der Anmeldung öffnet sich die Update-Übersicht automatisch.",
                "criterionIds": ["automatic-overview", "release-metadata"],
            },
            "history.png": {
                "caption": "Mehr → Was ist neu? öffnet den manuell gewählten Verlauf.",
                "criterionIds": ["manual-history", "release-metadata"],
            },
        }
        card = {
            "criteria": [
                {"id": "manual-history"}, {"id": "release-metadata"},
                {"id": "automatic-overview"}, {"id": "repeat-suppression"},
            ],
            "screenshotEvidence": captures,
        }

        view = screenshot_evidence(card, ["overview.png", "history.png"])

        self.assertEqual(view["gallery"], [
            {"path": "overview.png", **captures["overview.png"]},
            {"path": "history.png", **captures["history.png"]},
        ])
        self.assertEqual(view["byCriterion"], {
            "manual-history": ["history.png"],
            "release-metadata": ["overview.png", "history.png"],
            "automatic-overview": ["overview.png"],
            "repeat-suppression": [],
        })

    def test_legacy_gallery_keeps_viewer_paths_without_inventing_a_caption(self):
        card = {
            "screenshots": ["screenshots/legacy.png"],
            "criteria": [{"text": "Original acceptance criterion", "evidence": "Interaction test"}],
            "commit": "recorded-commit",
        }
        before = json.dumps(card)

        self.assertEqual(screenshot_evidence(card, card["screenshots"]), {
            "gallery": [{"path": "screenshots/legacy.png", "caption": None, "criterionIds": []}],
            "byCriterion": {},
        })
        self.assertEqual(json.dumps(card), before)

    def test_rejects_mislabeled_or_unmapped_evidence(self):
        for caption, ids, path, error in (
            (" ", ["history"], "history.png", "Missing scenario caption"),
            ("Manual route", [], "history.png", "Provide criterion IDs"),
            ("Manual route", ["unknown"], "history.png", "Unknown criterion ID"),
            ("Manual route", ["history", "history"], "history.png", "Repeated criterion ID"),
            ("Manual route", ["history"], "different.png", "unknown paths"),
        ):
            with self.subTest(error=error):
                card = {
                    "criteria": [{"id": "history"}],
                    "screenshotEvidence": {path: {"caption": caption, "criterionIds": ids}},
                }
                with self.assertRaisesRegex(ValueError, error):
                    screenshot_evidence(card, ["history.png"])

    def test_requires_an_id_for_criteria_without_a_capture_on_annotated_cards(self):
        card = {
            "criteria": [{"id": "manual-history"}, {"text": "Account isolation"}],
            "screenshotEvidence": {
                "history.png": {"caption": "Verlauf über das Menü geöffnet.", "criterionIds": ["manual-history"]},
            },
        }

        with self.assertRaisesRegex(ValueError, "Invalid criterion ID"):
            screenshot_evidence(card, ["history.png"])


class LocalQAUpdateTests(unittest.TestCase):
    def test_refresh_finishes_sync_and_update_before_planning_new_qa(self):
        events = []
        launch = Mock(side_effect=lambda *args: events.append(("launch", args)))
        with (
            patch.object(qa.rounds, "launch", launch),
            patch.object(qa.sys.stdin, "isatty", return_value=True),
            patch.object(qa.sys.stdout, "isatty", return_value=True),
            patch.object(
                qa.subprocess,
                "run",
                side_effect=lambda *a, **kw: events.append(("run", a, kw)),
            ),
        ):
            qa.review_round("refresh", agent="codex")
        self.assertEqual([e[0] for e in events], ["run", "run", "launch"])
        self.assertEqual(events[0][1][0][-3:], ["sync", "--agent", "codex"])
        self.assertTrue(events[0][2]["check"])
        self.assertEqual(len(events[1][1][0]), 2)
        self.assertTrue(events[1][2]["check"])
        launch.assert_called_once_with("refresh", False, "codex")

    def test_refresh_preview_shows_both_rounds_without_processes_or_terminal(self):
        launch = Mock()
        with (
            patch.object(qa.rounds, "launch", launch),
            patch.object(qa.sys.stdin, "isatty", return_value=False),
            patch.object(qa.subprocess, "run") as run,
        ):
            qa.review_round("refresh", preview=True, agent="claude")
        self.assertEqual(
            [call.args for call in launch.call_args_list],
            [("sync", True, "claude"), ("refresh", True, "claude")],
        )
        run.assert_not_called()

    def test_failed_or_interrupted_sync_never_updates_services_or_refreshes(self):
        for error in (subprocess.CalledProcessError(1, ["sync"]), KeyboardInterrupt()):
            with self.subTest(error=type(error).__name__):
                launch = Mock()
                with (
                    patch.object(qa.rounds, "launch", launch),
                    patch.object(qa.sys.stdin, "isatty", return_value=True),
                    patch.object(qa.sys.stdout, "isatty", return_value=True),
                    patch.object(qa.subprocess, "run", side_effect=error) as run,
                    self.assertRaises(type(error)),
                ):
                    qa.review_round("refresh")
                run.assert_called_once()
                launch.assert_not_called()

    def test_refresh_without_terminal_stops_before_starting_cleanup(self):
        launch = Mock()
        with (
            patch.object(qa.rounds, "launch", launch),
            patch.object(qa.sys.stdin, "isatty", return_value=False),
            patch.object(qa.subprocess, "run") as run,
            self.assertRaisesRegex(ValueError, "interactive terminal"),
        ):
            qa.review_round("refresh")
        run.assert_not_called()
        launch.assert_not_called()

    def test_standalone_sync_keeps_existing_launch_behavior(self):
        launch = Mock()
        with (
            patch.object(qa.rounds, "launch", launch),
            patch.object(qa.subprocess, "run") as run,
        ):
            qa.review_round("sync", agent="claude")
        launch.assert_called_once_with("sync", False, "claude")
        run.assert_not_called()

    def test_build_opens_sockets_on_the_page_origin(self):
        # Demonstrations open the app on their own host names.
        with patch.dict(os.environ, {"VITE_WS_BASE_URL": "ws://127.0.0.1:8000"}):
            self.assertNotIn("VITE_WS_BASE_URL", qa.releases.env())

    def test_fetch_follows_main_without_switching_local_checkout(self):
        with tempfile.TemporaryDirectory() as tmp:
            remote = Path(tmp) / "origin"
            local = Path(tmp) / "review"

            def git(*args, cwd):
                return subprocess.check_output(
                    ["git", *args], cwd=cwd, text=True
                ).strip()

            git("init", "-q", "-b", "main", str(remote), cwd=tmp)

            def commit(message):
                git(
                    "-c",
                    "user.name=QA",
                    "-c",
                    "user.email=qa@example.invalid",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "--allow-empty",
                    "-qm",
                    message,
                    cwd=remote,
                )

            commit("initial")
            git("clone", "-q", str(remote), str(local), cwd=tmp)
            git("switch", "-qc", "work-in-progress", cwd=local)
            initial = git("rev-parse", "HEAD", cwd=local)
            commit("new main")
            with patch.object(qa.releases, "REPO", local):
                self.assertEqual(
                    qa.releases.main_commit(), git("rev-parse", "HEAD", cwd=remote)
                )
            self.assertEqual(git("rev-parse", "HEAD", cwd=local), initial)
            self.assertEqual(
                git("branch", "--show-current", cwd=local), "work-in-progress"
            )

    def test_failed_health_check_restores_sqlite_and_previous_release(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as patches:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            db = data / "review.sqlite3"
            with sqlite3.connect(db) as conn:
                conn.execute("CREATE TABLE fixture (value TEXT)")
                conn.execute("INSERT INTO fixture VALUES ('original')")
            old, new, current = root / "old", root / "new", root / "current"
            for release in (old, new):
                (release / "frontend/dist").mkdir(parents=True)
            current.symlink_to(old)
            (data / "dist").symlink_to(current / "frontend/dist")

            def migrate(command, cwd):
                if "--noinput" in command:
                    with sqlite3.connect(db) as conn:
                        conn.execute("UPDATE fixture SET value='migrated'")

            patches.enter_context(patch.object(qa, "data", data))
            patches.enter_context(patch.object(qa.releases, "CURRENT", current))
            patches.enter_context(patch.object(qa.releases, "RUNTIME", root))
            patches.enter_context(patch.object(qa, "stop_services"))
            start = patches.enter_context(patch.object(qa, "start"))
            patches.enter_context(patch.object(qa, "ready", return_value=False))
            patches.enter_context(
                patch.object(
                    qa.subprocess,
                    "run",
                    return_value=subprocess.CompletedProcess([], 1),
                )
            )
            patches.enter_context(patch.object(qa.releases, "run", side_effect=migrate))
            with self.assertRaisesRegex(RuntimeError, "proxy"):
                qa.deploy(new)
            self.assertEqual(current.resolve(), old)
            self.assertEqual((data / "dist").resolve(), old / "frontend/dist")
            self.assertEqual(
                [call.args for call in start.call_args_list],
                [("backend",), ("app",)] * 2,
            )
            with sqlite3.connect(db) as conn:
                self.assertEqual(
                    conn.execute("SELECT value FROM fixture").fetchone(), ("original",)
                )

    def test_only_three_verified_automatic_database_backups_are_retained(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = root / "review.sqlite3"
            manual = root / "pre-migration-manual.sqlite3"
            manual.touch()
            snapshots = []
            for n in range(5):
                with sqlite3.connect(db) as conn:
                    conn.execute(f"PRAGMA user_version={n}")
                snapshots.append(qa.backup_database(db, root))
                # Give the historical snapshots distinct, deterministic mtimes.
                os.utime(snapshots[-1], (n + 1, n + 1))
            self.assertEqual(
                [p.exists() for p in snapshots], [False, False, True, True, True]
            )
            with (
                patch.object(qa, "copy_db", side_effect=OSError("full")),
                self.assertRaises(OSError),
            ):
                qa.backup_database(db, root)
            self.assertEqual(set(root.iterdir()), {db, manual, *snapshots[-3:]})
            with sqlite3.connect(snapshots[-1]) as conn:
                self.assertEqual(conn.execute("PRAGMA user_version").fetchone(), (4,))

    def test_watcher_checks_after_five_minutes_and_exits_when_stopped(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(qa, "logs", Path(tmp)),
            patch.object(qa.time, "sleep") as sleep,
            patch.object(qa, "listening", side_effect=[True, False, False, False]),
            patch.object(qa.subprocess, "run") as update,
        ):
            qa.watch()
            self.assertEqual(
                [call.args for call in sleep.call_args_list], [(300,), (300,)]
            )
            update.assert_called_once()
            self.assertEqual(update.call_args.args[0][-1], "update")


class LocalQARoundTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name)
        self.workspace = self.repo / ".qa-review"
        data = self.workspace / "test-data"
        data.mkdir(parents=True)
        (self.workspace / "results.json").write_text(
            json.dumps(
                {"issues": [{"number": 1457, "pr": 1500, "commit": "reviewed-merge"}]}
            )
        )
        (self.workspace / "decisions.json").write_text(
            json.dumps({"1457": {"status": "Accepted", "revision": 2}})
        )
        self.task = "Preview the exact batch. Ask for ONE explicit confirmation before queue writes."
        for mode in ("sync", "refresh"):
            (data / f"round-{mode}.txt").write_text(self.task)
        rows = {
            1457: {"pr": False, "checked": False, "position": 1, "row": "- [ ] #1457"}
        }
        info = {
            1457: {
                "state": "CLOSED",
                "stateReason": "COMPLETED",
                "title": "Synthetic issue",
                "closedByPullRequestsReferences": {
                    "nodes": [{"state": "MERGED", "mergeCommit": {"oid": "new-merge"}}],
                    "pageInfo": {"hasNextPage": False},
                },
            }
        }
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        for target, name, kwargs in (
            (qa.rounds, "repo", {"new": self.repo}),
            (qa.rounds, "qa", {"new": self.workspace}),
            (
                qa.rounds,
                "live_queue",
                {"return_value": ({"updated_at": "synthetic"}, rows)},
            ),
            (qa.rounds, "metadata", {"return_value": info}),
            (qa.rounds, "references", {"return_value": {1457: []}}),
            (qa.rounds.shutil, "which", {"side_effect": lambda name: f"/tools/{name}"}),
            (qa.rounds.sys.stdin, "isatty", {"return_value": True}),
            (qa.rounds.sys.stdout, "isatty", {"return_value": True}),
            (qa.rounds.os, "chdir", {}),
            (
                qa.rounds.subprocess,
                "check_output",
                {"side_effect": AssertionError("Unexpected external call")},
            ),
        ):
            self.stack.enter_context(patch.object(target, name, **kwargs))

    def test_codex_sync_policy_applies_to_explicit_and_automatic_selection(self):
        for agent in ("codex", "auto"):
            with self.subTest(agent=agent):
                state = self.workspace / "runs/last-agent"
                if state.exists():
                    state.unlink()
                with patch.object(qa.rounds.os, "execv") as execute:
                    qa.rounds.launch("sync", agent=agent)
                binary, args = execute.call_args.args
                self.assertEqual(binary, "/tools/codex")
                self.assertEqual(args[args.index("-a") + 1], "never")
                self.assertEqual(args[args.index("--sandbox") + 1], "workspace-write")
                self.assertEqual(
                    args[args.index("-c") + 1],
                    "sandbox_workspace_write.network_access=true",
                )
                self.assertEqual(args[args.index("--cd") + 1], str(self.repo))
                self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", args)
                self.assertIn(self.task, args[-1])
                manifest = json.loads(
                    sorted((self.workspace / "runs").glob("sync-*.json"))[
                        -1
                    ].read_text()
                )
                self.assertEqual(manifest["entries"][0]["decisionRevision"], 2)
                self.assertEqual(
                    manifest["entries"][0]["reviewedCommit"], "reviewed-merge"
                )

    def test_sync_preview_starts_no_assistant_and_preserves_decisions(self):
        decisions = (self.workspace / "decisions.json").read_bytes()
        with patch.object(qa.rounds.os, "execv") as execute:
            qa.rounds.launch("sync", preview=True)
        execute.assert_not_called()
        self.assertFalse((self.workspace / "runs").exists())
        self.assertEqual((self.workspace / "decisions.json").read_bytes(), decisions)

    def test_sync_preview_includes_followups_for_documentation_rows_without_cards(self):
        (self.workspace / "results.json").write_text(json.dumps({"issues": []}))
        (self.workspace / "decisions.json").write_text("{}")
        closing_pr = qa.rounds.metadata.return_value[1457][
            "closedByPullRequestsReferences"
        ]["nodes"][0]
        closing_pr.update(
            number=1500,
            files={
                "nodes": [{"path": "docs/guide.md", "changeType": "ADDED"}],
                "pageInfo": {"hasNextPage": False},
            },
        )
        qa.rounds.references.return_value = {
            1457: [
                {
                    "__typename": "Issue",
                    "number": 1501,
                    "state": "OPEN",
                    "title": "Verify the guide",
                    "body": "QA follow-up to #1457",
                    "repository": {"nameWithOwner": "OpenFarmPlanner/planner"},
                }
            ]
        }
        with patch("builtins.print") as output:
            qa.rounds.launch("sync", preview=True)
        qa.rounds.references.assert_called_once_with([1457])
        output.assert_any_call("    QA follow-up: #1501 Verify the guide")

    def test_claude_sync_keeps_existing_arguments(self):
        with patch.object(qa.rounds.os, "execv") as execute:
            qa.rounds.launch("sync", agent="claude")
        self.assertEqual(
            execute.call_args.args[1][:-1], ["/tools/claude", "--no-chrome"]
        )
        self.assertIn(self.task, execute.call_args.args[1][-1])

    def test_failed_sync_start_restores_agent_alternation_state(self):
        state = self.workspace / "runs/last-agent"
        state.parent.mkdir()
        state.write_text("claude\n")
        with (
            patch.object(qa.rounds.os, "execv", side_effect=OSError("failed")),
            self.assertRaises(OSError),
        ):
            qa.rounds.launch("sync", agent="codex")
        self.assertEqual(state.read_text().strip(), "claude")

    def test_refresh_keeps_unattended_scoped_policy(self):
        with patch.object(qa.rounds.subprocess, "Popen") as process:
            process.return_value.wait.return_value = 0
            qa.rounds.launch("refresh", agent="codex")
        args = process.call_args.args[0]
        self.assertIn("exec", args)
        self.assertEqual(args[args.index("-a") + 1], "never")
        self.assertEqual(args[args.index("--sandbox") + 1], "workspace-write")
        self.assertEqual(args[args.index("--cd") + 1], str(self.workspace))
        self.assertIn("keep GitHub read-only", args[-1])


class LiveQueueParsingTests(unittest.TestCase):
    def parse(self, section):
        body = f"## Ordered work items\n{section}\n\n## Notes\n- [ ] #99"
        queue = {"state": "open", "body": body}
        with patch.object(
            qa.rounds, "run", side_effect=["", json.dumps(queue)]
        ):
            return qa.rounds.live_queue()[1]

    def test_cross_repository_rows_are_skipped_but_counted_for_positions(self):
        rows = self.parse(
            "- [ ] #10 first\n"
            "- [ ] OpenFarmPlanner/ops#78 \u2014 ops task\n"
            "- [x] PR #11\n"
            "- [ ] OpenFarmPlanner/ops#10\n"
            "- [ ] OpenFarmPlanner/planner#12"
        )
        self.assertEqual(list(rows), [10, 11, 12])
        self.assertEqual([rows[n]["position"] for n in rows], [1, 3, 5])
        self.assertTrue(rows[11]["pr"] and rows[11]["checked"])

    def test_malformed_or_duplicate_planner_rows_still_stop_the_launcher(self):
        for section in (
            "- [ ] #10\n- [ ] OpenFarmPlanner/ops#78\n- [ ] ops 79",
            "- [ ] #10\n- [ ] #10",
            "- [ ] #10\n- [ ] OpenFarmPlanner/planner#10",
            "- [ ] OpenFarmPlanner/ops#78\n- [ ] OpenFarmPlanner/ops#78",
            "- [ ] OpenFarmPlanner/ops#0",
        ):
            with (
                self.subTest(section=section),
                self.assertRaisesRegex(ValueError, "Malformed or duplicate"),
            ):
                self.parse(section)


class DocumentationOnlySyncTests(unittest.TestCase):
    def live(self, *prs, state="CLOSED", reason="COMPLETED", more=False):
        return {
            "state": state,
            "stateReason": reason,
            "title": "Synthetic issue",
            "closedByPullRequestsReferences": {
                "pageInfo": {"hasNextPage": more},
                "nodes": list(prs),
            },
        }

    def pr(self, *paths, state="MERGED", more=False, number=1600):
        return {
            "number": number,
            "state": state,
            "mergeCommit": {"oid": f"merge-{number}"} if state == "MERGED" else None,
            "files": {
                "pageInfo": {"hasNextPage": more},
                "nodes": [{"path": p, "changeType": "MODIFIED"} for p in paths],
            },
        }

    def sync(self, info, rows=None, results=None, decisions=None):
        rows = rows or {
            n: {"pr": False, "checked": False, "position": i + 1, "row": f"- [ ] #{n}"}
            for i, n in enumerate(info)
        }
        return qa.rounds.plan(
            "sync",
            results or {"issues": []},
            decisions or {},
            {"updated_at": "synthetic"},
            rows,
            info,
        )["entries"]

    def test_merged_documentation_only_row_is_proposed_with_its_evidence(self):
        docs = self.pr(
            "docs/ux-principles.md", "CLAUDE.md", ".claude/skills/a/SKILL.md"
        )
        entries = self.sync({1749: self.live(docs)})
        self.assertEqual(
            [(e["issue"], e["reason"]) for e in entries],
            [(1749, "verify documentation-only removal")],
        )
        self.assertEqual(
            entries[0]["implementation"],
            [
                {
                    "pr": 1600,
                    "mergeCommit": "merge-1600",
                    "files": [
                        "docs/ux-principles.md",
                        "CLAUDE.md",
                        ".claude/skills/a/SKILL.md",
                    ],
                }
            ],
        )

    def test_file_changes_with_unverified_source_paths_retain_the_queue_row(self):
        for change in ("RENAMED", "COPIED", "CHANGED", None):
            with self.subTest(change=change):
                docs = self.pr("docs/api-guide.md")
                docs["files"]["nodes"][0]["changeType"] = change
                self.assertEqual(self.sync({1700: self.live(docs)}), [])

    def test_added_and_deleted_guides_can_qualify_for_documentation_only_sync(self):
        docs = self.pr("docs/guide.md", "docs/obsolete.md")
        added, deleted = docs["files"]["nodes"]
        added["changeType"] = "ADDED"
        deleted["changeType"] = "DELETED"
        self.assertTrue(qa.rounds.documentation_only(self.live(docs)))

    def test_rows_needing_review_or_evidence_are_not_proposed(self):
        docs = self.pr("docs/a.md")
        cases = {
            "code change": self.live(self.pr("docs/a.md", "frontend/src/App.tsx")),
            "runtime API guide": self.live(self.pr("docs/api.md")),
            "nested Markdown": self.live(self.pr("backend/farm/templates/a.md")),
            "second unmerged PR": self.live(
                docs, self.pr("docs/b.md", state="CLOSED", number=1601)
            ),
            "open issue": self.live(docs, state="OPEN", reason=None),
            "not planned": self.live(docs, reason="NOT_PLANNED"),
            "no implementation PR": self.live(),
            "more PRs": self.live(docs, more=True),
            "more files": self.live(self.pr("docs/a.md", more=True)),
            "no files": self.live(self.pr()),
        }
        for name, live in cases.items():
            with self.subTest(name):
                self.assertEqual(self.sync({1700: live}), [])

    def test_checked_gated_and_reviewed_rows_keep_their_own_route(self):
        info = {n: self.live(self.pr("docs/a.md")) for n in (1, 2, 3)}
        rows = {
            1: {"pr": False, "checked": True, "position": 1, "row": "- [x] #1"},
            2: {"pr": True, "checked": False, "position": 2, "row": "- [ ] PR #2"},
            3: {"pr": False, "checked": False, "position": 3, "row": "- [ ] #3"},
        }
        results = {"issues": [{"number": 3, "pr": 1600, "commit": "merge-1600"}]}
        self.assertEqual(self.sync(info, rows, results), [])


class PinnedCardTests(unittest.TestCase):
    def live(self, *labels, merge="merge-1600"):
        return {
            "state": "CLOSED",
            "stateReason": "COMPLETED",
            "title": "Synthetic issue",
            "labels": list(labels),
            "closedByPullRequestsReferences": {
                "pageInfo": {"hasNextPage": False},
                "nodes": [{"state": "MERGED", "mergeCommit": {"oid": merge}}],
            },
        }

    def refresh(self, info, cards=(), decisions=None):
        rows = {
            n: {"pr": False, "checked": False, "position": i + 1, "row": f"- [ ] #{n}"}
            for i, n in enumerate(info)
        }
        return qa.rounds.plan(
            "refresh",
            {"issues": list(cards)},
            decisions or {},
            {"updated_at": "synthetic"},
            rows,
            info,
        )

    def card(self, number, position, **fields):
        return {
            "number": number,
            "pr": 1600,
            "commit": "merge-1600",
            "position": position,
            "queueRow": f"- [ ] #{number}",
            **fields,
        }

    def test_metadata_returns_label_names_and_rejects_incomplete_label_lists(self):
        def response(more):
            return json.dumps({"data": {"repository": {"i7": {
                "number": 7,
                "state": "OPEN",
                "stateReason": None,
                "title": "Synthetic issue",
                "labels": {
                    "pageInfo": {"hasNextPage": more},
                    "nodes": [{"name": "P1"}, {"name": PINNED_LABEL}],
                },
                "closedByPullRequestsReferences": {
                    "pageInfo": {"hasNextPage": False}, "nodes": [],
                },
            }}}})

        with patch.object(qa.rounds, "run", return_value=response(False)) as run:
            info = qa.rounds.metadata([7])
        self.assertIn("labels(first:100)", run.call_args.args[0][-1])
        self.assertEqual(info[7]["labels"], ["P1", PINNED_LABEL])
        self.assertTrue(qa.rounds.pinned(info[7]))
        with (
            patch.object(qa.rounds, "run", return_value=response(True)),
            self.assertRaisesRegex(ValueError, "labels of issue #7"),
        ):
            qa.rounds.metadata([7])

    def test_new_cards_record_whether_their_issue_carries_the_label(self):
        job = self.refresh({1: self.live(PINNED_LABEL), 2: self.live("P1")})
        self.assertEqual(
            [(e["issue"], e["pinned"]) for e in job["entries"]], [(1, True), (2, False)]
        )
        self.assertEqual(job["pinnedIssues"], [1])

    def test_label_changes_are_metadata_only_updates_that_keep_decisions(self):
        decisions = {str(n): {"status": "Accepted", "revision": 3} for n in (1, 2, 3, 4)}
        cards = [
            self.card(1, 1),
            self.card(2, 2, pinned=True),
            self.card(3, 3, pinned=False),
            self.card(4, 4, pinned=True),
        ]
        before = json.dumps([cards, decisions])
        info = {
            1: self.live(PINNED_LABEL),
            2: self.live(),
            3: self.live(PINNED_LABEL),
            4: self.live(PINNED_LABEL),
        }
        entries = self.refresh(info, cards, decisions)["entries"]
        self.assertEqual(
            [(e["issue"], e["reason"], e["pinned"], e["decisionRevision"]) for e in entries],
            [
                (1, "update queue position or manual hint", True, 3),
                (2, "update queue position or manual hint", False, 3),
                (3, "update queue position or manual hint", True, 3),
            ],
        )
        self.assertEqual(json.dumps([cards, decisions]), before)

    def test_sync_manifest_lists_pinned_queue_issues(self):
        job = qa.rounds.plan(
            "sync", {"issues": []}, {}, {"updated_at": "synthetic"}, {},
            {5: self.live(PINNED_LABEL), 6: self.live()},
        )
        self.assertEqual(job["pinnedIssues"], [5])

    def test_order_puts_pinned_cards_first_and_keeps_queue_order_in_each_group(self):
        cards = [
            {"number": 10, "position": 4, "pinned": False},
            {"number": 11, "position": 5, "pinned": True},
            {"number": 12, "position": None, "pinned": False},
            {"number": 13, "position": 1},
            {"number": 14, "position": 2, "pinned": True},
            {"number": 15, "position": None, "pinned": True},
        ]
        before = json.dumps(cards)
        self.assertEqual(
            [card["number"] for card in order_cards(cards)], [14, 11, 15, 13, 10, 12]
        )
        self.assertEqual(json.dumps(cards), before)

    def test_order_rejects_a_non_boolean_pin(self):
        with self.assertRaisesRegex(ValueError, "#9"):
            order_cards([{"number": 9, "position": 1, "pinned": "yes"}])
