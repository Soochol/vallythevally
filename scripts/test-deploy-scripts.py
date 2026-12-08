import fcntl
import gzip
import http.client
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import ssl
import stat
import subprocess
import tempfile
import threading
import time
import unittest


DEPLOY = Path(__file__).resolve().parent.parent / "deploy"
SCRIPTS = ["server-build", "server-install", "web-build", "backup", "restart", "collector-build", "collector-install", "collector-restart"]
AUTO_INSTALL_UNITS = (
    "vally-collector.service",
    "vally-collector-alert.service",
    "vally-history.service",
)
PREREQ_UNITS = (
    "vally-financials.service",
    "vally-screener.service",
    "vally-etf.service",
    "vally-collector-alert-watch.service",
)
COLLECTOR_UNITS = AUTO_INSTALL_UNITS + PREREQ_UNITS
ENABLEABLE_AUTO_INSTALL_UNITS = (
    "vally-collector.service",
    "vally-history.service",
)


def write_stub(folder, name, body):
    path = folder / name
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


class DeployScriptCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "checkout"
        self.stubs = Path(self.temp.name) / "stubs"
        self.calls = Path(self.temp.name) / "calls"
        self.stubs.mkdir()
        shutil.copytree(DEPLOY, self.root / "deploy", ignore=shutil.ignore_patterns("systemd"))
        (self.root / "web").mkdir()
        self.git("init", "-q")
        self.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base")
        self.head = self.git("rev-parse", "HEAD").stdout.strip()

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True, text=True)

    def stub_recording(self, name, extra=""):
        write_stub(self.stubs, name, f'echo "{name} $* jobs=${{CARGO_BUILD_JOBS:-}} cwd=$(pwd)" >> "{self.calls}"\n{extra}')

    def recorded(self):
        return self.calls.read_text().splitlines() if self.calls.exists() else []

    def run_script(self, name, *arguments, **env):
        full = {key: value for key, value in os.environ.items() if not key.startswith(("VALLY_", "ORCH_DEPLOY_"))}
        full["HOME"] = self.temp.name
        full["PATH"] = f"{self.stubs}:{full['PATH']}"
        full.update(env)
        return subprocess.run([str(self.root / "deploy" / name), *arguments], cwd="/", env=full, capture_output=True, text=True, timeout=60)


class ServerBuildTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.stub_recording("cargo")

    def test_calls_cargo_release_build_with_job_count_from_checkout_root(self):
        result = self.run_script("server-build", VALLY_BUILD_JOBS="3", VALLY_CARGO_BIN=str(self.stubs))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded(), [f"cargo build --locked --release -p server jobs=3 cwd={self.root.resolve()}"])

    def test_defaults_to_four_jobs(self):
        result = self.run_script("server-build", VALLY_CARGO_BIN=str(self.stubs))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("jobs=4", self.recorded()[0])

    def test_matching_target_sha_builds(self):
        result = self.run_script("server-build", VALLY_CARGO_BIN=str(self.stubs), ORCH_DEPLOY_SHA=self.head)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.recorded()), 1)

    def test_different_target_sha_fails_without_calling_cargo(self):
        result = self.run_script("server-build", VALLY_CARGO_BIN=str(self.stubs), ORCH_DEPLOY_SHA="0" * 40)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(self.head, result.stderr)
        self.assertEqual(self.recorded(), [])


class ServerInstallTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        shutil.copytree(DEPLOY / "systemd", self.root / "deploy" / "systemd")
        self.units = Path(self.temp.name) / "units"
        self.units.mkdir()
        self.state = Path(self.temp.name) / "systemd-state"
        self.state.mkdir()
        write_stub(self.stubs, "systemctl", f"""echo "systemctl $*" >> "{self.calls}"
case "$2" in
    daemon-reload) [ ! -e "{self.state}/reload-fails" ] ;;
esac
""")

    def install(self, **env):
        return self.run_script("server-install", VALLY_SYSTEMD_USER_DIR=str(self.units), **env)

    def repo_unit_text(self):
        return (self.root / "deploy/systemd/vally-server.service").read_text()

    def test_skips_when_server_unit_is_not_installed(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("설치 안 됨, 건너뜀", result.stdout)
        self.assertFalse((self.units / "vally-server.service").exists())
        self.assertEqual(self.recorded(), [])

    def test_replaces_changed_unit_with_mode_644_and_runs_daemon_reload(self):
        (self.root / "deploy/systemd/vally-server.service").chmod(0o755)
        target = self.units / "vally-server.service"
        target.write_text("[Service]\nEnvironment=VALLY_DB_PATH=%h/vally-data/server/vally.db\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(target.read_text(), self.repo_unit_text())
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o644)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_unchanged_unit_keeps_inode_and_skips_daemon_reload(self):
        target = self.units / "vally-server.service"
        target.write_text(self.repo_unit_text())
        before_inode = target.stat().st_ino
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(target.stat().st_ino, before_inode)
        self.assertEqual(self.recorded(), [])

    def test_refuses_to_overwrite_uncovered_host_env_keys_without_printing_values(self):
        original = self.repo_unit_text().replace(
            "ExecStart=",
            "Environment=VALLY_TAILNET_HOSTS=secret-host.ts.net\nExecStart=",
        )
        target = self.units / "vally-server.service"
        target.write_text(original)
        result = self.install()
        self.assertEqual(result.returncode, 2)
        self.assertIn("VALLY_TAILNET_HOSTS", result.stderr)
        self.assertNotIn("secret-host.ts.net", result.stderr)
        self.assertIn("vally-server.service.d/host.conf", result.stderr)
        self.assertEqual(target.read_text(), original)
        self.assertEqual(self.recorded(), [])

    def test_replaces_unit_when_host_env_keys_are_covered_by_dropin_conf(self):
        original = self.repo_unit_text().replace(
            "ExecStart=",
            "Environment=VALLY_TAILNET_HOSTS=server.tailnet.ts.net\nExecStart=",
        )
        target = self.units / "vally-server.service"
        target.write_text(original)
        dropin_dir = self.units / "vally-server.service.d"
        dropin_dir.mkdir()
        (dropin_dir / "host.conf").write_text("[Service]\nEnvironment=VALLY_TAILNET_HOSTS=server.tailnet.ts.net\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(target.read_text(), self.repo_unit_text())
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_commented_dropin_line_does_not_cover_host_env_key(self):
        original = self.repo_unit_text().replace(
            "ExecStart=",
            "Environment=VALLY_TAILNET_HOSTS=server.tailnet.ts.net\nExecStart=",
        )
        target = self.units / "vally-server.service"
        target.write_text(original)
        dropin_dir = self.units / "vally-server.service.d"
        dropin_dir.mkdir()
        (dropin_dir / "host.conf").write_text("[Service]\n# Environment=VALLY_TAILNET_HOSTS=server.tailnet.ts.net\n")
        result = self.install()
        self.assertEqual(result.returncode, 2)
        self.assertIn("VALLY_TAILNET_HOSTS", result.stderr)
        self.assertEqual(target.read_text(), original)
        self.assertEqual(self.recorded(), [])

    def test_quoted_and_multi_pair_environment_lines_are_checked(self):
        original = self.repo_unit_text().replace(
            "ExecStart=",
            'Environment="VALLY_TAILNET_HOSTS=server.tailnet.ts.net" "VALLY_SHARED_DATA_DIR=/srv/shared"\nExecStart=',
        )
        target = self.units / "vally-server.service"
        target.write_text(original)
        dropin_dir = self.units / "vally-server.service.d"
        dropin_dir.mkdir()
        (dropin_dir / "10-host.conf").write_text("[Service]\nEnvironment=VALLY_TAILNET_HOSTS=server.tailnet.ts.net\n")
        blocked = self.install()
        self.assertEqual(blocked.returncode, 2)
        self.assertIn("VALLY_SHARED_DATA_DIR", blocked.stderr)
        self.assertNotIn("VALLY_TAILNET_HOSTS", blocked.stderr)
        (dropin_dir / "20-shared.conf").write_text('[Service]\nEnvironment="VALLY_SHARED_DATA_DIR=/srv/shared"\n')
        allowed = self.install()
        self.assertEqual(allowed.returncode, 0, allowed.stderr)
        self.assertEqual(target.read_text(), self.repo_unit_text())

    def test_preserves_symlink_and_updates_target(self):
        elsewhere = Path(self.temp.name) / "dotfiles"
        elsewhere.mkdir()
        (elsewhere / "vally-server.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-server.service").symlink_to(elsewhere / "vally-server.service")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.units / "vally-server.service").is_symlink())
        self.assertEqual((elsewhere / "vally-server.service").read_text(), self.repo_unit_text())
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_unresolvable_symlink_fails_without_replacing(self):
        elsewhere = Path(self.temp.name) / "dotfiles"
        elsewhere.mkdir()
        (elsewhere / "vally-server.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-server.service").symlink_to(elsewhere / "vally-server.service")
        write_stub(self.stubs, "readlink", '[ "$1" = -f ] && exit 1\nexec /usr/bin/readlink "$@"\n')
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("심볼릭 링크를 풀지 못해", result.stderr)
        self.assertTrue((self.units / "vally-server.service").is_symlink())
        self.assertEqual((elsewhere / "vally-server.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual(self.recorded(), [])

    def test_failed_daemon_reload_is_retried_on_next_run(self):
        target = self.units / "vally-server.service"
        target.write_text("[Service]\nExecStart=/old\n")
        (self.state / "reload-fails").write_text("")
        failed = self.install()
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(target.read_text(), self.repo_unit_text())
        (self.state / "reload-fails").unlink()
        retried = self.install()
        self.assertEqual(retried.returncode, 0, retried.stderr)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload", "systemctl --user daemon-reload"])
        third = self.install()
        self.assertEqual(third.returncode, 0, third.stderr)
        self.assertEqual(len(self.recorded()), 2)

    def test_runs_without_home_when_systemd_user_dir_is_given(self):
        target = self.units / "vally-server.service"
        target.write_text("[Service]\nExecStart=/old\n")
        full = {key: value for key, value in os.environ.items() if not key.startswith(("VALLY_", "ORCH_DEPLOY_", "HOME"))}
        full["PATH"] = f"{self.stubs}:{full['PATH']}"
        full["VALLY_SYSTEMD_USER_DIR"] = str(self.units)
        result = subprocess.run([str(self.root / "deploy/server-install")], cwd="/", env=full, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(target.read_text(), self.repo_unit_text())


class FakeCollectorHost(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.state = Path(self.temp.name) / "systemd-state"
        self.state.mkdir()
        self.verdict = Path(self.temp.name) / "verdict"
        write_stub(self.stubs, "sleep", "exit 0\n")
        write_stub(self.stubs, "collector", self.collector_body("stub collector"))
        write_stub(self.stubs, "systemctl", f"""echo "systemctl $*" >> "{self.calls}"
case "$2" in
    stop) rm -f "{self.state}/$3"; exit 0 ;;
    restart) [ -z "${{VALLY_COLLECTOR_BIN:-}}" ] || cp "$VALLY_COLLECTOR_BIN" "{self.state}/binary-at-restart"; exit "${{FAKE_RESTART_EXIT:-0}}" ;;
    is-active) [ ! -e "{self.state}/inactive" ] ;;
    daemon-reload) [ ! -e "{self.state}/reload-fails" ] ;;
    enable) [ ! -e "{self.state}/enable-fails" ] && [ ! -e "{self.state}/enable-fails-$3" ] ;;
esac
""")
        write_stub(self.stubs, "systemd-run", f"""echo "systemd-run $*" >> "{self.calls}"
for argument in "$@"; do
    case "$argument" in --unit=*) unit="${{argument#--unit=}}" ;; esac
done
if [ -e "{self.state}/$unit.timer" ]; then echo "Unit $unit.service already exists" >&2; exit 1; fi
echo "$*" > "{self.state}/$unit.timer"
""")

    def collector_body(self, version, record=True):
        recording = f'echo "collector $*" >> "{self.calls}"\n' if record else ""
        return f'{recording}cat "{self.verdict}"\nexit "${{FAKE_VERDICT_EXIT:-0}}"\n# {version}\n'

    def say(self, verdict):
        self.verdict.write_text(verdict + "\n")

    def reservations(self):
        return sorted(path.name for path in self.state.glob("*.timer"))


class CollectorBuildTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.stub_recording("cargo")

    def test_builds_only_the_collector_release_from_checkout_root(self):
        result = self.run_script("collector-build", VALLY_BUILD_JOBS="3", VALLY_CARGO_BIN=str(self.stubs))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded(), [f"cargo build --locked --release -p collector jobs=3 cwd={self.root.resolve()}"])

    def test_the_build_runs_under_the_shared_compile_lock(self):
        write_stub(self.stubs, "flock", f'echo "flock $1" >> "{self.calls}"\nshift\nexec "$@"\n')
        result = self.run_script("collector-build", VALLY_CARGO_BIN=str(self.stubs))
        self.assertEqual(result.returncode, 0, result.stderr)
        lock = self.root.resolve() / ".git" / "compile.lock"
        self.assertEqual(self.recorded(), [f"flock {lock}", f"cargo build --locked --release -p collector jobs=4 cwd={self.root.resolve()}"])

    def test_matching_target_sha_builds(self):
        result = self.run_script("collector-build", VALLY_CARGO_BIN=str(self.stubs), ORCH_DEPLOY_SHA=self.head)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.recorded()), 1)

    def test_different_target_sha_fails_without_calling_cargo(self):
        result = self.run_script("collector-build", VALLY_CARGO_BIN=str(self.stubs), ORCH_DEPLOY_SHA="0" * 40)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(self.head, result.stderr)
        self.assertEqual(self.recorded(), [])


class CollectorInstallTest(FakeCollectorHost):
    def setUp(self):
        super().setUp()
        shutil.copytree(DEPLOY / "systemd", self.root / "deploy" / "systemd")
        release = self.root / "target/release"
        release.mkdir(parents=True)
        self.built = release / "collector"
        self.build("new collector")
        self.bin = Path(self.temp.name) / "bin"
        self.units = Path(self.temp.name) / "units"
        self.bin.mkdir()
        self.units.mkdir()
        self.say("now\t지금은 수집 시간 밖이다")

    def script_text(self, version):
        return "#!/bin/sh\n" + self.collector_body(version, record=False)

    def build(self, version):
        self.built.write_text(self.script_text(version))
        self.built.chmod(0o755)

    def install_collector(self, version="old collector"):
        target = self.bin / "collector"
        target.write_text(self.script_text(version))
        target.chmod(0o755)
        return target

    def install(self, **env):
        return self.run_script("collector-install", VALLY_COLLECTOR_BIN_DIR=str(self.bin), VALLY_SYSTEMD_USER_DIR=str(self.units), **env)

    def install_units_like_repo(self, *names):
        for name in names:
            shutil.copy(DEPLOY / "systemd" / name, self.units / name)

    def install_all_units_like_repo(self):
        self.install_units_like_repo(*COLLECTOR_UNITS)

    def install_everything_old(self):
        self.install_collector()
        (self.bin / "vally-collector-alert-telegram").write_text("old alert\n")
        (self.bin / "vally-collector-alert-telegram").chmod(0o755)
        for name in COLLECTOR_UNITS:
            (self.units / name).write_text("[Service]\nExecStart=/old\n")

    def names(self, folder):
        return sorted(path.name for path in folder.iterdir() if not path.name.startswith("."))

    def inodes(self):
        return {path.name: path.stat().st_ino for path in [*self.bin.iterdir(), *self.units.iterdir()] if not path.name.startswith(".")}

    def test_missing_build_fails_without_touching_anything(self):
        self.built.unlink()
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("collector-build", result.stderr)
        self.assertEqual(list(self.bin.iterdir()), [])

    def test_outside_collection_hours_replaces_the_executable_by_rename_so_a_running_copy_keeps_its_file(self):
        target = self.install_collector()
        old_inode = target.stat().st_ino
        with open(target, "rb") as running:
            result = self.install()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(running.read(), self.script_text("old collector").encode())
        self.assertEqual(target.read_text(), self.script_text("new collector"))
        self.assertNotEqual(target.stat().st_ino, old_inode)
        self.assertTrue(target.stat().st_mode & stat.S_IXUSR)
        self.assertEqual(self.names(self.bin), ["collector", "vally-collector-restart"])

    def test_installs_the_executable_when_none_is_there_yet_even_inside_collection_hours(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.bin / "collector").read_text(), self.script_text("new collector"))
        self.assertEqual(self.names(self.bin), ["collector", "vally-collector-restart"])

    def test_the_window_is_asked_of_the_new_build_with_the_installed_settings(self):
        self.install_collector()
        write_stub(self.stubs, "collector", "exit 99\n")
        recording = self.root / "target/release/collector"
        recording.write_text(f'#!/bin/sh\necho "built $*" >> "{self.calls}"\ncat "{self.verdict}"\n')
        result = self.install(VALLY_DATA="/data/hoga", VALLY_COLLECTOR_FINALIZE_MINUTES="45", VALLY_COLLECTOR_SCHEDULE_ARGS="--close-at 18:00")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded()[0], "built restart-window --data /data/hoga --finalize-allowance-minutes 45 --close-at 18:00")

    def test_unchanged_files_are_left_alone_and_daemon_reload_is_not_called(self):
        self.install_all_units_like_repo()
        shutil.copy(DEPLOY / "systemd/vally-collector-alert-telegram", self.bin / "vally-collector-alert-telegram")
        shutil.copy(self.built, self.bin / "collector")
        shutil.copy(DEPLOY / "collector-restart", self.bin / "vally-collector-restart")
        inodes = self.inodes()
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(inodes, self.inodes())
        self.assertEqual(self.recorded(), [])

    def test_a_changed_unit_is_replaced_and_daemon_reload_runs_once(self):
        self.install_collector()
        self.install_all_units_like_repo()
        (self.units / "vally-collector.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-collector-alert.service").write_text("[Service]\nExecStart=/old\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in COLLECTOR_UNITS:
            self.assertEqual((self.units / name).read_text(), (DEPLOY / "systemd" / name).read_text())
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])
        self.assertEqual(self.names(self.units), sorted(COLLECTOR_UNITS))

    def test_one_changed_unit_among_unchanged_ones_still_reloads(self):
        self.install_all_units_like_repo()
        (self.units / "vally-collector-alert.service").write_text("[Service]\nExecStart=/old\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_the_financials_unit_is_replaced_when_it_is_already_installed(self):
        self.install_collector()
        self.install_all_units_like_repo()
        (self.units / "vally-financials.service").write_text("[Service]\nExecStart=/old\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.units / "vally-financials.service").read_text(), (DEPLOY / "systemd/vally-financials.service").read_text())
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_uninstalled_history_unit_is_first_installed_and_enabled_once(self):
        self.install_collector()
        self.install_units_like_repo("vally-collector.service", "vally-collector-alert.service", "vally-financials.service", "vally-screener.service")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = self.units / "vally-history.service"
        self.assertEqual(installed.read_text(), (DEPLOY / "systemd/vally-history.service").read_text())
        self.assertEqual(stat.S_IMODE(installed.stat().st_mode), 0o644)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload", "systemctl --user enable vally-history.service"])
        again = self.install()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload", "systemctl --user enable vally-history.service"])

    def test_fresh_host_installs_only_prereq_free_collector_units_and_leaves_server_and_prereq_units_alone(self):
        (self.units / "vally-server.service").write_text("server pc version\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.names(self.units), sorted([*AUTO_INSTALL_UNITS, "vally-server.service"]))
        self.assertEqual((self.units / "vally-server.service").read_text(), "server pc version\n")
        for name in AUTO_INSTALL_UNITS:
            self.assertEqual((self.units / name).read_text(), (DEPLOY / "systemd" / name).read_text())
            self.assertEqual(stat.S_IMODE((self.units / name).stat().st_mode), 0o644, name)
        for name in PREREQ_UNITS:
            self.assertFalse((self.units / name).exists(), name)
            self.assertFalse((self.units / f"{name}.next").exists(), name)
        self.assertEqual(
            self.recorded(),
            ["systemctl --user daemon-reload", *(f"systemctl --user enable {name}" for name in ENABLEABLE_AUTO_INSTALL_UNITS)],
        )
        self.assertFalse((self.bin / "vally-collector-alert-telegram").exists())

    def test_masked_unit_is_skipped_without_failing_or_enabling(self):
        self.install_collector()
        self.install_units_like_repo("vally-collector.service", "vally-collector-alert.service")
        masked = self.units / "vally-history.service"
        masked.symlink_to("/dev/null")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("마스크됨, 건너뜀", result.stdout)
        self.assertTrue(masked.is_symlink())
        self.assertEqual(os.readlink(masked), "/dev/null")
        self.assertFalse((self.units / "vally-history.service.next").exists())
        self.assertEqual(self.recorded(), [])

    def test_mid_install_failure_leaves_no_partial_next_files(self):
        self.install_collector()
        elsewhere = Path(self.temp.name) / "dotfiles"
        elsewhere.mkdir()
        (elsewhere / "vally-history.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-history.service").symlink_to(elsewhere / "vally-history.service")
        write_stub(self.stubs, "readlink", '[ "$1" = -f ] && exit 1\nexec /usr/bin/readlink "$@"\n')
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual([p.name for p in self.bin.glob("*.next*")], [])
        self.assertEqual([p.name for p in self.units.glob("*.next*")], [])
        self.assertEqual(self.recorded(), [])

    def test_enable_failure_rolls_back_and_reloads_systemd_and_retries_cleanly(self):
        self.install_collector()
        self.install_units_like_repo("vally-collector-alert.service")
        (self.state / "enable-fails-vally-history.service").write_text("")
        failed = self.install()
        self.assertNotEqual(failed.returncode, 0)
        self.assertFalse((self.units / "vally-collector.service").exists())
        self.assertFalse((self.units / "vally-history.service").exists())
        self.assertTrue((self.units / "vally-collector.service.next").exists())
        self.assertTrue((self.units / "vally-history.service.next").exists())
        self.assertFalse((self.units / ".vally-collector-install-verdict").exists())
        self.assertFalse((self.units / ".vally-collector-reload-pending").exists())
        self.assertFalse((self.units / ".vally-collector-start-pending").exists())
        self.assertEqual(
            self.recorded(),
            [
                "systemctl --user daemon-reload",
                "systemctl --user enable vally-collector.service",
                "systemctl --user enable vally-history.service",
                "systemctl --user disable vally-collector.service",
                "systemctl --user daemon-reload",
            ],
        )
        (self.state / "enable-fails-vally-history.service").unlink()
        retried = self.install()
        self.assertEqual(retried.returncode, 0, retried.stderr)
        self.assertEqual((self.units / "vally-collector.service").read_text(), (DEPLOY / "systemd/vally-collector.service").read_text())
        self.assertEqual((self.units / "vally-history.service").read_text(), (DEPLOY / "systemd/vally-history.service").read_text())
        self.assertEqual([p.name for p in self.units.glob("*.next")], [])
        self.assertEqual(self.recorded()[-2:], ["systemctl --user enable vally-collector.service", "systemctl --user enable vally-history.service"])

    def test_alert_script_is_replaced_only_when_it_is_already_installed(self):
        self.install_all_units_like_repo()
        target = self.bin / "vally-collector-alert-telegram"
        target.write_text("old\n")
        target.chmod(0o755)
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(target.read_text(), (DEPLOY / "systemd/vally-collector-alert-telegram").read_text())
        self.assertTrue(target.stat().st_mode & stat.S_IXUSR)
        self.assertEqual(self.recorded(), [])

    def test_inside_collection_hours_only_puts_the_new_files_beside_the_running_ones(self):
        self.install_everything_old()
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.bin / "collector").read_text(), self.script_text("old collector"))
        self.assertEqual((self.bin / "collector.next").read_text(), self.script_text("new collector"))
        self.assertEqual((self.bin / "vally-collector-alert-telegram").read_text(), "old alert\n")
        self.assertEqual((self.bin / "vally-collector-alert-telegram.next").read_text(), (DEPLOY / "systemd/vally-collector-alert-telegram").read_text())
        for name in ["vally-collector.service", "vally-collector-alert.service"]:
            self.assertEqual((self.units / name).read_text(), "[Service]\nExecStart=/old\n")
            self.assertEqual((self.units / f"{name}.next").read_text(), (DEPLOY / "systemd" / name).read_text())
        self.assertEqual(stat.S_IMODE((self.bin / "collector.next").stat().st_mode), 0o755)
        self.assertEqual(self.recorded(), [])
        self.assertIn("옆 자리", result.stdout)

    def test_two_deploys_in_one_day_leave_one_pending_copy_of_the_last_build(self):
        self.install_everything_old()
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        self.install()
        self.build("newer collector")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.names(self.bin), ["collector", "collector.next", "vally-collector-alert-telegram", "vally-collector-alert-telegram.next", "vally-collector-restart.next"])
        self.assertEqual((self.bin / "collector.next").read_text(), self.script_text("newer collector"))
        self.assertEqual((self.bin / "collector").read_text(), self.script_text("old collector"))

    def test_a_deploy_equal_to_the_running_file_drops_a_stale_pending_copy(self):
        self.install_collector()
        (self.bin / "collector.next").write_text("stale")
        self.build("old collector")
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.names(self.bin), ["collector", "vally-collector-restart.next"])

    def test_outside_collection_hours_removes_a_stale_pending_copy_by_installing_over_it(self):
        self.install_collector()
        (self.bin / "collector.next").write_text("stale")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.names(self.bin), ["collector", "vally-collector-restart"])
        self.assertEqual((self.bin / "collector").read_text(), self.script_text("new collector"))

    def test_a_window_check_that_fails_leaves_the_running_files_alone(self):
        self.install_collector()
        result = self.install(FAKE_VERDICT_EXIT="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("판정하지 못해", result.stderr)
        self.assertEqual((self.bin / "collector").read_text(), self.script_text("old collector"))
        self.assertEqual((self.bin / "collector.next").read_text(), self.script_text("new collector"))

    def test_a_symlinked_unit_keeps_its_link_when_it_is_replaced(self):
        self.install_collector()
        self.install_units_like_repo(*(name for name in COLLECTOR_UNITS if name != "vally-collector.service"))
        elsewhere = Path(self.temp.name) / "dotfiles"
        elsewhere.mkdir()
        (elsewhere / "vally-collector.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-collector.service").symlink_to(elsewhere / "vally-collector.service")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.units / "vally-collector.service").is_symlink())
        self.assertEqual((elsewhere / "vally-collector.service").read_text(), (DEPLOY / "systemd/vally-collector.service").read_text())
        self.assertEqual(self.names(elsewhere), ["vally-collector.service"])
        self.assertEqual(self.names(self.units), sorted(COLLECTOR_UNITS))
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_a_symlinked_unit_keeps_its_link_while_the_new_copy_waits(self):
        self.install_collector()
        self.install_units_like_repo(*(name for name in COLLECTOR_UNITS if name != "vally-collector.service"))
        elsewhere = Path(self.temp.name) / "dotfiles"
        elsewhere.mkdir()
        (elsewhere / "vally-collector.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-collector.service").symlink_to(elsewhere / "vally-collector.service")
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.units / "vally-collector.service").is_symlink())
        self.assertEqual((elsewhere / "vally-collector.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual((elsewhere / "vally-collector.service.next").read_text(), (DEPLOY / "systemd/vally-collector.service").read_text())
        self.assertEqual(self.names(self.units), sorted(COLLECTOR_UNITS))

    def test_a_daemon_reload_that_failed_is_done_again_by_the_next_run(self):
        self.install_collector()
        self.install_all_units_like_repo()
        (self.units / "vally-collector.service").write_text("[Service]\nExecStart=/old\n")
        (self.state / "reload-fails").write_text("")
        failed = self.install()
        self.assertNotEqual(failed.returncode, 0)
        (self.state / "reload-fails").unlink()
        again = self.install()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload", "systemctl --user daemon-reload"])
        third = self.install()
        self.assertEqual(third.returncode, 0, third.stderr)
        self.assertEqual(len(self.recorded()), 2)
        self.assertEqual(self.names(self.units), sorted(COLLECTOR_UNITS))

    def test_installed_units_are_mode_644_whatever_the_repository_file_mode(self):
        self.install_everything_old()
        (self.root / "deploy/systemd/vally-collector.service").chmod(0o755)
        (self.root / "deploy/systemd/vally-collector-alert.service").chmod(0o600)
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in ["vally-collector.service", "vally-collector-alert.service"]:
            self.assertEqual(stat.S_IMODE((self.units / name).stat().st_mode), 0o644, name)
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        (self.root / "deploy/systemd/vally-collector.service").write_text("[Service]\nExecStart=/newer\n")
        (self.root / "deploy/systemd/vally-collector.service").chmod(0o755)
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(stat.S_IMODE((self.units / "vally-collector.service.next").stat().st_mode), 0o644)

    def test_the_install_step_judging_now_leaves_a_verdict_for_the_restart_step_and_waiting_removes_it(self):
        self.install_collector()
        verdict = self.units / ".vally-collector-install-verdict"
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(verdict.read_text(), "now\n")
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        self.build("newer collector")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(verdict.exists())

    def test_a_promotion_that_fails_leaves_no_verdict_for_the_restart_step_to_trust(self):
        self.install_collector()
        self.install_units_like_repo("vally-collector-alert.service")
        (self.units / "vally-collector.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / ".vally-collector-install-verdict").write_text("now\n")
        (self.state / "reload-fails").write_text("")
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.units / ".vally-collector-install-verdict").exists())

    def test_a_pending_copy_with_the_same_content_but_a_wrong_mode_gets_the_right_mode(self):
        self.install_everything_old()
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        self.install()
        for name, wrong in [("vally-collector.service.next", 0o600), ("vally-collector-alert.service.next", 0o755)]:
            (self.units / name).chmod(wrong)
        (self.bin / "collector.next").chmod(0o644)
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in ["vally-collector.service.next", "vally-collector-alert.service.next"]:
            self.assertEqual(stat.S_IMODE((self.units / name).stat().st_mode), 0o644, name)
        self.assertEqual(stat.S_IMODE((self.bin / "collector.next").stat().st_mode), 0o755)

    def test_a_deploy_inside_collection_hours_retries_a_daemon_reload_that_failed_earlier(self):
        self.install_everything_old()
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        marker = self.units / ".vally-collector-reload-pending"
        marker.write_text("")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])
        self.assertFalse(marker.exists())
        self.assertEqual((self.units / "vally-collector.service").read_text(), "[Service]\nExecStart=/old\n")

    def test_a_retry_that_fails_inside_collection_hours_warns_and_keeps_the_mark(self):
        self.install_everything_old()
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        marker = self.units / ".vally-collector-reload-pending"
        marker.write_text("")
        (self.state / "reload-fails").write_text("")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("daemon-reload", result.stderr)
        self.assertTrue(marker.exists())

    def test_a_link_that_cannot_be_resolved_is_not_replaced_by_a_regular_file(self):
        self.install_collector()
        elsewhere = Path(self.temp.name) / "dotfiles"
        elsewhere.mkdir()
        (elsewhere / "vally-collector.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-collector.service").symlink_to(elsewhere / "vally-collector.service")
        write_stub(self.stubs, "readlink", '[ "$1" = -f ] && exit 1\nexec /usr/bin/readlink "$@"\n')
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("심볼릭 링크를 풀지 못해", result.stderr)
        self.assertTrue((self.units / "vally-collector.service").is_symlink())
        self.assertEqual((elsewhere / "vally-collector.service").read_text(), "[Service]\nExecStart=/old\n")

    def test_the_restart_helper_the_daemon_unit_calls_before_it_starts_is_installed_with_the_daemon(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        helper = self.bin / "vally-collector-restart"
        self.assertEqual(helper.read_text(), (DEPLOY / "collector-restart").read_text())
        self.assertTrue(helper.stat().st_mode & stat.S_IXUSR)
        unit = (DEPLOY / "systemd/vally-collector.service").read_text()
        self.assertIn("ExecStartPre=-%h/.local/bin/vally-collector-restart --before-start\n", unit)

    def test_an_install_waits_for_the_deploy_lock_and_fails_when_it_is_held_too_long(self):
        self.install_collector()
        with open(self.units / ".vally-collector-deploy.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            result = self.install(VALLY_COLLECTOR_LOCK_SECONDS="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("잠금", result.stderr)
        self.assertEqual((self.bin / "collector").read_text(), self.script_text("old collector"))
        self.assertEqual(self.install().returncode, 0)

    def seed_everything_old_with_a_pending_reload(self):
        self.install_everything_old()
        (self.units / ".vally-collector-reload-pending").write_text("")
        return self.seed_snapshot()

    def test_bad_lock_or_stable_seconds_fail_the_install_before_any_file_changes_or_systemctl_runs(self):
        before = self.seed_everything_old_with_a_pending_reload()
        for name in ["VALLY_COLLECTOR_LOCK_SECONDS", "VALLY_COLLECTOR_STABLE_SECONDS"]:
            for value in ["1.5", "abc", "0", "00", "-1"]:
                result = self.install(**{name: value})
                self.assertNotEqual(result.returncode, 0, (name, value))
                self.assertIn(name, result.stderr)
                self.assertEqual(len(result.stderr.strip().splitlines()), 1, result.stderr)
                self.assertEqual(self.recorded(), [], (name, value))
                self.assertEqual(self.seed_snapshot(), before, (name, value))

    def seed_snapshot(self):
        return self.inodes(), {path.name: path.read_text() for path in [*self.bin.iterdir(), *self.units.iterdir()]}

    def test_a_bad_lock_seconds_fails_the_install_even_when_nothing_is_installed_yet(self):
        result = self.install(VALLY_COLLECTOR_LOCK_SECONDS="1.5")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("VALLY_COLLECTOR_LOCK_SECONDS", result.stderr)
        self.assertEqual(list(self.bin.iterdir()), [])
        self.assertEqual(list(self.units.iterdir()), [])
        self.assertEqual(self.recorded(), [])

    def test_the_install_accepts_the_cap_leading_zeros_and_no_value(self):
        for env in [{}, {"VALLY_COLLECTOR_LOCK_SECONDS": "3600", "VALLY_COLLECTOR_STABLE_SECONDS": "600"}, {"VALLY_COLLECTOR_LOCK_SECONDS": "007"}]:
            self.install_collector()
            result = self.install(**env)
            self.assertEqual(result.returncode, 0, (env, result.stderr))

    def test_the_install_runs_without_home_when_the_paths_are_given(self):
        for data_given, installed in [(True, False), (True, True), (False, True)]:
            with self.subTest(data_given=data_given, installed=installed):
                full = {key: value for key, value in os.environ.items() if not key.startswith(("VALLY_", "ORCH_DEPLOY_", "HOME"))}
                full["PATH"] = f"{self.stubs}:{full['PATH']}"
                full.update(VALLY_COLLECTOR_BIN_DIR=str(self.bin), VALLY_SYSTEMD_USER_DIR=str(self.units))
                if data_given:
                    full["VALLY_DATA"] = str(self.root / "data")
                if installed:
                    self.install_collector()
                result = subprocess.run([str(self.root / "deploy/collector-install")], cwd="/", env=full, capture_output=True, text=True, timeout=60)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_the_installed_restart_helper_runs_alone_without_the_repository(self):
        self.assertEqual(self.install().returncode, 0)
        helper = self.bin / "vally-collector-restart"
        lone = Path(self.temp.name) / "lone"
        lone.mkdir()
        shutil.copy(helper, lone / "vally-collector-restart")
        env = {"HOME": self.temp.name, "PATH": f"{self.stubs}:{os.environ['PATH']}", "VALLY_SYSTEMD_USER_DIR": str(self.units), "VALLY_COLLECTOR_BIN": str(self.bin / "collector")}
        for path in ["--before-start", "--promote", "--retry-reload", "--validate"]:
            result = subprocess.run([str(lone / "vally-collector-restart"), path], cwd="/", env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, (path, result.stderr))


class DeferredDeployTest(FakeCollectorHost):
    def setUp(self):
        super().setUp()
        shutil.copytree(DEPLOY / "systemd", self.root / "deploy" / "systemd")
        (self.root / "target/release").mkdir(parents=True)
        self.built = self.root / "target/release/collector"
        self.bin = Path(self.temp.name) / "bin"
        self.units = Path(self.temp.name) / "units"
        self.bin.mkdir()
        self.units.mkdir()
        self.running = self.bin / "collector"
        self.running.write_text(self.script_text("running"))
        self.running.chmod(0o755)
        (self.units / "vally-collector.service").write_text("[Service]\nExecStart=/old\n")
        (self.units / "vally-collector-alert.service").write_text("[Service]\nExecStart=/old\n")
        write_stub(self.stubs, "collector", "exit 99\n")

    def script_text(self, version):
        return "#!/bin/sh\n" + self.collector_body(version, record=False)

    def deploy(self, version):
        self.built.write_text(self.script_text(version))
        self.built.chmod(0o755)
        env = {"VALLY_COLLECTOR_BIN_DIR": str(self.bin), "VALLY_COLLECTOR_BIN": str(self.running), "VALLY_SYSTEMD_USER_DIR": str(self.units), "VALLY_COLLECTOR_STABLE_SECONDS": "2"}
        installed = self.run_script("collector-install", **env)
        self.assertEqual(installed.returncode, 0, installed.stderr)
        restarted = self.run_script("collector-restart", **env)
        self.assertEqual(restarted.returncode, 0, restarted.stderr)
        return env

    def test_a_deploy_inside_collection_hours_waits_and_the_scheduled_run_moves_the_files_then_restarts(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        self.deploy("first")
        self.assertEqual(self.running.read_text(), self.script_text("running"))
        self.assertEqual((self.bin / "collector.next").read_text(), self.script_text("first"))
        self.assertEqual(self.reservations(), ["vally-collector-restart.timer"])
        self.assertFalse(any(" restart " in call for call in self.recorded()))

        env = self.deploy("second")
        self.assertEqual(
            self.names_with_next(),
            sorted(["collector.next", "vally-collector-restart.next", *(f"{name}.next" for name in AUTO_INSTALL_UNITS)]),
        )
        self.assertEqual((self.bin / "collector.next").read_text(), self.script_text("second"))
        self.assertEqual(self.reservations(), ["vally-collector-restart.timer"])
        self.assertFalse(any(" restart " in call for call in self.recorded()))
        reservation = (self.state / "vally-collector-restart.timer").read_text()
        self.assertIn(f"--setenv=VALLY_COLLECTOR_BIN={self.running}", reservation)
        self.assertIn(f"--setenv=VALLY_SYSTEMD_USER_DIR={self.units}", reservation)

        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        result = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.running.read_text(), self.script_text("second"))
        self.assertEqual(self.names_with_next(), [])
        self.assertEqual((self.state / "binary-at-restart").read_text(), self.script_text("second"))
        self.assertEqual((self.units / "vally-collector.service").read_text(), (DEPLOY / "systemd/vally-collector.service").read_text())
        self.assertEqual((self.units / "vally-history.service").read_text(), (DEPLOY / "systemd/vally-history.service").read_text())
        for prereq_unit in PREREQ_UNITS:
            self.assertFalse((self.units / prereq_unit).exists(), prereq_unit)
        calls = self.recorded()
        self.assertLess(calls.index("systemctl --user daemon-reload"), calls.index("systemctl --user enable vally-history.service"))
        self.assertLess(calls.index("systemctl --user enable vally-history.service"), calls.index("systemctl --user restart vally-collector.service"))
        self.assertLess(calls.index("systemctl --user restart vally-collector.service"), calls.index("systemctl --user start vally-history.service"))
        self.assertNotIn("systemctl --user enable vally-collector.service", calls)
        self.assertNotIn("systemctl --user enable vally-collector-alert.service", calls)

    def test_a_deploy_outside_collection_hours_installs_enables_and_starts_new_history_unit_once(self):
        self.say("now\t지금은 수집 시간 밖이다")
        self.deploy("fresh")
        calls = self.recorded()
        self.assertLess(calls.index("systemctl --user daemon-reload"), calls.index("systemctl --user enable vally-history.service"))
        self.assertLess(calls.index("systemctl --user enable vally-history.service"), calls.index("systemctl --user restart vally-collector.service"))
        self.assertLess(calls.index("systemctl --user restart vally-collector.service"), calls.index("systemctl --user start vally-history.service"))
        self.deploy("second")
        self.assertEqual(self.recorded().count("systemctl --user start vally-history.service"), 1, self.recorded())
        self.assertEqual(self.recorded().count("systemctl --user enable vally-history.service"), 1, self.recorded())

    def test_an_enable_failure_in_the_scheduled_run_rolls_back_and_tells_the_alert_script(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        env = self.deploy("new")
        write_stub(self.bin, "vally-collector-alert-telegram", f'echo "alert $1" >> "{self.calls}"\n')
        (self.state / "enable-fails-vally-history.service").write_text("")
        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        result = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.running.read_text(), self.script_text("running"))
        self.assertEqual((self.units / "vally-collector.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertFalse((self.units / "vally-history.service").exists())
        self.assertTrue((self.units / "vally-history.service.next").exists())
        self.assertFalse(any(" restart " in call for call in self.recorded()))
        alerts = [call for call in self.recorded() if call.startswith("alert ")]
        self.assertEqual(len(alerts), 1, self.recorded())
        self.assertIn("활성화", alerts[0])

    def test_an_installed_financials_unit_waits_beside_inside_collection_hours_and_the_scheduled_run_moves_it(self):
        (self.units / "vally-financials.service").write_text("[Service]\nExecStart=/old\n")
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        env = self.deploy("first")
        self.assertEqual((self.units / "vally-financials.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual((self.units / "vally-financials.service.next").read_text(), (DEPLOY / "systemd/vally-financials.service").read_text())
        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        result = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.units / "vally-financials.service").read_text(), (DEPLOY / "systemd/vally-financials.service").read_text())
        self.assertEqual(self.names_with_next(), [])

    def test_stages_and_promotes_installed_etf_unit_without_auto_installing_it(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        self.deploy("before-etf")
        self.assertFalse((self.units / "vally-etf.service").exists())
        self.assertFalse((self.units / "vally-etf.service.next").exists())

        (self.units / "vally-etf.service").write_text("[Service]\nExecStart=/old\n")
        env = self.deploy("with-etf")
        self.assertEqual((self.units / "vally-etf.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual((self.units / "vally-etf.service.next").read_text(), (DEPLOY / "systemd/vally-etf.service").read_text())

        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        promoted = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertEqual(promoted.returncode, 0, promoted.stderr)
        self.assertEqual((self.units / "vally-etf.service").read_text(), (DEPLOY / "systemd/vally-etf.service").read_text())
        self.assertEqual(self.names_with_next(), [])

    def test_stages_and_promotes_installed_alert_watch_unit(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        (self.units / "vally-collector-alert-watch.service").write_text("[Service]\nExecStart=/old\n")
        env = self.deploy("with-alert-watch")
        self.assertEqual((self.units / "vally-collector-alert-watch.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual(
            (self.units / "vally-collector-alert-watch.service.next").read_text(),
            (DEPLOY / "systemd/vally-collector-alert-watch.service").read_text(),
        )
        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        promoted = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertEqual(promoted.returncode, 0, promoted.stderr)
        self.assertEqual(
            (self.units / "vally-collector-alert-watch.service").read_text(),
            (DEPLOY / "systemd/vally-collector-alert-watch.service").read_text(),
        )
        self.assertEqual(self.names_with_next(), [])

    def test_a_deploy_outside_collection_hours_replaces_and_restarts_without_a_pending_copy(self):
        self.say("now\t지금은 수집 시간 밖이다")
        self.deploy("fresh")
        self.assertEqual(self.running.read_text(), self.script_text("fresh"))
        self.assertEqual(self.names_with_next(), [])
        self.assertEqual((self.state / "binary-at-restart").read_text(), self.script_text("fresh"))
        self.assertEqual(self.reservations(), [])
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())

    def test_a_deploy_that_judged_now_restarts_even_when_the_hours_began_before_the_restart_step(self):
        self.say("now\t지금은 수집 시간 밖이다")
        self.built.write_text(self.script_text("fresh"))
        self.built.chmod(0o755)
        env = {"VALLY_COLLECTOR_BIN_DIR": str(self.bin), "VALLY_COLLECTOR_BIN": str(self.running), "VALLY_SYSTEMD_USER_DIR": str(self.units), "VALLY_COLLECTOR_STABLE_SECONDS": "2"}
        self.assertEqual(self.run_script("collector-install", **env).returncode, 0)
        self.assertEqual(self.running.read_text(), self.script_text("fresh"))
        self.say("wait\t2026-11-25 22:05:00 Asia/Seoul\t수집 시간 안이다")
        restarted = self.run_script("collector-restart", **env)
        self.assertEqual(restarted.returncode, 0, restarted.stderr)
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())
        self.assertEqual(self.reservations(), [])
        self.assertFalse((self.units / ".vally-collector-install-verdict").exists())

    def test_a_deploy_that_judged_wait_follows_the_calendar_of_the_restart_step_when_the_hours_ended_between(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        self.built.write_text(self.script_text("late"))
        self.built.chmod(0o755)
        env = {"VALLY_COLLECTOR_BIN_DIR": str(self.bin), "VALLY_COLLECTOR_BIN": str(self.running), "VALLY_SYSTEMD_USER_DIR": str(self.units), "VALLY_COLLECTOR_STABLE_SECONDS": "2"}
        self.assertEqual(self.run_script("collector-install", **env).returncode, 0)
        self.assertEqual(self.running.read_text(), self.script_text("running"))
        self.say("now\t마감 정리 여유가 끝났다")
        restarted = self.run_script("collector-restart", **env)
        self.assertEqual(restarted.returncode, 0, restarted.stderr)
        self.assertEqual(self.running.read_text(), self.script_text("late"))
        self.assertEqual(self.names_with_next(), [])
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())

    def test_a_scheduled_run_and_the_restart_step_at_the_same_time_both_succeed_and_leave_the_new_files(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        env = self.deploy("racing")
        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        self.say("now\t마감 정리 여유가 끝났다")
        (self.stubs / "sleep").unlink()
        results = []
        def run(arguments):
            results.append(self.run_script("collector-restart", *arguments, **scheduled_env))
        threads = [threading.Thread(target=run, args=(arguments,)) for arguments in [("--scheduled",), ()]]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        for result in results:
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len([call for call in self.recorded() if " restart " in call]), 1, self.recorded())
        self.assertEqual(self.running.read_text(), self.script_text("racing"))
        self.assertEqual(self.names_with_next(), [])

    def test_a_daemon_reload_that_fails_in_the_scheduled_run_leaves_the_old_files_and_tells_the_alert_script(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        env = self.deploy("new")
        write_stub(self.bin, "vally-collector-alert-telegram", f'echo "alert $1" >> "{self.calls}"\n')
        (self.state / "reload-fails").write_text("")
        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        result = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.running.read_text(), self.script_text("running"))
        self.assertEqual((self.units / "vally-collector.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual((self.units / "vally-collector-alert.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual((self.bin / "collector.next").read_text(), self.script_text("new"))
        self.assertEqual((self.units / "vally-collector.service.next").read_text(), (DEPLOY / "systemd/vally-collector.service").read_text())
        self.assertEqual(sorted(path.name for path in self.bin.iterdir() if path.name.endswith(".prev")), [])
        self.assertFalse(any(" restart " in call for call in self.recorded()))
        alerts = [call for call in self.recorded() if call.startswith("alert ")]
        self.assertEqual(len(alerts), 1, self.recorded())
        self.assertIn("daemon-reload", alerts[0])
        (self.state / "reload-fails").unlink()
        again = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(self.running.read_text(), self.script_text("new"))
        self.assertEqual(self.names_with_next(), [])
        self.assertEqual(len([call for call in self.recorded() if call.startswith("alert ")]), 1)

    def names_with_next(self):
        return sorted(path.name for folder in (self.bin, self.units) for path in folder.iterdir() if path.name.endswith(".next"))


class CollectorRestartTest(FakeCollectorHost):
    def restart(self, *arguments, **env):
        env.setdefault("VALLY_COLLECTOR_BIN", str(self.stubs / "collector"))
        env.setdefault("VALLY_COLLECTOR_STABLE_SECONDS", "3")
        full = {key: value for key, value in os.environ.items() if not key.startswith(("VALLY_", "ORCH_DEPLOY_"))}
        full["HOME"] = self.temp.name
        full["PATH"] = f"{self.stubs}:{full['PATH']}"
        full.update(env)
        return subprocess.run([str(self.root / "deploy/collector-restart"), *arguments], cwd="/", env=full, capture_output=True, text=True, timeout=60)

    def test_outside_collection_hours_restarts_now_and_watches_the_daemon(self):
        self.say("now\t지금은 수집 시간(07:20~22:05) 밖이다")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("재시작: 지금은 수집 시간(07:20~22:05) 밖이다", result.stdout)
        calls = self.recorded()
        self.assertIn("systemctl --user restart vally-collector.service", calls)
        self.assertEqual(sum(call.startswith("systemctl --user is-active --quiet vally-collector.service") for call in calls), 3)
        self.assertFalse(any(call.startswith("systemd-run") for call in calls))

    def test_the_check_gets_the_data_folder_allowance_and_schedule_options(self):
        self.say("now\tx")
        self.restart(VALLY_DATA="/data/hoga", VALLY_COLLECTOR_FINALIZE_MINUTES="45", VALLY_COLLECTOR_SCHEDULE_ARGS="--close-at 18:00")
        self.assertEqual(self.recorded()[0], "collector restart-window --data /data/hoga --finalize-allowance-minutes 45 --close-at 18:00")

    def test_inside_collection_hours_does_not_restart_and_reserves_once(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        for _ in range(2):
            result = self.restart()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("재시작하지 않고 예약: 2026-11-24 22:05:00 Asia/Seoul", result.stdout)
        calls = self.recorded()
        self.assertFalse(any(" restart " in call for call in calls))
        self.assertEqual(self.reservations(), ["vally-collector-restart.timer"])
        reservation = (self.state / "vally-collector-restart.timer").read_text()
        self.assertIn("--on-calendar=2026-11-24 22:05:00 Asia/Seoul", reservation)
        self.assertIn(f"{self.root.resolve()}/deploy/collector-restart --scheduled", reservation)

    def test_the_reservation_carries_the_service_and_watch_seconds_to_the_scheduled_run(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.restart(VALLY_COLLECTOR_SERVICE="demo.service", VALLY_COLLECTOR_STABLE_SECONDS="7")
        self.assertEqual(result.returncode, 0, result.stderr)
        reservation = (self.state / "vally-collector-restart.timer").read_text()
        self.assertIn("--setenv=VALLY_COLLECTOR_SERVICE=demo.service", reservation)
        self.assertIn("--setenv=VALLY_COLLECTOR_STABLE_SECONDS=7", reservation)
        self.assertIn(f"--setenv=VALLY_COLLECTOR_BIN={self.stubs}/collector", reservation)
        self.assertIn(f"--setenv=VALLY_SYSTEMD_USER_DIR={self.temp.name}/.config/systemd/user", reservation)

    def test_a_later_wait_replaces_the_earlier_reservation_time(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\ta")
        self.restart()
        self.say("wait\t2026-11-25 22:05:00 Asia/Seoul\tb")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.reservations(), ["vally-collector-restart.timer"])
        self.assertIn("2026-11-25 22:05:00", (self.state / "vally-collector-restart.timer").read_text())

    def test_an_unreadable_calendar_reservation_is_made_the_same_way(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t달력으로 오늘이 쉬는 날인지 알 수 없다: 특일정보 2026: 받지 않은 해다")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("달력으로 오늘이 쉬는 날인지 알 수 없다", result.stdout)
        self.assertFalse(any(" restart " in call for call in self.recorded()))
        self.assertEqual(self.reservations(), ["vally-collector-restart.timer"])

    def test_restarting_now_cancels_a_pending_reservation(self):
        (self.state / "vally-collector-restart.timer").write_text("old")
        self.say("now\t쉬는 날")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.reservations(), [])

    def test_scheduled_run_restarts_without_asking_the_calendar(self):
        result = self.restart("--scheduled")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.recorded()
        self.assertFalse(any(call.startswith("collector") for call in calls))
        self.assertIn("systemctl --user restart vally-collector.service", calls)

    def test_a_daemon_that_exits_right_after_restart_fails_with_journal_guidance(self):
        self.say("now\tx")
        (self.state / "inactive").write_text("")
        result = self.restart(VALLY_COLLECTOR_SERVICE="demo.service")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("journalctl --user -u demo.service", result.stderr)

    def test_a_scheduled_restart_of_a_dead_daemon_fails_too(self):
        (self.state / "inactive").write_text("")
        result = self.restart("--scheduled")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("journalctl --user -u vally-collector.service", result.stderr)

    def test_a_failed_systemctl_restart_fails_the_step(self):
        self.say("now\tx")
        result = self.restart(FAKE_RESTART_EXIT="1")
        self.assertNotEqual(result.returncode, 0)

    def test_a_failing_check_neither_restarts_nor_reserves(self):
        self.say("")
        result = self.restart(FAKE_VERDICT_EXIT="2")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("재시작하지 않았습니다", result.stderr)
        calls = self.recorded()
        self.assertFalse(any(" restart " in call or call.startswith("systemd-run") for call in calls))

    def test_an_unknown_verdict_fails_without_restarting(self):
        self.say("maybe\twhat")
        result = self.restart()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(" restart " in call for call in self.recorded()))

    def test_scheduled_run_moves_pending_files_into_place_before_restarting(self):
        home_units = Path(self.temp.name) / ".config/systemd/user"
        home_units.mkdir(parents=True)
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        (home_units / "vally-collector.service").write_text("old")
        (home_units / "vally-collector.service.next").write_text("new")
        result = self.restart("--scheduled")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.stubs / "collector").read_text(), "#!/bin/sh\n# next\n")
        self.assertEqual((home_units / "vally-collector.service").read_text(), "new")
        self.assertFalse((self.stubs / "collector.next").exists())
        self.assertFalse((home_units / "vally-collector.service.next").exists())
        calls = self.recorded()
        self.assertEqual(calls[:2], ["systemctl --user daemon-reload", "systemctl --user restart vally-collector.service"])

    def test_restarting_now_moves_pending_files_too(self):
        self.say("now\t쉬는 날")
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.stubs / "collector.next").exists())
        self.assertEqual((self.stubs / "collector").read_text(), "#!/bin/sh\n# next\n")

    def test_the_window_is_judged_by_the_pending_new_build_when_the_installed_one_cannot(self):
        write_stub(self.stubs, "collector", "echo '사용법: collector <collect|supervise>' >&2\nexit 2\n")
        write_stub(self.stubs, "collector.next", f'echo "next $*" >> "{self.calls}"\ncat "{self.verdict}"\n')
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.reservations(), ["vally-collector-restart.timer"])
        self.assertTrue(self.recorded()[0].startswith("next restart-window"))

    def test_waiting_leaves_pending_files_where_they_are(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.stubs / "collector.next").exists())

    def test_a_daemon_reload_that_failed_earlier_is_retried_before_the_restart(self):
        home_units = Path(self.temp.name) / ".config/systemd/user"
        home_units.mkdir(parents=True)
        (home_units / ".vally-collector-reload-pending").write_text("")
        result = self.restart("--scheduled")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded()[:2], ["systemctl --user daemon-reload", "systemctl --user restart vally-collector.service"])
        self.assertFalse((home_units / ".vally-collector-reload-pending").exists())

    def test_a_failed_daemon_reload_stops_before_restarting(self):
        home_units = Path(self.temp.name) / ".config/systemd/user"
        home_units.mkdir(parents=True)
        (home_units / "vally-collector.service.next").write_text("new")
        (self.state / "reload-fails").write_text("")
        result = self.restart("--scheduled")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(" restart " in call for call in self.recorded()))
        self.assertTrue((home_units / ".vally-collector-reload-pending").exists())

    def test_stable_seconds_above_the_cap_or_not_an_integer_fail_before_anything_runs(self):
        for value in ["601", "99999999999999999999", "-1", "1e3", " 5"]:
            result = self.restart(VALLY_COLLECTOR_STABLE_SECONDS=value)
            self.assertEqual(result.returncode, 2, value)
            self.assertIn("600 이하", result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_the_cap_itself_is_accepted(self):
        result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="600")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_invalid_stable_seconds_fail_before_anything_runs(self):
        for value in ["0", "00", "abc", "1.5"]:
            result = self.restart(VALLY_COLLECTOR_STABLE_SECONDS=value)
            self.assertEqual(result.returncode, 2, value)
            self.assertIn("VALLY_COLLECTOR_STABLE_SECONDS", result.stderr)
        self.assertEqual(self.recorded(), [])


    def test_the_paths_that_only_move_files_or_reload_reject_a_bad_lock_wait_before_touching_anything(self):
        units = self.home_units()
        (units / ".vally-collector-reload-pending").write_text("")
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        (units / "vally-collector.service").write_text("old")
        (units / "vally-collector.service.next").write_text("new")
        before = (self.stubs / "collector").read_text()
        for path in ["--promote", "--retry-reload", "--before-start"]:
            for value in ["1.5", "abc", "0", "3601"]:
                result = self.restart(path, VALLY_COLLECTOR_LOCK_SECONDS=value)
                self.assertEqual(result.returncode, 2, (path, value))
                self.assertIn("VALLY_COLLECTOR_LOCK_SECONDS", result.stderr)
                self.assertEqual(len(result.stderr.strip().splitlines()), 1, result.stderr)
                self.assertEqual(self.recorded(), [], (path, value))
                self.assertEqual((self.stubs / "collector").read_text(), before)
                self.assertTrue((self.stubs / "collector.next").exists())
                self.assertEqual((units / "vally-collector.service").read_text(), "old")
                self.assertTrue((units / "vally-collector.service.next").exists())
                self.assertTrue((units / ".vally-collector-reload-pending").exists())

    def test_the_paths_that_only_move_files_or_reload_still_work_with_a_valid_lock_wait(self):
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        for path in ["--promote", "--retry-reload", "--before-start"]:
            result = self.restart(path, VALLY_COLLECTOR_LOCK_SECONDS="3600")
            self.assertEqual(result.returncode, 0, (path, result.stderr))
        self.assertEqual((self.stubs / "collector").read_text(), "#!/bin/sh\n# next\n")

    def test_promote_moves_pending_history_unit_and_reloads_systemd(self):
        units = self.home_units()
        (units / "vally-history.service").write_text("[Service]\nExecStart=/old\n")
        (units / "vally-history.service.next").write_text("[Service]\nExecStart=/new\n")
        result = self.restart("--promote")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((units / "vally-history.service").read_text(), "[Service]\nExecStart=/new\n")
        self.assertFalse((units / "vally-history.service.next").exists())
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_promote_enables_newly_installed_unit_with_install_section_only(self):
        units = self.home_units()
        (units / "vally-history.service.next").write_text((DEPLOY / "systemd/vally-history.service").read_text())
        (units / "vally-collector-alert.service.next").write_text((DEPLOY / "systemd/vally-collector-alert.service").read_text())
        result = self.restart("--promote")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((units / "vally-history.service").read_text(), (DEPLOY / "systemd/vally-history.service").read_text())
        self.assertEqual((units / "vally-collector-alert.service").read_text(), (DEPLOY / "systemd/vally-collector-alert.service").read_text())
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload", "systemctl --user enable vally-history.service"])

    def home_units(self):
        folder = Path(self.temp.name) / ".config/systemd/user"
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    def alert_stub(self):
        write_stub(self.stubs, "vally-collector-alert-telegram", f'echo "alert $1" >> "{self.calls}"\n')

    def alerts(self):
        return [call for call in self.recorded() if call.startswith("alert ")]

    def test_a_fresh_install_verdict_of_now_restarts_even_when_the_check_now_says_wait_and_is_used_up(self):
        units = self.home_units()
        verdict = units / ".vally-collector-install-verdict"
        verdict.write_text("now\n")
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())
        self.assertFalse(any(call.startswith(("collector", "systemd-run")) for call in self.recorded()))
        self.assertFalse(verdict.exists())

    def test_an_old_install_verdict_is_ignored_and_removed(self):
        units = self.home_units()
        verdict = units / ".vally-collector-install-verdict"
        verdict.write_text("now\n")
        long_ago = time.time() - 3 * 3600
        os.utime(verdict, (long_ago, long_ago))
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.restart()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(any(" restart " in call for call in self.recorded()))
        self.assertEqual(self.reservations(), ["vally-collector-restart.timer"])
        self.assertFalse(verdict.exists())

    def test_a_daemon_reload_that_fails_puts_every_moved_file_back_beside_the_running_ones(self):
        units = self.home_units()
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        (units / "vally-collector.service").write_text("old")
        (units / "vally-collector.service.next").write_text("new")
        (self.state / "reload-fails").write_text("")
        before = (self.stubs / "collector").read_text()
        result = self.restart("--scheduled")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.stubs / "collector").read_text(), before)
        self.assertEqual((self.stubs / "collector.next").read_text(), "#!/bin/sh\n# next\n")
        self.assertEqual((units / "vally-collector.service").read_text(), "old")
        self.assertEqual((units / "vally-collector.service.next").read_text(), "new")
        self.assertFalse(list(self.stubs.glob("*.prev")) or list(units.glob("*.prev")))
        self.assertTrue((units / ".vally-collector-reload-pending").exists())
        self.assertIn("옛 판 그대로", result.stderr)

    def test_a_failed_scheduled_promotion_is_told_to_the_alert_script_but_a_missing_script_is_skipped(self):
        units = self.home_units()
        (units / "vally-collector.service.next").write_text("new")
        (self.state / "reload-fails").write_text("")
        self.assertNotEqual(self.restart("--scheduled").returncode, 0)
        self.assertEqual(self.alerts(), [])
        self.alert_stub()
        self.assertNotEqual(self.restart("--scheduled").returncode, 0)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("daemon-reload", self.alerts()[0])

    def test_a_failure_of_the_restart_step_run_by_the_deploy_is_not_sent_to_the_alert_script(self):
        units = self.home_units()
        (units / "vally-collector.service.next").write_text("new")
        (self.state / "reload-fails").write_text("")
        self.alert_stub()
        self.say("now\tx")
        self.assertNotEqual(self.restart().returncode, 0)
        self.assertEqual(self.alerts(), [])

    def test_the_cleanup_before_the_daemon_starts_moves_every_pending_file_without_asking_the_calendar(self):
        units = self.home_units()
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        (units / "vally-collector.service").write_text("old")
        (units / "vally-collector.service.next").write_text("new")
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수집 시간 안이다")
        result = self.restart("--before-start")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.stubs / "collector").read_text(), "#!/bin/sh\n# next\n")
        self.assertEqual((units / "vally-collector.service").read_text(), "new")
        calls = self.recorded()
        self.assertEqual(calls[0], "systemctl --user daemon-reload")
        self.assertFalse(any(call.startswith("collector") for call in calls))
        self.assertFalse(any(" restart vally-collector.service" in call and call.startswith("systemctl") for call in calls))
        self.assertTrue(any(call.startswith("systemd-run --user --unit=vally-collector-restart-after-start --on-active=10 --collect systemctl --user restart vally-collector.service") for call in calls), calls)

    def test_the_cleanup_before_the_daemon_starts_does_not_schedule_a_restart_when_no_unit_changed(self):
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        result = self.restart("--before-start")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.stubs / "collector").read_text(), "#!/bin/sh\n# next\n")
        self.assertEqual(self.recorded(), [])

    def test_the_cleanup_before_the_daemon_starts_leaves_the_daemon_alone_when_only_the_alert_unit_changed(self):
        units = self.home_units()
        (units / "vally-collector-alert.service").write_text("old")
        (units / "vally-collector-alert.service.next").write_text("new")
        result = self.restart("--before-start")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((units / "vally-collector-alert.service").read_text(), "new")
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])

    def test_a_restart_waits_for_another_restart_to_finish_and_fails_when_it_takes_too_long(self):
        units = self.home_units()
        with open(units / ".vally-collector-restart.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            result = self.restart("--scheduled", VALLY_COLLECTOR_LOCK_SECONDS="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("다른 재시작", result.stderr)
        self.assertEqual(self.recorded(), [])
        self.assertEqual(self.restart("--scheduled").returncode, 0)

    def overlapped_restarts(self, **env):
        (self.stubs / "sleep").unlink()
        results = []
        def run(arguments):
            results.append(self.restart(*arguments, **env))
        first = threading.Thread(target=run, args=(("--scheduled",),))
        first.start()
        deadline = time.time() + 10
        while not any(" restart " in call for call in self.recorded()) and time.time() < deadline:
            time.sleep(0.05)
        second = threading.Thread(target=run, args=(("--scheduled",),))
        second.start()
        first.join()
        second.join()
        return results

    def test_a_restart_that_overlaps_another_with_the_same_files_does_not_restart_the_daemon_again(self):
        results = self.overlapped_restarts(VALLY_COLLECTOR_STABLE_SECONDS="2")
        for result in results:
            self.assertEqual(result.returncode, 0, result.stderr)
        restarts = [call for call in self.recorded() if call == "systemctl --user restart vally-collector.service"]
        self.assertEqual(len(restarts), 1, self.recorded())
        self.assertEqual(sum("다시 시작하지 않습니다" in result.stdout for result in results), 1)

    def test_a_restart_that_overlaps_another_still_restarts_when_the_files_changed_in_between(self):
        (self.stubs / "sleep").unlink()
        results = []
        first = threading.Thread(target=lambda: results.append(self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="2")))
        first.start()
        deadline = time.time() + 10
        while not any(" restart " in call for call in self.recorded()) and time.time() < deadline:
            time.sleep(0.05)
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# newer\n")
        second = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="2")
        first.join()
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(results[0].returncode, 0, results[0].stderr)
        restarts = [call for call in self.recorded() if call == "systemctl --user restart vally-collector.service"]
        self.assertEqual(len(restarts), 2, self.recorded())
        self.assertEqual((self.stubs / "collector").read_text(), "#!/bin/sh\n# newer\n")

    def test_a_restart_after_another_one_finished_restarts_again_even_with_the_same_files(self):
        self.assertEqual(self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1").returncode, 0)
        self.assertEqual(self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1").returncode, 0)
        restarts = [call for call in self.recorded() if call == "systemctl --user restart vally-collector.service"]
        self.assertEqual(len(restarts), 2)

    def test_a_restart_that_failed_its_check_does_not_make_an_overlapping_one_skip_its_own(self):
        write_stub(self.stubs, "systemctl", f'echo "systemctl $*" >> "{self.calls}"\ncase "$*" in *is-active*) exit 3 ;; esac\nexit 0\n')
        results = self.overlapped_restarts(VALLY_COLLECTOR_STABLE_SECONDS="2")
        self.assertEqual([result.returncode for result in results], [1, 1])
        restarts = [call for call in self.recorded() if call == "systemctl --user restart vally-collector.service"]
        self.assertEqual(len(restarts), 2, self.recorded())

    def seed_marker_of_a_restart_finishing_in_the_future(self):
        units = self.home_units()
        marker = units / ".vally-collector-last-restart"
        fingerprint = "\n".join([subprocess.run(["cksum"], input=(self.stubs / "collector").read_bytes(), capture_output=True).stdout.decode().strip(), "missing"])
        marker.write_text(f"{time.time_ns() + 60_000_000_000}\n{fingerprint}\n")
        return marker

    def test_a_restart_does_not_skip_when_the_daemon_is_no_longer_active(self):
        self.seed_marker_of_a_restart_finishing_in_the_future()
        write_stub(self.stubs, "systemctl", f'echo "systemctl $*" >> "{self.calls}"\ncase "$*" in *is-active*) exit 3 ;; esac\nexit 0\n')
        result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1")
        self.assertEqual(result.returncode, 1)
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())

    def test_a_restart_that_fails_its_check_forgets_the_earlier_restart_so_nothing_skips_on_it(self):
        marker = self.seed_marker_of_a_restart_finishing_in_the_future()
        write_stub(self.stubs, "systemctl", f'echo "systemctl $*" >> "{self.calls}"\ncase "$*" in *is-active*) exit 3 ;; esac\nexit 0\n')
        self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1")
        self.assertEqual(len(marker.read_text().splitlines()), 1)

    def test_lock_seconds_with_leading_zeros_count_by_their_value_and_restart_without_complaint(self):
        for value in ["08", "010", "3600"]:
            result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1", VALLY_COLLECTOR_LOCK_SECONDS=value)
            self.assertEqual(result.returncode, 0, f"{value}: {result.stderr}")
            self.assertEqual(result.stderr, "")

    def test_lock_seconds_that_are_decimal_text_zero_or_above_the_cap_fail_before_anything_runs(self):
        for value in ["1.5", "abc", "0", "000", "-1", " 5", "3601", "99999999999999999999"]:
            result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1", VALLY_COLLECTOR_LOCK_SECONDS=value)
            self.assertEqual(result.returncode, 2, f"{value!r}: {result.stderr}")
            self.assertIn("VALLY_COLLECTOR_LOCK_SECONDS", result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_a_value_with_control_characters_gets_a_one_line_message_naming_the_variable(self):
        for name in ["VALLY_COLLECTOR_LOCK_SECONDS", "VALLY_COLLECTOR_STABLE_SECONDS"]:
            for value, shown in [("5\n6", "5\\n6"), ("5\t6", "5\\t6"), ("5\r\n", "5\\r\\n"), ("5\x1b6", "5\\x1b6")]:
                result = self.restart("--scheduled", **{name: value})
                self.assertEqual(result.returncode, 2, (name, value))
                self.assertEqual(len(result.stderr.splitlines()), 1, (name, value, result.stderr))
                self.assertIn(name, result.stderr)
                self.assertIn(f"({shown})", result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_a_value_with_other_control_or_line_separator_characters_is_shown_escaped_on_one_line(self):
        cases = [
            ("5\\6", "5\\\\6"),
            ("5\\n6", "5\\\\n6"),
            ("5\\\n6", "5\\\\\\n6"),
            ("5\\x1b6", "5\\\\x1b6"),
            ("5\x016", "5\\x016"),
            ("5\x0b6", "5\\x0b6"),
            ("5\x7f6", "5\\x7f6"),
            ("5\u00856", "5\\u00856"),
            ("5\u20286", "5\\u20286"),
            ("5\u20296", "5\\u20296"),
            ("5\u00806", "5\\u00806"),
            ("5\u009f6", "5\\u009f6"),
            ("5\u00a06", "5\u00a06"),
            ("5\udcff6", "5\\xff6"),
            ("5\udc806", "5\\x806"),
            ("5\udcc26", "5\\xc26"),
            ("5\udce2\udc80", "5\\xe2\\x80"),
            ("5\udced\udca0\udc80", "5\\xed\\xa0\\x80"),
            ("5\u00e96", "5\u00e96"),
            ("5\ud55c\uae00", "5\ud55c\uae00"),
        ]
        for name in ["VALLY_COLLECTOR_LOCK_SECONDS", "VALLY_COLLECTOR_STABLE_SECONDS"]:
            for value, shown in cases:
                for locale in ["C", "C.UTF-8"]:
                    result = self.restart("--scheduled", LC_ALL=locale, **{name: value})
                    self.assertEqual(result.returncode, 2, (name, value))
                    self.assertEqual(len(result.stderr.splitlines()), 1, (name, value, result.stderr))
                    self.assertIn(f"({shown})", result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_a_decimal_lock_seconds_does_not_shorten_the_wait_for_another_restart(self):
        units = self.home_units()
        with open(units / ".vally-collector-restart.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1", VALLY_COLLECTOR_LOCK_SECONDS="1.5")
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("다른 재시작", result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_a_marker_whose_numbers_are_not_a_generation_never_skips_a_restart(self):
        units = self.home_units()
        marker = units / ".vally-collector-last-restart"
        fingerprint = "\n".join([subprocess.run(["cksum"], input=(self.stubs / "collector").read_bytes(), capture_output=True).stdout.decode().strip(), "missing"])
        for first_line in ["", "abc", "9" * 40, "-5"]:
            marker.write_text(f"{first_line}\n{fingerprint}\n")
            result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1")
            self.assertEqual(result.returncode, 0, result.stderr)
        restarts = [call for call in self.recorded() if call == "systemctl --user restart vally-collector.service"]
        self.assertEqual(len(restarts), 4, self.recorded())

    def test_a_marker_the_script_cannot_read_still_lets_the_restart_happen(self):
        marker = self.home_units() / ".vally-collector-last-restart"
        marker.write_text("5\nfingerprint\n")
        marker.chmod(0)
        result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())

    def test_a_marker_stamped_with_a_future_time_does_not_make_the_run_skip_a_restart_that_never_happened(self):
        marker = self.seed_marker_of_a_restart_finishing_in_the_future()
        result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("다시 시작하지 않습니다", result.stdout)
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())
        self.assertTrue(marker.exists())

    def test_the_restart_records_count_up_so_an_overlapping_one_only_skips_for_a_restart_finished_after_it_asked(self):
        marker = self.home_units() / ".vally-collector-last-restart"
        for expected in ["1", "2", "3"]:
            self.assertEqual(self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS="1").returncode, 0)
            self.assertEqual(marker.read_text().splitlines()[0], expected)
        restarts = [call for call in self.recorded() if call == "systemctl --user restart vally-collector.service"]
        self.assertEqual(len(restarts), 3)

    def test_the_wait_for_another_restart_is_longer_than_that_restarts_check_even_when_the_check_outlasts_the_lock_seconds(self):
        results = self.overlapped_restarts(VALLY_COLLECTOR_STABLE_SECONDS="3", VALLY_COLLECTOR_LOCK_SECONDS="2")
        for result in results:
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("끝나지 않습니다", "".join(result.stderr for result in results))

    def test_the_cleanup_before_the_daemon_starts_does_nothing_without_pending_files(self):
        result = self.restart("--before-start")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_the_cleanup_before_the_daemon_starts_never_blocks_the_start_and_reports_a_failed_reload(self):
        units = self.home_units()
        (units / "vally-collector.service").write_text("old")
        (units / "vally-collector.service.next").write_text("new")
        (self.state / "reload-fails").write_text("")
        self.alert_stub()
        result = self.restart("--before-start")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((units / "vally-collector.service").read_text(), "old")
        self.assertEqual(len(self.alerts()), 1)
        self.assertFalse(any(call.startswith("systemd-run") for call in self.recorded()))

    def test_a_link_that_cannot_be_resolved_is_left_alone_instead_of_becoming_a_regular_file(self):
        units = self.home_units()
        elsewhere = Path(self.temp.name) / "dotfiles"
        elsewhere.mkdir()
        (elsewhere / "vally-collector.service").write_text("old")
        (elsewhere / "vally-collector.service.next").write_text("new")
        (units / "vally-collector.service").symlink_to(elsewhere / "vally-collector.service")
        (units / "vally-collector.service.next").write_text("beside the link")
        write_stub(self.stubs, "readlink", '[ "$1" = -f ] && exit 1\nexec /usr/bin/readlink "$@"\n')
        result = self.restart("--scheduled")
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((units / "vally-collector.service").is_symlink())
        self.assertEqual((elsewhere / "vally-collector.service").read_text(), "old")
        self.assertFalse(any(" restart " in call for call in self.recorded()))

    def test_the_promotion_waits_for_the_deploy_lock_and_fails_when_it_is_held_too_long(self):
        units = self.home_units()
        (units / "vally-collector.service.next").write_text("new")
        with open(units / ".vally-collector-deploy.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            result = self.restart("--scheduled", VALLY_COLLECTOR_LOCK_SECONDS="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("잠금", result.stderr)
        self.assertTrue((units / "vally-collector.service.next").exists())
        self.assertEqual(self.recorded(), [])

    def test_a_late_run_after_the_files_were_moved_succeeds_with_nothing_to_move(self):
        (self.stubs / "collector.next").write_text("#!/bin/sh\n# next\n")
        first = self.restart("--scheduled")
        second = self.restart("--scheduled")
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual((self.stubs / "collector").read_text(), "#!/bin/sh\n# next\n")

    def test_stable_seconds_with_leading_zeros_count_by_their_value(self):
        for value in ["00600", "0600", "007", "01"]:
            result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS=value)
            self.assertEqual(result.returncode, 0, f"{value}: {result.stderr}")
            self.assertIn(f"{int(value)}초 동안 active", result.stdout)
        for value in ["00601", "0000", "000"]:
            result = self.restart("--scheduled", VALLY_COLLECTOR_STABLE_SECONDS=value)
            self.assertEqual(result.returncode, 2, value)


class WebBuildTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.node_bin = Path(self.temp.name) / "node-bin"
        self.node_bin.mkdir()
        self.stub_recording("pnpm")

    def test_missing_node_bin_fails_with_guidance_and_does_not_call_pnpm(self):
        result = self.run_script("web-build")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("VALLY_NODE_BIN", result.stderr)
        self.assertIn("ls ~/.local/share/fnm/node-versions", result.stderr)
        self.assertIn("deploy.json", result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_node_bin_without_pnpm_fails_even_when_another_pnpm_is_on_path(self):
        result = self.run_script("web-build", VALLY_NODE_BIN=str(self.node_bin))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(str(self.node_bin), result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_runs_install_then_build_in_web_folder(self):
        for name in ["pnpm"]:
            (self.stubs / name).rename(self.node_bin / name)
        result = self.run_script("web-build", VALLY_NODE_BIN=str(self.node_bin))
        self.assertEqual(result.returncode, 0, result.stderr)
        web = (self.root / "web").resolve()
        self.assertEqual(self.recorded(), [f"pnpm install --frozen-lockfile jobs=4 cwd={web}", f"pnpm build jobs=4 cwd={web}"])


class BackupTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.data = Path(self.temp.name) / "data"
        (self.data / "server").mkdir(parents=True)
        database = sqlite3.connect(self.data / "server/vally.db")
        database.execute("create table watch (code text)")
        database.execute("insert into watch values ('005930')")
        database.commit()
        database.close()
        self.folder = self.data / "backups"

    def test_copies_database_with_ok_integrity(self):
        result = self.run_script("backup", VALLY_DATA_DIR=str(self.data))
        self.assertEqual(result.returncode, 0, result.stderr)
        [copy_path] = list(self.folder.glob("vally-*.db"))
        copy = sqlite3.connect(copy_path)
        self.assertEqual(copy.execute("pragma integrity_check").fetchone()[0], "ok")
        self.assertEqual(copy.execute("select code from watch").fetchall(), [("005930",)])
        copy.close()
        self.assertEqual(list(self.folder.glob("*.part")), [])

    def test_keep_removes_oldest_first(self):
        self.folder.mkdir()
        old = ["vally-20200101-000000.db", "vally-20200102-000000.db", "vally-20200103-000000.db"]
        for name in old:
            (self.folder / name).write_bytes(b"old")
        result = self.run_script("backup", VALLY_DATA_DIR=str(self.data), VALLY_BACKUP_KEEP="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        remaining = sorted(path.name for path in self.folder.glob("vally-*.db"))
        self.assertEqual(len(remaining), 2)
        self.assertEqual(remaining[0], old[2])
        self.assertTrue(remaining[1] > old[2])

    def test_missing_source_fails_naming_path(self):
        (self.data / "server/vally.db").unlink()
        result = self.run_script("backup", VALLY_DATA_DIR=str(self.data))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(str(self.data / "server/vally.db"), result.stderr)
        self.assertFalse(self.folder.exists())

    def test_data_folder_with_uri_special_characters_is_backed_up(self):
        special = Path(self.temp.name) / "data#1?x"
        shutil.move(self.data, special)
        result = self.run_script("backup", VALLY_DATA_DIR=str(special))
        self.assertEqual(result.returncode, 0, result.stderr)
        [copy_path] = list((special / "backups").glob("vally-*.db"))
        copy = sqlite3.connect(copy_path)
        self.assertEqual(copy.execute("select code from watch").fetchall(), [("005930",)])
        copy.close()

    def test_rejects_keep_below_one(self):
        result = self.run_script("backup", VALLY_DATA_DIR=str(self.data), VALLY_BACKUP_KEEP="0")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("VALLY_BACKUP_KEEP", result.stderr)

    def test_default_data_folder_is_home_vally_data(self):
        default = Path(self.temp.name) / "vally-data"
        shutil.move(self.data, default)
        result = self.run_script("backup")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list((default / "backups").glob("vally-*.db"))), 1)


class ApiBackupTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.data = Path(self.temp.name) / "data"
        (self.data / "server").mkdir(parents=True)
        sqlite3.connect(self.data / "server/vally.db").close()
        self.folder = self.data / "backups/tikk-api"
        self.config = Path(self.temp.name) / "offsite"
        self.puts = []
        self.status = 200
        test = self

        class Bucket(http.server.BaseHTTPRequestHandler):
            def do_PUT(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                test.puts.append((self.path, dict(self.headers), body))
                self.send_response(test.status)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, format, *args):
                pass

        self.server = http.server.HTTPServer(("127.0.0.1", 0), Bucket)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        write_stub(self.stubs, "age", 'printf "age-encryption.org/v1\\n" > "$5"\ncksum "$6" >> "$5"\n')

    def create_api_database(self):
        (self.data / "tikk-api").mkdir()
        database = sqlite3.connect(self.data / "tikk-api/api.db")
        database.execute("pragma journal_mode=wal")
        database.execute("pragma wal_autocheckpoint=0")
        database.execute("create table accounts (name text) strict")
        database.execute("insert into accounts values ('first')")
        database.commit()
        self.addCleanup(database.close)
        return database

    def write_config(self, mode=0o600, **changes):
        values = {
            "age_recipient": "age1synthetic",
            "endpoint": f"http://127.0.0.1:{self.server.server_port}",
            "bucket": "backups",
            "access_key_id": "synthetic-id",
            "secret_access_key": "synthetic-secret",
        } | changes
        self.config.write_text("".join(f"{key}={value}\n" for key, value in values.items()))
        self.config.chmod(mode)

    def backup(self, *arguments, **env):
        return self.run_script("backup", *arguments, VALLY_DATA_DIR=str(self.data), TIKK_OFFSITE_CONFIG=str(self.config), **env)

    def unpacked(self, packed):
        plain = Path(self.temp.name) / "unpacked.db"
        plain.write_bytes(gzip.decompress(packed.read_bytes()))
        return plain

    def rows(self, path):
        copy = sqlite3.connect(path)
        try:
            return copy.execute("select name from accounts").fetchall()
        finally:
            copy.close()

    def test_without_api_database_the_deploy_step_only_backs_up_the_server(self):
        result = self.backup()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.folder.exists())

    def test_api_mode_without_database_fails_naming_path(self):
        result = self.backup("api")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(str(self.data / "tikk-api/api.db"), result.stderr)

    def test_configured_database_path_that_is_missing_fails_the_deploy_step(self):
        missing = Path(self.temp.name) / "elsewhere.db"
        result = self.backup(TIKK_API_DB_PATH=str(missing))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(str(missing), result.stderr)

    def test_snapshot_includes_rows_still_in_the_wal_and_is_private(self):
        self.create_api_database()
        result = self.backup()
        self.assertEqual(result.returncode, 0, result.stderr)
        [daily] = list((self.folder / "daily").iterdir())
        self.assertRegex(daily.name, r"^api-\d{8}\.db\.gz$")
        self.assertEqual(self.rows(self.unpacked(daily)), [("first",)])
        self.assertEqual(stat.S_IMODE(daily.stat().st_mode), 0o600)
        for folder in (self.folder, self.folder / "daily"):
            self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o700)
        self.assertEqual(sorted(path.name for path in self.folder.iterdir()), [".lock", "daily"])
        self.assertEqual(self.puts, [])

    def test_keeps_seven_compressed_daily_snapshots(self):
        self.create_api_database()
        (self.folder / "daily").mkdir(parents=True)
        for index in range(12):
            (self.folder / "daily" / f"api-2019{index:04d}.db.gz").write_bytes(b"old")
        result = self.backup("api")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list((self.folder / "daily").iterdir())), 7)
        self.assertFalse((self.folder / "daily/api-20190005.db.gz").exists())
        self.assertTrue((self.folder / "daily/api-20190006.db.gz").exists())

    def test_a_later_run_on_the_same_day_replaces_that_day(self):
        database = self.create_api_database()
        self.assertEqual(self.backup("api").returncode, 0)
        database.execute("insert into accounts values ('second')")
        database.commit()
        result = self.backup("api")
        self.assertEqual(result.returncode, 0, result.stderr)
        newest = max((self.folder / "daily").iterdir())
        self.assertEqual(self.rows(self.unpacked(newest)), [("first",), ("second",)])

    def test_without_offsite_config_stays_local(self):
        self.create_api_database()
        result = self.backup("api")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("로컬에만", result.stdout)
        self.assertEqual(self.puts, [])
        self.assertFalse((self.folder / "last-upload").exists())

    def test_uploads_only_ciphertext_under_hourly_and_daily_keys(self):
        self.create_api_database()
        self.write_config()
        result = self.backup("api")
        self.assertEqual(result.returncode, 0, result.stderr)
        [hourly, daily] = self.puts
        self.assertRegex(hourly[0], r"^/backups/tikk-api/hourly/api-\d{8}-\d{6}\.db\.gz\.age$")
        self.assertRegex(daily[0], r"^/backups/tikk-api/daily/api-\d{8}\.db\.gz\.age$")
        for _, headers, body in self.puts:
            self.assertTrue(body.startswith(b"age-encryption.org/v1"))
            self.assertTrue(headers["Authorization"].startswith("AWS4-HMAC-SHA256 Credential=synthetic-id/"))
        self.assertNotIn("synthetic-secret", result.stdout + result.stderr)
        self.assertTrue((self.folder / "last-upload").is_file())
        self.assertEqual(list(self.folder.glob(".upload-*")), [])

    def test_rejected_upload_fails_and_keeps_the_local_snapshot(self):
        self.create_api_database()
        self.write_config()
        self.status = 403
        result = self.backup("api")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("원격 업로드에 실패", result.stderr)
        self.assertEqual(len(list((self.folder / "daily").iterdir())), 1)
        self.assertFalse((self.folder / "last-upload").exists())

    def test_nothing_is_uploaded_when_encryption_does_not_produce_ciphertext(self):
        self.create_api_database()
        self.write_config()
        for body in ("exit 1\n", 'cp "$6" "$5"\n'):
            with self.subTest(body=body):
                write_stub(self.stubs, "age", body)
                result = self.backup("api")
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.puts, [])
                self.assertEqual(list(self.folder.glob(".upload-*")), [])

    def test_unsafe_offsite_config_is_refused_before_upload(self):
        self.create_api_database()
        cases = {
            "open permission": {"mode": 0o644},
            "identity instead of recipient": {"age_recipient": "AGE-SECRET-KEY-1SYNTHETIC"},
            "plain remote endpoint": {"endpoint": "http://example.invalid"},
        }
        for name, changes in cases.items():
            with self.subTest(name):
                self.write_config(**changes)
                result = self.backup("api")
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("AGE-SECRET-KEY-1SYNTHETIC", result.stdout + result.stderr)
                self.assertEqual(self.puts, [])


class RestartTest(DeployScriptCase):
    def stub_flaky(self, name, failures, restart_ok=False):
        counter = Path(self.temp.name) / f"{name}.count"
        restart_case = f'if [ "$2" = restart ]; then echo "{name} $*" >> "{self.calls}"; exit 0; fi\n' if restart_ok else ""
        write_stub(self.stubs, name, f'''{restart_case}echo "{name} $*" >> "{self.calls}"
count=$(cat "{counter}" 2>/dev/null || echo 0)
echo $((count + 1)) > "{counter}"
[ "$count" -ge {failures} ]
''')

    def test_succeeds_after_transient_failures(self):
        self.stub_flaky("systemctl", 1, restart_ok=True)
        self.stub_flaky("curl", 1)
        result = self.run_script("restart", VALLY_SERVICE="demo.service", VALLY_HEALTH_URL="http://127.0.0.1:1/health")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.recorded()
        self.assertEqual(calls[0], "systemctl --user restart demo.service")
        self.assertIn("systemctl --user is-active --quiet demo.service", calls)
        self.assertGreaterEqual(sum(call.startswith("curl") for call in calls), 2)
        self.assertTrue(all("http://127.0.0.1:1/health" in call for call in calls if call.startswith("curl")))

    def test_invalid_wait_fails_before_restarting(self):
        self.stub_flaky("systemctl", 0, restart_ok=True)
        for wait in ["0", "abc", "1.5"]:
            result = self.run_script("restart", VALLY_RESTART_WAIT=wait)
            self.assertEqual(result.returncode, 2, wait)
            self.assertIn("VALLY_RESTART_WAIT", result.stderr)
        self.assertEqual(self.recorded(), [])

    def test_fails_with_journal_guidance_when_never_healthy(self):
        self.stub_flaky("systemctl", 0, restart_ok=True)
        write_stub(self.stubs, "curl", "exit 22\n")
        result = self.run_script("restart", VALLY_RESTART_WAIT="2", VALLY_SERVICE="demo.service")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("journalctl --user -u demo.service", result.stderr)
        self.assertIn("2초", result.stderr)


class CommittedModeTest(unittest.TestCase):
    def test_all_scripts_are_committed_executable(self):
        listing = subprocess.run(["git", "ls-files", "-s", "deploy/"], cwd=DEPLOY.parent, check=True, capture_output=True, text=True).stdout
        modes = {line.split("\t")[1]: line.split()[0] for line in listing.splitlines()}
        for name in SCRIPTS:
            self.assertEqual(modes.get(f"deploy/{name}"), "100755", name)

    def test_working_copy_is_executable(self):
        for name in SCRIPTS:
            self.assertTrue((DEPLOY / name).stat().st_mode & stat.S_IXUSR, name)

    def test_server_unit_sets_hoga_data_dir_matching_collector(self):
        def env_value(unit_name, key):
            prefix = f"Environment={key}="
            for line in (DEPLOY / "systemd" / unit_name).read_text().splitlines():
                if line.startswith(prefix):
                    return line[len(prefix):]
            return None

        collector_dir = env_value("vally-collector.service", "VALLY_DATA")
        server_dir = env_value("vally-server.service", "VALLY_HOGA_DATA_DIR")
        self.assertIsNotNone(collector_dir)
        self.assertEqual(server_dir, collector_dir)


class ServerUnitTemplateTest(unittest.TestCase):
    def service_entries(self, unit_name):
        entries = {}
        in_service = False
        for raw in (DEPLOY / "systemd" / unit_name).read_text().splitlines():
            line = raw.strip()
            if not line or line.startswith(("#", ";")):
                continue
            if line.startswith("[") and line.endswith("]"):
                in_service = line == "[Service]"
                continue
            if in_service and "=" in line:
                key, value = line.split("=", 1)
                entries.setdefault(key, []).append(value)
        return entries

    def test_server_and_dev_units_set_nofile_limit_and_rollback_safe_restart(self):
        for unit_name in ("vally-server.service", "vally-dev.service"):
            with self.subTest(unit=unit_name):
                entries = self.service_entries(unit_name)
                self.assertEqual(entries.get("Type"), ["simple"])
                self.assertEqual(entries.get("Restart"), ["on-failure"])
                self.assertEqual(entries.get("RestartSec"), ["10"])
                self.assertEqual(entries.get("TimeoutStopSec"), ["60"])
                self.assertEqual(entries.get("LimitNOFILE"), ["65536"])
                self.assertNotIn("WatchdogSec", entries)


class DevUnitTemplateTest(unittest.TestCase):
    def parse_unit_env(self, unit_name):
        values = {}
        for line in (DEPLOY / "systemd" / unit_name).read_text().splitlines():
            if line.startswith("Environment="):
                key, value = line.removeprefix("Environment=").split("=", 1)
                values[key] = value
        return values

    def test_vally_dev_service_is_isolated_mock_and_reads_collector_data(self):
        unit_text = (DEPLOY / "systemd/vally-dev.service").read_text()
        env = self.parse_unit_env("vally-dev.service")
        collector_env = self.parse_unit_env("vally-collector.service")
        server_env = self.parse_unit_env("vally-server.service")

        self.assertIn("WorkingDirectory=%h/apps/vallythevally-dev", unit_text)
        self.assertIn("ExecStart=%h/apps/vallythevally-dev/target/release/vally-server", unit_text)
        self.assertEqual(env.get("VALLY_KIWOOM_ENV"), "mock")
        self.assertEqual(env.get("VALLY_BIND"), "127.0.0.1:8082")
        self.assertEqual(env.get("VALLY_SCREENER_UPDATE_ON_START"), "off")
        self.assertEqual(env.get("VALLY_LOCK_PATH"), "%t/vallythevally/dev/server.lock")
        self.assertEqual(env.get("VALLY_TOKEN_PATH"), "%h/.local/state/vallythevally/dev/token.json")
        self.assertEqual(env.get("VALLY_KIWOOM_KEY_PATH"), "%h/.local/state/vallythevally/dev/kiwoom-key.json")
        self.assertEqual(env.get("VALLY_DB_PATH"), "%h/vally-data/dev/vally.db")
        self.assertEqual(env.get("VALLY_SCREENER_DB_PATH"), "%h/vally-data/dev/screener.duckdb")
        self.assertEqual(env.get("VALLY_FINANCIAL_DB_PATH"), server_env.get("VALLY_FINANCIAL_DB_PATH"))
        self.assertEqual(env.get("VALLY_HOGA_DATA_DIR"), collector_env.get("VALLY_DATA"))
        self.assertEqual(env.get("VALLY_SHARED_DATA_DIR"), "%h/vally-data/hoga/shared")
        self.assertEqual(env.get("VALLY_STATIC_DIR"), "%h/apps/vallythevally-dev/web/dist")
        for forbidden in ("VALLY_ENV_FILE", "VALLY_COLLECTOR_SOCKET", "VALLY_COLLECTOR_TELEGRAM", "VALLY_TAILNET_HOSTS"):
            self.assertNotIn(forbidden, env)
        self.assertNotIn(".ts.net", unit_text)


class DevPreviewScriptTest(unittest.TestCase):
    SCRIPT = DEPLOY.parent / "scripts/dev-preview.sh"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.stubs = Path(self.temp.name) / "stubs"
        self.calls = Path(self.temp.name) / "calls"
        self.ssh_stdin = Path(self.temp.name) / "ssh-stdin"
        self.stubs.mkdir()
        write_stub(self.stubs, "rsync", f'echo "rsync $*" >> "{self.calls}"\n')
        write_stub(
            self.stubs,
            "ssh",
            f'echo "ssh $*" >> "{self.calls}"\nif [ ! -t 0 ]; then cat >> "{self.ssh_stdin}"; echo "---END-SSH---" >> "{self.ssh_stdin}"; fi\n',
        )

    def run_preview(self, *arguments, **env):
        full = {key: value for key, value in os.environ.items() if not key.startswith("VALLY_")}
        full["HOME"] = self.temp.name
        full["PATH"] = f"{self.stubs}:{full['PATH']}"
        full.update(env)
        return subprocess.run([str(self.SCRIPT), *arguments], cwd=DEPLOY.parent, env=full, capture_output=True, text=True, timeout=60)

    def recorded(self):
        return self.calls.read_text().splitlines() if self.calls.exists() else []

    def stdin_text(self):
        return self.ssh_stdin.read_text() if self.ssh_stdin.exists() else ""

    def test_script_is_executable_0755(self):
        listing = subprocess.run(["git", "ls-files", "-s", "scripts/dev-preview.sh"], cwd=DEPLOY.parent, check=True, capture_output=True, text=True).stdout.strip()
        self.assertTrue(listing.startswith("100755 "), listing)
        self.assertTrue(self.SCRIPT.stat().st_mode & stat.S_IXUSR)

    def test_missing_host_fails_with_exit_2(self):
        result = self.run_preview()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.recorded(), [])

    def test_prod_service_and_port_guards_exit_2_without_calling_ssh_or_rsync(self):
        cases = [
            {"VALLY_PREVIEW_SERVICE": "vally-server.service"},
            {"VALLY_PREVIEW_HTTPS_PORT": "443"},
            {"VALLY_PREVIEW_PORT": "8080"},
        ]
        for extra_env in cases:
            with self.subTest(env=extra_env):
                result = self.run_preview("--host", "dev@preview-box", **extra_env)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(self.recorded(), [])

    def test_default_deploy_rsyncs_without_secrets_or_dbs_then_builds_and_restarts(self):
        result = self.run_preview("--host", "dev@preview-box")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.recorded()
        self.assertEqual(len(calls), 2)
        self.assertTrue(calls[0].startswith("rsync -az --delete "))
        for excluded in ("--exclude=.git", "--exclude=target", "--exclude=node_modules", "--exclude=.env", "--exclude=.env.*", "--exclude=*.db", "--exclude=*.db-*"):
            self.assertIn(excluded, calls[0])
        self.assertIn("dev@preview-box:apps/vallythevally-dev/", calls[0])
        self.assertTrue(calls[1].startswith("ssh -o BatchMode=yes dev@preview-box bash -s -- "))
        script = self.stdin_text()
        self.assertIn("cargo build --locked --release -p server", script)
        self.assertIn("pnpm install --frozen-lockfile && pnpm build", script)
        self.assertIn("systemctl --user restart", script)
        self.assertIn("/api/screener/status", script)
        self.assertIn("/api/system/kiwoom", script)
        self.assertIn('"mock"', script)

    def test_stop_only_stops_vally_dev_service(self):
        result = self.run_preview("--host", "dev@preview-box", "--stop")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.recorded()
        self.assertEqual(calls, ["ssh -o BatchMode=yes dev@preview-box systemctl --user stop vally-dev.service"])
        self.assertNotIn("vally-server.service", calls[0])

    def test_setup_configures_8443_without_touching_443_or_prod_service(self):
        result = self.run_preview("--host", "dev@preview-box", "--setup", "--tailnet-host", "server.example.ts.net")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.recorded()
        self.assertEqual(len(calls), 1)
        self.assertIn("vally-dev.service 8082 8443 server.example.ts.net", calls[0])
        script = self.stdin_text()
        self.assertIn("Environment=VALLY_TAILNET_HOSTS=", script)
        self.assertIn("tailscale serve --bg --https=\"$https_port\" \"http://127.0.0.1:${port}\"", script)
        self.assertIn("systemctl --user daemon-reload", script)
        self.assertNotIn("443", calls[0].replace("8443", ""))
        self.assertNotIn("vally-server.service", calls[0])
        self.assertNotIn("vally-server.service", script)


class OperatorServerDeploySwitchTest(DeployScriptCase):
    def setUp(self):
        super().setUp()
        shutil.copytree(DEPLOY / "systemd", self.root / "deploy" / "systemd")
        self.units = Path(self.temp.name) / "units"
        self.units.mkdir()
        (self.units / "vally-server.service").write_text("[Service]\nExecStart=/old\n")
        write_stub(self.stubs, "systemctl", f'echo "systemctl $*" >> "{self.calls}"\nexit 0\n')
        write_stub(self.stubs, "curl", f'echo "curl $*" >> "{self.calls}"\nexit 0\n')

    def test_server_install_off_makes_zero_calls_and_leaves_unit_untouched(self):
        result = self.run_script(
            "server-install",
            VALLY_SYSTEMD_USER_DIR=str(self.units),
            VALLY_DEPLOY_OPERATOR_SERVER="off",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded(), [])
        self.assertEqual((self.units / "vally-server.service").read_text(), "[Service]\nExecStart=/old\n")

    def test_server_install_invalid_switch_fails_with_code_2(self):
        result = self.run_script(
            "server-install",
            VALLY_SYSTEMD_USER_DIR=str(self.units),
            VALLY_DEPLOY_OPERATOR_SERVER="maybe",
        )
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.recorded(), [])

    def test_restart_off_skips_vally_server_with_zero_calls_and_default_keeps_order(self):
        off = self.run_script("restart", VALLY_DEPLOY_OPERATOR_SERVER="off")
        self.assertEqual(off.returncode, 0, off.stderr)
        self.assertEqual(self.recorded(), [])

        bad = self.run_script("restart", VALLY_DEPLOY_OPERATOR_SERVER="invalid")
        self.assertEqual(bad.returncode, 2)
        self.assertEqual(self.recorded(), [])

        default = self.run_script("restart", VALLY_RESTART_WAIT="5")
        self.assertEqual(default.returncode, 0, default.stderr)
        self.assertEqual(
            self.recorded(),
            [
                "systemctl --user restart vally-server.service",
                "systemctl --user is-active --quiet vally-server.service",
                "curl -fsS -o /dev/null --max-time 2 http://127.0.0.1:8080/api/system/market-source",
            ],
        )


class OperatorRetireTest(DeployScriptCase):
    SECRET_MARKER = "SECRET_MARKER_DO_NOT_ECHO_9981"

    def setUp(self):
        super().setUp()
        self.fake_repo = Path(self.temp.name) / "fake-repo"
        (self.fake_repo / "scripts").mkdir(parents=True)
        self.parity_rc = Path(self.temp.name) / "parity-rc"
        self.parity_rc.write_text("0")
        (self.fake_repo / "scripts" / "operator_parity.py").write_text(
            f'import pathlib, sys\nsys.exit(int(pathlib.Path("{self.parity_rc}").read_text().strip()))\n'
        )
        self.api_env = Path(self.temp.name) / "api.env"
        self.att_dir = Path(self.temp.name) / "att"
        self.att_dir.mkdir()
        self.attests = {}
        for name in ("direct-day1", "parity-e2e", "migration", "themes-cli", "alert-test"):
            f = self.att_dir / f"{name}.txt"
            f.write_text(f"ok {self.SECRET_MARKER}\n")
            self.attests[name] = str(f)

        self.curl_state = Path(self.temp.name) / "curl-state"
        self.curl_state.mkdir()
        self.set_curl_responses(
            kiwoom=f'{{"keys": [], "alias": "{self.SECRET_MARKER}"}}',
            accumulate='{"rules": []}',
            auto_orders='{"masterEnabled": false, "rules": []}',
        )
        write_stub(
            self.stubs,
            "curl",
            f"""url=""
for arg in "$@"; do url="$arg"; done
if [ -e "{self.curl_state}/fail" ]; then exit 7; fi
case "$url" in
    */api/system/kiwoom/keys) cat "{self.curl_state}/kiwoom.json" ;;
    */api/system/kiwoom) printf '{{"keySource":"none"}}' ;;
    */api/accumulate) cat "{self.curl_state}/accumulate.json" ;;
    */api/trading/auto-orders) cat "{self.curl_state}/auto_orders.json" ;;
    *) exit 22 ;;
esac
""",
        )

    def set_curl_responses(self, kiwoom=None, accumulate=None, auto_orders=None):
        if kiwoom is not None:
            (self.curl_state / "kiwoom.json").write_text(kiwoom)
        if accumulate is not None:
            (self.curl_state / "accumulate.json").write_text(accumulate)
        if auto_orders is not None:
            (self.curl_state / "auto_orders.json").write_text(auto_orders)

    def write_stage_a_env(self):
        self.api_env.write_text(
            f"TIKK_API_OPERATORS=acct-{self.SECRET_MARKER}\n"
            f"TIKK_API_CATALOG_WORKSPACE=ws-{self.SECRET_MARKER}\n"
            f"TIKK_API_COLLECTOR_SOCKET=/tmp/supervise.sock\n"
        )

    def stage_a_args(self, skip_attest=None):
        args = [
            "check",
            "--stage",
            "a",
            "--repo-root",
            str(self.fake_repo),
            "--api-env",
            str(self.api_env),
        ]
        for name, path in self.attests.items():
            if name != skip_attest:
                args += ["--attest", f"{name}={path}"]
        return args

    def test_stage_a_passes_when_all_satisfied_and_redacts_secrets(self):
        self.write_stage_a_env()
        result = self.run_script("operator-retire", *self.stage_a_args())
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn(self.SECRET_MARKER, result.stdout)
        self.assertNotIn(self.SECRET_MARKER, result.stderr)
        self.assertIn("사람 확인: 통과", result.stdout)

    def test_stage_a_returns_1_on_unclassified_parity_remaining_key_or_missing_attest(self):
        self.write_stage_a_env()

        self.parity_rc.write_text("1")
        unclassified = self.run_script("operator-retire", *self.stage_a_args())
        self.assertEqual(unclassified.returncode, 1, unclassified.stdout)
        self.parity_rc.write_text("0")

        self.set_curl_responses(kiwoom=f'{{"keys": [{{"alias": "{self.SECRET_MARKER}"}}]}}')
        one_key = self.run_script("operator-retire", *self.stage_a_args())
        self.assertEqual(one_key.returncode, 1, one_key.stdout)
        self.assertNotIn(self.SECRET_MARKER, one_key.stdout + one_key.stderr)
        self.set_curl_responses(kiwoom='{"keys": []}')

        missing_att = self.run_script("operator-retire", *self.stage_a_args(skip_attest="alert-test"))
        self.assertEqual(missing_att.returncode, 1, missing_att.stdout)

    def test_stage_a_returns_2_when_curl_fails(self):
        self.write_stage_a_env()
        (self.curl_state / "fail").write_text("")
        result = self.run_script("operator-retire", *self.stage_a_args())
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)

    def _setup_stage_b_fixture(self, serve_text, screener_state="active", etf_state="active", drop_path=None):
        data_root = Path(self.temp.name) / "data-b"
        screener_db = data_root / "screener-copy.duckdb"
        etf_pdf = data_root / "etf-pdf" / "pdf" / "20261120"
        etf_shares = data_root / "etf-shares" / "days"
        fin_db = data_root / "financials.db"
        hoga_dir = data_root / "hoga" / "store" / "20261120"
        shared_dir = data_root / "shared" / "symbols"
        for d in (etf_pdf, etf_shares, hoga_dir, shared_dir):
            d.mkdir(parents=True, exist_ok=True)
        for f in (
            screener_db,
            etf_pdf / "091160.json",
            etf_shares / "20261120.json",
            fin_db,
            hoga_dir / "complete.json",
            shared_dir / "20261120.json",
        ):
            f.write_text("ok")
        if drop_path == "screener":
            screener_db.unlink()

        self.api_env.write_text(
            f"TIKK_API_OPERATORS=acct-{self.SECRET_MARKER}\n"
            f"TIKK_API_SCREENER_DB={screener_db}\n"
            f"TIKK_API_ETF_PDF_DIR={data_root / 'etf-pdf'}\n"
            f"TIKK_API_ETF_SHARES_DIR={data_root / 'etf-shares'}\n"
            f"TIKK_API_FINANCIAL_DB={fin_db}\n"
            f"TIKK_API_HOGA_DIR={data_root / 'hoga'}\n"
            f"TIKK_API_SHARED_DIR={data_root / 'shared'}\n"
        )
        backup_dir = Path(self.temp.name) / "backups"
        backup_dir.mkdir(exist_ok=True)
        (backup_dir / "vally-20261120.db").write_text("backup-data")

        unit_start_usec = int((time.time() - 3600) * 1_000_000)
        write_stub(self.stubs, "tailscale", f"cat <<'EOF'\n{serve_text}\nEOF\n")
        write_stub(
            self.stubs,
            "systemctl",
            f"""case "$2" in
    is-active)
        case "$3" in
            vally-screener.service) echo "{screener_state}"; [ "{screener_state}" = active ] || exit 3 ;;
            vally-etf.service) echo "{etf_state}"; [ "{etf_state}" = active ] || exit 3 ;;
            *) echo "active" ;;
        esac
        ;;
    cat)
        echo "Environment=VALLY_SCREENER_MODE=copy"
        echo "Environment=VALLY_ETF_COLLECT=off"
        echo "Environment=VALLY_KRX_API_KEY={self.SECRET_MARKER}"
        ;;
    show)
        echo "ActiveState=active"
        echo "ActiveEnterTimestampUSec={unit_start_usec}"
        ;;
esac
""",
        )
        return backup_dir

    def test_stage_b_cases_and_secret_redaction(self):
        clean_serve = "https://server.example.ts.net:8443 (tailnet only)\n|-- / proxy http://127.0.0.1:8082"
        dirty_serve = (
            "https://server.example.ts.net (tailnet only)\n"
            "|-- / proxy http://127.0.0.1:8080\n"
            "https://server.example.ts.net:8443 (tailnet only)\n"
            "|-- / proxy http://127.0.0.1:8082"
        )

        backup_dir = self._setup_stage_b_fixture(clean_serve)
        ok_5 = self.run_script(
            "operator-retire",
            "check",
            "--stage",
            "b",
            "--since",
            "2026-11-16",
            "--today",
            "2026-11-23",
            "--api-env",
            str(self.api_env),
            "--backup-dir",
            str(backup_dir),
        )
        self.assertEqual(ok_5.returncode, 0, ok_5.stdout + ok_5.stderr)
        self.assertNotIn(self.SECRET_MARKER, ok_5.stdout + ok_5.stderr)

        four_days = self.run_script(
            "operator-retire",
            "check",
            "--stage",
            "b",
            "--since",
            "2026-11-16",
            "--today",
            "2026-11-20",
            "--api-env",
            str(self.api_env),
            "--backup-dir",
            str(backup_dir),
        )
        self.assertEqual(four_days.returncode, 1, four_days.stdout)

        self._setup_stage_b_fixture(dirty_serve)
        still_443 = self.run_script(
            "operator-retire",
            "check",
            "--stage",
            "b",
            "--since",
            "2026-11-16",
            "--today",
            "2026-11-23",
            "--api-env",
            str(self.api_env),
            "--backup-dir",
            str(backup_dir),
        )
        self.assertEqual(still_443.returncode, 1, still_443.stdout)

        self._setup_stage_b_fixture(clean_serve, screener_state="inactive")
        screener_off = self.run_script(
            "operator-retire",
            "check",
            "--stage",
            "b",
            "--since",
            "2026-11-16",
            "--today",
            "2026-11-23",
            "--api-env",
            str(self.api_env),
            "--backup-dir",
            str(backup_dir),
        )
        self.assertEqual(screener_off.returncode, 1, screener_off.stdout)

        self._setup_stage_b_fixture(clean_serve, drop_path="screener")
        missing_path = self.run_script(
            "operator-retire",
            "check",
            "--stage",
            "b",
            "--since",
            "2026-11-16",
            "--today",
            "2026-11-23",
            "--api-env",
            str(self.api_env),
            "--backup-dir",
            str(backup_dir),
        )
        self.assertEqual(missing_path.returncode, 2, missing_path.stdout + missing_path.stderr)

    def test_stage_b_inspects_all_subdirs_ignores_comments_and_reads_server_env(self):
        clean_serve = "https://server.example.ts.net:8443 (tailnet only)\n|-- / proxy http://127.0.0.1:8082"
        backup_dir = self._setup_stage_b_fixture(clean_serve)
        data_root = Path(self.temp.name) / "data-b"

        old_time = time.time() - 7200
        vi_events = data_root / "shared" / "vi_events"
        vi_events.mkdir(parents=True, exist_ok=True)
        stale_vi = vi_events / "20261119.json"
        stale_vi.write_text("old")
        os.utime(stale_vi, (old_time, old_time))

        hoga_store = data_root / "hoga" / "store" / "20261120" / "complete.json"
        os.utime(hoga_store, (old_time, old_time))
        hoga_raw = data_root / "hoga" / "raw" / "20261120"
        hoga_raw.mkdir(parents=True, exist_ok=True)
        (hoga_raw / "stream.bin").write_text("fresh")

        server_env_file = Path(self.temp.name) / "server.env"
        server_env_file.write_text("VALLY_SCREENER_MODE=copy\nVALLY_ETF_COLLECT=off\n")
        unit_start_usec = int((time.time() - 3600) * 1_000_000)

        write_stub(
            self.stubs,
            "systemctl",
            f"""case "$2" in
    is-active) echo "active" ;;
    cat)
        echo "# Environment=VALLY_SCREENER_MODE=copy"
        echo "# Environment=VALLY_ETF_COLLECT=off"
        ;;
    show)
        echo "ActiveState=active"
        echo "ActiveEnterTimestampUSec={unit_start_usec}"
        ;;
esac
""",
        )
        commented = self.run_script(
            "operator-retire",
            "check",
            "--stage",
            "b",
            "--since",
            "2026-11-16",
            "--today",
            "2026-11-23",
            "--api-env",
            str(self.api_env),
            "--backup-dir",
            str(backup_dir),
        )
        self.assertEqual(commented.returncode, 1, commented.stdout)

        write_stub(
            self.stubs,
            "systemctl",
            f"""case "$2" in
    is-active) echo "active" ;;
    cat)
        echo "Environment=VALLY_ENV_FILE={server_env_file}"
        ;;
    show)
        echo "ActiveState=active"
        echo "ActiveEnterTimestampUSec={unit_start_usec}"
        ;;
esac
""",
        )
        from_server_env = self.run_script(
            "operator-retire",
            "check",
            "--stage",
            "b",
            "--since",
            "2026-11-16",
            "--today",
            "2026-11-23",
            "--api-env",
            str(self.api_env),
            "--backup-dir",
            str(backup_dir),
        )
        self.assertEqual(from_server_env.returncode, 0, from_server_env.stdout + from_server_env.stderr)

    def test_operator_retire_source_has_no_mutating_commands(self):
        import ast

        script_path = DEPLOY / "operator-retire"
        self.assertTrue(os.access(script_path, os.X_OK))
        source = script_path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(script_path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                func_name = node.func.attr if isinstance(node.func, ast.Attribute) else (node.func.id if isinstance(node.func, ast.Name) else "")
                self.assertNotIn(func_name, {"unlink", "remove", "rmdir", "rmtree", "write_text", "write_bytes"})
                if func_name in {"run_cmd", "run", "Popen", "check_call", "check_output"} and node.args:
                    first = node.args[0]
                    if isinstance(first, ast.List):
                        literals = [e.value for e in first.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
                        if "systemctl" in literals:
                            for bad in ("stop", "disable", "start", "restart", "reload", "enable", "mask"):
                                self.assertNotIn(bad, literals, f"systemctl 변경 명령 금지: {literals}")
                        if "tailscale" in literals and "serve" in literals:
                            self.assertIn("status", literals, f"tailscale serve는 status 조회만 허용: {literals}")
                        if "curl" in literals:
                            for bad in ("-X", "POST", "PUT", "DELETE", "PATCH", "--data", "-d"):
                                self.assertNotIn(bad, literals, f"curl 변경 요청 금지: {literals}")


CADDY_IMAGE = "caddy:2.11.9-alpine"
CADDY_TEST_GLOBALS = "\tlocal_certs\n\tskip_install_trust\n\tdefault_bind 127.0.0.1\n\thttp_port {http}\n\thttps_port {https}\n"


def free_loopback_ports(count):
    sockets = [socket.socket() for _ in range(count)]
    try:
        for reserved in sockets:
            reserved.bind(("127.0.0.1", 0))
        return [reserved.getsockname()[1] for reserved in sockets]
    finally:
        for reserved in sockets:
            reserved.close()


class VaultSiteConnection(http.client.HTTPSConnection):
    def __init__(self, port):
        super().__init__("vault.tikk.trading", port, context=ssl._create_unverified_context(), timeout=5)

    def connect(self):
        plain = socket.create_connection(("127.0.0.1", self.port), self.timeout)
        self.sock = self._context.wrap_socket(plain, server_hostname=self.host)


class MultiuserCaddyAppVaultTest(DeployScriptCase):
    def _caddy_text(self):
        return (DEPLOY / "multiuser" / "Caddyfile").read_text(encoding="utf-8")

    def _vault_block(self):
        text = self._caddy_text()
        start = text.index("\nvault.tikk.trading {")
        return text[start:text.index("\n}\n", start)]

    def _snippet_csp(self, name):
        text = self._caddy_text()
        start = text.index(f"\n({name}) {{")
        return re.search(r'header Content-Security-Policy "([^"]*)"', text[start:text.index("\n}\n", start)]).group(1)

    def _start_caddy(self, web, vault):
        if shutil.which("docker") is None or subprocess.run(["docker", "image", "inspect", CADDY_IMAGE], capture_output=True).returncode != 0:
            self.skipTest(f"docker 이미지 {CADDY_IMAGE}가 없어 실제 Caddy 시험을 건너뜁니다")
        config = Path(self.temp.name) / "Caddyfile"
        text = self._caddy_text()
        self.assertTrue(text.startswith("{\n"))
        http_port, port = free_loopback_ports(2)
        config.write_text("{\n" + CADDY_TEST_GLOBALS.format(http=http_port, https=port) + text[2:], encoding="utf-8")
        name = f"tikk-caddy-test-{os.getpid()}"
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", "-v", name], capture_output=True)
        subprocess.run(
            [
                "docker", "run", "-d", "--pull", "never", "--name", name, "--network", "host",
                "-e", "TIKK_ACME_EMAIL=test@example.invalid",
                "-v", f"{config}:/etc/caddy/Caddyfile:ro",
                "-v", f"{web}:/opt/tikk/web:ro",
                "-v", f"{vault}:/etc/tikk/vault:ro",
                CADDY_IMAGE,
            ],
            check=True, capture_output=True, timeout=60,
        )
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            running = subprocess.run(["docker", "inspect", "--format", "{{.State.Running}}", name], capture_output=True, text=True)
            if running.stdout.strip() != "true":
                break
            try:
                self._vault_request(port, "/", "")
                return port
            except OSError:
                time.sleep(0.1)
        logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
        self.fail(f"Caddy가 뜨지 않았습니다: {logs.stderr[-3000:]}")

    def _vault_request(self, port, path, user_agent):
        connection = VaultSiteConnection(port)
        try:
            connection.request("GET", path, headers={"User-Agent": user_agent})
            response = connection.getresponse()
            return response.status, response.headers, response.read().decode("utf-8")
        finally:
            connection.close()

    def test_app_vault_block_sets_cache_headers_before_the_desktop_matcher(self):
        block = self._vault_block()
        self.assertIn("handle_path /app/*", block)
        self.assertIn("try_files /vault-app-direct", block)
        self.assertLess(block.index('header Cache-Control "private"'), block.index("handle @desktop_app"))
        self.assertLess(block.index('header Vary "User-Agent"'), block.index("handle @desktop_app"))
        self.assertIn("import vault-csp-direct-app", block)
        self.assertIn("import vault-worker-csp-app", block)

    def test_app_vault_path_requires_desktop_user_agent_and_direct_mode(self):
        web = Path(self.temp.name) / "web-root"
        vault = Path(self.temp.name) / "vault-etc"
        (web / "assets").mkdir(parents=True)
        vault.mkdir()
        (web / "vault.html").write_text("vault-document", encoding="utf-8")
        (web / "assets" / "worker.js").write_text("vault-worker", encoding="utf-8")
        (web / "vault-csp.caddy").write_text("import vault-csp-direct\n", encoding="utf-8")
        (vault / "vault-config.json").write_text('{"direct":true}', encoding="utf-8")
        marker = web / "vault-app-direct"
        marker.write_text("on\n", encoding="utf-8")
        port = self._start_caddy(web, vault)

        browser_ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0"
        desktop_ua = f"{browser_ua} TikkDesktop/0.1.0"
        app_paths = ("/app/vault.html", "/app/assets/worker.js", "/app/vault-config.json")

        expected = {
            "/app/vault.html": ("vault-document", self._snippet_csp("vault-csp-direct-app")),
            "/app/assets/worker.js": ("vault-worker", self._snippet_csp("vault-worker-csp-app")),
            "/app/vault-config.json": ('{"direct":true}', None),
        }
        for path, (body, policy) in expected.items():
            with self.subTest(path):
                status, headers, received = self._vault_request(port, path, desktop_ua)
                self.assertEqual((status, received), (200, body))
                self.assertEqual(headers.get_all("Cache-Control"), ["private"])
                self.assertIn("User-Agent", headers.get_all("Vary"))
                self.assertEqual(headers.get_all("Content-Security-Policy"), None if policy is None else [policy])

        for path in ("/app/unknown", "/app/vault-csp.caddy", "/app/vault-app-direct"):
            with self.subTest(path):
                self.assertEqual(self._vault_request(port, path, desktop_ua)[0], 404)

        for user_agent in (browser_ua, "", f"{browser_ua} NotTikkDesktop/0.1.0", f"{browser_ua} TikkDesktop/"):
            for path in app_paths:
                with self.subTest(path=path, user_agent=user_agent):
                    status, headers, _ = self._vault_request(port, path, user_agent)
                    self.assertEqual(status, 404)
                    self.assertEqual(headers.get_all("Cache-Control"), ["private"])
                    self.assertIn("User-Agent", headers.get_all("Vary"))

        status, headers, _ = self._vault_request(port, "/vault.html", desktop_ua)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get_all("Content-Security-Policy"), [self._snippet_csp("vault-csp-direct")])
        self.assertNotIn("127.0.0.1", headers["Content-Security-Policy"])

        marker.unlink()
        for path in app_paths:
            with self.subTest(path=path, marker=False):
                self.assertEqual(self._vault_request(port, path, desktop_ua)[0], 404)

    def test_multiuser_install_writes_the_app_vault_marker_and_refuses_direct_off(self):
        web_dir = Path(self.temp.name) / "tikk-web"
        web_dir.mkdir()
        dist = self.root / "web" / "dist"
        dist.mkdir(parents=True)
        (dist / "index.html").write_text("<html><head></head><body></body></html>", encoding="utf-8")
        rel = self.root / "target" / "release"
        rel.mkdir(parents=True)
        for name in ("tikk-api", "tikk-api-restore", "tikk-api-migrate", "feed-hub"):
            bin_path = rel / name
            bin_path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            bin_path.chmod(0o755)
        write_stub(self.stubs, "systemctl", "exit 0\n")
        write_stub(self.stubs, "curl", "exit 0\n")

        on_run = self.run_script(
            "multiuser-install",
            TIKK_WEB_DIR=str(web_dir),
            TIKK_DIRECT="on",
            TIKK_CADDY_RELOAD="true",
            TIKK_CADDY_ADMIN_PROBE="true",
        )
        self.assertEqual(on_run.returncode, 0, on_run.stderr)
        self.assertTrue((web_dir / "vault-app-direct").exists())

        web_dir_off = Path(self.temp.name) / "tikk-web-off"
        web_dir_off.mkdir()
        off_run = self.run_script(
            "multiuser-install",
            TIKK_WEB_DIR=str(web_dir_off),
            TIKK_DIRECT="off",
            TIKK_CADDY_RELOAD="true",
            TIKK_CADDY_ADMIN_PROBE="true",
        )
        self.assertNotEqual(off_run.returncode, 0)
        self.assertIn("TIKK_DIRECT=off는 게이트웨이 셀 퇴역으로 폐지됐습니다", off_run.stderr)
        self.assertIn("받은 값: off", off_run.stderr)
        self.assertFalse((web_dir_off / "vault-app-direct").exists())


class TikkWatchTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.stubs = self.home / "stubs"
        self.stubs.mkdir()
        self.data = self.home / "vally-data"
        self.db = self.data / "tikk-api/api.db"
        self.backups = self.data / "backups/tikk-api"
        self.replica = self.backups / "replica"
        self.checked = self.home / "checked"
        self.state = self.home / "state"
        self.messages = self.home / "messages"
        self.inactive = self.home / "inactive"
        self.connections = self.home / "connections"
        self.posts = []
        self.signup = {"signup": "open", "maxAccounts": 100, "accounts": 3, "legalReady": False}
        self.ai_budget = {"day": (int(time.time()) + 9 * 3600) // 86400, "costMicros": 0, "heldMicros": 0, "calls": 0, "alerted": False}
        self.storage = self.storage_stats()
        self.healthy = True
        self.inactive.write_text("")
        self.connections.write_text("")
        write_stub(self.stubs, "systemctl", f'if grep -qx "$3" "{self.inactive}"; then echo failed; exit 3; fi\necho active\n')
        write_stub(self.stubs, "ss", f'cat "{self.connections}"\n')
        write_stub(self.stubs, "alert", f'echo "$1" >> "{self.messages}"\n')
        write_stub(self.stubs, "restore-tool", f'echo "$1 $(cat "$2")" >> "{self.checked}"\n')
        test = self

        class Api(http.server.BaseHTTPRequestHandler):
            def answer(self, body, status=200):
                text = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(text)))
                self.end_headers()
                self.wfile.write(text)

            def do_GET(self):
                if self.path == "/internal/v1/health":
                    self.answer({"storage": test.storage}, 200 if test.healthy else 503)
                elif self.headers["Authorization"] != "Bearer synthetic-internal-token":
                    self.answer({}, 401)
                elif self.path == "/internal/v1/ai/budget":
                    self.answer(test.ai_budget)
                else:
                    self.answer(test.signup)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                test.posts.append((self.path, self.headers["Authorization"], body))
                test.signup = test.signup | body
                self.answer(test.signup)

            def log_message(self, format, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Api)
        self.server_port = server.server_port
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.api_env = self.home / "tikk-api.env"
        self.api_env.write_text(f'TIKK_API_BIND=127.0.0.1:{server.server_port}\nTIKK_API_INTERNAL_TOKEN="synthetic-internal-token"\nTIKK_API_DB_PATH={self.db}\n')
        (self.home / "telegram").write_text("")
        (self.home / "offsite").write_text("")
        self.db.parent.mkdir(parents=True)
        database = sqlite3.connect(self.db)
        database.execute("create table ai_budget_days (day integer primary key, cost_micros integer, held_micros integer, alerted_at_ms integer)")
        database.commit()
        database.close()
        (self.backups / "daily").mkdir(parents=True)
        self.snapshot = self.backups / "daily/api-20260101.db.gz"
        self.snapshot.write_bytes(gzip.compress(b"snapshot"))
        (self.backups / "last-upload").write_text(f"{int(time.time())}\n")
        (self.replica / "ltx/0").mkdir(parents=True)
        self.segment = self.replica / "ltx/0/0000000000000001-0000000000000001.ltx"
        self.segment.write_bytes(b"segment")

    def storage_stats(self, counts=(0, 0), occupancy=0.0, uptime=1, failed=0, instance="inst-1"):
        return {"instanceId": instance, "uptimeMicros": uptime, "occupancyLastMinute": occupancy, "failedBatches": failed, "writeWaitMicros": {"bounds": [10_000], "counts": list(counts)}}

    def watch(self, *arguments, **env):
        full = {key: value for key, value in os.environ.items() if not key.startswith(("VALLY_", "TIKK_")) and key != "STATE_DIRECTORY"}
        full |= {
            "HOME": str(self.home),
            "PATH": f"{self.stubs}:{full['PATH']}",
            "STATE_DIRECTORY": str(self.state),
            "VALLY_TELEGRAM": str(self.home / "telegram"),
            "TIKK_WATCH_ALERT_COMMAND": str(self.stubs / "alert"),
            "TIKK_WATCH_RESTORE_TOOL": str(self.stubs / "restore-tool"),
            "TIKK_WATCH_API_ENV": str(self.api_env),
            "TIKK_OFFSITE_CONFIG": str(self.home / "offsite"),
            "TIKK_WATCH_DISK_WARN_PERCENT": "0",
            "TIKK_WATCH_DISK_PAUSE_PERCENT": "0",
        }
        full |= env
        return subprocess.run([str(DEPLOY / "systemd/tikk-watch"), *arguments], cwd="/", env=full, capture_output=True, text=True, timeout=60)

    def sent(self):
        return self.messages.read_text().splitlines() if self.messages.exists() else []

    def run_quietly(self, **env):
        result = self.watch(**env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return self.sent()

    def only_message(self, **env):
        [message] = self.run_quietly(**env)
        return message

    def test_a_healthy_host_sends_nothing(self):
        self.assertEqual(self.run_quietly(), [])
        self.assertEqual(self.posts, [])

    def test_the_same_alert_is_sent_once_an_hour(self):
        self.inactive.write_text("tikk-feed.service\n")
        self.assertIn("tikk-feed.service 상태가 failed", self.only_message())
        self.assertEqual(len(self.run_quietly()), 1)
        self.assertEqual(self.watch("failed", "tikk-feed.service").returncode, 0)
        self.assertEqual(len(self.sent()), 1)
        state = json.loads((self.state / "state.json").read_text())
        state["sent"] = {key: at - 3600 for key, at in state["sent"].items()}
        (self.state / "state.json").write_text(json.dumps(state))
        self.assertEqual(len(self.run_quietly()), 2)

    def test_a_failed_unit_hook_sends_without_checking_anything(self):
        self.healthy = False
        result = self.watch("failed", "tikk-api.service")
        self.assertEqual(result.returncode, 0, result.stderr)
        [message] = self.sent()
        self.assertIn("tikk-api.service 유닛이 실패", message)

    def test_an_alert_that_could_not_be_sent_is_tried_again(self):
        self.inactive.write_text("tikk-feed.service\n")
        write_stub(self.stubs, "alert", "exit 1\n")
        self.assertEqual(self.watch().returncode, 1)
        write_stub(self.stubs, "alert", f'echo "$1" >> "{self.messages}"\n')
        self.assertIn("tikk-feed.service", self.only_message())

    def test_low_disk_pauses_signup_once_and_never_prints_the_token(self):
        result = self.watch(TIKK_WATCH_DISK_PAUSE_PERCENT="101")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.posts, [("/internal/v1/signup", "Bearer synthetic-internal-token", {"signup": "paused"})])
        self.assertIn("가입을 중지했습니다", self.sent()[0])
        self.watch(TIKK_WATCH_DISK_PAUSE_PERCENT="101")
        self.assertEqual((len(self.posts), len(self.sent())), (1, 1))
        self.signup["signup"] = "open"
        self.watch(TIKK_WATCH_DISK_PAUSE_PERCENT="101")
        self.assertEqual((len(self.posts), len(self.sent())), (2, 2))
        self.assertNotIn("synthetic-internal-token", result.stdout + result.stderr + "".join(self.sent()))

    def test_disk_warning_leaves_signup_open(self):
        self.assertIn("[P2 경고]", self.only_message(TIKK_WATCH_DISK_WARN_PERCENT="101"))
        self.assertEqual(self.posts, [])

    def test_status_reports_without_pausing_sending_or_writing_state(self):
        (self.home / "offsite").unlink()
        result = self.watch("status", TIKK_WATCH_DISK_PAUSE_PERCENT="101")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("원격 보관(R2): 꺼짐", result.stdout)
        self.assertIn("계정 3/100", result.stdout)
        self.assertEqual((self.posts, self.sent()), ([], []))
        self.assertFalse((self.state / "state.json").exists())

    def test_offsite_off_is_announced_once_a_day(self):
        (self.home / "offsite").unlink()
        self.assertIn("원격 보관(R2)이 꺼져", self.only_message())
        state = json.loads((self.state / "state.json").read_text())
        state["sent"] = {key: at - 3600 for key, at in state["sent"].items()}
        (self.state / "state.json").write_text(json.dumps(state))
        self.assertEqual(len(self.run_quietly()), 1)

    def test_stale_snapshot_upload_and_replica_are_reported(self):
        old = time.time() - 3 * 3600 - 60
        os.utime(self.snapshot, (old, old))
        os.utime(self.segment, (old, old))
        (self.backups / "last-upload").write_text(f"{int(old)}\n")
        Path(f"{self.db}-wal").write_bytes(b"written")
        messages = "\n".join(self.run_quietly())
        for expected in ("로컬 스냅샷이 3시간째", "업로드가 3시간째", "로컬 복제가 마지막 쓰기보다"):
            self.assertIn(expected, messages)

    def test_an_idle_database_is_not_replication_lag(self):
        old = time.time() - 3 * 3600
        Path(f"{self.db}-wal").write_bytes(b"written")
        os.utime(f"{self.db}-wal", (old, old))
        os.utime(self.segment, (old, old))
        self.assertEqual(self.run_quietly(), [])

    def test_accounts_connections_and_assist_budget_at_eighty_percent(self):
        self.signup["accounts"] = 80
        self.connections.write_text("connection\n" * 8)
        self.ai_budget = {"day": (int(time.time()) + 9 * 3600) // 86400, "costMicros": 8_100_000, "heldMicros": 0, "calls": 5, "alerted": True}
        self.db.chmod(0o000)
        self.addCleanup(lambda: self.db.chmod(0o600))
        os.utime(self.segment)
        messages = "\n".join(self.run_quietly(TIKK_WATCH_MAX_CONNECTIONS="10"))
        for expected in ("상한 100개의 80%", "상한 10개의 80%", "8.10달러"):
            self.assertIn(expected, messages)

    def test_busy_writer_is_reported_only_after_five_minutes_in_a_row(self):
        for run in range(1, 6):
            self.assertEqual(self.sent(), [])
            self.storage = self.storage_stats(counts=(0, 200 * run), occupancy=0.9, uptime=run)
            self.run_quietly()
        messages = "\n".join(self.sent())
        self.assertIn("쓰기 점유율", messages)
        self.assertIn("쓰기 대기 p99", messages)

    def test_the_newest_snapshot_is_checked_once_a_day_and_the_unpacked_copy_is_removed(self):
        self.run_quietly()
        self.run_quietly()
        self.assertEqual(self.checked.read_text().splitlines(), ["check snapshot"])
        self.assertEqual(list(self.state.glob(".verify-*")), [])
        state = json.loads((self.state / "state.json").read_text())
        state["verified"]["day"] -= 1
        (self.state / "state.json").write_text(json.dumps(state))
        self.run_quietly()
        self.assertEqual(len(self.checked.read_text().splitlines()), 2)

    def test_a_snapshot_that_fails_the_check_is_an_outage(self):
        write_stub(self.stubs, "restore-tool", 'echo "감사 사슬이 끊겼다" >&2\nexit 1\n')
        message = self.only_message()
        self.assertIn("[P1 장애]", message)
        self.assertIn("감사 사슬이 끊겼다", message)
        self.assertEqual(len(self.run_quietly()), 1)

    def test_unanswered_health_is_an_outage(self):
        self.healthy = False
        self.assertIn("응답하지 않습니다", self.only_message())

    def test_replication_path_that_differs_from_the_api_database_is_reported(self):
        self.assertIn("다릅니다", self.only_message(TIKK_API_DB_PATH=str(self.home / "other.db")))

    def test_a_host_still_on_postgres_skips_database_checks(self):
        self.storage = None
        self.api_env.write_text("".join(line for line in self.api_env.read_text().splitlines(keepends=True) if not line.startswith("TIKK_API_DB_PATH")))
        self.inactive.write_text("tikk-litestream.service\n")
        shutil.rmtree(self.backups)
        self.assertEqual(self.run_quietly(), [])

    def test_corrupt_deflate_snapshot_reports_outage_and_saves_state_without_crashing(self):
        self.snapshot.write_bytes(b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03\xff\xff\xff\xff\xff\xff")
        self.inactive.write_text("tikk-feed.service\n")
        messages = "\n".join(self.run_quietly())
        self.assertIn("tikk-api-restore check", messages)
        self.assertIn("tikk-feed.service", messages)
        self.assertTrue((self.state / "state.json").exists())

    def test_restorable_checks_new_day_snapshot_after_midnight_and_clears_outage_on_fresh_backup(self):
        self.assertEqual(self.run_quietly(), [])
        corrupt = self.backups / "daily/api-20260102.db.gz"
        corrupt.write_bytes(b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03\xff\xff\xff\xff\xff\xff")
        messages = "\n".join(self.run_quietly())
        self.assertIn("api-20260102.db.gz", messages)
        self.assertIn("[P1 장애]", messages)
        corrupt.write_bytes(gzip.compress(b"fresh-valid-snapshot"))
        status = self.watch()
        self.assertEqual(status.returncode, 0, status.stdout + status.stderr)
        saved = json.loads((self.state / "state.json").read_text())
        self.assertIsNone(saved["verified"]["error"])

    def test_empty_api_bind_uses_default_and_restarted_storage_reports_failures_without_losing_streak(self):
        self.api_env.write_text(f'TIKK_API_BIND=\nTIKK_API_DB_PATH={self.db}\n')
        status = self.watch("status")
        self.assertEqual(status.returncode, 0, status.stderr)
        self.assertIn("127.0.0.1:8790", status.stdout)
        self.assertNotIn("http://:", status.stdout)

        self.api_env.write_text(f'TIKK_API_BIND=127.0.0.1:{self.server_port}\nTIKK_API_INTERNAL_TOKEN="synthetic-internal-token"\nTIKK_API_DB_PATH={self.db}\n')
        for run in range(1, 5):
            self.storage = self.storage_stats(counts=(0, 200 * run), occupancy=0.0, uptime=10 + run, failed=5)
            self.run_quietly()
        state = json.loads((self.state / "state.json").read_text())
        state["sent"].pop("failed-batches", None)
        (self.state / "state.json").write_text(json.dumps(state))
        self.messages.unlink(missing_ok=True)
        self.storage = self.storage_stats(counts=(0, 200), occupancy=0.0, uptime=100, failed=2)
        messages = "\n".join(self.run_quietly())
        self.assertIn("쓰기 대기 p99", messages)
        self.assertIn("2번 실패", messages)

    def test_missing_api_env_with_health_failure_still_checks_sqlite_using_ops_path(self):
        self.api_env.unlink()
        self.healthy = False
        self.inactive.write_text("tikk-litestream.service\n")
        messages = "\n".join(self.run_quietly(TIKK_API_DB_PATH=str(self.db)))
        self.assertIn("tikk-litestream.service", messages)

    def test_postgres_host_with_unit_default_db_path_env_skips_sqlite_checks(self):
        self.storage = None
        self.api_env.write_text("".join(line for line in self.api_env.read_text().splitlines(keepends=True) if not line.startswith("TIKK_API_DB_PATH")))
        self.inactive.write_text("tikk-litestream.service\n")
        shutil.rmtree(self.backups)
        self.assertEqual(self.run_quietly(TIKK_API_DB_PATH=str(self.db)), [])

    def test_restorable_rechecks_same_day_snapshot_when_overwritten_with_corrupt_backup(self):
        self.assertEqual(self.run_quietly(), [])
        self.assertEqual(len(self.checked.read_text().splitlines()), 1)
        self.snapshot.write_bytes(b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03\xff\xff\xff\xff\xff\xff")
        messages = "\n".join(self.run_quietly())
        self.assertIn("api-20260101.db.gz", messages)
        self.assertIn("[P1 장애]", messages)

    def test_storage_restart_uses_instance_id_not_wall_clock_drift(self):
        self.storage = self.storage_stats(counts=(10, 0), uptime=10_000_000, failed=2, instance="boot-a")
        self.assertIn("2번 실패", self.only_message())
        state = json.loads((self.state / "state.json").read_text())
        state["sent"].pop("failed-batches", None)
        (self.state / "state.json").write_text(json.dumps(state))
        self.messages.unlink(missing_ok=True)
        self.storage = self.storage_stats(counts=(10, 0), uptime=11_000_000, failed=2, instance="boot-a")
        self.assertEqual(self.run_quietly(), [])
        self.storage = self.storage_stats(counts=(10, 0), uptime=12_000_000, failed=2, instance="boot-b")
        self.assertIn("2번 실패", self.only_message())

    def test_postgres_host_still_checks_assist_budget(self):
        self.storage = None
        self.api_env.write_text("".join(line for line in self.api_env.read_text().splitlines(keepends=True) if not line.startswith("TIKK_API_DB_PATH")))
        self.inactive.write_text("tikk-litestream.service\n")
        shutil.rmtree(self.backups)
        self.ai_budget = {"day": (int(time.time()) + 9 * 3600) // 86400, "costMicros": 8_200_000, "heldMicros": 0, "calls": 4, "alerted": True}
        self.assertIn("8.20달러", self.only_message())

    def test_replica_check_falls_back_when_newest_ltx_vanishes_during_compaction(self):
        import importlib.machinery
        import importlib.util

        loader = importlib.machinery.SourceFileLoader("tikk_watch_mod", str(DEPLOY / "systemd/tikk-watch"))
        spec = importlib.util.spec_from_loader(loader.name, loader)
        mod = importlib.util.module_from_spec(spec)
        loader.exec_module(mod)
        ltx_dir = self.replica / "ltx/0"
        older = ltx_dir / "0000000000000001-0000000000000001.ltx"
        older.write_bytes(b"older")
        mtime, vanished = mod.newest_ltx_in_dir(
            str(ltx_dir),
            ["0000000000000001-0000000000000001.ltx", "0000000000000002-0000000000000002.ltx"],
        )
        self.assertTrue(vanished)
        self.assertIsNotNone(mtime)
        self.assertAlmostEqual(mtime, older.stat().st_mtime, places=3)


if __name__ == "__main__":
    unittest.main()
