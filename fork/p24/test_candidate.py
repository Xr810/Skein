import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

if __package__:
    from . import candidate
else:
    import candidate


def git(repo, *args):
    return subprocess.check_output(
        ["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
         "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false",
         "-c", "tag.gpgSign=false", *args],
        cwd=repo, text=True, stderr=subprocess.STDOUT, timeout=15,
    ).strip()


def change(repo, path, text):
    file = repo / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text)
    git(repo, "add", "--", path)
    git(repo, "commit", "-m", text)
    return git(repo, "rev-parse", "HEAD")


class CandidateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.upstream = root / "official"
        self.source = root / "fork"
        self.target = root / "new candidate"
        git(root, "init", str(self.upstream))
        self.initial = change(self.upstream, "ui", "original")
        git(self.upstream, "tag", "v0.1.18")
        git(root, "clone", str(self.upstream), str(self.source))
        self.head = change(self.source, "ui", "custom")
        self.release = change(self.upstream, "apps/server/api", "new API")
        git(self.upstream, "tag", "-a", "v0.1.19", "-m", "release")
        change(self.upstream, "future", "unreleased")
        git(self.upstream, "tag", "v0.1.20")

    def prepare(self, version="0.1.19", commit=None):
        return candidate.prepare(self.source, self.target, version,
                                 commit or self.release[:12], str(self.upstream))

    def test_independent_merge_of_exact_annotated_tag(self):
        (self.source / "ui").write_text("uncommitted")
        sha = self.prepare()
        self.assertEqual(sha, git(self.target, "rev-parse", "HEAD"))
        self.assertEqual(git(self.target, "show", "-s", "--format=%P"), self.head + " " + self.release)
        self.assertEqual(git(self.target, "tag"), "v0.1.19")
        self.assertFalse((self.target / "future").exists())
        self.assertEqual((self.target / "ui").read_text(), "custom")
        self.assertEqual((self.source / "ui").read_text(), "uncommitted")
        self.assertEqual(git(self.source, "rev-parse", "HEAD"), self.head)
        self.assertEqual(git(self.source, "tag"), "v0.1.18")
        obj = Path(".git/objects") / self.head[:2] / self.head[2:]
        self.assertTrue((self.target / ".git").is_dir())
        self.assertFalse((self.target / obj).samefile(self.source / obj))

    def test_current_lightweight_release(self):
        self.assertEqual(self.prepare("0.1.18", self.initial), self.head)

    def test_conflict_remains_in_candidate(self):
        sha = change(self.upstream, "ui", "official")
        git(self.upstream, "tag", "v0.1.21")
        with self.assertRaisesRegex(RuntimeError, "merge failed"):
            self.prepare("0.1.21", sha)
        self.assertEqual(git(self.target, "rev-parse", "MERGE_HEAD"), sha)
        self.assertTrue(git(self.target, "ls-files", "-u"))
        self.assertEqual(git(self.source, "status", "--porcelain"), "")

    def test_wrong_hash(self):
        with self.assertRaisesRegex(RuntimeError, "does not match"):
            self.prepare(commit=self.initial)
        self.assertEqual(git(self.target, "rev-parse", "HEAD"), self.head)

    def test_missing_tag(self):
        with self.assertRaisesRegex(RuntimeError, "fetch failed"):
            self.prepare("0.1.22")

    def test_downgrade(self):
        git(self.source, "tag", "v0.1.100")
        with self.assertRaisesRegex(RuntimeError, "downgrade"):
            self.prepare()

    def test_newer_tag_cannot_rewind_history(self):
        git(self.source, "fetch", "origin", "refs/tags/v0.1.19:refs/tags/v0.1.19")
        git(self.source, "merge", "--no-edit", self.release)
        git(self.upstream, "tag", "v0.1.21", self.initial)
        with self.assertRaisesRegex(RuntimeError, "merge-base failed"):
            self.prepare("0.1.21", self.initial)

    def test_untagged_p22_baseline(self):
        git(self.source, "tag", "-d", "v0.1.18")
        git(self.upstream, "tag", "v0.1.17", self.initial)
        with patch.object(candidate, "INITIAL_BASE", self.initial):
            with self.assertRaisesRegex(RuntimeError, "downgrade"):
                self.prepare("0.1.17", self.initial)

    def test_protected_change(self):
        change(self.source, "packages/client-runtime/src/connection/driver.ts", "custom")
        with self.assertRaisesRegex(RuntimeError, "Protected paths") as error:
            self.prepare()
        self.assertIn("driver.ts", str(error.exception))

    def test_existing_empty_target(self):
        self.target.mkdir()
        with self.assertRaises(FileExistsError):
            self.prepare()
        self.assertEqual(list(self.target.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
