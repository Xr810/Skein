import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import update


class UpdateTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.active = self.root / "active"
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
