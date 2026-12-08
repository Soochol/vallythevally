import fcntl
import os
from pathlib import Path
import subprocess
import threading
import time

from .support import DEPLOY, write_stub, FakeCollectorHost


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
