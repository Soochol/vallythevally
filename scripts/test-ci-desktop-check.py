import contextlib
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("ci_desktop_check", ROOT / "scripts/ci_desktop_check.py")
ci_desktop_check = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci_desktop_check)


class CiDesktopCheckTest(unittest.TestCase):
    def setUp(self):
        scratch = ROOT / "target/ci-desktop-check-tests"
        scratch.mkdir(parents=True, exist_ok=True)
        self.tempdir = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(self.tempdir.cleanup)
        self.root = Path(self.tempdir.name)
        self.deps = self.root / "desktop" / "src-tauri" / "target" / "debug" / "deps"
        self.deps.mkdir(parents=True)

    def create_cached_sys_crates(self, *, omit=None):
        for prefix in ("libwebkit2gtk_sys-111.rlib", "libgtk_sys-222.rlib", "libsoup3_sys-333.rlib"):
            if omit and prefix.startswith(omit):
                continue
            (self.deps / prefix).write_bytes(b"rlib")

    def test_prepare_warm_skips_only_when_cache_hit_and_all_sys_crates_present(self):
        self.create_cached_sys_crates()
        output = io.StringIO()
        with (
            patch.object(ci_desktop_check, "install_tauri_deps", side_effect=AssertionError("unexpected apt")),
            contextlib.redirect_stdout(output),
        ):
            rc = ci_desktop_check.prepare(self.root, True)
        self.assertEqual(rc, 0)
        self.assertIn("Cached Tauri sys crates present; skipping apt-get", output.getvalue())

    def test_prepare_cold_or_incomplete_sys_crates_runs_install(self):
        self.create_cached_sys_crates()
        calls = []
        with patch.object(ci_desktop_check, "install_tauri_deps", side_effect=lambda: calls.append("install")):
            self.assertEqual(ci_desktop_check.prepare(self.root, False), 0)
        self.assertEqual(calls, ["install"])

        for missing_prefix in ("libwebkit2gtk_sys", "libgtk_sys", "libsoup3_sys"):
            with self.subTest(missing=missing_prefix):
                for existing in self.deps.iterdir():
                    existing.unlink()
                self.create_cached_sys_crates(omit=missing_prefix)
                sub_calls = []
                with patch.object(ci_desktop_check, "install_tauri_deps", side_effect=lambda: sub_calls.append("install")):
                    self.assertEqual(ci_desktop_check.prepare(self.root, True), 0)
                self.assertEqual(sub_calls, ["install"])

    def test_install_tauri_deps_drops_no_upgrade_and_installs_all_packages(self):
        commands = []
        with patch.object(ci_desktop_check.subprocess, "run", side_effect=lambda cmd, **kw: commands.append((cmd, kw)) or subprocess.CompletedProcess(cmd, 0)):
            ci_desktop_check.install_tauri_deps()
        self.assertEqual(len(commands), 2)
        self.assertEqual(
            commands[0][0],
            ["sudo", "env", "DEBIAN_FRONTEND=noninteractive", "NEEDRESTART_MODE=l", "apt-get", "update"],
        )
        self.assertEqual(
            commands[1][0],
            [
                "sudo",
                "env",
                "DEBIAN_FRONTEND=noninteractive",
                "NEEDRESTART_MODE=l",
                "apt-get",
                "install",
                "-y",
                "--no-install-recommends",
                *ci_desktop_check.TAURI_APT_PACKAGES,
            ],
        )
        self.assertNotIn("--no-upgrade", commands[1][0])
        self.assertTrue(commands[0][1]["check"])
        self.assertTrue(commands[1][1]["check"])

    def test_missing_tauri_packages_checks_every_package_in_list(self):
        def fake_dpkg(cmd, **kwargs):
            pkg = cmd[-1]
            if pkg == "libssl-dev":
                return subprocess.CompletedProcess(cmd, 1, stdout="")
            if pkg == "pkg-config":
                return subprocess.CompletedProcess(cmd, 0, stdout="deinstall ok config-files")
            return subprocess.CompletedProcess(cmd, 0, stdout="install ok installed")

        seen = []

        def recording_dpkg(cmd, **kwargs):
            seen.append(cmd)
            return fake_dpkg(cmd, **kwargs)

        with patch.object(ci_desktop_check.subprocess, "run", side_effect=recording_dpkg):
            missing = ci_desktop_check.missing_tauri_packages()

        self.assertEqual(missing, ["libssl-dev", "pkg-config"])
        self.assertEqual([cmd[-1] for cmd in seen], list(ci_desktop_check.TAURI_APT_PACKAGES))

    def test_check_direct_pass_stops_sccache_without_apt(self):
        events = []

        def fake_cargo(desktop_dir, *, capture=False):
            events.append(("cargo", desktop_dir, capture))
            return 0, "Finished dev profile\n"

        with (
            patch.object(ci_desktop_check, "run_cargo_check", side_effect=fake_cargo),
            patch.object(ci_desktop_check, "missing_tauri_packages", side_effect=AssertionError("unexpected dpkg")),
            patch.object(ci_desktop_check, "install_tauri_deps", side_effect=AssertionError("unexpected apt")),
            patch.object(ci_desktop_check, "stop_sccache_server", side_effect=lambda: events.append(("sccache-stop",))),
        ):
            rc = ci_desktop_check.check(self.root)

        self.assertEqual(rc, 0)
        self.assertEqual(
            events,
            [("cargo", self.root / "desktop" / "src-tauri", True), ("sccache-stop",)],
        )

    def test_check_normal_compile_error_does_not_retry_or_install_apt(self):
        events = []

        def fake_cargo(desktop_dir, *, capture=False):
            events.append(("cargo", capture))
            return 101, "error[E0308]: mismatched types\n"

        with (
            patch.object(ci_desktop_check, "run_cargo_check", side_effect=fake_cargo),
            patch.object(ci_desktop_check, "missing_tauri_packages", side_effect=AssertionError("unexpected dpkg")),
            patch.object(ci_desktop_check, "install_tauri_deps", side_effect=AssertionError("unexpected apt")),
            patch.object(ci_desktop_check, "stop_sccache_server", side_effect=lambda: events.append(("sccache-stop",))),
        ):
            rc = ci_desktop_check.check(self.root)

        self.assertEqual(rc, 101)
        self.assertEqual(events, [("cargo", True), ("sccache-stop",)])

    def test_check_custom_build_failure_with_missing_pkg_installs_and_retries(self):
        events = []

        def fake_cargo(desktop_dir, *, capture=False):
            events.append(("cargo", capture))
            if capture:
                return 101, "error: failed to run custom build command for `webkit2gtk-sys v2.0.0`\n"
            return 0, ""

        with (
            patch.object(ci_desktop_check, "run_cargo_check", side_effect=fake_cargo),
            patch.object(ci_desktop_check, "missing_tauri_packages", return_value=["libssl-dev"]),
            patch.object(ci_desktop_check, "install_tauri_deps", side_effect=lambda: events.append(("apt",))),
            patch.object(ci_desktop_check, "stop_sccache_server", side_effect=lambda: events.append(("sccache-stop",))),
        ):
            rc = ci_desktop_check.check(self.root)

        self.assertEqual(rc, 0)
        self.assertEqual(events, [("cargo", True), ("apt",), ("cargo", False), ("sccache-stop",)])

    def test_check_custom_build_failure_with_all_packages_installed_does_not_retry(self):
        events = []

        def fake_cargo(desktop_dir, *, capture=False):
            events.append(("cargo", capture))
            return 101, "error: failed to run custom build command for `tauri-build v2.0.0`\n"

        with (
            patch.object(ci_desktop_check, "run_cargo_check", side_effect=fake_cargo),
            patch.object(ci_desktop_check, "missing_tauri_packages", return_value=[]),
            patch.object(ci_desktop_check, "install_tauri_deps", side_effect=AssertionError("unexpected apt")),
            patch.object(ci_desktop_check, "stop_sccache_server", side_effect=lambda: events.append(("sccache-stop",))),
        ):
            rc = ci_desktop_check.check(self.root)

        self.assertEqual(rc, 101)
        self.assertEqual(events, [("cargo", True), ("sccache-stop",)])

    def test_check_stops_sccache_ignoring_missing_binary_and_on_apt_failure(self):
        with patch.object(ci_desktop_check.subprocess, "run", side_effect=FileNotFoundError("sccache")):
            ci_desktop_check.stop_sccache_server()

        stopped = []
        with (
            patch.object(
                ci_desktop_check,
                "run_cargo_check",
                return_value=(101, "error: failed to run custom build command for `webkit2gtk-sys`\n"),
            ),
            patch.object(ci_desktop_check, "missing_tauri_packages", return_value=["libwebkit2gtk-4.1-dev"]),
            patch.object(ci_desktop_check, "install_tauri_deps", side_effect=subprocess.CalledProcessError(100, ["apt-get"])),
            patch.object(ci_desktop_check, "stop_sccache_server", side_effect=lambda: stopped.append(True)),
        ):
            with self.assertRaises(subprocess.CalledProcessError):
                ci_desktop_check.check(self.root)
        self.assertEqual(stopped, [True])

    def test_run_cargo_check_streams_live_output_while_capturing_and_cli_reads_env(self):
        fake_bin = self.root / "fake-bin"
        fake_bin.mkdir()
        fake_cargo = fake_bin / "cargo"
        fake_cargo.write_text(
            f"#!{sys.executable}\n"
            "import sys\n"
            "print('line-one-stdout', flush=True)\n"
            "print('line-two-stderr', file=sys.stderr, flush=True)\n"
            "sys.exit(0)\n",
            encoding="utf-8",
        )
        fake_cargo.chmod(0o755)
        streamed = io.StringIO()
        with (
            patch.dict(os.environ, {"PATH": f"{fake_bin}:{os.environ.get('PATH', '')}"}, clear=False),
            contextlib.redirect_stdout(streamed),
        ):
            rc, captured = ci_desktop_check.run_cargo_check(self.deps, capture=True)
        self.assertEqual(rc, 0)
        self.assertIn("line-one-stdout", captured)
        self.assertIn("line-two-stderr", captured)
        self.assertEqual(streamed.getvalue(), captured)

        recorded = []
        with patch.dict(os.environ, {ci_desktop_check.CACHE_HIT_ENV: "true"}, clear=False):
            with patch.object(ci_desktop_check, "prepare", side_effect=lambda root, hit: recorded.append(hit) or 0):
                self.assertEqual(ci_desktop_check.main(["prepare"]), 0)
                self.assertEqual(ci_desktop_check.main(["prepare", "--cache-hit", "false"]), 0)
        self.assertEqual(recorded, [True, False])


if __name__ == "__main__":
    unittest.main()
