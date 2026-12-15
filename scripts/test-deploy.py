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


def manifest(folder, head=SHA, status="passed", dirty=False, command=("web.py", "e2e"), after=None):
    run = folder / f"e2e-{len(list(folder.iterdir()))}"
    run.mkdir()
    source = {"head": head, "dirty": dirty}
    (run / "manifest.json").write_text(json.dumps({"kind": "e2e", "status": status, "command": list(command), "source": source, "source_after": after or source}))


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

    def test_worker_counts_written_with_a_space_still_count_as_full(self):
        manifest(self.runs, command=("web.py", "e2e", "--workers", "6"))
        self.assertIsNotNone(deploy.full_e2e_pass(self.runs, SHA))

    def test_a_tree_changed_during_the_run_does_not_count(self):
        manifest(self.runs, after={"head": SHA, "dirty": True})
        manifest(self.runs, after={"head": OTHER, "dirty": False})
        self.assertIsNone(deploy.full_e2e_pass(self.runs, SHA))

    def test_subsets_quick_runs_dirty_trees_failures_and_other_commits_do_not_count(self):
        manifest(self.runs, command=("web.py", "e2e", "e2e/search.spec.ts"))
        manifest(self.runs, command=("web.py", "e2e", "--quick"))
        manifest(self.runs, command=("web.py", "e2e", "--changed"))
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
    def test_server_check_only_fetches_and_reads(self):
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


class StepTimeout(unittest.TestCase):
    def test_a_silent_step_is_stopped_at_its_time_limit(self):
        import time
        started = time.monotonic()
        code = deploy.stream_step(["sleep", "30"], 1, lambda line: None)
        self.assertEqual(code, 124)
        self.assertLess(time.monotonic() - started, 10)

    def test_a_step_that_prints_and_succeeds_returns_zero(self):
        lines = []
        self.assertEqual(deploy.stream_step(["sh", "-c", "echo 하나; echo 둘"], 10, lines.append), 0)
        self.assertEqual(lines, ["  │ 하나", "  │ 둘"])


class Orchestration(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=ROOT / "target") if (ROOT / "target").is_dir() else tempfile.TemporaryDirectory()
        folder = Path(self.tmp.name)
        self.runs = folder / "runs"
        self.runs.mkdir()
        manifest(self.runs)
        self.config = folder / "deploy.json"
        self.config.write_text(json.dumps({"host": CONFIG.host, "cwd": CONFIG.cwd, "env": CONFIG.env, "check_url": CONFIG.check_url}))
        self.streamed = []

    def tearDown(self):
        self.tmp.cleanup()

    def run_deploy(self, *argv):
        arguments = deploy.parser().parse_args(["--config", str(self.config), "--e2e-runs", str(self.runs), *argv])
        runner = Recorder({"rev-parse HEAD": deploy.Ran(0, OTHER + "\n", "")})
        stream = lambda argv, timeout, say: self.streamed.append(argv) or 0
        lines = []
        code = deploy.deploy(arguments, lines.append, runner=runner, stream=stream, resolve=lambda: SHA, check_runs=lambda sha: [{"name": "ci-ok", "conclusion": "success"}])
        return code, runner, lines

    def test_dry_run_never_aligns_the_checkout_or_runs_a_step(self):
        code, runner, lines = self.run_deploy("--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual(self.streamed, [])
        self.assertFalse(any("merge --quiet --ff-only" in " ".join(call) for call in runner.calls))
        self.assertTrue(any("multiuser-install" in line for line in lines))

    def test_a_real_run_needs_the_target_named_in_confirm(self):
        with self.assertRaises(deploy.DeployStopped):
            self.run_deploy("--confirm", OTHER[:9])
        self.assertEqual(self.streamed, [])

    def test_a_confirmed_run_aligns_then_runs_every_step_in_order(self):
        original = deploy.wait_for_url
        self.addCleanup(setattr, deploy, "wait_for_url", original)
        deploy.wait_for_url = lambda url, wait: (True, "200")
        code, runner, lines = self.run_deploy("--confirm", SHA[:9])
        self.assertEqual(code, 0)
        self.assertTrue(any("merge --quiet --ff-only" in " ".join(call) for call in runner.calls))
        ran = [next(step.name for step in deploy.plan_steps() if step.argv[0] in argv[-1]) for argv in self.streamed]
        self.assertEqual(ran, [step.name for step in deploy.plan_steps()])

    def test_a_failure_after_the_collector_install_says_how_to_restart_it(self):
        guidance = deploy.failure_guidance(next(step for step in deploy.plan_steps() if step.name == "multiuser-install"), 1, SHA)
        self.assertIn("collector-restart", guidance)
        self.assertIn("돌지 않은 단계: collector-restart", guidance)


if __name__ == "__main__":
    unittest.main()
