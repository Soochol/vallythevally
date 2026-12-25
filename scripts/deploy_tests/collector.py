import fcntl
import os
from pathlib import Path
import shutil
import stat
import subprocess
import threading

from .support import DEPLOY, AUTO_INSTALL_UNITS, PREREQ_UNITS, COLLECTOR_UNITS, ENABLEABLE_AUTO_INSTALL_UNITS, write_stub, DeployScriptCase, FakeCollectorHost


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
        result = self.run_script("collector-build", VALLY_CARGO_BIN=str(self.stubs), VALLY_DEPLOY_SHA=self.head)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.recorded()), 1)

    def test_different_target_sha_fails_without_calling_cargo(self):
        result = self.run_script("collector-build", VALLY_CARGO_BIN=str(self.stubs), VALLY_DEPLOY_SHA="0" * 40)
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
        self.say("now\t지금은 수신 시간 밖이다")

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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.install_units_like_repo("vally-collector.service", "vally-collector-alert.service", "vally-logo.service", "vally-us-futures.service", "vally-market-calendar.service", "vally-financials.service", "vally-screener.service")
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
        self.install_units_like_repo("vally-collector.service", "vally-collector-alert.service", "vally-logo.service", "vally-us-futures.service", "vally-market-calendar.service")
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
        self.install_units_like_repo("vally-collector-alert.service", "vally-logo.service", "vally-us-futures.service", "vally-market-calendar.service")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
        marker = self.units / ".vally-collector-reload-pending"
        marker.write_text("")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded(), ["systemctl --user daemon-reload"])
        self.assertFalse(marker.exists())
        self.assertEqual((self.units / "vally-collector.service").read_text(), "[Service]\nExecStart=/old\n")

    def test_a_retry_that_fails_inside_collection_hours_warns_and_keeps_the_mark(self):
        self.install_everything_old()
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
                full = {key: value for key, value in os.environ.items() if not key.startswith(("VALLY_", "HOME"))}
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("now\t지금은 수신 시간 밖이다")
        self.deploy("fresh")
        calls = self.recorded()
        self.assertLess(calls.index("systemctl --user daemon-reload"), calls.index("systemctl --user enable vally-history.service"))
        self.assertLess(calls.index("systemctl --user enable vally-history.service"), calls.index("systemctl --user restart vally-collector.service"))
        self.assertLess(calls.index("systemctl --user restart vally-collector.service"), calls.index("systemctl --user start vally-history.service"))
        self.deploy("second")
        self.assertEqual(self.recorded().count("systemctl --user start vally-history.service"), 1, self.recorded())
        self.assertEqual(self.recorded().count("systemctl --user enable vally-history.service"), 1, self.recorded())

    def test_an_enable_failure_in_the_scheduled_run_rolls_back_and_tells_the_alert_script(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
        env = self.deploy("first")
        self.assertEqual((self.units / "vally-financials.service").read_text(), "[Service]\nExecStart=/old\n")
        self.assertEqual((self.units / "vally-financials.service.next").read_text(), (DEPLOY / "systemd/vally-financials.service").read_text())
        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        result = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.units / "vally-financials.service").read_text(), (DEPLOY / "systemd/vally-financials.service").read_text())
        self.assertEqual(self.names_with_next(), [])

    def test_stages_and_promotes_installed_etf_unit_without_auto_installing_it(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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

    def test_stages_and_promotes_installed_recommended_themes_units_without_auto_installing_them(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
        self.deploy("before-recommended-themes")
        units = ("vally-recommended-themes.service", "vally-recommended-themes.timer")
        for name in units:
            self.assertFalse((self.units / name).exists(), name)
            self.assertFalse((self.units / f"{name}.next").exists(), name)

        for name in units:
            (self.units / name).write_text("[Unit]\nDescription=old\n")
        env = self.deploy("with-recommended-themes")
        for name in units:
            self.assertEqual((self.units / name).read_text(), "[Unit]\nDescription=old\n", name)
            self.assertEqual((self.units / f"{name}.next").read_text(), (DEPLOY / "systemd" / name).read_text(), name)

        scheduled_env = {key: env[key] for key in ["VALLY_COLLECTOR_BIN", "VALLY_SYSTEMD_USER_DIR", "VALLY_COLLECTOR_STABLE_SECONDS"]}
        promoted = self.run_script("collector-restart", "--scheduled", **scheduled_env)
        self.assertEqual(promoted.returncode, 0, promoted.stderr)
        for name in units:
            self.assertEqual((self.units / name).read_text(), (DEPLOY / "systemd" / name).read_text(), name)
        self.assertEqual(self.names_with_next(), [])

    def test_stages_and_promotes_installed_alert_watch_unit(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("now\t지금은 수신 시간 밖이다")
        self.deploy("fresh")
        self.assertEqual(self.running.read_text(), self.script_text("fresh"))
        self.assertEqual(self.names_with_next(), [])
        self.assertEqual((self.state / "binary-at-restart").read_text(), self.script_text("fresh"))
        self.assertEqual(self.reservations(), [])
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())

    def test_a_deploy_that_judged_now_restarts_even_when_the_hours_began_before_the_restart_step(self):
        self.say("now\t지금은 수신 시간 밖이다")
        self.built.write_text(self.script_text("fresh"))
        self.built.chmod(0o755)
        env = {"VALLY_COLLECTOR_BIN_DIR": str(self.bin), "VALLY_COLLECTOR_BIN": str(self.running), "VALLY_SYSTEMD_USER_DIR": str(self.units), "VALLY_COLLECTOR_STABLE_SECONDS": "2"}
        self.assertEqual(self.run_script("collector-install", **env).returncode, 0)
        self.assertEqual(self.running.read_text(), self.script_text("fresh"))
        self.say("wait\t2026-11-25 22:05:00 Asia/Seoul\t수신 시간 안이다")
        restarted = self.run_script("collector-restart", **env)
        self.assertEqual(restarted.returncode, 0, restarted.stderr)
        self.assertIn("systemctl --user restart vally-collector.service", self.recorded())
        self.assertEqual(self.reservations(), [])
        self.assertFalse((self.units / ".vally-collector-install-verdict").exists())

    def test_a_deploy_that_judged_wait_follows_the_calendar_of_the_restart_step_when_the_hours_ended_between(self):
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
        self.say("wait\t2026-11-24 22:05:00 Asia/Seoul\t수신 시간 안이다")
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
