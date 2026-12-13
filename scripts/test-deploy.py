import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("deploy", Path(__file__).with_name("deploy.py"))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)

SHA = "a" * 40
OTHER = "b" * 40
CONFIG = deploy.DeployConfig(host="user@server", cwd="/home/user/apps/vallythevally", env={"VALLY_NODE_BIN": "/opt/node/bin"}, check_url="https://example.test/")


def manifest(folder, head=SHA, status="passed", dirty=False, command=("web.py", "e2e")):
    run = folder / f"e2e-{len(list(folder.iterdir()))}"
    run.mkdir()
    (run / "manifest.json").write_text(json.dumps({"kind": "e2e", "status": status, "command": list(command), "source": {"head": head, "dirty": dirty}}))


class Recorder:
    def __init__(self, answers=None):
        self.calls = []
        self.answers = answers or {}

    def __call__(self, argv, timeout):
        self.calls.append(argv)
        for key, answer in self.answers.items():
            if key in " ".join(argv):
                return answer
        return deploy.Ran(0, "", "")


class Plan(unittest.TestCase):
    def test_steps_run_in_deploy_order_and_skip_the_operator_server(self):
        names = [step.name for step in deploy.plan_steps()]
        self.assertEqual(names, ["multiuser-build", "web-build", "backup", "collector-build", "collector-install", "multiuser-install", "collector-restart"])
        self.assertNotIn("server-build", names)
        self.assertNotIn("server-install", names)

    def test_remote_command_carries_target_and_operator_switch_and_quotes_values(self):
        command = deploy.remote_command(CONFIG, SHA, ["deploy/multiuser-build"])
        self.assertIn("cd /home/user/apps/vallythevally", command)
        self.assertIn(f"VALLY_DEPLOY_SHA={SHA}", command)
        self.assertIn("VALLY_DEPLOY_OPERATOR_SERVER=off", command)
        self.assertIn("VALLY_NODE_BIN=/opt/node/bin", command)
        tricky = deploy.DeployConfig(host="h", cwd="/a b", env={"X": "it's"}, check_url="u")
        self.assertIn("cd '/a b'", deploy.remote_command(tricky, SHA, ["true"]))
        self.assertIn("X='it'\"'\"'s'", deploy.remote_command(tricky, SHA, ["true"]))


class EndToEndGate(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=ROOT / "target") if (ROOT / "target").is_dir() else tempfile.TemporaryDirectory()
        self.runs = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_a_full_clean_passing_run_of_the_target_counts(self):
        manifest(self.runs, command=("web.py", "e2e", "--workers=6"))
        self.assertIsNotNone(deploy.full_e2e_pass(self.runs, SHA))

    def test_subsets_quick_runs_dirty_trees_failures_and_other_commits_do_not_count(self):
        manifest(self.runs, command=("web.py", "e2e", "e2e/search.spec.ts"))
        manifest(self.runs, command=("web.py", "e2e", "--quick"))
        manifest(self.runs, command=("web.py", "e2e", "--grep", "x"))
        manifest(self.runs, command=("web.py", "e2e", "--shard=1/2"))
        manifest(self.runs, dirty=True)
        manifest(self.runs, status="failed")
        manifest(self.runs, head=OTHER)
        self.assertIsNone(deploy.full_e2e_pass(self.runs, SHA))


class Gates(unittest.TestCase):
    def test_ci_ok_must_be_a_successful_check_run(self):
        self.assertTrue(deploy.ci_ok_passed([{"name": "web", "conclusion": "success"}, {"name": "ci-ok", "conclusion": "success"}]))
        self.assertFalse(deploy.ci_ok_passed([{"name": "ci-ok", "conclusion": "failure"}]))
        self.assertFalse(deploy.ci_ok_passed([{"name": "ci-ok", "conclusion": None}]))
        self.assertFalse(deploy.ci_ok_passed([{"name": "web", "conclusion": "success"}]))

    def test_confirmation_must_name_the_target(self):
        self.assertTrue(deploy.confirmed(SHA[:9], SHA))
        self.assertFalse(deploy.confirmed(SHA[:6], SHA))
        self.assertFalse(deploy.confirmed(OTHER[:9], SHA))
        self.assertFalse(deploy.confirmed(None, SHA))


class DryRun(unittest.TestCase):
    def test_dry_run_only_reads_the_server(self):
        runner = Recorder({"rev-parse HEAD": deploy.Ran(0, OTHER + "\n", ""), "merge-base --is-ancestor": deploy.Ran(0, "", "")})
        lines = []
        deploy.check_server(CONFIG, SHA, runner, lines.append)
        remote = " ".join(" ".join(call) for call in runner.calls)
        for mutating in ("checkout", "merge --ff-only", "deploy/", "systemctl", "restart"):
            self.assertNotIn(mutating, remote)

    def test_a_dirty_server_checkout_stops_the_deploy(self):
        runner = Recorder({"status --porcelain": deploy.Ran(0, " M web/src/App.tsx\n", "")})
        with self.assertRaises(deploy.DeployStopped):
            deploy.check_server(CONFIG, SHA, runner, lambda line: None)


if __name__ == "__main__":
    unittest.main()
