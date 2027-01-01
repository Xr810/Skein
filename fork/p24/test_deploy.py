import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from deploy import deploy, rollback, validate


def frontend(root, version):
    (root / "assets").mkdir(parents=True)
    (root / "assets/app.js").write_text(version)
    (root / "index.html").write_text(
        '<script type="module" src="/assets/app.js?v=1#x"></script>'
        '<link href="https://example.org/style.css"><img src="data:image/png;base64,QQ==">'
    )
    return root


class Deployment(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.active = frontend(self.root / "active", "old")
        self.build = frontend(self.root / "build", "new")
        self.backup = self.root / "backup"
        self.original = self.active.stat()

    def assertRestored(self):
        self.assertTrue(os.path.samestat(self.original, self.active.stat()))
        self.assertEqual((self.active / "assets/app.js").read_text(), "old")
        self.assertFalse(list(self.root.glob(".p24-*")))

    def test_index_resources(self):
        index = self.build / "index.html"
        html = index.read_text()
        (self.build / "a b.css").write_text("body{}")
        index.write_text(html + '<link href="./a%20b.css?x">')
        validate(self.build)
        for extra in (
            '<link href="/bad.css">', '<img src="bad.png">',
            '<img srcset="assets/app.js 1x, bad.png 2x">',
            '<img src="file:///etc/passwd">',
            '<video poster="bad.jpg">', '<base href="../">',
            '<script src="%2e%2e/active/assets/app.js"></script>',
        ):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                index.write_text(html + extra)
                validate(self.build)
        index.write_text("unrelated")
        with self.assertRaises(ValueError):
            validate(self.build)
        index.write_text(html)
        (self.build / "assets/app.js").write_bytes(b"")
        with self.assertRaises(ValueError):
            validate(self.build)

    def test_reject_links_and_overlap(self):
        link = self.root / "alias"
        link.symlink_to(self.root)
        for active, backup in (
            (link / "active", self.backup), (self.active, link / "backup"),
            (self.build, self.backup), (self.active, self.active / "backup"),
            (self.active, self.build / "backup"), (self.active, self.build / ".." / "backup"),
        ):
            with self.subTest(active=active, backup=backup), self.assertRaises(ValueError):
                deploy(self.build, active, backup)
        self.backup.symlink_to(self.root / "missing")
        with self.assertRaises(ValueError):
            deploy(self.build, self.active, self.backup)
        (self.build / "unused").symlink_to(self.active)
        with self.assertRaises(ValueError):
            validate(self.build)
        self.assertRestored()

    def test_unknown_directories_untouched(self):
        self.backup.mkdir()
        with self.assertRaises(FileExistsError):
            deploy(self.build, self.active, self.backup)
        with self.assertRaises(ValueError):
            rollback(self.active, self.backup)
        with self.assertRaises(ValueError):
            deploy(self.build, self.backup, self.root / "fresh")
        self.assertTrue(self.backup.is_dir())
        self.assertRestored()

    def test_partial_copy_is_cleaned_up(self):
        def fail_copy(src, dst, **kwargs):
            (dst / "partial").write_text("partial")
            raise OSError("copy failed")

        with patch("deploy.shutil.copytree", side_effect=fail_copy):
            with self.assertRaisesRegex(OSError, "copy failed"):
                deploy(self.build, self.active, self.backup)
        self.assertRestored()
        self.assertFalse(self.backup.exists())

    @unittest.skipUnless(sys.platform == "darwin", "requires renamex_np")
    def test_atomic_deploy_and_rollback(self):
        deploy(self.build, self.active, self.backup)
        self.assertTrue(os.path.samestat(self.original, self.backup.stat()))
        self.assertEqual((self.active / "assets/app.js").read_text(), "new")
        self.assertFalse(self.active.samefile(self.build))
        new = self.active.stat()
        rollback(self.active, self.backup)
        self.assertRestored()
        self.assertTrue(os.path.samestat(new, self.backup.stat()))

    @unittest.skipUnless(sys.platform == "darwin", "requires renamex_np")
    def test_backup_race_restores_old_directory(self):
        def occupy(path):
            validate(path)
            if path == self.active and not os.path.samestat(self.original, path.stat()):
                self.backup.mkdir()

        with patch("deploy.validate", side_effect=occupy), self.assertRaises(FileExistsError):
            deploy(self.build, self.active, self.backup)
        self.assertEqual(list(self.backup.iterdir()), [])
        self.assertRestored()

    @unittest.skipUnless(sys.platform == "darwin", "requires renamex_np")
    def test_post_swap_failure_undoes_both_operations(self):
        def reject_new(path):
            validate(path)
            if path == self.active and not os.path.samestat(self.original, path.stat()):
                raise ValueError("post-swap")

        with patch("deploy.validate", side_effect=reject_new):
            with self.assertRaisesRegex(ValueError, "post-swap"):
                deploy(self.build, self.active, self.backup)
            self.assertRestored()
            self.assertFalse(self.backup.exists())
            frontend(self.backup, "new")
            with self.assertRaisesRegex(ValueError, "post-swap"):
                rollback(self.active, self.backup)
            self.assertRestored()
            validate(self.backup)


if __name__ == "__main__":
    unittest.main()
