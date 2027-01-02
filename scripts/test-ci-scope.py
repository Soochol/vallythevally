import importlib.util
from pathlib import Path
import re
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("ci_scope", ROOT / "scripts/ci_scope.py")
ci_scope = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci_scope)

LIGHT_PATH_LITERAL = re.compile(r'"(?:[^"\n]*/)?((?:web|docs)/[^"\n]+)"|"(?:[^"\n]*\.\./)([^"/\n]+\.md)"')
BUILD_OUTPUTS = {"web/dist"}


def light_paths_named_by_rust():
    for top in ("crates", "desktop/src-tauri"):
        for path in sorted((ROOT / top).rglob("*.rs")):
            relative = path.relative_to(ROOT)
            if "target" in relative.parts:
                continue
            for match in LIGHT_PATH_LITERAL.finditer(path.read_text(encoding="utf-8")):
                named = match.group(1) or match.group(2)
                if named not in BUILD_OUTPUTS and (ROOT / named).exists():
                    yield str(relative), named


class NeedsRust(unittest.TestCase):
    def test_web_and_document_changes_skip_rust(self):
        self.assertFalse(ci_scope.needs_rust(["web/src/App.tsx", "web/e2e/home.spec.ts", "docs/web-checks.md", "AGENTS.md"]))

    def test_one_other_path_runs_rust(self):
        for path in ("crates/server/src/lib.rs", "Cargo.lock", "scripts/web.py", "deploy/web-build", "desktop/ui/start.js", ".github/workflows/ci.yml", ".claude/skills/retrading-story/SKILL.md", "unknown/new.txt"):
            with self.subTest(path):
                self.assertTrue(ci_scope.needs_rust(["web/src/App.tsx", path]))

    def test_web_files_read_by_rust_run_rust(self):
        for path in ("web/src/api/generated/Quote.ts", "web/src/api/generated/contract/Order.ts", "web/src/feed/frames.fixture.json"):
            with self.subTest(path):
                self.assertTrue(ci_scope.needs_rust([path]))

    def test_an_unknown_change_list_runs_rust(self):
        self.assertTrue(ci_scope.needs_rust([]))


class WebInputsOfRust(unittest.TestCase):
    def test_every_web_or_document_path_named_in_rust_is_listed(self):
        named = list(light_paths_named_by_rust())
        self.assertTrue(named)
        missing = [f"{source}: {path}" for source, path in named if not ci_scope.is_read_by_rust(path)]
        self.assertEqual(missing, [], "scripts/ci_scope.py의 WEB_INPUTS_OF_RUST에 더한다")

    def test_every_listed_path_exists(self):
        for path in ci_scope.WEB_INPUTS_OF_RUST:
            self.assertTrue((ROOT / path).exists(), path)


class Outputs(unittest.TestCase):
    def setUp(self):
        scratch = ROOT / "target/ci-scope-tests"
        scratch.mkdir(parents=True, exist_ok=True)
        tempdir = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(tempdir.cleanup)
        self.root = Path(tempdir.name)
        self.git("init", "-q", "-b", "main")
        self.commit("crates/a.rs", "a")
        self.commit("crates/stays.rs", "stays")

    def git(self, *arguments):
        identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"]
        subprocess.run(["git", *identity, *arguments], cwd=self.root, check=True, capture_output=True)

    def commit(self, path, text):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", path)

    def merge_branch(self, change):
        self.git("checkout", "-q", "-b", "topic")
        change()
        self.git("checkout", "-q", "main")
        self.commit("crates/main-moved.rs", "b")
        self.git("merge", "-q", "--no-ff", "--no-edit", "topic")

    def test_a_merge_is_judged_by_the_branch_changes_alone(self):
        self.merge_branch(lambda: self.commit("web/한글.ts", "web"))
        self.assertEqual(ci_scope.merged_paths(self.root), ["web/한글.ts"])
        self.assertEqual(ci_scope.outputs(self.root, True)["rust"], "false")
        self.assertEqual(ci_scope.outputs(self.root, False)["rust"], "true")

    def test_moving_a_file_out_of_crates_runs_rust(self):
        def move():
            (self.root / "web").mkdir()
            self.git("mv", "crates/a.rs", "web/a.rs")
            self.git("commit", "-q", "-m", "move")

        self.merge_branch(move)
        self.assertEqual(ci_scope.outputs(self.root, True)["rust"], "true")

    def test_a_commit_that_is_not_a_merge_runs_rust(self):
        self.commit("web/a.ts", "web")
        self.assertEqual(ci_scope.outputs(self.root, True)["rust"], "true")


if __name__ == "__main__":
    unittest.main()
