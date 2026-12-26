import contextlib
import fcntl
import importlib.util
import io
import json
import multiprocessing
from pathlib import Path
import re
import subprocess
import sys
import os
import tempfile
import time
import urllib.request
import unittest
from unittest.mock import MagicMock, patch


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import e2e_queue
import e2e_rules
import e2e_select
SPEC = importlib.util.spec_from_file_location("web_checks", ROOT / "scripts/web.py")
web = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(web)
REAL_PROCESS = web.evidence.Process
TOOLS = {"rustc": "same", "wasm-pack": "same"}


def write_package(root, destination, environment, crate="indicators-wasm", package="indicators"):
    if package == "indicators":
        with (root / "build-count").open("a") as stream:
            stream.write("build\n")
    destination.mkdir(parents=True)
    for name in web.wasm_files(package):
        (destination / name).write_bytes(b"\0asm payload" if name.endswith(".wasm") else b"generated API")


def concurrent_wasm(root, barrier):
    valid = web.valid_wasm
    initial = True
    def synchronized_valid(directory, key):
        nonlocal initial
        result = valid(directory, key)
        if initial:
            initial = False
            barrier.wait(10)
        return result
    with patch.object(web, "wasm_tools", return_value=TOOLS), patch.object(web.dev, "output", return_value=str(root / ".git")), patch.object(web, "run_wasm_pack", write_package), patch.object(web, "valid_wasm", synchronized_valid):
        web.ensure_wasm(root, web.environment_for(root, root / "target/tmp"))


class WebWorkflowTest(unittest.TestCase):
    def setUp(self):
        temporary = ROOT / "target/web-workflow-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        files = {
            "Cargo.toml": '[workspace]\nmembers = ["crates/indicators-wasm", "crates/script-wasm", "crates/engine-wasm", "crates/journal-wasm", "crates/engine"]\n',
            "Cargo.lock": "locked dependencies",
            "crates/indicators-wasm/Cargo.toml": '[package]\nname = "indicators-wasm"\n[dependencies]\nengine = { path = "../engine" }\n',
            "crates/indicators-wasm/src/lib.rs": "wasm API",
            "crates/script-wasm/Cargo.toml": '[package]\nname = "script-wasm"\n[dependencies]\nengine = { path = "../engine" }\n',
            "crates/script-wasm/src/lib.rs": "language service",
            "crates/engine-wasm/Cargo.toml": '[package]\nname = "engine-wasm"\n[dependencies]\nengine = { path = "../engine" }\n',
            "crates/engine-wasm/src/lib.rs": "engine shell",
            "crates/journal-wasm/Cargo.toml": '[package]\nname = "journal-wasm"\n[dependencies]\nengine = { path = "../engine" }\n',
            "crates/journal-wasm/src/lib.rs": "journal forensics",
            "crates/engine/Cargo.toml": '[package]\nname = "engine"\n',
            "crates/engine/src/lib.rs": "calculation",
            "scripts/web.py": "builder",
            "scripts/dev.py": "shared helpers",
            "web/scripts/build-wasm.sh": "entry point",
            "web/src/App.tsx": "current UI",
            "web/e2e/rules-baseline.json": "{}",
        }
        for name, value in files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(value)
        self.environment = web.environment_for(self.root, self.root / "target/tmp")
        self.addCleanup(patch.stopall)
        patch.object(web, "wasm_tools", return_value=TOOLS).start()
        patch.object(web.dev, "output", return_value=str(self.root / ".git")).start()
        patch.object(web, "run_wasm_pack", write_package).start()
        self.static = MagicMock()
        self.static.address.return_value = "http://127.0.0.1:54321"
        patch.object(web.evidence, "Process", return_value=self.static).start()

    def commands(self, command):
        return patch.object(web, "run", command)

    def build_count(self):
        path = self.root / "build-count"
        return len(path.read_text().splitlines()) if path.exists() else 0

    def assert_compile_unlocked(self):
        with (self.root / ".git/compile.lock").open("a") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_unchanged_wasm_skips_lock_and_ui_changes_keep_it_reusable(self):
        web.ensure_wasm(self.root, self.environment)
        (self.root / "web/src/App.tsx").write_text("new UI")
        with patch.object(web.dev, "locked", side_effect=AssertionError("cache hit took compile lock")):
            web.ensure_wasm(self.root, self.environment)
        self.assertEqual(self.build_count(), 1)

    def test_transitive_source_settings_and_corrupt_outputs_rebuild(self):
        web.ensure_wasm(self.root, self.environment)
        for name in ["crates/engine/src/lib.rs", "Cargo.lock"]:
            with (self.root / name).open("a") as stream:
                stream.write("changed")
            web.ensure_wasm(self.root, self.environment)
        (self.root / "web/src/wasm/indicators/indicators.js").write_text("damaged")
        web.ensure_wasm(self.root, self.environment)
        self.assertEqual(self.build_count(), 4)

    def test_every_wasm_package_is_published_and_a_damaged_one_rebuilds_both(self):
        web.ensure_wasm(self.root, self.environment)
        for _, name in web.WASM_PACKAGES:
            self.assertTrue(web.wasm_files(name).issubset({p.name for p in (self.root / "web/src/wasm" / name).iterdir()}), name)
        (self.root / "crates/script-wasm/src/lib.rs").write_text("changed service")
        web.ensure_wasm(self.root, self.environment)
        (self.root / "web/src/wasm/script/script_bg.wasm").write_bytes(b"broken")
        web.ensure_wasm(self.root, self.environment)
        self.assertEqual(self.build_count(), 3)
        key = web.wasm_key(self.root, web.wasm_environment(self.environment), TOOLS)
        self.assertTrue(web.valid_wasm(self.root, key))

    def test_failed_build_keeps_previous_complete_package_and_retry_recovers(self):
        web.ensure_wasm(self.root, self.environment)
        wasm = self.root / "web/src/wasm/indicators/indicators_bg.wasm"
        before = wasm.read_bytes()
        (self.root / "crates/engine/src/lib.rs").write_text("changed")
        def fail(root, destination, environment, crate, name):
            destination.mkdir(parents=True)
            (destination / "indicators.js").write_text("partial")
            raise subprocess.CalledProcessError(1, "wasm-pack")
        with patch.object(web, "run_wasm_pack", fail), self.assertRaises(subprocess.CalledProcessError):
            web.ensure_wasm(self.root, self.environment)
        self.assertEqual(wasm.read_bytes(), before)
        key = web.wasm_key(self.root, web.wasm_environment(self.environment), TOOLS)
        self.assertFalse(web.valid_wasm(self.root, key))
        web.ensure_wasm(self.root, self.environment)
        self.assertTrue(web.valid_wasm(self.root, key))

    def test_input_change_during_build_prevents_publication(self):
        def changing(root, destination, environment, crate, name):
            write_package(root, destination, environment, crate, name)
            (root / "crates/engine/src/lib.rs").write_text("edited during build")
        with patch.object(web, "run_wasm_pack", changing), self.assertRaisesRegex(ValueError, "입력이 바뀌어"):
            web.ensure_wasm(self.root, self.environment)
        self.assertFalse((self.root / "target/web/wasm.json").exists())
        self.assertFalse((self.root / "web/src/wasm/indicators").exists())

    def test_concurrent_requests_recheck_after_compile_lock_and_build_once(self):
        context = multiprocessing.get_context("fork")
        barrier = context.Barrier(2)
        processes = [context.Process(target=concurrent_wasm, args=(self.root, barrier)) for _ in range(2)]
        for process in processes:
            process.start()
        for process in processes:
            process.join(15)
            self.assertFalse(process.is_alive())
            self.assertEqual(process.exitcode, 0)
        self.assertEqual(self.build_count(), 1)

    def test_web_checks_prepare_wasm_once_and_run_checks_outside_compile_lock(self):
        calls = []
        def command(arguments, cwd, environment):
            if "tsc" in arguments[0] or "vitest" in arguments[0]:
                self.assert_compile_unlocked()
            calls.append(arguments)
        with self.commands(command):
            web.check_web(self.root, ["specific.test.ts"])
        self.assertEqual(calls[0], ["pnpm", "install", "--frozen-lockfile"])
        self.assertEqual(self.build_count(), 1)
        self.assertEqual(calls[-1][-2:], ["run", "specific.test.ts"])

    def test_e2e_rules_run_first_and_failure_skips_installation(self):
        calls = []
        with self.commands(lambda arguments, cwd, environment: calls.append(arguments)):
            web.check_web(self.root, [])
        self.assertEqual(calls[0], ["pnpm", "install", "--frozen-lockfile"])
        calls.clear()
        (self.root / "web/e2e/bad.spec.ts").write_text("await page.waitForTimeout(10);\n")
        with self.commands(lambda arguments, cwd, environment: calls.append(arguments)), contextlib.redirect_stdout(io.StringIO()), self.assertRaisesRegex(ValueError, "e2e 시험 규칙 위반 1건"):
            web.check_web(self.root, [])
        self.assertEqual(calls, [])
        manifests = sorted((self.root / "target/web-runs").glob("check-*/manifest.json"), key=lambda path: path.stat().st_mtime)
        steps = json.loads(manifests[-1].read_text())["steps"]
        self.assertEqual(list(steps)[0], "e2e-rules")
        self.assertEqual(steps["e2e-rules"]["status"], "failed")
        self.assertEqual(steps["dependencies"]["status"], "not_run")

    def test_e2e_uses_fresh_ui_and_separate_normalized_paths(self):
        stale = self.root / "web/dist/index.html"
        stale.parent.mkdir(parents=True)
        stale.write_text("old UI")
        observations = []
        def command(arguments, cwd, environment):
            if "vite" in arguments[0]:
                self.assert_compile_unlocked()
                directory = Path(arguments[arguments.index("--outDir") + 1])
                directory.mkdir(parents=True)
                (directory / "index.html").write_text("new UI")
            if "playwright" in arguments[0]:
                self.assert_compile_unlocked()
                self.assertEqual(environment["VALLY_E2E_BASE_URL"], "http://127.0.0.1:54321")
                self.assertEqual(environment["VALLY_E2E_PORT"], "0")
                temporary = Path(environment["TMPDIR"])
                self.assertEqual(temporary, temporary.resolve())
                self.assertTrue(temporary.is_relative_to(self.root))
                self.assertEqual((Path(environment["VALLY_E2E_STATIC_DIR"]) / "index.html").read_text(), "new UI")
                self.assertIn("e2e/example.spec.ts", arguments)
                self.assertIn("--workers=3", arguments)
                self.assertEqual(sum(arg.startswith("--workers=") for arg in arguments), 1)
                observations.append((environment["VALLY_E2E_STATIC_DIR"], environment["PLAYWRIGHT_HTML_OUTPUT_DIR"], next(arg for arg in arguments if arg.startswith("--output="))))
        with self.commands(command):
            for _ in range(2):
                web.run_e2e(self.root, ["e2e/example.spec.ts", "--workers=3"])
        self.assertNotEqual(observations[0], observations[1])
        self.assertEqual(stale.read_text(), "old UI")
        self.assertEqual(self.build_count(), 1)

    def playwright_arguments(self, arguments, cpus=32):
        captured = []
        def command(invoked, cwd, environment):
            if "vite" in invoked[0]:
                directory = Path(invoked[invoked.index("--outDir") + 1])
                directory.mkdir(parents=True)
                (directory / "index.html").write_text("new UI")
            if "playwright" in invoked[0]:
                captured.append(invoked[2:])
        output = io.StringIO()
        with self.commands(command), patch.object(web.os, "cpu_count", return_value=cpus), contextlib.redirect_stdout(output):
            web.run_e2e(self.root, arguments)
        notices = [line for line in output.getvalue().splitlines() if line.startswith("dev-web:") and "상한" in line]
        return captured[0], notices

    def worker_arguments(self, arguments):
        return [arg for arg in arguments if arg.startswith(("--workers", "-j"))]

    def test_e2e_workers_above_cap_are_reduced_with_one_notice(self):
        for form in (["--workers=16"], ["--workers", "16"], ["-j", "16"], ["-j16"], ["--workers=2", "--workers=16"]):
            with self.subTest(form):
                arguments, notices = self.playwright_arguments(["e2e/example.spec.ts", *form])
                self.assertEqual([arg for arg in arguments if arg.startswith("--workers")], ["--workers=12"])
                self.assertNotIn("16", arguments)
                self.assertNotIn("-j", arguments)
                self.assertNotIn("-j16", arguments)
                self.assertEqual(len(notices), 1)
                self.assertIn("16", notices[0])
                self.assertIn(str(web.MAX_E2E_WORKERS), notices[0])

    def test_e2e_workers_within_cap_are_kept_without_notice(self):
        for form in (["--workers=3"], ["-j", "3"]):
            with self.subTest(form):
                arguments, notices = self.playwright_arguments(["e2e/example.spec.ts", *form])
                self.assertEqual([arg for arg in arguments if arg.startswith("--workers")], ["--workers=3"])
                self.assertNotIn("-j", arguments)
                self.assertEqual(notices, [])

    def test_e2e_without_workers_uses_default(self):
        arguments, notices = self.playwright_arguments(["e2e/example.spec.ts"])
        self.assertEqual([arg for arg in arguments if arg.startswith("--workers")], [f"--workers={web.DEFAULT_E2E_WORKERS}"])
        self.assertEqual(notices, [])

    def test_e2e_worker_percent_follows_cpu_count(self):
        arguments, notices = self.playwright_arguments(["--workers=50%"], cpus=32)
        self.assertEqual([arg for arg in arguments if arg.startswith("--workers")], ["--workers=12"])
        self.assertEqual(len(notices), 1)
        arguments, notices = self.playwright_arguments(["--workers=50%"], cpus=4)
        self.assertEqual([arg for arg in arguments if arg.startswith("--workers")], ["--workers=2"])
        self.assertEqual(notices, [])

    def test_e2e_unreadable_workers_pass_through(self):
        arguments, notices = self.playwright_arguments(["--workers=abc"])
        self.assertIn("--workers=abc", arguments)
        self.assertEqual(self.worker_arguments(arguments), ["--workers=abc"])
        self.assertEqual(notices, [])
        arguments, notices = self.playwright_arguments(["e2e/example.spec.ts", "--workers"])
        self.assertEqual(arguments[-2:][0], "--workers")
        self.assertEqual(notices, [])

    def test_playwright_config_project_workers_match_cap(self):
        config = (ROOT / "web/playwright.config.ts").read_text()
        top_section = config.split("projects:", 1)[0]
        top = re.search(r"\bworkers:\s*(\d+)", top_section)
        self.assertIsNotNone(top)
        self.assertEqual(int(top.group(1)), web.MAX_E2E_WORKERS)
        project_workers = {
            name: int(workers)
            for name, workers in re.findall(r'name:\s*"([^"]+)"[^}]*?\bworkers:\s*(\d+)', config)
        }
        self.assertIn("chromium", project_workers)
        self.assertIn("broker", project_workers)
        for name, workers in project_workers.items():
            with self.subTest(name):
                self.assertLessEqual(workers, web.MAX_E2E_WORKERS)

    def test_playwright_config_defaults_trace_off_with_env_opt_in(self):
        config = (ROOT / "web/playwright.config.ts").read_text()
        self.assertIn('return "off"', config)
        self.assertIn("VALLY_E2E_TRACE", config)
        self.assertIn("retain-on-failure", config)
        self.assertIn("trace: resolveTraceMode(process.env.VALLY_E2E_TRACE)", config)

    def test_local_tls_uses_system_tmpdir(self):
        source = (ROOT / "web/e2e/fixtures/local-tls.ts").read_text()
        self.assertNotIn("test-results", source)
        self.assertIn("tmpdir()", source)

    def test_parallel_static_hosts_use_distinct_ports_and_cleanup_owned_processes(self):
        distribution = self.root / "dist"
        distribution.mkdir()
        (distribution / "index.html").write_text("current browser fixture")
        environment = {**os.environ, "VALLY_E2E_STATIC_DIR": str(distribution), "VALLY_E2E_PORT": "0"}
        with web.evidence.Run(self.root, "static-probe", ["test"]) as record:
            hosts = []
            try:
                for index in range(2):
                    host = REAL_PROCESS(["node", str(ROOT / "web/e2e/serve.mjs")], environment, record.directory / f"static-{index}.log", record)
                    hosts.append(host)
                addresses = [host.address(time.monotonic() + 10) for host in hosts]
                self.assertNotEqual(*addresses)
                for address in addresses:
                    with urllib.request.urlopen(address, timeout=3) as response:
                        self.assertEqual(response.read(), b"current browser fixture")
            finally:
                for host in hosts:
                    host.stop()
            self.assertTrue(all(host.child.poll() is not None for host in hosts))
            self.assertTrue(all(entry["stop_reason"] == "owned_cleanup" for entry in record.data["processes"]))

    def test_frontend_build_failure_never_runs_playwright_on_stale_assets(self):
        called = []
        def command(arguments, cwd, environment):
            called.append(arguments[0])
            if "vite" in arguments[0]:
                raise subprocess.CalledProcessError(1, arguments)
        with self.commands(command), self.assertRaises(subprocess.CalledProcessError):
            web.run_e2e(self.root, [])
        self.assertFalse(any("playwright" in command for command in called))


    def test_static_start_failure_stops_owned_host_and_never_runs_playwright(self):
        commands = []
        def command(arguments, cwd, environment):
            commands.append(arguments[0])
            if "vite" in arguments[0]:
                directory = Path(arguments[arguments.index("--outDir") + 1])
                directory.mkdir()
                (directory / "index.html").write_text("new UI")
        self.static.address.side_effect = TimeoutError("static host startup")
        with self.commands(command), self.assertRaises(TimeoutError):
            web.run_e2e(self.root, [])
        self.static.stop.assert_called_once()
        self.assertFalse(any("playwright" in command for command in commands))
        manifest = self.latest_manifest()
        self.assertEqual(manifest["steps"]["static"]["status"], "failed")
        self.assertEqual(manifest["steps"]["playwright"]["status"], "not_run")

    def test_e2e_prunes_before_creating_its_run_directory(self):
        runs = self.root / "target/web-runs"
        runs.mkdir(parents=True)
        for index in range(7):
            directory = runs / f"e2e-pass{index}"
            directory.mkdir()
            (directory / "manifest.json").write_text(json.dumps({"status": "passed", "started_at": index}))
        seen = []
        original = web.evidence.Run
        def observing_run(*arguments, **options):
            seen.append({path.name for path in runs.iterdir()})
            return original(*arguments, **options)
        def command(arguments, cwd, environment):
            if "vite" in arguments[0]:
                directory = Path(arguments[arguments.index("--outDir") + 1])
                directory.mkdir(parents=True)
                (directory / "index.html").write_text("new UI")
        with self.commands(command), patch.object(web.evidence, "Run", observing_run), contextlib.redirect_stdout(io.StringIO()):
            web.run_e2e(self.root, [])
        self.assertEqual(seen, [{f"e2e-pass{index}" for index in range(2, 7)}])
        current = {path.name for path in runs.iterdir()} - seen[0]
        self.assertEqual(len(current), 1)

    def latest_manifest(self):
        path = next((self.root / "target/web-runs").glob("e2e-*/manifest.json"))
        return json.loads(path.read_text())

    def test_dependency_failure_preserves_manifest_and_never_runs_browser(self):
        calls = []
        def fail(arguments, cwd, environment):
            calls.append(arguments[0])
            if arguments[0] == "pnpm":
                raise subprocess.CalledProcessError(9, arguments)
        with self.commands(fail), self.assertRaises(subprocess.CalledProcessError):
            web.run_e2e(self.root, [])
        manifest = self.latest_manifest()
        self.assertEqual(manifest["status"], "failed")
        self.assertEqual(manifest["exit_code"], 1)
        self.assertEqual(manifest["steps"]["dependencies"]["status"], "failed")
        self.assertEqual(manifest["steps"]["playwright"]["status"], "not_run")
        self.assertFalse(any("playwright" in call for call in calls))

    def test_empty_ui_build_rejects_previous_dist_and_records_failure(self):
        stale = self.root / "web/dist/index.html"
        stale.parent.mkdir(parents=True)
        stale.write_text("old UI")
        with self.commands(lambda *args: None), self.assertRaisesRegex(ValueError, "index.html"):
            web.run_e2e(self.root, [])
        manifest = self.latest_manifest()
        self.assertEqual(manifest["steps"]["ui"]["status"], "failed")
        self.assertEqual(manifest["steps"]["playwright"]["status"], "not_run")
        self.assertNotIn("ui", manifest["artifacts"])

    def test_source_or_ui_tampering_is_rejected_before_playwright(self):
        directory = self.root / "dist"
        directory.mkdir()
        index = directory / "index.html"
        index.write_text("fresh")
        with self.assertRaisesRegex(ValueError, "산출물"), web.evidence.Run(self.root, "probe", ["test"]) as record:
            record.artifact("ui", directory, "direct", "source")
            with patch.object(web.evidence, "source", return_value={"sha256": "new source"}), self.assertRaises(ValueError):
                web.verify_ui(self.root, record)
            index.write_text("stale")
            with patch.object(web.evidence, "source", return_value={"sha256": "source"}), self.assertRaises(ValueError):
                web.verify_ui(self.root, record)

    def test_wasm_manifest_distinguishes_direct_and_reuse(self):
        with web.evidence.Run(self.root, "wasm", ["test"]) as record:
            web.ensure_wasm(self.root, self.environment)
            self.assertEqual(record.data["artifacts"]["wasm"]["execution"], "direct")
            web.ensure_wasm(self.root, self.environment)
            self.assertEqual(record.data["artifacts"]["wasm"]["execution"], "reused")
            self.assertTrue(record.data["artifacts"]["wasm"]["sha256"])

    def test_source_edit_during_preparation_fails_before_browser(self):
        source = self.root / "crates/engine/src/lib.rs"
        original = source.read_text()
        def fingerprint(root):
            return {"head": "fixture", "dirty": False, "sha256": web.hashlib.sha256(source.read_bytes()).hexdigest()}
        called = []
        def command(arguments, cwd, environment):
            called.append(arguments[0])
            if arguments[0] == "pnpm":
                source.write_text(original + "changed")
        with patch.object(web.evidence, "source", fingerprint), self.commands(command), self.assertRaisesRegex(ValueError, "준비 시작"):
            web.run_e2e(self.root, [])
        manifest = self.latest_manifest()
        self.assertEqual(manifest["status"], "failed")
        self.assertEqual(manifest["steps"]["playwright"]["status"], "not_run")
        self.assertFalse(any("playwright" in call for call in called))

    def test_frontend_e2e_never_prepares_native_binaries_or_database(self):
        def command(arguments, cwd, environment):
            self.assertFalse(any("dev.py" in arg or arg in ("cargo", "rustc") for arg in arguments))
            self.assertNotIn("VALLY_E2E_BIN_DIR", environment)
            if "vite" in arguments[0]:
                directory = Path(arguments[arguments.index("--outDir") + 1])
                directory.mkdir()
                (directory / "index.html").write_text("new UI")
        with self.commands(command), patch.object(web, "prepare_dart", side_effect=AssertionError("native preparation")):
            web.run_e2e(self.root, [])
        manifest = self.latest_manifest()
        self.assertEqual(manifest["status"], "passed")
        self.assertNotIn("server", manifest["steps"])
        self.assertNotIn("server", manifest["artifacts"])
        self.assertFalse((self.root / "target/dev").exists())

    def test_wasm_and_ui_replacement_fail_current_run(self):
        for name in ("wasm", "ui"):
            with self.subTest(name=name):
                def command(arguments, cwd, environment):
                    if "vite" in arguments[0]:
                        directory = Path(arguments[arguments.index("--outDir") + 1])
                        directory.mkdir()
                        (directory / "index.html").write_text("new UI")
                    if "playwright" in arguments[0]:
                        record = web.evidence.ACTIVE
                        artifact = record.data["artifacts"][name]
                        path = Path(artifact["path"]) / next(iter(artifact["sha256"]))
                        path.write_text("replaced during browser")
                with self.commands(command), self.assertRaisesRegex(ValueError, "산출물"):
                    web.run_e2e(self.root, [])
                manifests = [json.loads(path.read_text()) for path in (self.root / "target/web-runs").glob("e2e-*/manifest.json")]
                self.assertTrue(all(manifest["status"] == "failed" for manifest in manifests))


class WebRunsRetentionTest(unittest.TestCase):
    HOUR = 60 * 60

    def setUp(self):
        temporary = ROOT / "target/web-workflow-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.runs = self.root / "target/web-runs"
        self.runs.mkdir(parents=True)

    def make(self, name, status="passed", started_at=None, age=0, manifest=True):
        directory = self.runs / name
        directory.mkdir()
        (directory / "payload.bin").write_bytes(b"x" * 1024)
        if manifest:
            data = {"status": status}
            if started_at is not None:
                data["started_at"] = started_at
            (directory / "manifest.json").write_text(json.dumps(data))
        past = time.time() - age
        for path in (directory / "manifest.json", directory):
            if path.exists():
                os.utime(path, (past, past))
        return directory

    def names(self):
        return {path.name for path in self.runs.iterdir()}

    def prune(self):
        output = io.StringIO()
        errors = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            web.prune_web_runs(self.root)
        return output.getvalue(), errors.getvalue()

    def test_keeps_newest_passed_and_failed_per_kind(self):
        for index in range(7):
            self.make(f"e2e-pass{index}", "passed", started_at=1000 + index)
        for index in range(12):
            self.make(f"e2e-fail{index}", "failed", started_at=2000 + index)
        for index in range(3):
            self.make(f"check-pass{index}", "passed", started_at=3000 + index)
        output, errors = self.prune()
        expected = {f"e2e-pass{index}" for index in range(2, 7)} | {f"e2e-fail{index}" for index in range(2, 12)} | {f"check-pass{index}" for index in range(3)}
        self.assertEqual(self.names(), expected)
        self.assertIn("dev-web: target/web-runs 정리: 4개 삭제", errors)
        self.assertEqual(output, "")

    def test_nothing_to_remove_prints_nothing(self):
        self.make("e2e-a", "passed", started_at=1)
        self.assertEqual(self.prune(), ("", ""))

    def test_manifest_without_started_at_is_ordered_by_folder_time(self):
        for index in range(7):
            self.make(f"e2e-old{index}", "passed", age=(100 - index) * self.HOUR)
        self.prune()
        self.assertEqual(self.names(), {f"e2e-old{index}" for index in range(2, 7)})

    def test_started_at_wins_over_folder_time(self):
        for index in range(6):
            self.make(f"e2e-run{index}", "passed", started_at=1000 + index, age=index * self.HOUR)
        self.prune()
        self.assertEqual(self.names(), {f"e2e-run{index}" for index in range(1, 6)})

    def test_unreadable_started_at_and_manifest_fall_back_to_folder_time(self):
        for index in range(5):
            self.make(f"e2e-pass{index}", "passed", started_at=1000 + index, age=100 * self.HOUR)
        nan = self.make("e2e-nan", "passed", age=self.HOUR)
        (nan / "manifest.json").write_text('{"status": "passed", "started_at": NaN}')
        deep = self.make("e2e-deep", "passed", age=2 * self.HOUR)
        (deep / "manifest.json").write_text("[" * 200000)
        huge = self.make("e2e-huge", "passed", age=3 * self.HOUR)
        (huge / "manifest.json").write_text('{"status": "passed", "started_at": ' + "9" * 400 + "}")
        self.make("e2e-pass5", "passed", started_at=1005, age=100 * self.HOUR)
        self.prune()
        self.assertEqual(self.names(), {"e2e-pass5", "e2e-pass4", "e2e-pass3", "e2e-nan", "e2e-huge", "e2e-deep"})

    def test_recent_running_and_manifestless_are_protected_and_uncounted(self):
        for index in range(10):
            self.make(f"e2e-fail{index}", "failed", started_at=100 + index)
        self.make("e2e-running", "running", started_at=1, age=self.HOUR)
        self.make("e2e-bare", manifest=False, age=self.HOUR)
        self.prune()
        self.assertEqual(len(self.names()), 12)

    def test_stale_running_and_manifestless_count_as_failed(self):
        for index in range(10):
            self.make(f"e2e-fail{index}", "failed", started_at=time.time() + index)
        self.make("e2e-running", "running", started_at=1, age=7 * self.HOUR)
        self.make("e2e-bare", manifest=False, age=7 * self.HOUR)
        self.make("e2e-broken", age=7 * self.HOUR)
        (self.runs / "e2e-broken/manifest.json").write_text("{not json")
        os.utime(self.runs / "e2e-broken/manifest.json", (time.time() - 7 * self.HOUR,) * 2)
        os.utime(self.runs / "e2e-broken", (time.time() - 7 * self.HOUR,) * 2)
        self.prune()
        self.assertEqual(self.names(), {f"e2e-fail{index}" for index in range(10)})

    def test_links_files_other_names_and_dev_runs_are_untouched(self):
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "keep.txt").write_text("outside")
        for index in range(8):
            self.make(f"e2e-pass{index}", "passed", started_at=index)
        (self.runs / "e2e-link").symlink_to(outside, target_is_directory=True)
        (self.runs / "e2e-file").write_text("file")
        self.make("notes", "passed", started_at=0)
        self.make("-nokind", "passed", started_at=0)
        self.make("e2e-", "passed", started_at=0)
        dev_runs = self.root / "target/dev-runs"
        dev_runs.mkdir()
        for index in range(8):
            (dev_runs / f"dev-build-{index}").mkdir()
        self.prune()
        self.assertEqual(self.names(), {f"e2e-pass{index}" for index in range(3, 8)} | {"e2e-link", "e2e-file", "notes", "-nokind", "e2e-"})
        self.assertEqual((outside / "keep.txt").read_text(), "outside")
        self.assertEqual(len(list(dev_runs.iterdir())), 8)

    def test_removal_error_warns_and_continues(self):
        for index in range(7):
            self.make(f"e2e-pass{index}", "passed", started_at=index)
        with patch.object(web.shutil, "rmtree", side_effect=PermissionError("denied")):
            output, errors = self.prune()
        self.assertEqual(len(self.names()), 7)
        self.assertEqual(output, "")
        self.assertEqual(errors.count("dev-web: 경고:"), 2)

    def test_directory_removed_by_another_process_is_not_an_error(self):
        for index in range(7):
            self.make(f"e2e-pass{index}", "passed", started_at=index)
        with patch.object(web.shutil, "rmtree", side_effect=FileNotFoundError):
            output, errors = self.prune()
        self.assertEqual((output, errors), ("", ""))

    def test_missing_web_runs_directory_is_not_an_error(self):
        self.runs.rmdir()
        self.assertEqual(self.prune(), ("", ""))


class E2eRulesTest(unittest.TestCase):
    CASES = {
        "waitForTimeout": ("a.spec.ts", "test('x', async ({ page }) => {\n  await page.waitForTimeout(10);\n});\n", 2, "fixedWait"),
        "serial-describe": ("a.spec.ts", "test.describe.serial('x', () => {});\n", 1, "scenario"),
        "serial-configure": ("a.spec.ts", "test.describe.configure({ mode: 'serial' });\n", 1, "scenario"),
        "beforeAll": ("a.spec.ts", "\ntest.beforeAll(async () => {});\n", 2, "scenario"),
        "afterAll": ("a.spec.ts", "test.afterAll(async () => {});\n", 1, "scenario"),
        "let": ("a.spec.ts", "import x from 'y';\nlet shared = 1;\n", 2, "scenario"),
        "export let": ("a.spec.ts", "export let shared = 1;\n", 1, "scenario"),
        "var": ("a.spec.ts", "var shared = 1;\n", 1, "scenario"),
        "setTimeout": ("a.spec.ts", "test('x', async () => {\n  test.setTimeout(120_000);\n});\n", 2, "그룹별"),
        "slow": ("a.spec.ts", "test.slow();\n", 1, "그룹별"),
        "testInfo setTimeout": ("a.spec.ts", "testInfo.setTimeout(1);\n", 1, "그룹별"),
        "configure nested timeout": ("a.spec.ts", "test.describe.configure({ retries: { x: 1 }, timeout: 90000 });\n", 1, "그룹별"),
        "spaced waitForTimeout": ("a.spec.ts", "await page.waitForTimeout (5);\n", 1, "fixedWait"),
        "spaced serial": ("a.spec.ts", "test.describe . serial('x', () => {});\n", 1, "scenario"),
        "tab let": ("a.spec.ts", "let\tshared = 1;\n", 1, "scenario"),
        "optional waitForTimeout": ("a.spec.ts", "await page.waitForTimeout?.(10);\n", 1, "fixedWait"),
        "bound waitForTimeout": ("a.spec.ts", "const wait = page.waitForTimeout.bind(page);\n", 1, "fixedWait"),
        "info setTimeout": ("a.spec.ts", "test.info().setTimeout(1);\n", 1, "그룹별"),
        "split test setTimeout": ("a.spec.ts", "test\n  .setTimeout(1);\n", 1, "그룹별"),
        "backtick serial": ("a.spec.ts", "test.describe.configure({ mode: `serial` });\n", 1, "scenario"),
        "pauseAt": ("a.spec.ts", "await page.clock.install();\nawait page.clock.pauseAt(now + 1000);\n", 2, "pauseClock"),
        "configure timeout": ("a.spec.ts", "test.describe.configure({\n  timeout: 120_000,\n});\n", 1, "그룹별"),
    }

    def setUp(self):
        temporary = ROOT / "target/web-workflow-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "web/e2e").mkdir(parents=True)
        self.baseline({})

    def baseline(self, value):
        (self.root / "web/e2e/rules-baseline.json").write_text(json.dumps(value))

    def write(self, name, text):
        (self.root / "web/e2e" / name).write_text(text)

    def test_clean_tree_passes(self):
        self.write("a.spec.ts", "import { test } from './harness';\ntest('x', async ({ page }) => {\n  let local = 1;\n  test.describe.configure({ mode: 'parallel' });\n});\n")
        self.assertEqual(e2e_rules.check(self.root), [])

    def test_each_rule_reports_file_line_and_fix(self):
        for name, (file, text, line, fix) in self.CASES.items():
            with self.subTest(name):
                self.write(file, text)
                problems = e2e_rules.check(self.root)
                self.assertEqual(len(problems), 1, problems)
                self.assertTrue(problems[0].startswith(f"web/e2e/{file}:{line} "), problems[0])
                self.assertIn(fix, problems[0])

    def test_harness_may_wait_and_indented_let_is_not_module_level(self):
        self.write("harness.ts", "await page.waitForTimeout(ms);\n")
        self.write("probe.ts", "let shared = 1;\n")
        self.assertEqual(e2e_rules.check(self.root), [])

    def test_baseline_must_match_exactly(self):
        self.write("a.spec.ts", "await page.waitForTimeout(1);\nawait page.waitForTimeout(2);\n")
        self.baseline({"waitForTimeout": {"a.spec.ts": 2}})
        self.assertEqual(e2e_rules.check(self.root), [])
        self.baseline({"waitForTimeout": {"a.spec.ts": 1}})
        self.assertEqual(len(e2e_rules.check(self.root)), 2)
        self.baseline({"waitForTimeout": {"a.spec.ts": 3}})
        lowered = e2e_rules.check(self.root)
        self.assertEqual(len(lowered), 1)
        self.assertIn("허용 목록을 2으로 낮춘다", lowered[0])

    def test_file_missing_from_baseline_is_new_violation(self):
        self.write("a.spec.ts", "await page.waitForTimeout(1);\n")
        self.write("b.spec.ts", "await page.waitForTimeout(1);\n")
        self.baseline({"waitForTimeout": {"a.spec.ts": 1}})
        problems = e2e_rules.check(self.root)
        self.assertEqual(len(problems), 1)
        self.assertTrue(problems[0].startswith("web/e2e/b.spec.ts:1 "))

    def test_entry_point_exits_nonzero_with_location(self):
        self.write("a.spec.ts", "test.beforeAll(async () => {});\n")
        with patch("sys.stdout", io.StringIO()) as output:
            self.assertEqual(e2e_rules.main(self.root), 1)
        self.assertIn("web/e2e/a.spec.ts:1", output.getvalue())


def hold_turn(root, name, events, release):
    with patch.object(web.dev, "output", return_value=str(root / ".git")), patch.object(e2e_queue, "POLL_SECONDS", .01):
        with e2e_queue.turn(root, lambda message: events.put((name, message))):
            events.put((name, "시작"))
            release.wait(20)


class E2eQueueTest(unittest.TestCase):
    def setUp(self):
        temporary = ROOT / "target/web-workflow-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.events = multiprocessing.Queue()

    def start(self, name):
        release = multiprocessing.Event()
        process = multiprocessing.Process(target=hold_turn, args=(self.root, name, self.events, release))
        process.start()
        self.addCleanup(process.join)
        self.addCleanup(process.kill)
        return process, release

    def event(self):
        return self.events.get(timeout=20)

    def finish(self, process, release):
        release.set()
        process.join(20)
        self.assertEqual(process.exitcode, 0)

    def test_two_runs_start_at_once_and_the_rest_wait_in_arrival_order(self):
        first, second = self.start("하나"), None
        self.assertEqual(self.event(), ("하나", "시작"))
        second = self.start("둘")
        self.assertEqual(self.event(), ("둘", "시작"))
        third = self.start("셋")
        name, message = self.event()
        self.assertEqual(name, "셋")
        self.assertIn("먼저 기다리는 실행 0개", message)
        fourth = self.start("넷")
        name, message = self.event()
        self.assertEqual(name, "넷")
        self.assertIn("먼저 기다리는 실행 1개", message)
        self.finish(*second)
        started = [self.event() for _ in range(3)]
        self.assertIn(("셋", "시작"), started)
        self.assertNotIn(("넷", "시작"), started)
        self.finish(*first)
        while self.event() != ("넷", "시작"):
            pass
        self.finish(*third)
        self.finish(*fourth)
        self.assertEqual(list((self.root / ".git/e2e-queue").glob("*.ticket")), [])

    def test_killed_run_gives_its_place_to_the_next(self):
        first = self.start("하나")
        self.assertEqual(self.event(), ("하나", "시작"))
        second = self.start("둘")
        self.assertEqual(self.event(), ("둘", "시작"))
        third = self.start("셋")
        self.assertEqual(self.event()[0], "셋")
        first[0].kill()
        while self.event() != ("셋", "시작"):
            pass
        self.finish(*second)
        self.finish(*third)
        self.assertEqual(list((self.root / ".git/e2e-queue").glob("*.ticket")), [])


class E2ESelectorTests(unittest.TestCase):
    def setUp(self):
        temporary = ROOT / "target/web-workflow-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "web/e2e/fixtures").mkdir(parents=True)
        for spec in (*e2e_select.CORE_E2E_SPECS, "e2e/win-order.spec.ts", "e2e/order-lock.spec.ts", "e2e/drawing-cells.spec.ts", "e2e/vault.spec.ts", "e2e/backtest-page.spec.ts", "e2e/phone-watch.spec.ts"):
            path = self.root / "web" / spec
            path.write_text("import { test } from './fixtures/scenario';\n", encoding="utf-8")
        (self.root / "web/e2e/fixtures/scenario.ts").write_text("export {};\n", encoding="utf-8")

    def test_select_quick_picks_core_direct_and_domain_specs(self):
        picked = e2e_select.select_quick_e2e_specs(
            self.root,
            changed=[
                "web/e2e/vault.spec.ts",
                "web/src/features/order/OrderWindow.tsx",
                "web/src/features/phone-watch/PhoneWatchRow.tsx",
                "crates/script/src/lib.rs",
            ],
        )
        self.assertEqual(picked["direct"], ["e2e/vault.spec.ts"])
        self.assertEqual(picked["core"], [spec for spec in e2e_select.CORE_E2E_SPECS])
        self.assertIn("e2e/win-order.spec.ts", picked["affected"])
        self.assertIn("e2e/order-lock.spec.ts", picked["affected"])
        self.assertIn("e2e/phone-watch.spec.ts", picked["affected"])
        self.assertIn("e2e/backtest-page.spec.ts", picked["affected"])
        self.assertEqual(picked["specs"][0], "e2e/vault.spec.ts")
        self.assertEqual(picked["omitted"], [])

    def test_select_quick_caps_broad_domain_matches_and_resolves_options(self):
        for index in range(15):
            (self.root / "web/e2e" / f"drawing-extra-{index:02d}.spec.ts").write_text("", encoding="utf-8")
        picked = e2e_select.select_quick_e2e_specs(
            self.root,
            changed=["web/src/features/drawings/Tool.tsx", "web/e2e/drawing-cells.spec.ts"],
        )
        self.assertEqual(len(picked["direct"] + picked["affected"]), e2e_select.MAX_SELECTED_SPECS)
        self.assertEqual(len(picked["omitted"]), 16 - e2e_select.MAX_SELECTED_SPECS)
        self.assertEqual(picked["specs"][0], "e2e/drawing-cells.spec.ts")

        with patch.object(e2e_select, "select_quick_e2e_specs", return_value=picked) as mock_select:
            resolved = web.resolve_e2e_options(self.root, ["--quick", "--base=main", "--workers=6", "e2e/drawing-cells.spec.ts", "--shard=1/2"])
        mock_select.assert_called_once_with(self.root, base="main")
        self.assertEqual(resolved.count("e2e/drawing-cells.spec.ts"), 1)
        self.assertIn("--workers=6", resolved)
        self.assertIn("--shard=1/2", resolved)

    def test_resolve_e2e_options_rejects_invalid_base_usage(self):
        with self.assertRaises(ValueError):
            web.resolve_e2e_options(self.root, ["--base=main"])
        with self.assertRaises(ValueError):
            web.resolve_e2e_options(self.root, ["--quick", "--base"])
        with self.assertRaises(ValueError):
            web.resolve_e2e_options(self.root, ["--quick", "--base="])
        with self.assertRaises(ValueError):
            web.resolve_e2e_options(self.root, ["--quick", "--base", "--workers=4"])

    def test_select_changed_picks_only_direct_and_affected_specs(self):
        picked = e2e_select.select_changed_e2e_specs(
            self.root, changed=["web/e2e/vault.spec.ts", "web/src/features/drawings/Tool.tsx", "web/src/features/search/Search.tsx"]
        )
        self.assertEqual(picked["specs"], ["e2e/vault.spec.ts", "e2e/drawing-cells.spec.ts", "e2e/search.spec.ts"])

    def write_spec(self, name, tests=0, imports=""):
        spec = f"e2e/{name}.spec.ts"
        (self.root / "web" / spec).write_text(imports + "test('화면', async () => {});\n" * tests, encoding="utf-8")
        return spec

    def test_select_changed_caps_users_of_a_shared_helper_and_takes_core_screens_first(self):
        shared = "import { probe } from './probe';\n"
        (self.root / "web/e2e/probe.ts").write_text("export {};\n", encoding="utf-8")
        users = [self.write_spec(f"a-extra-{index:02d}", imports=shared) for index in range(e2e_select.BROAD_IMPORT_THRESHOLD)]
        core = [self.write_spec(name, imports=shared) for name in ("search", "phone-shell")]
        picked = e2e_select.select_changed_e2e_specs(self.root, changed=["web/e2e/probe.ts", "web/e2e/vault.spec.ts"])
        self.assertEqual(picked["specs"], ["e2e/vault.spec.ts", *sorted(core), *users[:7]])
        self.assertEqual(picked["omitted"], users[7:])

    def test_select_changed_runs_every_edited_spec_even_above_the_limits(self):
        edited = [self.write_spec(f"drawing-{index:02d}", tests=20) for index in range(e2e_select.MAX_SELECTED_SPECS + 2)]
        picked = e2e_select.select_changed_e2e_specs(self.root, changed=[*(f"web/{spec}" for spec in edited), "web/src/features/search/Search.tsx"])
        self.assertEqual(picked["specs"], edited)
        self.assertEqual(picked["omitted"], ["e2e/search.spec.ts"])

    def test_select_changed_stops_adding_specs_at_the_test_limit(self):
        self.write_spec("drawing-cells")
        first = self.write_spec("drawing-a", tests=e2e_select.MAX_SELECTED_TESTS - 1)
        large = self.write_spec("drawing-b", tests=2)
        small = self.write_spec("drawing-c", tests=1)
        picked = e2e_select.select_changed_e2e_specs(self.root, changed=["web/src/features/drawings/Tool.tsx"])
        self.assertEqual(picked["specs"], [first, small, "e2e/drawing-cells.spec.ts"])
        self.assertEqual(picked["omitted"], [large])

    def test_select_changed_prefers_specs_touched_by_more_changed_files(self):
        for index in range(e2e_select.MAX_SELECTED_SPECS):
            self.write_spec(f"drawing-{index:02d}")
        picked = e2e_select.select_changed_e2e_specs(
            self.root, changed=["web/src/features/drawings/Tool.tsx", "web/src/features/search/Search.tsx", "web/src/features/search/List.tsx"]
        )
        self.assertEqual(picked["specs"][0], "e2e/search.spec.ts")

    def test_omitted_specs_are_reported(self):
        for index in range(e2e_select.MAX_SELECTED_SPECS + 3):
            self.write_spec(f"drawing-{index:02d}")
        output = io.StringIO()
        with patch.object(e2e_select, "changed_files_in_repo", return_value=["web/src/features/drawings/Tool.tsx"]), contextlib.redirect_stdout(output):
            web.resolve_e2e_options(self.root, ["--changed"])
        self.assertIn("관련 spec 4개는 상한", output.getvalue())

    def test_changed_without_related_specs_runs_nothing(self):
        with patch.object(e2e_select, "changed_files_in_repo", return_value=["docs/web-checks.md"]):
            self.assertIsNone(web.resolve_e2e_options(self.root, ["--changed", "--workers", "4"]))
            self.assertEqual(web.resolve_e2e_options(self.root, ["--changed", "e2e/vault.spec.ts"]), ["e2e/vault.spec.ts"])
            with patch.object(web, "prepare_e2e") as prepare:
                web.run_e2e(self.root, ["--changed"])
            prepare.assert_not_called()

    def test_changed_passes_base_and_options_and_rejects_quick(self):
        with patch.object(e2e_select, "changed_files_in_repo", return_value=["web/e2e/vault.spec.ts"]) as changed_files:
            resolved = web.resolve_e2e_options(self.root, ["--changed", "--base=main", "--workers=4", "e2e/vault.spec.ts"])
        changed_files.assert_called_once_with(self.root, "main")
        self.assertEqual(resolved, ["e2e/vault.spec.ts", "--workers=4"])
        with self.assertRaises(ValueError):
            web.resolve_e2e_options(self.root, ["--quick", "--changed"])

    def test_select_quick_errors_on_missing_base_ref(self):
        repo = self.root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-b", "main"], cwd=repo, check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "T"], cwd=repo, check=True)
        (repo / "a.txt").write_text("hi\n", encoding="utf-8")
        subprocess.run(["git", "add", "a.txt"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, stdout=subprocess.DEVNULL)
        with self.assertRaises(ValueError):
            e2e_select.changed_files_in_repo(repo, base="no-such-branch")

    def test_changed_files_includes_nested_untracked_and_non_ascii_paths(self):
        repo = self.root / "repo_status"
        repo.mkdir()
        subprocess.run(["git", "init", "-b", "main"], cwd=repo, check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "T"], cwd=repo, check=True)
        (repo / "init.txt").write_text("init\n", encoding="utf-8")
        subprocess.run(["git", "add", "init.txt"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, stdout=subprocess.DEVNULL)
        (repo / "web/src/새기능").mkdir(parents=True)
        (repo / "web/src/새기능/파일.ts").write_text("export {};\n", encoding="utf-8")
        changed = e2e_select.changed_files_in_repo(repo, base="HEAD")
        self.assertEqual(changed, ["web/src/새기능/파일.ts"])

    def test_select_changed_maps_replay_sources_to_group_replay_specs(self):
        group_specs = (
            "e2e/group-replay.spec.ts",
            "e2e/group-replay-timeline.spec.ts",
            "e2e/direct-group-replay-windows.spec.ts",
            "e2e/direct-replay-window-layout.spec.ts",
        )
        for spec in group_specs:
            (self.root / "web" / spec).write_text("", encoding="utf-8")

        for changed_path in (
            "web/src/features/book-replay/replay.ts",
            "web/src/features/replay-core/useReplayData.ts",
            "web/src/features/tick-replay/projections.ts",
            "web/src/replay/replayEngine.ts",
        ):
            with self.subTest(changed_path):
                picked = e2e_select.select_changed_e2e_specs(self.root, changed=[changed_path])
                for spec in group_specs:
                    self.assertIn(spec, picked["specs"])

    def test_select_changed_maps_replay_fills_sources_to_the_my_fills_spec(self):
        spec = "e2e/direct-replay-my-fills.spec.ts"
        (self.root / "web" / spec).write_text("", encoding="utf-8")
        for changed_path in (
            "web/src/features/replay-fills/useReplayFills.ts",
            "web/src/features/replay-fills/FillMark.tsx",
        ):
            with self.subTest(changed_path):
                picked = e2e_select.select_changed_e2e_specs(self.root, changed=[changed_path])
                self.assertEqual(picked["specs"], [spec])

    def test_select_quick_maps_grid_phone_ui_ui_gateway_engine_wasm_and_adds_broad_helper_users(self):
        extra = (
            "e2e/chart-readability.spec.ts",
            "e2e/phone-home.spec.ts",
            "e2e/control-density.spec.ts",
            "e2e/direct-orders.spec.ts",
            "e2e/direct-full.spec.ts",
        )
        for spec in extra:
            (self.root / "web" / spec).write_text("", encoding="utf-8")

        for changed_path, expected_spec in (
            ("web/src/features/grid/useChartCellRuntime.ts", "e2e/chart-readability.spec.ts"),
            ("web/src/features/phone-ui/Sheet.tsx", "e2e/phone-home.spec.ts"),
            ("web/src/features/ui/Button.tsx", "e2e/control-density.spec.ts"),
            ("web/src/orders/orders.ts", "e2e/direct-orders.spec.ts"),
            ("crates/engine-wasm/src/lib.rs", "e2e/direct-full.spec.ts"),
        ):
            with self.subTest(changed_path):
                picked = e2e_select.select_quick_e2e_specs(self.root, changed=[changed_path])
                self.assertIn(expected_spec, picked["specs"])

        (self.root / "web/e2e/order-window.ts").write_text("export {};\n", encoding="utf-8")
        for index in range(25):
            (self.root / f"web/e2e/broad-{index:02d}.spec.ts").write_text("import './order-window';\n", encoding="utf-8")
        picked = e2e_select.select_quick_e2e_specs(self.root, changed=["web/e2e/order-window.ts"])
        broad_users = [f"e2e/broad-{index:02d}.spec.ts" for index in range(e2e_select.MAX_SELECTED_SPECS)]
        self.assertEqual(picked["specs"], [*e2e_select.CORE_E2E_SPECS, *broad_users])
        self.assertNotIn("e2e/backtest-page.spec.ts", picked["specs"])

    def test_select_quick_maps_direct_engine_crate_and_market_rrg(self):
        for spec in ("e2e/direct-full.spec.ts", "e2e/market-rrg.spec.ts"):
            (self.root / "web" / spec).write_text("", encoding="utf-8")
        for changed_path, expected_spec in (
            ("crates/direct-engine/src/lib.rs", "e2e/direct-full.spec.ts"),
            ("web/src/features/market-page/MarketPage.tsx", "e2e/market-rrg.spec.ts"),
        ):
            with self.subTest(changed_path):
                picked = e2e_select.select_quick_e2e_specs(self.root, changed=[changed_path])
                self.assertIn(expected_spec, picked["specs"])

    def test_select_quick_leaves_measure_only_specs_out_of_the_capped_slots(self):
        (self.root / "web/e2e/fixtures/broker-args.ts").write_text("export {};\n", encoding="utf-8")
        for index in range(e2e_select.MAX_SELECTED_SPECS - 2):
            (self.root / f"web/e2e/direct-case-{index:02d}.spec.ts").write_text("import './fixtures/broker-args';\n", encoding="utf-8")
        (self.root / "web/e2e/vault-restore-broker.spec.ts").write_text("import './fixtures/broker-args';\n", encoding="utf-8")
        for spec in e2e_select.MEASURE_ONLY_SPECS:
            (self.root / "web" / spec).write_text("import './fixtures/broker-args';\n", encoding="utf-8")
        self.assertFalse(set(e2e_select.MEASURE_ONLY_SPECS) & set(e2e_select.available_specs(self.root)))
        picked = e2e_select.select_quick_e2e_specs(self.root, changed=["web/e2e/fixtures/broker-args.ts"])
        self.assertEqual(len(picked["affected"]), e2e_select.MAX_SELECTED_SPECS)
        self.assertIn("e2e/vault-restore-broker.spec.ts", picked["specs"])
        self.assertEqual(picked["omitted"], [])

    def test_select_quick_runs_the_desktop_kis_spec_when_the_broker_browser_args_change(self):
        (self.root / "web/e2e/desktop-kis.spec.ts").write_text("", encoding="utf-8")
        picked = e2e_select.select_quick_e2e_specs(self.root, changed=["web/e2e/fixtures/broker-args.ts"])
        self.assertIn("e2e/desktop-kis.spec.ts", picked["specs"])

    def test_changed_files_keeps_both_sides_of_committed_and_staged_renames(self):
        repo = self.root / "repo_rename"
        repo.mkdir()

        def git(*arguments):
            subprocess.run(["git", *arguments], cwd=repo, check=True, stdout=subprocess.DEVNULL)

        git("init", "-b", "main")
        git("config", "user.email", "t@example.com")
        git("config", "user.name", "T")
        (repo / "committed-old.ts").write_text("export const committed = 1;\n", encoding="utf-8")
        (repo / "staged-old.ts").write_text("export const staged = 2;\n", encoding="utf-8")
        git("add", ".")
        git("commit", "-m", "init")
        git("branch", "base")
        git("mv", "committed-old.ts", "committed-new.ts")
        git("commit", "-m", "move")
        git("mv", "staged-old.ts", "staged-new.ts")
        self.assertEqual(
            e2e_select.changed_files_in_repo(repo, base="base"),
            ["committed-new.ts", "committed-old.ts", "staged-new.ts", "staged-old.ts"],
        )


if __name__ == "__main__":
    with contextlib.redirect_stdout(io.StringIO()):
        unittest.main()
