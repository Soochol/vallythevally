import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest


DEPLOY = Path(__file__).resolve().parent.parent / "deploy"
INDEX = "<!doctype html>\n<html>\n  <head>\n    <title>tikk</title>\n  </head>\n  <body></body>\n</html>\n"


def stub(folder, name, body):
    path = folder / name
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


def start_unix_http_server(sock_path, status_line):
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(sock_path))
    server.listen(16)
    stop = threading.Event()

    def serve():
        server.settimeout(0.05)
        while not stop.is_set():
            try:
                conn, _ = server.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                conn.settimeout(0.5)
                conn.recv(1024)
                conn.sendall(
                    b"HTTP/1.0 "
                    + status_line.encode("ascii")
                    + b"\r\nContent-Type: application/json\r\n\r\n{}\n"
                )
            except OSError:
                pass
            finally:
                conn.close()

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()

    def close():
        stop.set()
        thread.join(timeout=2)
        server.close()

    return close


class MultiuserInstallTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.root = base / "checkout"
        self.stubs = base / "stubs"
        self.web_dir = base / "public"
        self.calls = base / "calls"
        self.stubs.mkdir()
        self.web_dir.mkdir()
        (self.root / "deploy").mkdir(parents=True)
        shutil.copy(DEPLOY / "multiuser-install", self.root / "deploy" / "multiuser-install")
        release = self.root / "target" / "release"
        release.mkdir(parents=True)
        for name in ("tikk-api", "tikk-api-restore", "feed-hub"):
            stub(release, name, "exit 0\n")
        (self.root / "web" / "dist").mkdir(parents=True)
        (self.root / "web" / "dist" / "index.html").write_text(INDEX)

        self.live_socket = base / "live.sock"
        self.addCleanup(start_unix_http_server(self.live_socket, "200 OK"))
        self.error_socket = base / "error.sock"
        self.addCleanup(start_unix_http_server(self.error_socket, "500 Internal Server Error"))
        self.stale_socket = base / "stale.sock"
        stale = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        stale.bind(str(self.stale_socket))
        stale.close()
        self.missing_socket = base / "missing.sock"

        self.admin_socket = base / "admin-socket"
        self.admin_socket_stale = base / "admin-socket-stale"
        self.admin_socket_error = base / "admin-socket-error"
        self.reload_fails = base / "reload-fails"
        self.reload_fails_on_second = base / "reload-fails-on-second"
        self.reload_count = base / "reload-count"
        self.restart_fails = base / "restart-fails"
        self.caddy_requires_import = base / "caddy-requires-import"
        self.systemctl_restart_kills_socket = base / "systemctl-restart-kills-socket"
        self.restart_leaves_no_socket = base / "restart-leaves-no-socket"
        self.restart_leaves_stale_socket = base / "restart-leaves-stale-socket"
        self.systemctl_restart_fails = base / "systemctl-restart-fails"
        self.gw_list_units = base / "gw-list-units"
        self.gw_list_unit_files = base / "gw-list-unit-files"
        self.system_gw_list_units = base / "system-gw-list-units"
        self.system_gw_list_unit_files = base / "system-gw-list-unit-files"
        self.gw_stop_fails = base / "gw-stop-fails"
        self.gw_disable_fails = base / "gw-disable-fails"
        self.real_unit_root = base / "unit-root"
        self.real_systemctl = shutil.which("systemctl")
        self.curl_fails = base / "curl-fails"
        self.rsync_fails_once = base / "rsync-fails-once"
        self.live_caddy_csp = base / "live-caddy-csp"
        self.index_during_reload = base / "index-during-reload"
        self.csp_during_reload = base / "csp-during-reload"
        self.sleep_count = base / "sleep-count"
        self.socket_up_on_sleep = base / "socket-up-on-sleep"
        self.curl_ok_on_sleep = base / "curl-ok-on-sleep"
        self.container_without_curl = base / "container-without-curl"
        self.no_curl_bin = base / "no-curl-bin"
        self.no_curl_bin.mkdir()
        for tool in ("sh", "nc", "cat", "printf", "test"):
            resolved = shutil.which(tool)
            if resolved:
                os.symlink(resolved, self.no_curl_bin / tool)

        stub(
            self.stubs,
            "systemctl",
            f'echo "systemctl $*" >> "{self.calls}"\n'
            f'case "$*" in\n'
            f'  "--user list-unit-files "*|"--user disable "*)\n'
            f'    if [ -d "{self.real_unit_root}" ]; then shift; exec "{self.real_systemctl}" --root="{self.real_unit_root}" --global "$@"; fi ;;\n'
            f'esac\n'
            f'case "$*" in\n'
            f'  "list-units "*)\n'
            f'    [ -f "{self.system_gw_list_units}" ] && cat "{self.system_gw_list_units}"\n'
            f'    exit 0 ;;\n'
            f'  "list-unit-files "*)\n'
            f'    [ -f "{self.system_gw_list_unit_files}" ] && cat "{self.system_gw_list_unit_files}"\n'
            f'    exit 0 ;;\n'
            f'  "--user stop tikk-gw"*)\n'
            f'    if [ -e "{self.gw_stop_fails}" ]; then exit 5; fi\n'
            f'    exit 0 ;;\n'
            f'  "--user disable tikk-gw"*)\n'
            f'    if [ -e "{self.gw_disable_fails}" ]; then exit 1; fi\n'
            f'    exit 0 ;;\n'
            f'  *" list-units "*)\n'
            f'    [ -f "{self.gw_list_units}" ] && cat "{self.gw_list_units}"\n'
            f'    exit 0 ;;\n'
            f'  *" list-unit-files "*)\n'
            f'    [ -f "{self.gw_list_unit_files}" ] && cat "{self.gw_list_unit_files}"\n'
            f'    exit 0 ;;\n'
            f'  *" restart "*)\n'
            f'    if [ -e "{self.systemctl_restart_kills_socket}" ]; then rm -f "{self.admin_socket}"; exit 1; fi\n'
            f'    [ ! -e "{self.systemctl_restart_fails}" ] ;;\n'
            f'  *) exit 0 ;;\n'
            f'esac\n',
        )

        docker_helper = base / "docker-exec-probe.py"
        docker_helper.write_text(
            "import os, subprocess, sys\n"
            "args = sys.argv[1:]\n"
            f"if os.path.exists({str(self.admin_socket)!r}):\n"
            f"    target = {str(self.live_socket)!r}\n"
            f"elif os.path.exists({str(self.admin_socket_error)!r}):\n"
            f"    target = {str(self.error_socket)!r}\n"
            f"elif os.path.exists({str(self.admin_socket_stale)!r}):\n"
            f"    target = {str(self.stale_socket)!r}\n"
            "else:\n"
            f"    target = {str(self.missing_socket)!r}\n"
            "rewritten = [arg.replace('/tmp/caddy-admin.sock', target) for arg in args]\n"
            "env = dict(os.environ)\n"
            f"if os.path.exists({str(self.container_without_curl)!r}):\n"
            f"    env['PATH'] = {str(self.no_curl_bin)!r}\n"
            "else:\n"
            f"    env['PATH'] = ':'.join(p for p in env.get('PATH', '').split(':') if p != {str(self.stubs)!r})\n"
            "sys.exit(subprocess.run(rewritten, env=env).returncode)\n"
        )

        stub(
            self.stubs,
            "docker",
            f'echo "docker $*" >> "{self.calls}"\n'
            f'case "$*" in\n'
            f'  "exec tikk-caddy caddy reload"*)\n'
            f'    [ -f "{self.web_dir}/index.html" ] && cp "{self.web_dir}/index.html" "{self.index_during_reload}"\n'
            f'    [ -f "{self.web_dir}/vault-csp.caddy" ] && cp "{self.web_dir}/vault-csp.caddy" "{self.csp_during_reload}"\n'
            f'    rc_n=0\n'
            f'    [ -f "{self.reload_count}" ] && rc_n="$(cat "{self.reload_count}")"\n'
            f'    rc_n=$((rc_n + 1))\n'
            f'    printf "%s" "$rc_n" > "{self.reload_count}"\n'
            f'    if [ -e "{self.reload_fails}" ]; then exit 1; fi\n'
            f'    if [ -e "{self.caddy_requires_import}" ] && [ ! -f "{self.web_dir}/vault-csp.caddy" ]; then exit 1; fi\n'
            f'    if [ -e "{self.reload_fails_on_second}" ] && [ "$rc_n" -ge 2 ]; then exit 1; fi\n'
            f'    if [ -f "{self.web_dir}/vault-csp.caddy" ]; then cp "{self.web_dir}/vault-csp.caddy" "{self.live_caddy_csp}"; else rm -f "{self.live_caddy_csp}"; fi\n'
            f'    exit 0\n'
            f'    ;;\n'
            f'  "exec tikk-caddy "*)\n'
            f'    shift 2\n'
            f'    exec python3 "{docker_helper}" "$@"\n'
            f'    ;;\n'
            f'  "restart "*)\n'
            f'    if [ -e "{self.restart_fails}" ]; then exit 1; fi\n'
            f'    if [ -f "{self.web_dir}/vault-csp.caddy" ]; then cp "{self.web_dir}/vault-csp.caddy" "{self.live_caddy_csp}"; else rm -f "{self.live_caddy_csp}"; fi\n'
            f'    if [ -e "{self.caddy_requires_import}" ] && [ ! -f "{self.web_dir}/vault-csp.caddy" ]; then rm -f "{self.admin_socket}"; exit 0; fi\n'
            f'    if [ -e "{self.restart_leaves_stale_socket}" ]; then\n'
            f'      rm -f "{self.admin_socket}"\n'
            f'      touch "{self.admin_socket_stale}"\n'
            f'    elif [ ! -e "{self.restart_leaves_no_socket}" ]; then\n'
            f'      rm -f "{self.admin_socket_stale}" "{self.admin_socket_error}"\n'
            f'      touch "{self.admin_socket}"\n'
            f'    fi\n'
            f'    exit 0\n'
            f'    ;;\n'
            f'esac\n',
        )
        stub(
            self.stubs,
            "curl",
            f'[ ! -e "{self.curl_fails}" ]\n',
        )
        stub(
            self.stubs,
            "sleep",
            f'n=0\n'
            f'[ -f "{self.sleep_count}" ] && n="$(cat "{self.sleep_count}")"\n'
            f'n=$((n + 1))\n'
            f'printf "%s" "$n" > "{self.sleep_count}"\n'
            f'if [ -f "{self.socket_up_on_sleep}" ] && [ "$n" -ge "$(cat "{self.socket_up_on_sleep}")" ]; then\n'
            f'  touch "{self.admin_socket}"\n'
            f'fi\n'
            f'if [ -f "{self.curl_ok_on_sleep}" ] && [ "$n" -ge "$(cat "{self.curl_ok_on_sleep}")" ]; then\n'
            f'  rm -f "{self.curl_fails}"\n'
            f'fi\n'
            f'exit 0\n',
        )
        stub(
            self.stubs,
            "rsync",
            f'if [ -e "{self.rsync_fails_once}" ]; then\n'
            f'  rm -f "{self.rsync_fails_once}"\n'
            f'  exit 1\n'
            f'fi\n'
            f'shift 2\n'
            f'find "$2" -mindepth 1 -delete\n'
            f'cp -a "$1." "$2"\n',
        )

    def install(self, **env):
        full = {key: value for key, value in os.environ.items() if not key.startswith("TIKK_")}
        full.update({"HOME": self.temp.name, "PATH": f"{self.stubs}:{full['PATH']}", "TIKK_WEB_DIR": str(self.web_dir), "TIKK_PUBLIC_HOST": "tikk.test", "TIKK_RESTART_WAIT": "2", "TIKK_CADDY_WAIT": "2"})
        full.update(env)
        return subprocess.run([str(self.root / "deploy" / "multiuser-install")], cwd="/", env=full, capture_output=True, text=True, timeout=60)

    def user_units(self, installed):
        units = Path(self.temp.name) / "units"
        units.mkdir()
        source = self.root / "deploy" / "systemd"
        source.mkdir()
        for name in ("tikk-backup.service", "tikk-backup.timer", "tikk-litestream.service", "tikk-watch.service", "tikk-watch.timer", "tikk-watch-alert@.service", "tikk-watch-onfailure.conf"):
            shutil.copy(DEPLOY / "systemd" / name, source / name)
        for name in installed:
            (units / name).write_text("old\n")
        return units

    def test_installed_user_units_follow_the_repository_and_missing_ones_stay_missing(self):
        units = self.user_units(["tikk-backup.service"])
        result = self.install(VALLY_SYSTEMD_USER_DIR=str(units))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((units / "tikk-backup.service").read_text(), (DEPLOY / "systemd" / "tikk-backup.service").read_text())
        self.assertEqual([path.name for path in units.iterdir()], ["tikk-backup.service"])
        self.assertIn("systemctl --user daemon-reload", self.calls.read_text().splitlines())

    def test_unchanged_installed_user_units_do_not_trigger_daemon_reload(self):
        units = self.user_units(["tikk-backup.service"])
        self.assertEqual(self.install(VALLY_SYSTEMD_USER_DIR=str(units)).returncode, 0)
        self.calls.unlink(missing_ok=True)
        result = self.install(VALLY_SYSTEMD_USER_DIR=str(units))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("systemctl --user daemon-reload", self.calls.read_text().splitlines())

    def test_host_without_installed_user_units_is_not_reloaded(self):
        units = self.user_units([])
        result = self.install(VALLY_SYSTEMD_USER_DIR=str(units))
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls.read_text().splitlines()
        self.assertNotIn("systemctl --user daemon-reload", calls)
        self.assertNotIn("systemctl --user try-restart tikk-litestream.service", calls)

    def test_installed_replication_restarts_and_failure_dropins_follow_the_repository(self):
        units = self.user_units(["tikk-litestream.service", "tikk-watch-alert@.service"])
        (units / "tikk-api.service.d").mkdir()
        (units / "tikk-api.service.d" / "tikk-watch.conf").write_text("old\n")
        result = self.install(VALLY_SYSTEMD_USER_DIR=str(units))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((units / "tikk-api.service.d" / "tikk-watch.conf").read_text(), (DEPLOY / "systemd" / "tikk-watch-onfailure.conf").read_text())
        self.assertEqual((units / "tikk-watch-alert@.service").read_text(), (DEPLOY / "systemd" / "tikk-watch-alert@.service").read_text())
        calls = self.calls.read_text().splitlines()
        self.assertLess(calls.index("systemctl --user daemon-reload"), calls.index("systemctl --user try-restart tikk-litestream.service"))

    def test_api_tools_are_installed_after_the_services_answer(self):
        tools_dir = Path(self.temp.name) / ".local" / "bin"
        tools_dir.mkdir(parents=True)
        stub(self.root / "target" / "release", "tikk-api-migrate", "exit 0\n")
        stub(tools_dir, "tikk-api-migrate", "exit 0\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([path.name for path in tools_dir.iterdir()], ["tikk-api-restore"])
        self.assertTrue(os.access(tools_dir / "tikk-api-restore", os.X_OK))

    def test_api_tools_stay_old_when_the_services_do_not_answer(self):
        self.curl_fails.touch()
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((Path(self.temp.name) / ".local" / "bin").exists())

    def published(self):
        return (self.web_dir / "index.html").read_text()

    def restarted(self):
        return [line for line in self.calls.read_text().splitlines() if line.startswith("systemctl ") and " restart " in line]

    def stopped(self):
        return [line for line in self.calls.read_text().splitlines() if line.startswith("systemctl ") and " stop " in line]

    def disabled(self):
        return [line for line in self.calls.read_text().splitlines() if line.startswith("systemctl ") and " disable " in line]

    def seed_legacy_gateway_site(self):
        (self.web_dir / "index.html").write_text(INDEX.replace("<title>tikk</title>", "<title>legacy</title>"))
        (self.web_dir / "vault-csp.caddy").write_text("import vault-csp-gateway\n")
        self.live_caddy_csp.write_text("import vault-csp-gateway\n")

    def docker_calls(self):
        return [line for line in self.calls.read_text().splitlines() if line.startswith("docker ")]

    def reload_calls(self):
        return [line for line in self.docker_calls() if "caddy reload" in line]

    def restart_calls(self):
        return [line for line in self.docker_calls() if line.startswith("docker restart")]

    def live_csp(self):
        return (self.web_dir / "vault-csp.caddy").read_text()

    def caddy_loaded_csp(self):
        return self.live_caddy_csp.read_text()

    def test_a_changed_vault_csp_import_reloads_caddy_over_its_admin_socket_and_an_unchanged_one_does_not(self):
        self.admin_socket.touch()
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        self.assertEqual(self.reload_calls(), ["docker exec tikk-caddy caddy reload --config /etc/caddy/Caddyfile --address unix//tmp/caddy-admin.sock"])
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(len(self.reload_calls()), 1)
        (self.web_dir / "vault-csp.caddy").write_text("import vault-csp-gateway\n")
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        self.assertEqual(len(self.reload_calls()), 2)
        self.assertEqual(self.restart_calls(), [])

    def test_a_caddy_without_the_admin_socket_is_restarted_once_instead_of_reloaded(self):
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.restart_calls(), ["docker restart tikk-caddy"])
        self.assertEqual(self.reload_calls(), [])
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(len(self.restart_calls()), 1)

    def test_a_failed_reload_fails_the_install_restores_the_old_import_and_the_next_run_reloads_again(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        self.reload_fails.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertIn("vault-csp.caddy", failed.stderr)
        self.assertEqual(self.live_csp(), "import vault-csp-gateway\n")
        self.assertEqual(len(self.reload_calls()), 1)
        again = self.install()
        self.assertEqual(again.returncode, 1, "재적재가 계속 실패하면 두 번째 실행도 실패해야 한다")
        self.assertEqual(len(self.reload_calls()), 2)
        self.reload_fails.unlink()
        fixed = self.install()
        self.assertEqual(fixed.returncode, 0, fixed.stderr)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        self.assertEqual(len(self.reload_calls()), 3)
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(len(self.reload_calls()), 3)

    def test_a_failed_first_install_publishes_no_page_and_the_next_run_still_reloads(self):
        self.admin_socket.touch()
        self.reload_fails.touch()
        self.assertEqual(self.install().returncode, 1)
        self.assertFalse((self.web_dir / "index.html").exists())
        self.reload_fails.unlink()
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(len(self.reload_calls()), 2)

    def test_a_failed_restart_fails_the_install_and_the_next_run_restarts_again(self):
        self.restart_fails.touch()
        self.assertEqual(self.install().returncode, 1)
        self.restart_fails.unlink()
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(len(self.restart_calls()), 2)

    def test_direct_off_is_refused_before_publishing_or_touching_caddy_and_services(self):
        self.admin_socket.touch()
        for value in ("off", "maybe", ""):
            result = self.install(TIKK_DIRECT=value)
            self.assertEqual(result.returncode, 1, f"TIKK_DIRECT={value!r} should fail")
            self.assertIn("TIKK_DIRECT", result.stderr)
            self.assertEqual(list(self.web_dir.iterdir()), [])
            self.assertFalse(self.calls.exists())
        script = (DEPLOY / "multiuser-install").read_text()
        self.assertNotIn("import vault-csp-gateway", script)

    def test_a_failed_upgrade_from_legacy_gateway_csp_restores_previous_page_and_import_file(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        self.reload_fails.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertIn("<title>legacy</title>", self.published())
        self.assertEqual(self.live_csp(), "import vault-csp-gateway\n")
        self.assertEqual(len(self.reload_calls()), 1)
        self.assertEqual(self.restarted(), [], "실패한 설치는 서비스를 다시 띄우지 않는다")
        self.reload_fails.unlink()
        self.assertEqual(self.install().returncode, 0)
        self.assertIn('name="tikk-direct"', self.published())
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        self.assertEqual(len(self.reload_calls()), 2)

    def test_a_restart_that_exits_zero_but_leaves_no_socket_is_a_failure_and_is_not_recorded_as_applied(self):
        self.restart_leaves_no_socket.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertEqual([path.name for path in self.web_dir.iterdir()], ["vault-csp.caddy"])
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())
        self.restart_leaves_no_socket.unlink()
        self.admin_socket.touch()
        again = self.install()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(len(self.reload_calls()), 1)
        self.assertTrue(Path(str(self.web_dir) + ".csp-applied").exists())

    def test_a_restart_that_brings_the_socket_up_is_recorded_and_not_repeated(self):
        self.assertEqual(self.install().returncode, 0)
        self.assertTrue(self.admin_socket.exists())
        self.assertEqual(Path(str(self.web_dir) + ".csp-applied").read_text(), "import vault-csp-direct\n")
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(len(self.restart_calls()), 1)

    def test_a_trailing_slash_on_the_web_folder_keeps_the_applied_record_beside_it(self):
        self.admin_socket.touch()
        self.assertEqual(self.install(TIKK_WEB_DIR=str(self.web_dir) + "/").returncode, 0)
        self.assertTrue(Path(str(self.web_dir) + ".csp-applied").exists())
        self.assertEqual(self.install(TIKK_WEB_DIR=str(self.web_dir) + "/").returncode, 0)
        self.assertEqual(len(self.reload_calls()), 1)

    def test_replacing_only_the_reload_command_skips_the_default_socket_check(self):
        result = self.install(TIKK_CADDY_RELOAD="echo custom-reload >> " + str(self.calls))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("custom-reload", self.calls.read_text())
        self.assertEqual(self.docker_calls(), [])

    def test_the_caddy_commands_can_be_replaced(self):
        result = self.install(TIKK_CADDY_ADMIN_PROBE="true", TIKK_CADDY_RELOAD="echo custom-reload >> " + str(self.calls))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("custom-reload", self.calls.read_text())
        self.assertEqual(self.docker_calls(), [])

    def test_by_default_tikk_metas_are_injected_without_gw_and_both_services_restart(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        published = self.published()
        for name in ("tikk-vault", "tikk-rt-feed", "tikk-direct"):
            self.assertIn(f'name="{name}"', published)
        self.assertNotIn('name="tikk-gw"', published)
        self.assertNotIn("/v1/gateway", published)
        self.assertEqual(self.restarted(), ["systemctl --user restart tikk-api.service", "systemctl --user restart tikk-feed.service"])

    def test_a_built_index_with_tikk_gw_meta_is_refused_before_publishing(self):
        variants = [
            '<meta name="tikk-gw" content="wss://gw.tikk.test/v1/gateway" />',
            "<meta name='tikk-gw' content='wss://gw.tikk.test/v1/gateway' />",
            "<meta name=tikk-gw content=wss://gw.tikk.test/v1/gateway>",
            '<meta NAME="tikk-gw" content="wss://gw.tikk.test/v1/gateway" />',
            "<meta Name = 'TIKK-GW' content='wss://gw.tikk.test/v1/gateway' />",
            '<meta\n  name="tikk-gw"\n  content="wss://gw.tikk.test/v1/gateway"\n/>',
        ]
        for tag in variants:
            (self.root / "web" / "dist" / "index.html").write_text(INDEX.replace("</head>", tag + "\n  </head>"))
            result = self.install()
            self.assertEqual(result.returncode, 1, f"should refuse: {tag}")
            self.assertIn("tikk-gw", result.stderr)
            self.assertEqual(list(self.web_dir.iterdir()), [])
            self.assertFalse(self.calls.exists())

    def test_retired_tikk_gw_units_are_stopped_and_disabled_when_present_and_skipped_when_absent(self):
        self.admin_socket.touch()
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.stopped(), [])
        self.assertEqual(self.disabled(), [])

        self.calls.unlink()
        self.gw_list_units.write_text(
            "tikk-gw@0.service loaded active running Tikk Gateway Cell 0\n"
            "tikk-gw.service loaded failed failed Tikk Gateway\n"
        )
        self.gw_list_unit_files.write_text(
            "tikk-gw.service enabled enabled\n"
            "tikk-gw@.service indirect enabled\n"
        )
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.stopped(),
            ["systemctl --user stop tikk-gw.service", "systemctl --user stop tikk-gw@0.service"],
        )
        self.assertEqual(
            self.disabled(),
            ["systemctl --user disable tikk-gw.service", "systemctl --user disable tikk-gw@.service"],
        )
        self.assertNotIn("sudo", result.stderr)

    @unittest.skipUnless(shutil.which("systemctl"), "systemctl이 없는 환경")
    def test_enabled_gateway_instances_are_really_disabled_by_systemd(self):
        self.admin_socket.touch()
        units = self.real_unit_root / "etc" / "systemd" / "user"
        units.mkdir(parents=True)
        (units / "tikk-gw@.service").write_text("[Service]\nExecStart=/bin/true\n[Install]\nWantedBy=default.target\n")
        systemctl = [self.real_systemctl, f"--root={self.real_unit_root}", "--global"]
        subprocess.run([*systemctl, "enable", "tikk-gw@0.service", "tikk-gw@1.service"], check=True, capture_output=True)
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sorted(units.rglob("*.wants/tikk-gw@*")), [])

    def test_a_failed_gateway_stop_or_disable_still_finishes_the_install_and_then_reports_failure(self):
        self.admin_socket.touch()
        self.gw_list_units.write_text("tikk-gw@0.service loaded active running Tikk Gateway Cell 0\n")
        self.gw_list_unit_files.write_text("tikk-gw@.service indirect enabled\n")
        tools_dir = Path(self.temp.name) / ".local" / "bin"
        units = self.user_units(["tikk-backup.service"])
        for marker in (self.gw_stop_fails, self.gw_disable_fails):
            marker.touch()
            shutil.rmtree(tools_dir, ignore_errors=True)
            (units / "tikk-backup.service").write_text("old\n")
            self.calls.unlink(missing_ok=True)
            result = self.install(VALLY_SYSTEMD_USER_DIR=str(units))
            self.assertEqual(result.returncode, 1, marker.name)
            self.assertIn("tikk-gw", result.stderr)
            self.assertEqual(self.disabled(), ["systemctl --user disable tikk-gw@.service"])
            self.assertTrue((tools_dir / "tikk-api-restore").exists())
            self.assertNotEqual((units / "tikk-backup.service").read_text(), "old\n")
            self.assertIn('name="tikk-direct"', self.published())
            marker.unlink()

    def test_leftover_system_gateway_units_are_reported_without_being_changed(self):
        self.admin_socket.touch()
        self.system_gw_list_units.write_text("tikk-gw@0.service loaded active running Tikk Gateway Cell 0\n")
        self.system_gw_list_unit_files.write_text("tikk-gw@.service indirect enabled\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("sudo systemctl disable tikk-gw@.service", result.stderr)
        self.assertEqual(self.stopped(), [])
        self.assertEqual(self.disabled(), [])

    def test_tikk_services_containing_tikk_gw_is_refused_before_publishing(self):
        for bad_services in ("tikk-api.service tikk-gw.service", "tikk-api.service tikk-gw@0.service", "tikk-api.service tikk-gw"):
            result = self.install(TIKK_SERVICES=bad_services)
            self.assertEqual(result.returncode, 1, bad_services)
            self.assertIn("tikk-gw", result.stderr)
            self.assertEqual(list(self.web_dir.iterdir()), [])
            self.assertFalse(self.calls.exists())

    def test_f64_caddy_reloads_new_csp_before_index_html_is_replaced(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(self.csp_during_reload.read_text(), "import vault-csp-direct\n")
        self.assertIn("<title>legacy</title>", self.index_during_reload.read_text())
        self.assertIn('name="tikk-direct"', self.published())

    def test_f64_failed_web_publish_after_caddy_reload_reverts_both_disk_and_live_caddy(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        self.rsync_fails_once.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertIn("<title>legacy</title>", self.published())
        self.assertEqual(self.live_csp(), "import vault-csp-gateway\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-gateway\n")
        self.assertEqual(len(self.reload_calls()), 2)
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())
        self.assertEqual(self.restarted(), [])

    def test_f76_failed_wait_after_caddy_restart_reverts_live_caddy_to_previous_csp(self):
        self.seed_legacy_gateway_site()
        self.restart_leaves_no_socket.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertIn("<title>legacy</title>", self.published())
        self.assertEqual(self.live_csp(), "import vault-csp-gateway\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-gateway\n")
        self.assertEqual(len(self.restart_calls()), 2)
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())

    def test_f80_csp_changed_compares_against_actual_vault_csp_file_even_when_applied_marker_matches(self):
        self.admin_socket.touch()
        self.assertEqual(self.install(TIKK_DIRECT="on").returncode, 0)
        self.assertEqual(len(self.reload_calls()), 1)
        (self.web_dir / "vault-csp.caddy").write_text("import vault-csp-gateway\n")
        self.assertEqual(self.install(TIKK_DIRECT="on").returncode, 0)
        self.assertEqual(len(self.reload_calls()), 2)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        (self.web_dir / "vault-csp.caddy").unlink()
        self.assertEqual(self.install(TIKK_DIRECT="on").returncode, 0)
        self.assertEqual(len(self.reload_calls()), 3)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")

    def test_f82_stale_or_error_admin_socket_is_not_treated_as_alive(self):
        self.admin_socket_stale.touch()
        self.restart_leaves_stale_socket.touch()
        failed = self.install(TIKK_DIRECT="on")
        self.assertEqual(failed.returncode, 1)
        self.assertEqual(self.reload_calls(), [])
        self.assertEqual([path.name for path in self.web_dir.iterdir()], ["vault-csp.caddy"])
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())

        self.restart_leaves_stale_socket.unlink()
        self.admin_socket_stale.unlink()
        self.admin_socket_error.touch()
        self.restart_leaves_no_socket.touch()
        errored = self.install(TIKK_DIRECT="on")
        self.assertEqual(errored.returncode, 1)
        self.assertEqual(self.reload_calls(), [])

    def test_f82_admin_probe_works_with_nc_when_container_has_no_curl(self):
        self.container_without_curl.touch()
        self.admin_socket_stale.touch()
        self.restart_leaves_stale_socket.touch()
        self.assertEqual(self.install(TIKK_DIRECT="on").returncode, 1)
        self.assertEqual(self.reload_calls(), [])
        self.restart_leaves_stale_socket.unlink()
        self.admin_socket_stale.unlink()
        self.admin_socket.touch()
        ok = self.install(TIKK_DIRECT="on")
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(len(self.reload_calls()), 1)

    def test_f82_wait_for_caddy_and_service_wait_recheck_after_final_sleep(self):
        self.restart_leaves_no_socket.touch()
        self.socket_up_on_sleep.write_text("2")
        ok = self.install(TIKK_CADDY_WAIT="2")
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")

        self.socket_up_on_sleep.unlink()
        self.sleep_count.unlink(missing_ok=True)
        self.curl_fails.touch()
        self.curl_ok_on_sleep.write_text("2")
        ok_edge = self.install(TIKK_DIRECT="on", TIKK_RESTART_WAIT="2")
        self.assertEqual(ok_edge.returncode, 0, ok_edge.stderr)

    def test_f82_systemctl_restart_failure_rolls_back_web_csp_and_live_caddy(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        self.systemctl_restart_fails.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertIn("<title>legacy</title>", self.published())
        self.assertEqual(self.live_csp(), "import vault-csp-gateway\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-gateway\n")
        self.assertEqual(len(self.reload_calls()), 2)
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())

    def test_f82_edge_curl_failure_rolls_back_web_csp_and_live_caddy(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        self.curl_fails.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertIn("journalctl --user -u tikk-api -u tikk-feed 를", failed.stderr)
        self.assertNotIn("tikk-gw", failed.stderr)
        self.assertIn("<title>legacy</title>", self.published())
        self.assertEqual(self.live_csp(), "import vault-csp-gateway\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-gateway\n")
        self.assertEqual(len(self.reload_calls()), 2)
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())

    def test_f82_edge_curl_failure_on_web_only_deploy_restores_web_without_touching_caddy(self):
        self.admin_socket.touch()
        self.assertEqual(self.install(TIKK_DIRECT="on").returncode, 0)
        self.assertEqual(len(self.reload_calls()), 1)
        (self.root / "web" / "dist" / "index.html").write_text(INDEX.replace("<title>tikk</title>", "<title>tikk-v2</title>"))
        self.curl_fails.touch()
        failed = self.install(TIKK_DIRECT="on")
        self.assertEqual(failed.returncode, 1)
        self.assertIn("<title>tikk</title>", self.published())
        self.assertNotIn("<title>tikk-v2</title>", self.published())
        self.assertEqual(len(self.reload_calls()), 1)

    def test_failed_live_caddy_revert_clears_applied_marker_so_next_run_converges(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        Path(str(self.web_dir) + ".csp-applied").write_text("import vault-csp-gateway\n")
        self.reload_fails_on_second.touch()
        self.curl_fails.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertEqual(self.live_csp(), "import vault-csp-gateway\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-direct\n")
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())
        self.reload_fails_on_second.unlink()
        self.curl_fails.unlink()
        recovered = self.install()
        self.assertEqual(recovered.returncode, 0, recovered.stderr)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-direct\n")

    def test_f90_a_failed_first_rollout_keeps_direct_import_file_so_caddy_can_still_load(self):
        self.admin_socket.touch()
        self.caddy_requires_import.touch()
        self.curl_fails.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-direct\n")
        self.assertNotIn("되돌리지 못했습니다. Caddy 상태", failed.stderr)
        self.assertFalse((self.web_dir / "index.html").exists())
        self.assertFalse(Path(str(self.web_dir) + ".csp-applied").exists())

    def test_f90_the_fallback_import_always_uses_direct_even_when_previous_page_lacked_meta(self):
        self.admin_socket.touch()
        self.caddy_requires_import.touch()
        (self.web_dir / "index.html").write_text(INDEX)
        self.systemctl_restart_fails.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertEqual(self.live_csp(), "import vault-csp-direct\n")
        self.assertEqual(self.caddy_loaded_csp(), "import vault-csp-direct\n")
        self.assertNotIn('name="tikk-direct"', self.published())

    def test_f97_a_revert_restart_that_leaves_the_socket_dead_is_reported(self):
        self.admin_socket.touch()
        self.seed_legacy_gateway_site()
        self.systemctl_restart_kills_socket.touch()
        self.restart_leaves_no_socket.touch()
        failed = self.install()
        self.assertEqual(failed.returncode, 1)
        self.assertEqual(len(self.restart_calls()), 1)
        self.assertIn("라이브 Caddy를 이전 설정으로 되돌리지 못했습니다", failed.stderr)


    def publish_assets(self, *names):
        assets = self.root / "web" / "dist" / "assets"
        shutil.rmtree(assets, ignore_errors=True)
        assets.mkdir()
        for name in names:
            (assets / name).write_text(name)

    def test_assets_of_the_replaced_release_stay_for_open_tabs_until_they_expire(self):
        served = self.web_dir / "assets"
        self.publish_assets("app-a.js", "shared.js")
        self.assertEqual(self.install().returncode, 0)
        a_month_ago = time.time() - 30 * 86400
        os.utime(served / "app-a.js", (a_month_ago, a_month_ago))

        self.publish_assets("app-b.js", "shared.js")
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual({path.name for path in served.iterdir()}, {"app-a.js", "app-b.js", "shared.js"})

        os.utime(served / "app-a.js", (a_month_ago, a_month_ago))
        self.publish_assets("app-c.js", "shared.js")
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual({path.name for path in served.iterdir()}, {"app-b.js", "app-c.js", "shared.js"})

    def test_a_failed_release_leaves_the_served_assets_and_their_list_alone(self):
        self.publish_assets("app-a.js")
        self.assertEqual(self.install().returncode, 0)
        self.publish_assets("app-b.js")
        self.curl_fails.touch()
        self.assertEqual(self.install().returncode, 1)
        self.assertEqual({path.name for path in (self.web_dir / "assets").iterdir()}, {"app-a.js"})
        self.assertEqual(Path(str(self.web_dir) + ".assets-live").read_text(), "./app-a.js\n")


if __name__ == "__main__":
    unittest.main()
