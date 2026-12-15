import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shlex
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("ci_rust_checks", ROOT / "scripts/ci_rust_checks.py")
ci_rust_checks = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci_rust_checks)


def extract_check_packages(command):
    packages = []
    index = 0
    while index < len(command):
        if command[index] == "-p" and index + 1 < len(command):
            packages.append(command[index + 1])
            index += 2
        else:
            index += 1
    return packages


def parse_deploy_script_packages(path):
    for line in path.read_text(encoding="utf-8").splitlines():
        tokens = shlex.split(line)
        if "cargo" in tokens and "build" in tokens:
            return extract_check_packages(tokens)
    raise AssertionError(f"No cargo build line found in {path}")


def write_fake_dev_py(root, body):
    script = root / "scripts" / "dev.py"
    script.parent.mkdir(parents=True, exist_ok=True)
    script.write_text(body, encoding="utf-8")


def wait_until(predicate, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


class CiRustChecksTest(unittest.TestCase):
    def setUp(self):
        scratch = ROOT / "target/ci-rust-checks-tests"
        scratch.mkdir(parents=True, exist_ok=True)
        self.tempdir = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(self.tempdir.cleanup)
        self.base = Path(self.tempdir.name)
        self.root = self.base / "repo"
        self.runner_temp = self.base / "runner-temp"
        self.root.mkdir()
        self.runner_temp.mkdir()

    def test_deploy_checks_matches_deploy_build_scripts(self):
        self.assertEqual(
            ci_rust_checks.CLIPPY_CHECK,
            ("clippy", ["cargo", "clippy", "--workspace", "--all-targets", "--", "-D", "warnings"]),
        )
        expected_names = ("server-build", "multiuser-build", "collector-build")
        self.assertEqual(tuple(name for name, _ in ci_rust_checks.DEPLOY_CHECKS), expected_names)
        for name, command in ci_rust_checks.DEPLOY_CHECKS:
            expected_packages = parse_deploy_script_packages(ROOT / "deploy" / name)
            self.assertEqual(extract_check_packages(command), expected_packages)
            self.assertEqual(command[:2], ["cargo", "check"])
            self.assertEqual(command[-2:], ["--lib", "--bins"])

    def test_parse_cache_hit_and_cli_override(self):
        self.assertTrue(ci_rust_checks.parse_cache_hit("true"))
        self.assertTrue(ci_rust_checks.parse_cache_hit(" TRUE "))
        self.assertFalse(ci_rust_checks.parse_cache_hit("false"))
        self.assertFalse(ci_rust_checks.resolve_cache_hit(None, {ci_rust_checks.CACHE_HIT_ENV: ""}))
        self.assertFalse(ci_rust_checks.resolve_cache_hit(None, {}))
        with self.assertRaises(ValueError):
            ci_rust_checks.parse_cache_hit("maybe")
        with self.assertRaises(ValueError):
            ci_rust_checks.resolve_cache_hit("", {})

        recorded = []
        with patch.dict(os.environ, {ci_rust_checks.CACHE_HIT_ENV: "true"}, clear=False):
            with patch.object(ci_rust_checks, "run", side_effect=lambda root, hit: recorded.append(hit) or 0):
                self.assertEqual(ci_rust_checks.main([]), 0)
                self.assertEqual(ci_rust_checks.main(["--cache-hit", "false"]), 0)
        with patch.dict(os.environ, {ci_rust_checks.CACHE_HIT_ENV: ""}, clear=False):
            with patch.object(ci_rust_checks, "run", side_effect=lambda root, hit: recorded.append(hit) or 0):
                self.assertEqual(ci_rust_checks.main([]), 0)
        self.assertEqual(recorded, [True, False, False])

    def test_sequential_mode_runs_all_checks_even_on_failure(self):
        calls_file = self.base / "seq-calls.jsonl"
        fake_dev = (
            "import json, os, pathlib, sys\n"
            f"log = pathlib.Path({str(calls_file)!r})\n"
            "args = sys.argv[1:]\n"
            "with log.open('a') as f:\n"
            "    f.write(json.dumps({'args': args, 'target': os.environ.get('VALLY_CARGO_TARGET_DIR')}) + '\\n')\n"
            "sys.exit(7 if args[:3] == ['cargo', 'check', '-p'] and args[3:5] == ['server', '--lib'] else 0)\n"
        )
        write_fake_dev_py(self.root, fake_dev)
        output = io.StringIO()
        with (
            patch.object(ci_rust_checks, "mount_overlay", side_effect=AssertionError("unexpected mount")),
            contextlib.redirect_stdout(output),
        ):
            rc = ci_rust_checks.run(
                self.root,
                False,
                temp_root=self.runner_temp,
                environment={**os.environ, "VALLY_CARGO_TARGET_DIR": str(self.base / "should-not-pass")},
            )
        self.assertEqual(rc, 1)
        recorded = [json.loads(line) for line in calls_file.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([item["args"] for item in recorded], [cmd for _, cmd in ci_rust_checks.ALL_CHECKS])
        self.assertTrue(all(item["target"] is None for item in recorded))
        self.assertIn("::error::server-build failed", output.getvalue())

    def test_parallel_mode_mounts_isolates_env_continues_deploy_and_unmounts_on_failure(self):
        calls_file = self.base / "par-calls.jsonl"
        clippy_started = self.base / "clippy-started"
        deploy_started = self.base / "deploy-started"
        fake_dev = (
            "import json, os, pathlib, sys, time\n"
            f"calls = pathlib.Path({str(calls_file)!r})\n"
            f"clippy_flag = pathlib.Path({str(clippy_started)!r})\n"
            f"deploy_flag = pathlib.Path({str(deploy_started)!r})\n"
            "args = sys.argv[1:]\n"
            "if args[:2] == ['cargo', 'clippy']:\n"
            "    name = 'clippy'\n"
            "    clippy_flag.write_text('1')\n"
            "    deadline = time.monotonic() + 5\n"
            "    while not deploy_flag.exists() and time.monotonic() < deadline:\n"
            "        time.sleep(0.01)\n"
            "    assert deploy_flag.exists(), 'deploy worker did not run in parallel with clippy'\n"
            "elif args[3:6] == ['server', '-p', 'api']:\n"
            "    name = 'multiuser-build'\n"
            "elif args[3:5] == ['server', '--lib']:\n"
            "    name = 'server-build'\n"
            "    deploy_flag.write_text('1')\n"
            "    deadline = time.monotonic() + 5\n"
            "    while not clippy_flag.exists() and time.monotonic() < deadline:\n"
            "        time.sleep(0.01)\n"
            "    assert clippy_flag.exists(), 'clippy worker did not run in parallel with deploy'\n"
            "else:\n"
            "    name = 'collector-build'\n"
            "entry = {\n"
            "    'name': name,\n"
            "    'args': args,\n"
            "    'target_dir': os.environ.get('VALLY_CARGO_TARGET_DIR'),\n"
            "    'build_jobs': os.environ.get('VALLY_CARGO_BUILD_JOBS'),\n"
            "    'evidence_dir': os.environ.get('VALLY_EVIDENCE_DIR'),\n"
            "    'compile_slots': os.environ.get('VALLY_COMPILE_SLOTS'),\n"
            "}\n"
            "with calls.open('a') as f:\n"
            "    f.write(json.dumps(entry) + '\\n')\n"
            "print(f'stdout for {name}', flush=True)\n"
            "print(f'stderr for {name}', file=sys.stderr, flush=True)\n"
            "sys.exit(3 if name == 'multiuser-build' else 0)\n"
        )
        write_fake_dev_py(self.root, fake_dev)

        stale_file = self.runner_temp / "rust-checks-logs" / "stale.log"
        stale_file.parent.mkdir(parents=True)
        stale_file.write_text("old", encoding="utf-8")

        events = []
        mounted = set()

        def fake_is_mountpoint(path):
            return Path(path) in mounted

        def fake_mount(lower, upper, work, merged):
            events.append(("mount", Path(lower), Path(upper), Path(work), Path(merged)))
            mounted.add(Path(merged))

        def fake_unmount(merged):
            events.append(("unmount", Path(merged)))
            mounted.discard(Path(merged))

        clippy_merged = self.runner_temp / "rust-checks-overlays" / "clippy" / "merged"
        deploy_merged = self.runner_temp / "rust-checks-overlays" / "deploy" / "merged"
        mounted.add(clippy_merged)

        output = io.StringIO()
        with (
            patch.object(ci_rust_checks, "is_mountpoint", side_effect=fake_is_mountpoint),
            patch.object(ci_rust_checks, "mount_overlay", side_effect=fake_mount),
            patch.object(ci_rust_checks, "unmount_overlay", side_effect=fake_unmount),
            contextlib.redirect_stdout(output),
        ):
            rc = ci_rust_checks.run(self.root, True, temp_root=self.runner_temp, environment=os.environ.copy())

        self.assertEqual(rc, 1)
        self.assertFalse(stale_file.exists())
        self.assertEqual(mounted, set())

        mount_events = [item for item in events if item[0] == "mount"]
        self.assertEqual(len(mount_events), 2)
        self.assertEqual(mount_events[0][1], self.root / "target")
        self.assertEqual(mount_events[0][4], clippy_merged)
        self.assertEqual(mount_events[1][1], self.root / "target")
        self.assertEqual(mount_events[1][4], deploy_merged)

        self.assertIn(("unmount", clippy_merged), events)
        self.assertIn(("unmount", deploy_merged), events)

        recorded = {item["name"]: item for item in (json.loads(line) for line in calls_file.read_text(encoding="utf-8").splitlines())}
        self.assertEqual(set(recorded), {"clippy", "server-build", "multiuser-build", "collector-build"})
        self.assertEqual(recorded["clippy"]["target_dir"], str(clippy_merged))
        self.assertEqual(recorded["clippy"]["build_jobs"], "3")
        self.assertEqual(recorded["clippy"]["compile_slots"], "2")
        self.assertEqual(recorded["clippy"]["evidence_dir"], str(self.runner_temp / "rust-checks-evidence" / "clippy"))
        for deploy_name in ("server-build", "multiuser-build", "collector-build"):
            self.assertEqual(recorded[deploy_name]["target_dir"], str(deploy_merged))
            self.assertEqual(recorded[deploy_name]["build_jobs"], "2")
            self.assertEqual(recorded[deploy_name]["compile_slots"], "2")
            self.assertEqual(recorded[deploy_name]["evidence_dir"], str(self.runner_temp / "rust-checks-evidence" / deploy_name))

        text = output.getvalue()
        for name, expected_rc in (("clippy", 0), ("server-build", 0), ("multiuser-build", 3), ("collector-build", 0)):
            self.assertIn(f"::group::{name} (", text)
            self.assertIn(f"exit {expected_rc})", text)
            self.assertIn(f"stdout for {name}", text)
            self.assertIn(f"stderr for {name}", text)
            log_text = (self.runner_temp / "rust-checks-logs" / f"{name}.log").read_text(encoding="utf-8")
            self.assertIn(f"stdout for {name}", log_text)
            self.assertIn(f"stderr for {name}", log_text)
        self.assertIn("::endgroup::", text)
        self.assertIn("::error::multiuser-build failed", text)
        self.assertIn("Parallel rust-checks summary:", text)

    def test_parallel_mode_unmounts_first_overlay_if_second_mount_fails(self):
        unmounted = []

        def fake_mount(lower, upper, work, merged):
            if Path(merged).parent.name == "deploy":
                raise subprocess.CalledProcessError(1, ["sudo", "mount"])

        with (
            patch.object(ci_rust_checks, "unmount_overlay", side_effect=lambda path: unmounted.append(Path(path))),
            patch.object(ci_rust_checks, "mount_overlay", side_effect=fake_mount),
        ):
            with self.assertRaises(subprocess.CalledProcessError):
                ci_rust_checks.run(self.root, True, temp_root=self.runner_temp, environment=os.environ.copy())

        clippy_merged = self.runner_temp / "rust-checks-overlays" / "clippy" / "merged"
        deploy_merged = self.runner_temp / "rust-checks-overlays" / "deploy" / "merged"
        self.assertIn(clippy_merged, unmounted)
        self.assertIn(deploy_merged, unmounted)

    def test_parallel_mode_sigterm_kills_process_groups_and_unmounts_overlays(self):
        pids_dir = self.base / "pids"
        pids_dir.mkdir()
        events_file = self.base / "mount-events.jsonl"
        fake_dev = (
            "import json, os, pathlib, subprocess, sys, time\n"
            f"pids_dir = pathlib.Path({str(pids_dir)!r})\n"
            "name = 'clippy' if 'clippy' in sys.argv else 'deploy-' + sys.argv[4]\n"
            "grandchild = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
            "(pids_dir / f'{name}.json').write_text(json.dumps({'pid': os.getpid(), 'grandchild': grandchild.pid}))\n"
            "time.sleep(60)\n"
        )
        write_fake_dev_py(self.root, fake_dev)

        runner_code = (
            "import importlib.util, json, pathlib, sys\n"
            "from unittest.mock import patch\n"
            f"spec = importlib.util.spec_from_file_location('ci_rust_checks', {str(ROOT / 'scripts/ci_rust_checks.py')!r})\n"
            "mod = importlib.util.module_from_spec(spec)\n"
            "spec.loader.exec_module(mod)\n"
            f"events = pathlib.Path({str(events_file)!r})\n"
            "def record(kind, path):\n"
            "    with events.open('a') as f:\n"
            "        f.write(json.dumps([kind, str(path)]) + '\\n')\n"
            "with (\n"
            "    patch.object(mod, 'mount_overlay', side_effect=lambda l, u, w, m: record('mount', m)),\n"
            "    patch.object(mod, 'unmount_overlay', side_effect=lambda m: record('unmount', m)),\n"
            "):\n"
            f"    sys.exit(mod.run(pathlib.Path({str(self.root)!r}), True, temp_root=pathlib.Path({str(self.runner_temp)!r})))\n"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", runner_code],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            self.assertTrue(wait_until(lambda: len(list(pids_dir.glob("*.json"))) == 2))
            spawned = [json.loads(path.read_text(encoding="utf-8")) for path in pids_dir.glob("*.json")]
            proc.send_signal(signal.SIGTERM)
            proc.wait(timeout=10)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            proc.stdout.close()
            proc.stderr.close()
            for item in spawned if "spawned" in locals() else ():
                for pid in (item["pid"], item["grandchild"]):
                    with contextlib.suppress(ProcessLookupError):
                        os.kill(pid, signal.SIGKILL)

        self.assertEqual(proc.returncode, 128 + signal.SIGTERM)
        for item in spawned:
            self.assertTrue(wait_until(lambda p=item["pid"]: not pid_alive(p)))
            self.assertTrue(wait_until(lambda p=item["grandchild"]: not pid_alive(p)))
        self.assertEqual(len(list(pids_dir.glob("*.json"))), 2)

        recorded_events = [tuple(json.loads(line)) for line in events_file.read_text(encoding="utf-8").splitlines()]
        clippy_merged = str(self.runner_temp / "rust-checks-overlays" / "clippy" / "merged")
        deploy_merged = str(self.runner_temp / "rust-checks-overlays" / "deploy" / "merged")
        mount_end = max(index for index, item in enumerate(recorded_events) if item[0] == "mount")
        cleanup_unmounts = recorded_events[mount_end + 1:]
        self.assertEqual(
            cleanup_unmounts,
            [("unmount", clippy_merged), ("unmount", deploy_merged)],
        )

    def test_sequential_mode_sigterm_kills_child_process_group(self):
        pids_dir = self.base / "seq-pids"
        pids_dir.mkdir()
        fake_dev = (
            "import json, os, pathlib, subprocess, sys, time\n"
            f"pids_dir = pathlib.Path({str(pids_dir)!r})\n"
            "grandchild = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
            "(pids_dir / 'child.json').write_text(json.dumps({'pid': os.getpid(), 'grandchild': grandchild.pid}))\n"
            "time.sleep(60)\n"
        )
        write_fake_dev_py(self.root, fake_dev)

        runner_code = (
            "import importlib.util, pathlib, sys\n"
            f"spec = importlib.util.spec_from_file_location('ci_rust_checks', {str(ROOT / 'scripts/ci_rust_checks.py')!r})\n"
            "mod = importlib.util.module_from_spec(spec)\n"
            "spec.loader.exec_module(mod)\n"
            f"sys.exit(mod.run(pathlib.Path({str(self.root)!r}), False))\n"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", runner_code],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        spawned = None
        try:
            self.assertTrue(wait_until(lambda: (pids_dir / "child.json").is_file()))
            spawned = json.loads((pids_dir / "child.json").read_text(encoding="utf-8"))
            proc.send_signal(signal.SIGTERM)
            proc.wait(timeout=10)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            proc.stdout.close()
            proc.stderr.close()
            if spawned is not None:
                for pid in (spawned["pid"], spawned["grandchild"]):
                    with contextlib.suppress(ProcessLookupError):
                        os.kill(pid, signal.SIGKILL)

        self.assertEqual(proc.returncode, 128 + signal.SIGTERM)
        self.assertTrue(wait_until(lambda: not pid_alive(spawned["pid"])))
        self.assertTrue(wait_until(lambda: not pid_alive(spawned["grandchild"])))

    def test_overlay_helpers_invoke_expected_mount_and_umount_commands(self):
        commands = []

        def fake_run(args, **kwargs):
            commands.append((args, kwargs))
            if args[:2] == ["sudo", "umount"] and "-l" not in args:
                return subprocess.CompletedProcess(args, 1)
            return subprocess.CompletedProcess(args, 0)

        with patch.object(ci_rust_checks.subprocess, "run", side_effect=fake_run):
            ci_rust_checks.mount_overlay(Path("/lower"), Path("/upper"), Path("/work"), Path("/merged"))
            self.assertTrue(ci_rust_checks.is_mountpoint(Path("/merged")))
            ci_rust_checks.unmount_overlay(Path("/merged"))

        self.assertEqual(
            commands[0][0],
            ["sudo", "mount", "-t", "overlay", "overlay", "-o", "lowerdir=/lower,upperdir=/upper,workdir=/work", "/merged"],
        )
        self.assertTrue(commands[0][1]["check"])
        self.assertEqual(commands[1][0], ["mountpoint", "-q", "/merged"])
        self.assertEqual(commands[2][0], ["mountpoint", "-q", "/merged"])
        self.assertEqual(commands[3][0], ["sudo", "umount", "/merged"])
        self.assertEqual(commands[4][0], ["sudo", "umount", "-l", "/merged"])


if __name__ == "__main__":
    unittest.main()
