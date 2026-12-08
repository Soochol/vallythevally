import gzip
import http.server
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import threading
import unittest

from .support import DEPLOY, SCRIPTS, write_stub, DeployScriptCase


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
