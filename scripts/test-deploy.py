import datetime
import http.server
import importlib.util
import json
import subprocess
import tempfile
import threading
import unittest
import unittest.mock
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("deploy", Path(__file__).with_name("deploy.py"))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)

SHA = "a" * 40
OTHER = "b" * 40
CONFIG = deploy.DeployConfig(host="user@server", cwd="/home/user/apps/vallythevally", env={"VALLY_NODE_BIN": "/opt/node/bin"}, check_url="https://example.test/", build_cwd="/home/user/apps/vallythevally-build")

MERGES = "Merge pull request #2 from a/b\x1ffix(order): 둘째\n\x1e\nMerge pull request #1 from a/c\x1ffeat(news): 첫째\n\x1e\nMerge pull request #3 from a/d\x1ftest(e2e): 시험만\n\x1e\n"


def manifest(folder, head=SHA, status="passed", dirty=False, command=("web.py", "e2e"), after=None):
    run = folder / f"e2e-{len(list(folder.iterdir()))}"
    run.mkdir()
    source = {"head": head, "dirty": dirty}
    (run / "manifest.json").write_text(json.dumps({"kind": "e2e", "status": status, "command": list(command), "source": source, "source_after": after or source}))


NOTE = {"big": True, "items": [{"kind": "new", "title": "차트에 내 평단을 표시할 수 있습니다", "body": "", "place": "window:chart", "imageId": None}]}
KEPT_NOTE = {"big": True, "items": [{"kind": "new", "title": "차트에 내 평단을 표시할 수 있습니다", "body": "", "place": "window:chart", "scene": "window:chart+own-trading"}]}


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
        self.assertEqual(names, ["multiuser-build", "web-build", "collector-build", "backup", "release-copy", "collector-install", "multiuser-install", "collector-restart"])
        self.assertNotIn("server-build", names)
        self.assertNotIn("server-install", names)

    def test_remote_command_carries_target_and_operator_switch_and_quotes_values(self):
        command = deploy.remote_command(CONFIG, SHA, "2027.1.2", ["deploy/multiuser-build"])
        self.assertIn("cd /home/user/apps/vallythevally", command)
        self.assertIn(f"VALLY_DEPLOY_SHA={SHA}", command)
        self.assertIn("VALLY_APP_VERSION=2027.1.2", command)
        self.assertIn("VALLY_DEPLOY_OPERATOR_SERVER=off", command)
        self.assertIn("VALLY_NODE_BIN=/opt/node/bin", command)
        tricky = deploy.DeployConfig(host="h", cwd="/a b", env={"X": "it's"}, check_url="u")
        self.assertIn("cd '/a b'", deploy.remote_command(tricky, SHA, "2027.1.2", ["true"]))
        self.assertIn("X='it'\"'\"'s'", deploy.remote_command(tricky, SHA, "2027.1.2", ["true"]))


class Versions(unittest.TestCase):
    DAY = datetime.date(2027, 1, 2)

    def version(self, *tags, sha=SHA):
        return deploy.release_version(self.DAY, deploy.VERSION_TAG.findall("".join(f"{commit}\trefs/tags/v{name}\n" for commit, name in tags)), sha)

    def test_the_first_build_of_a_day_is_the_date_and_the_next_ones_are_counted(self):
        self.assertEqual(self.version((OTHER, "2027.1.1"), (OTHER, "2027.1.20")), "2027.1.2")
        self.assertEqual(self.version((OTHER, "2027.1.2")), "2027.1.2.2")
        self.assertEqual(self.version((OTHER, "2027.1.2"), (OTHER, "2027.1.2.2")), "2027.1.2.3")

    def test_deploying_the_same_commit_again_keeps_its_version(self):
        self.assertEqual(self.version((SHA, "2027.1.1"), (OTHER, "2027.1.2")), "2027.1.1")

    def test_a_draft_keeps_only_changes_people_can_see_and_puts_fixes_last(self):
        self.assertEqual([(item["kind"], item["title"]) for item in deploy.release_items(MERGES)], [("new", "첫째"), ("fixed", "둘째")])

    def test_the_token_travels_in_the_request_body_of_ssh_not_in_its_arguments(self):
        request = deploy.note_request("2027.1.2", "publish", NOTE, "synthetic-token")
        self.assertIn('header = "Authorization: Bearer synthetic-token"', request)
        self.assertEqual(len(request.splitlines()), 5)
        self.assertIn("/internal/v1/release-notes/2027.1.2/publish", request)

    def announced(self, note, status="201", upload=None):
        sent, lines = [], []
        deploy.announce(CONFIG, "2027.1.2", OTHER, SHA, note, lambda argv, timeout: deploy.Ran(0, MERGES, ""), lines.append, send=lambda config, version, action, given: sent.append((action, given)) or status, upload=upload)
        return sent, lines

    def test_a_written_note_is_published_and_a_missing_one_leaves_a_draft(self):
        self.assertEqual(self.announced(NOTE)[0], [("publish", NOTE)])
        [(action, draft)], _ = self.announced(None)
        self.assertEqual((action, draft["big"], len(draft["items"])), ("draft", False, 2))

    def test_nothing_is_sent_when_no_change_is_visible(self):
        self.assertEqual(self.announced({"big": False, "items": []})[0], [])

    def test_a_note_covers_everything_since_the_last_released_version(self):
        tags = [(OTHER, "2027.1.9", ""), ("c" * 40, "2027.1.10", ""), (SHA, "2027.1.11", "")]
        self.assertEqual(deploy.last_released(tags, SHA, SHA), "c" * 40)
        self.assertEqual(deploy.last_released([], SHA, OTHER), OTHER)

    def test_a_note_is_written_once_and_an_edited_file_is_used(self):
        runner = Recorder({"--first-parent": deploy.Ran(0, "Merge pull request #7 from a/b\n", ""), "gh pr view": deploy.Ran(0, json.dumps({"number": 7, "title": "t", "body": "b"}), "")})
        asked = []
        with tempfile.TemporaryDirectory() as folder:
            first = deploy.prepare_note(OTHER, SHA, [], runner, lambda line: None, write=lambda pulls: asked.append(pulls) or NOTE, folder=Path(folder))
            [kept] = Path(folder).rglob("note.json")
            kept.write_text(json.dumps({**NOTE, "big": False}))
            second = deploy.prepare_note(OTHER, SHA, [], runner, lambda line: None, write=lambda pulls: self.fail("다시 쓰지 않는다"), folder=Path(folder))
        self.assertEqual((first["big"], second["big"], [pull["number"] for pull in asked[0]]), (True, False, [7]))

    def test_pictures_come_from_the_e2e_run_and_a_replaced_one_is_kept(self):
        with tempfile.TemporaryDirectory() as folder:
            run, notes = Path(folder) / "run", Path(folder) / "notes"
            (run / "results/one").mkdir(parents=True)
            (run / "results/one/release-scene-window-chart+own-trading.jpg").write_bytes(b"taken")
            prepare = lambda: deploy.prepare_note(OTHER, SHA, [run], Recorder(), lambda line: None, write=lambda pulls: KEPT_NOTE, folder=notes)
            picture = prepare()["items"][0]["picture"]
            self.assertEqual(picture.read_bytes(), b"taken")
            picture.write_bytes(b"replaced")
            self.assertEqual(prepare()["items"][0]["picture"].read_bytes(), b"replaced")
            [preview] = notes.rglob("preview.html")
            self.assertIn(picture.name, preview.read_text(encoding="utf-8"))

    def test_a_note_goes_out_with_its_picture_or_without_one_when_the_upload_fails(self):
        pictured = {**KEPT_NOTE, "items": [{**KEPT_NOTE["items"][0], "picture": Path("any.jpg")}]}
        [(_, sent)], _ = self.announced(pictured, upload=lambda config, path: "picture-id")
        self.assertEqual(sent["items"], [{**NOTE["items"][0], "imageId": "picture-id"}])

        def refused(config, path):
            raise OSError("401")
        [(action, sent)], lines = self.announced(pictured, upload=refused)
        self.assertEqual((action, sent), ("publish", NOTE))
        self.assertTrue(lines[0].startswith("주의"))

    def test_the_picture_command_sends_the_token_and_the_whole_picture(self):
        got = []

        class Api(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                got.append((self.path, self.headers["Authorization"], self.headers["Content-Type"], body))
                self.send_response(201)
                self.end_headers()
                self.wfile.write(b'{"id":"picture-id"}')

            def log_message(self, *_):
                pass
        server = http.server.HTTPServer(("127.0.0.1", 0), Api)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        picture = bytes(range(256)) * 400
        with unittest.mock.patch.object(deploy, "API_PORT", server.server_port):
            command = deploy.picture_command()
        self.assertNotIn("synthetic-token", command)
        ran = subprocess.run(["sh", "-c", command], input=deploy.picture_request(picture, "synthetic-token"), capture_output=True, timeout=30)
        self.assertEqual((ran.stdout, got), (b'{"id":"picture-id"}', [("/internal/v1/release-notes/images", "Bearer synthetic-token", "image/jpeg", picture)]), ran.stderr)

    def test_a_writer_that_fails_does_not_stop_the_deploy(self):
        def broken(pulls):
            raise deploy.release_notes.WriterFailed("답 없음")
        with tempfile.TemporaryDirectory() as folder:
            self.assertIsNone(deploy.prepare_note(OTHER, SHA, [], Recorder(), lambda line: None, write=broken, folder=Path(folder)))

    def test_a_failed_tag_or_note_only_warns(self):
        lines = []
        deploy.tag_release("2027.1.2", SHA, lambda argv, timeout: deploy.Ran(1, "", "거절"), lines.append)
        lines += self.announced(NOTE, "401")[1]
        self.assertEqual([line.startswith("주의") for line in lines], [True, True])


class BuildFolder(unittest.TestCase):
    def config_with(self, **extra):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "deploy.json"
            path.write_text(json.dumps({"host": "h", "cwd": "/srv/app/", "check_url": "u", **extra}))
            return deploy.load_config(path)

    def test_build_folder_defaults_next_to_the_checkout_and_can_be_set(self):
        self.assertEqual(self.config_with().build_cwd, "/srv/app-build")
        self.assertEqual(self.config_with(build_cwd="/srv/other").build_cwd, "/srv/other")

    def test_building_inside_the_serving_checkout_is_refused(self):
        with self.assertRaises(deploy.DeployStopped):
            self.config_with(build_cwd="/srv/app")

    def test_the_build_checkout_is_created_then_moved_without_touching_the_serving_checkout(self):
        with tempfile.TemporaryDirectory() as folder:
            serving = Path(folder) / "app dir"
            serving.mkdir()

            def git(*args, cwd=serving):
                return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()

            git("init", "-q")
            (serving / "file").write_text("1")
            git("add", "file")
            git("commit", "-q", "-m", "one")
            first = git("rev-parse", "HEAD")
            git("commit", "-q", "--allow-empty", "-m", "two")
            second = git("rev-parse", "HEAD")
            git("checkout", "-q", "-B", "main", first)
            build = Path(folder) / "app dir-build"
            config = deploy.DeployConfig(host="h", cwd=str(serving), build_cwd=str(build))

            def align(sha):
                return subprocess.run(["sh", "-c", deploy.remote_build_checkout_command(config, sha)], capture_output=True, text=True).returncode

            for sha in (first, second):
                self.assertEqual(align(sha), 0)
                self.assertEqual(git("rev-parse", "HEAD", cwd=build), sha)
                self.assertEqual(git("rev-parse", "HEAD"), first)
            (build / "file").write_text("changed")
            self.assertNotEqual(align(first), 0)
            self.assertEqual(git("rev-parse", "HEAD", cwd=build), second)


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


class TestOnlyChanges(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name) / "repo"
        self.runs = Path(self.tmp.name) / "runs"
        self.runs.mkdir()
        self.repo.mkdir()
        self.git("init", "-q")
        self.base = self.commit({
            "web/src/app.ts": "1",
            "web/playwright.config.ts": 'import { ARGS } from "./e2e/fixtures/args";',
            "web/e2e/fixtures/args.ts": "1",
            "web/e2e/fixtures/shared.ts": "1",
            "web/e2e/serve.mjs": "1",
            "web/e2e/one.spec.ts": 'import { x } from "./fixtures/shared";',
            "web/e2e/two.spec.ts": 'import { x } from "./fixtures/shared";',
            "web/e2e/three.spec.ts": "1",
            "web/e2e/four.spec.ts": 'import { ARGS } from "./fixtures/args";',
        })

    def git(self, *args):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=self.repo, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, files):
        for name, text in files.items():
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "change")
        return self.git("rev-parse", "HEAD")

    def failed_full_run(self, failed=("e2e/three.spec.ts",), **record):
        manifest(self.runs, head=self.base, status="failed")
        results = max(self.runs.iterdir(), key=lambda run: run.name) / "results"
        results.mkdir()
        tests = [{"file": "e2e/one.spec.ts", "status": "passed"}, *({"file": spec, "status": "failed"} for spec in failed)]
        (results / "durations.json").write_text(json.dumps({"result": "failed", "notRun": 0, "globalErrors": 0, "tests": tests, **record}))

    def confirm(self, sha):
        lines = []
        deploy.confirm_e2e(self.runs, sha, self.repo, lines.append)
        return lines

    def test_runs_folder_given_as_an_argument_reaches_the_reused_full_run(self):
        self.failed_full_run()
        sha = self.commit({"web/e2e/three.spec.ts": "2"})
        manifest(self.runs, head=sha, command=("web.py", "e2e", "e2e/three.spec.ts"))
        given = deploy.parser().parse_args(["--dry-run", "--e2e-runs", str(self.runs)]).e2e_runs
        reused = deploy.confirm_e2e(given, sha, self.repo, lambda line: None)
        self.assertEqual(len(reused), 2)
        self.assertTrue(all(run.is_dir() for run in reused))

    def assert_full_run_needed(self, sha):
        with self.assertRaisesRegex(deploy.DeployStopped, "통과한 전체 e2e 기록이 없습니다"):
            self.confirm(sha)

    def test_the_failed_and_changed_specs_are_named_and_enough(self):
        self.failed_full_run()
        sha = self.commit({"web/e2e/fixtures/shared.ts": "2"})
        with self.assertRaisesRegex(deploy.DeployStopped, "web.py e2e e2e/one.spec.ts e2e/three.spec.ts e2e/two.spec.ts$"):
            self.confirm(sha)
        manifest(self.runs, head=sha, command=("web.py", "e2e", "e2e/one.spec.ts", "e2e/two.spec.ts"))
        with self.assertRaises(deploy.DeployStopped):
            self.confirm(sha)
        manifest(self.runs, head=sha, command=("web.py", "e2e", "--workers=4", "e2e/one.spec.ts", "e2e/two.spec.ts", "e2e/three.spec.ts"))
        self.assertIn("시험 코드만", self.confirm(sha)[0])

    def test_a_passed_full_run_needs_only_the_changed_specs(self):
        manifest(self.runs, head=self.base)
        sha = self.commit({"web/e2e/three.spec.ts": "2"})
        with self.assertRaisesRegex(deploy.DeployStopped, "web.py e2e e2e/three.spec.ts$"):
            self.confirm(sha)

    def test_a_narrowed_failed_or_dirty_spec_run_is_not_enough(self):
        self.failed_full_run()
        sha = self.commit({"web/e2e/three.spec.ts": "2"})
        spec = "e2e/three.spec.ts"
        manifest(self.runs, head=sha, command=("web.py", "e2e", f"{spec}:3"))
        manifest(self.runs, head=sha, command=("web.py", "e2e", spec, "--grep", "x"))
        manifest(self.runs, head=sha, command=("web.py", "e2e", spec, "--project=broker"))
        manifest(self.runs, head=sha, command=("web.py", "e2e", spec), status="failed")
        manifest(self.runs, head=sha, command=("web.py", "e2e", spec), dirty=True)
        manifest(self.runs, head=self.base, command=("web.py", "e2e", spec))
        with self.assertRaisesRegex(deploy.DeployStopped, "시험 코드만"):
            self.confirm(sha)

    def test_anything_but_kept_test_files_with_known_users_needs_a_full_run(self):
        self.failed_full_run()
        changes = {
            "product code": {"web/src/app.ts": "2", "web/e2e/three.spec.ts": "2"},
            "runner config import": {"web/e2e/fixtures/args.ts": "2"},
            "static host": {"web/e2e/serve.mjs": "2"},
        }
        for name, files in changes.items():
            with self.subTest(name):
                self.git("reset", "-q", "--hard", self.base)
                self.assert_full_run_needed(self.commit(files))
        with self.subTest("deleted spec"):
            self.git("reset", "-q", "--hard", self.base)
            (self.repo / "web/e2e/three.spec.ts").unlink()
            self.assert_full_run_needed(self.commit({"web/e2e/one.spec.ts": "2"}))
        with self.subTest("same commit"):
            self.assert_full_run_needed(self.base)

    def test_a_full_run_that_did_not_reach_the_end_is_not_a_base(self):
        sha = self.commit({"web/e2e/three.spec.ts": "2"})
        for record in ({"result": "interrupted"}, {"notRun": 1}, {"notRun": None}, {"globalErrors": 1}, {"tests": []}):
            with self.subTest(record):
                self.failed_full_run(**record)
                self.assert_full_run_needed(sha)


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
        self.sent = []
        self.send = lambda config, version, action, note: self.sent.append((action, note)) or "201"
        self.prepare = lambda base, sha, runs, runner, say: NOTE

    def tearDown(self):
        self.tmp.cleanup()

    def run_deploy(self, *argv):
        arguments = deploy.parser().parse_args(["--config", str(self.config), "--e2e-runs", str(self.runs), *argv])
        runner = Recorder({"rev-parse HEAD": deploy.Ran(0, OTHER + "\n", ""), "--first-parent --format": deploy.Ran(0, MERGES, "")})
        stream = lambda argv, timeout, say: self.streamed.append(argv) or 0
        lines = []
        code = deploy.deploy(arguments, lines.append, runner=runner, stream=stream, resolve=lambda: SHA, check_runs=lambda sha: [{"name": "ci-ok", "conclusion": "success"}], send=self.send, prepare=self.prepare)
        return code, runner, lines

    def test_dry_run_never_aligns_the_checkout_or_runs_a_step(self):
        code, runner, lines = self.run_deploy("--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual((self.streamed, self.sent), ([], []))
        self.assertFalse(any("push" in call for call in runner.calls))
        self.assertFalse(any("merge --quiet --ff-only" in " ".join(call) for call in runner.calls))
        self.assertTrue(any("multiuser-install" in line for line in lines))

    def test_prebuild_only_builds_in_the_build_folder_without_needing_e2e(self):
        for run in self.runs.iterdir():
            (run / "manifest.json").unlink()
        code, runner, lines = self.run_deploy("--prebuild")
        self.assertEqual(code, 0)
        self.assertEqual(len(self.streamed), len(deploy.build_steps()))
        for step, argv in zip(deploy.build_steps(), self.streamed):
            self.assertIn(step.argv[0], argv[-1])
            self.assertTrue(argv[-1].startswith(f"cd {CONFIG.build_cwd} && "))
        self.assertFalse(any("merge --quiet --ff-only" in " ".join(call) for call in runner.calls))

    def test_a_failed_build_leaves_the_serving_checkout_alone(self):
        runner = Recorder({"rev-parse HEAD": deploy.Ran(0, OTHER + "\n", "")})
        arguments = deploy.parser().parse_args(["--config", str(self.config), "--e2e-runs", str(self.runs), "--confirm", SHA[:9]])
        with self.assertRaisesRegex(deploy.DeployStopped, "실서버는 바꾸지 않았습니다"):
            deploy.deploy(arguments, lambda line: None, runner=runner, stream=lambda argv, timeout, say: 1, resolve=lambda: SHA, check_runs=lambda sha: [{"name": "ci-ok", "conclusion": "success"}], send=self.send, prepare=self.prepare)
        self.assertFalse(any("merge --quiet --ff-only" in " ".join(call) for call in runner.calls))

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
        self.assertEqual(self.sent, [("publish", NOTE)])
        self.assertTrue(any("refs/tags/v" in " ".join(call) and "push" in call for call in runner.calls))
        folders = [argv[-1].split(" && ")[0] for argv in self.streamed]
        self.assertEqual(folders, [f"cd {CONFIG.build_cwd}"] * len(deploy.build_steps()) + [f"cd {CONFIG.cwd}"] * len(deploy.release_steps()))

    def test_a_failure_after_the_collector_install_says_how_to_restart_it(self):
        guidance = deploy.failure_guidance(next(step for step in deploy.plan_steps() if step.name == "multiuser-install"), 1, SHA)
        self.assertIn("collector-restart", guidance)
        self.assertIn("돌지 않은 단계: collector-restart", guidance)


if __name__ == "__main__":
    unittest.main()
