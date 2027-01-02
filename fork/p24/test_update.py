import json
import os
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import update
import maintenance
from candidate import _git


class UpdateTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name) / "updater"
        self.root.mkdir()
        self.active = self.root.parent / "active"
        self.old = dict(version="0.1.18", commit="a" * 12)
        self.new = dict(version="0.1.19", commit="b" * 12)
        self.state = dict(directory=str(self.active), status="current",
                          current=dict(release=self.old, digest=self.frontend(self.active, "old")))
        for name, value in dict(ROOT=self.root, STATE=self.root / "state.json").items():
            context = patch.object(update, name, value)
            context.start()
            self.addCleanup(context.stop)
        for name, value in dict(installed=self.new, configured=str(self.active),
                                running=True, notify=None, stage=None).items():
            context = patch.object(update, name, return_value=value)
            setattr(self, name, context.start())
            self.addCleanup(context.stop)
        self.stage.side_effect = lambda release, repo: dict(
            release=release, digest=self.frontend(repo.parent / "dist", "new"))

    def frontend(self, path, label):
        path.mkdir()
        (path / "index.html").write_text('<script src="/app.js"></script>')
        (path / "app.js").write_text(label)
        return update.digest(path)

    def test_wait_install_and_pause_after_rollback(self):
        update.update(self.state, "check")
        self.assertEqual(self.state["status"], "ready")
        self.running.return_value = False
        update.update(self.state, "check")
        self.assertEqual((self.active / "app.js").read_text(), "new")
        update.update(self.state, "rollback")
        update.update(self.state, "check")
        self.assertEqual(self.state["status"], "paused")
        self.assertEqual((self.active / "app.js").read_text(), "old")
        self.stage.assert_called_once()

    def test_changed_files_block_activation(self):
        update.update(self.state, "check")
        self.running.return_value = False
        (self.active / "app.js").write_text("manual")
        with self.assertRaises(RuntimeError):
            update.update(self.state, "check")
        self.assertEqual((self.active / "app.js").read_text(), "manual")

    def test_no_build_for_disabled_current_or_blocked(self):
        self.configured.return_value = None
        update.update(self.state, "check")
        self.configured.return_value = str(self.active)
        self.installed.return_value = self.old
        update.update(self.state, "check")
        self.installed.return_value = self.new
        self.state.update(status="blocked", target=self.new)
        update.update(self.state, "check")
        self.stage.assert_not_called()
        update.update(self.state, "retry")
        self.stage.assert_called_once()

    def test_reject_retag(self):
        self.installed.return_value = dict(self.old, commit="c" * 12)
        with self.assertRaises(RuntimeError):
            update.update(self.state, "check")
        self.stage.assert_not_called()

    def test_cleanup_verifies_both_copies_before_forgetting_rollback(self):
        self.installed.return_value = self.old
        backup = self.root / "before-test-1234567890"
        self.state.update(backup=str(backup), previous=dict(digest=self.frontend(backup, "prior")))
        update.save(self.state)
        with patch.object(update, "sweep", return_value={}):
            update.cleanup(self.state, dry=True)
            self.assertTrue(backup.exists())
            (backup / "app.js").write_text("edited")
            with self.assertRaises(RuntimeError):
                update.cleanup(self.state)
            (backup / "app.js").write_text("prior")
            (self.active / "app.js").write_text("edited")
            with self.assertRaises(RuntimeError):
                update.cleanup(self.state)
            self.assertTrue(backup.exists())
            (self.active / "app.js").write_text("old")
            update.cleanup(self.state)
            self.assertFalse(backup.exists())
            self.assertNotIn("backup", json.loads(update.STATE.read_text()))
            self.assertEqual((self.active / "app.js").read_text(), "old")

    def test_reclaim_only_unused_ignored_installs_in_owned_repos(self):
        root = self.root.resolve()
        repo = root / "source"
        repo.mkdir()
        _git(repo, "init", "-b", "auto-main-chat")
        _git(repo, "remote", "add", "origin", "https://github.com/Xr810/Skein")
        (repo / ".gitignore").write_text("node_modules/\n.env\n")
        (repo / "package.json").write_text("{}")
        _git(repo, "add", ".")
        _git(repo, "commit", "-m", "initial")
        modules = repo / "node_modules"
        modules.mkdir()
        (repo / ".env").write_text("local")
        with patch.object(maintenance, "open_paths", return_value=set()) as opened:
            self.assertEqual(maintenance.sweep(root)["dependency_dirs"], 0)
            os.utime(modules, (1, 1))
            opened.return_value = {str(modules / "file")}
            self.assertEqual(maintenance.sweep(root)["dependency_dirs"], 0)
            opened.return_value = set()
            self.assertEqual(maintenance.sweep(root, dry=True)["dependency_dirs"], 1)
            self.assertTrue(modules.exists())
            self.assertEqual(maintenance.sweep(root)["dependency_dirs"], 1)
            self.assertFalse(modules.exists())
            self.assertEqual((repo / ".env").read_text(), "local")
            modules.symlink_to(root, target_is_directory=True)
            self.assertEqual(maintenance.sweep(root)["dependency_dirs"], 0)
