"""Desktop Skills operations against a temporary HOME and loopback server."""
from unittest.mock import patch

import skills
import test_companion


class SkillChanges(test_companion.CompanionServer):
    def setUp(self):
        super().setUp()
        self.project = (self.root / "project").resolve()
        self.project.mkdir()
        self.source = self.root / ".codex/skills/check"
        self.dest = self.project / ".claude/skills/check"
        test_companion.write_skill(self.source, "check", "first")
        self.args = dict(project="alpha", cwd=str(self.project), action="sync",
                         path=str(self.source), harness="claude", scope="project")

    def preview(self, **args):
        code, data = self.request("skills/preview", "POST", body=args)
        self.assertEqual(code, 200, data)
        return data

    def apply(self, report, expected=200, **args):
        code, data = self.request("skills/apply", "POST", Authorization="Bearer " + self.server.token,
                                  body=dict(args, confirm=True, previewId=report["previewId"]))
        self.assertEqual(code, expected, data)
        return data

    def test_project_sync_update_and_remove(self):
        report = self.preview(**self.args)
        self.assertEqual(report["targetPath"], str(self.dest))
        self.assertFalse(self.dest.exists())
        self.apply(report, 400, **dict(self.args, scope="user"))
        self.assertFalse((self.root / ".claude/skills/check").exists())
        self.assertTrue(self.apply(report, **self.args)["written"])
        self.assertFalse(self.preview(**self.args)["allowed"])
        self.apply(report, 400, **self.args)
        copy = self.dest / "SKILL.md"
        first = copy.read_bytes()
        args = dict(id=skills.skill_id(self.dest), cwd=str(self.project), project="alpha", action="update")
        self.assertEqual(self.request("skills/item?id=" + args["id"] + "&cwd=" + str(self.project))[0], 200)
        stale = self.preview(**args)
        test_companion.write_skill(self.source, "check", "second")
        self.apply(stale, 400, **args)
        self.assertEqual(copy.read_bytes(), first)
        latest = self.preview(**args)
        with patch.object(skills, "dump_copies", side_effect=OSError("full")):
            self.apply(latest, 400, **args)
        self.assertEqual(copy.read_bytes(), first)
        self.apply(latest, **args)
        self.assertIn("second", copy.read_text())
        args["action"] = "remove"
        remove = self.preview(**args)
        with patch.object(skills, "dump_copies", side_effect=OSError("full")):
            self.apply(remove, 400, **args)
        self.assertIn("second", copy.read_text())
        self.apply(remove, **args)
        self.assertFalse(self.dest.exists())
        self.assertIn("second", (self.source / "SKILL.md").read_text())

    def test_conflicts_and_redirects_never_write(self):
        before = self.preview(**self.args)
        other = self.dest.parent / "other"
        test_companion.write_skill(other, "check", "user copy")
        self.assertFalse(self.preview(**self.args)["allowed"])
        self.apply(before, 400, **self.args)
        self.assertFalse(self.dest.exists())
        self.assertIn("user copy", (other / "SKILL.md").read_text())
        for change in (dict(scope="bad"), dict(target=str(self.source)), dict(id="other")):
            self.assertEqual(self.request("skills/preview", "POST", body=dict(self.args, **change))[0], 400)
        (self.project / ".cursor").symlink_to(self.root)
        self.assertEqual(self.request("skills/preview", "POST",
                                      body=dict(self.args, harness="cursor"))[0], 400)
