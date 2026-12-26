import gzip
import http.server
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest

from .support import DEPLOY, write_stub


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
        self.posts = []
        self.signup = {"signup": "open", "maxAccounts": 100, "accounts": 3, "legalReady": False}
        self.ai_budget = {"day": (int(time.time()) + 9 * 3600) // 86400, "costMicros": 0, "heldMicros": 0, "calls": 0, "alerted": False}
        self.storage = self.storage_stats()
        self.healthy = True
        self.feed_health = {"connections": 0, "maxConnections": 300}
        self.inactive.write_text("")
        write_stub(self.stubs, "systemctl", f'if grep -qx "$3" "{self.inactive}"; then echo failed; exit 3; fi\necho active\n')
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

        class Feed(Api):
            def do_GET(self):
                self.answer(test.feed_health) if self.path == "/internal/v1/health" else self.answer({}, 404)

        server = self.serve(Api)
        self.server_port = server.server_port
        self.feed_port = self.serve(Feed).server_port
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

    def serve(self, handler):
        server = http.server.HTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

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
            "TIKK_WATCH_FEED_PORT": str(self.feed_port),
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
        self.feed_health = {"connections": 8, "maxConnections": 10}
        self.ai_budget = {"day": (int(time.time()) + 9 * 3600) // 86400, "costMicros": 8_100_000, "heldMicros": 0, "calls": 5, "alerted": True}
        self.db.chmod(0o000)
        self.addCleanup(lambda: self.db.chmod(0o600))
        os.utime(self.segment)
        messages = "\n".join(self.run_quietly())
        for expected in ("상한 100개의 80%", "상한 10개의 80%", "8.10달러"):
            self.assertIn(expected, messages)

    def test_the_connection_warning_follows_the_limit_the_hub_reports(self):
        self.feed_health = {"connections": 240, "maxConnections": 301}
        self.assertEqual(self.run_quietly(), [])
        self.feed_health = {"connections": 240, "maxConnections": 300}
        self.assertIn("시세 동시 연결이 240개로 상한 300개의 80%", self.only_message())
        self.assertIn("시세 연결: 240/300", self.watch("status").stdout)

    def test_a_hub_that_does_not_report_its_connections_is_announced_once_a_day(self):
        for health in ({"connections": 3}, {"maxConnections": 300}, []):
            with self.subTest(health=health):
                self.feed_health = health
                self.assertIn("시세 연결 수를 읽지 못했습니다", self.watch("status").stdout)
        self.assertIn("시세 연결 수를 읽지 못했습니다", self.only_message())
        self.assertIn("시세 연결 수를 읽지 못했습니다", self.only_message())

    def test_an_unreachable_hub_is_reported(self):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            closed = probe.getsockname()[1]
        self.assertIn("시세 연결 수를 읽지 못했습니다", self.only_message(TIKK_WATCH_FEED_PORT=str(closed)))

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

    def test_missing_db_path_and_null_storage_alert_and_still_check_sqlite(self):
        self.storage = None
        self.api_env.write_text("".join(line for line in self.api_env.read_text().splitlines(keepends=True) if not line.startswith("TIKK_API_DB_PATH")))
        self.inactive.write_text("tikk-litestream.service\n")
        shutil.rmtree(self.backups)
        messages = "\n".join(self.run_quietly())
        for expected in ("TIKK_API_DB_PATH", "storage가 없습니다", "tikk-litestream.service", "로컬 스냅샷이 하나도 없습니다", "로컬 복제본이"):
            self.assertIn(expected, messages)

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

    def test_ops_db_path_does_not_suppress_missing_api_env_db_path_or_sqlite_checks(self):
        self.storage = None
        self.api_env.write_text("".join(line for line in self.api_env.read_text().splitlines(keepends=True) if not line.startswith("TIKK_API_DB_PATH")))
        self.inactive.write_text("tikk-litestream.service\n")
        shutil.rmtree(self.backups)
        messages = "\n".join(self.run_quietly(TIKK_API_DB_PATH=str(self.db)))
        for expected in ("TIKK_API_DB_PATH", "storage가 없습니다", "tikk-litestream.service"):
            self.assertIn(expected, messages)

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

    def test_missing_db_path_still_checks_assist_budget_alongside_storage_alerts(self):
        self.storage = None
        self.api_env.write_text("".join(line for line in self.api_env.read_text().splitlines(keepends=True) if not line.startswith("TIKK_API_DB_PATH")))
        self.inactive.write_text("tikk-litestream.service\n")
        shutil.rmtree(self.backups)
        self.ai_budget = {"day": (int(time.time()) + 9 * 3600) // 86400, "costMicros": 8_200_000, "heldMicros": 0, "calls": 4, "alerted": True}
        messages = "\n".join(self.run_quietly())
        for expected in ("8.20달러", "TIKK_API_DB_PATH", "storage가 없습니다", "tikk-litestream.service"):
            self.assertIn(expected, messages)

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
