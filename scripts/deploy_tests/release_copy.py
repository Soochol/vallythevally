from pathlib import Path
import subprocess

from .support import DeployScriptCase

BINARIES = ("tikk-api", "tikk-api-restore", "feed-hub", "collector")


class ReleaseCopyTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.build = Path(self.temp.name) / "build"
        subprocess.run(["git", "clone", "-q", str(self.root), str(self.build)], check=True, capture_output=True)
        self.fill(self.root, "old")
        self.fill(self.build, "new")
        (self.root / "web/dist/stale.js").write_text("old")

    def fill(self, checkout, version):
        release = checkout / "target/release"
        release.mkdir(parents=True)
        for name in BINARIES:
            (release / name).write_text(version)
            (release / name).chmod(0o755)
        (checkout / "web/dist").mkdir(parents=True)
        (checkout / "web/dist/index.html").write_text(version)

    def copy(self, **env):
        return self.run_script("release-copy", **{"VALLY_DEPLOY_BUILD_DIR": str(self.build), "VALLY_DEPLOY_SHA": self.head, **env})

    def assert_untouched(self):
        for name in BINARIES:
            self.assertEqual((self.root / "target/release" / name).read_text(), "old")
        self.assertEqual((self.root / "web/dist/index.html").read_text(), "old")

    def test_replaces_binaries_and_web_files_with_the_build_result(self):
        running = (self.root / "target/release/tikk-api").open()
        self.addCleanup(running.close)
        result = self.copy()
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in BINARIES:
            copied = self.root / "target/release" / name
            self.assertEqual(copied.read_text(), "new")
            self.assertEqual(copied.stat().st_mode & 0o777, 0o755)
        self.assertEqual(running.read(), "old")
        self.assertEqual([path.name for path in (self.root / "web/dist").iterdir()], ["index.html"])
        self.assertEqual(list(self.root.rglob("*.part")), [])

    def test_a_build_of_another_commit_is_refused(self):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "next"], cwd=self.build, check=True)
        self.assertNotEqual(self.copy().returncode, 0)
        self.assert_untouched()

    def test_a_missing_build_result_changes_nothing(self):
        (self.build / "target/release/collector").unlink()
        result = self.copy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("collector", result.stderr)
        self.assert_untouched()

    def test_build_folder_and_target_are_required(self):
        self.assertEqual(self.copy(VALLY_DEPLOY_BUILD_DIR="").returncode, 2)
        self.assertEqual(self.copy(VALLY_DEPLOY_SHA="").returncode, 2)
        self.assert_untouched()
