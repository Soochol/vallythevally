import http.client
import os
from pathlib import Path
import re
import runpy
import shutil
import socket
import ssl
import subprocess
import tempfile
import time

from .support import DEPLOY, write_stub, DeployScriptCase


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

    def test_environment_file_wins_over_environment_like_systemd(self):
        retire = runpy.run_path(str(DEPLOY / "operator-retire"))
        with tempfile.TemporaryDirectory() as folder:
            first = Path(folder) / "first.env"
            first.write_text("VALLY_DATA=/from-first\nONLY_FIRST=1\n", encoding="utf-8")
            second = Path(folder) / "second.env"
            second.write_text("VALLY_DATA=/from-second\n", encoding="utf-8")
            unit = f"EnvironmentFile={first}\nEnvironment=VALLY_DATA=/inline ONLY_INLINE=2\nEnvironmentFile=-{second}\n"
            env = retire["read_server_unit_env"](unit)
            self.assertEqual((env["VALLY_DATA"], env["ONLY_FIRST"], env["ONLY_INLINE"]), ("/from-second", "1", "2"))
            cleared = retire["read_server_unit_env"](f"EnvironmentFile={first}\nEnvironmentFile=\nEnvironment=VALLY_DATA=/inline\n")
            self.assertEqual(cleared, {"VALLY_DATA": "/inline"})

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
CADDY_TEST_GLOBALS = "\tlocal_certs\n\tskip_install_trust\n\tdefault_bind 127.0.0.1\n\thttp_port {http}\n"
CADDY_PUBLIC_ONLY = (
    ("\tcert_issuer acme {\n\t\tdisable_http_challenge\n\t}\n", ""),
    ("\tservers :{$TIKK_ENTRY_HTTPS_PORT:8444} {", "\tservers 127.0.0.1:{$TIKK_ENTRY_HTTPS_PORT:8444} {"),
)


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
        start = text.index("\n(vault-site) {")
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
        for public, local in CADDY_PUBLIC_ONLY:
            self.assertIn(public, text)
            text = text.replace(public, local)
        http_port, port, tunnel_port = free_loopback_ports(3)
        config.write_text("{\n" + CADDY_TEST_GLOBALS.format(http=http_port) + text[2:], encoding="utf-8")
        name = f"tikk-caddy-test-{os.getpid()}"
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", "-v", name], capture_output=True)
        subprocess.run(
            [
                "docker", "run", "-d", "--pull", "never", "--name", name, "--network", "host",
                "-e", "TIKK_ACME_EMAIL=test@example.invalid",
                "-e", f"TIKK_ENTRY_HTTPS_PORT={port}",
                "-e", f"TIKK_ENTRY_TUNNEL_PORT={tunnel_port}",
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
        self.assertEqual(self._caddy_text().count("\timport vault-site\n"), 2)
        self.assertIn("handle_path /app/*", block)
        self.assertNotIn("vault-app-direct", block)
        self.assertLess(block.index('header Cache-Control "private"'), block.index("handle @desktop_app"))
        self.assertLess(block.index('header Vary "User-Agent"'), block.index("handle @desktop_app"))
        self.assertIn("import vault-csp-direct-app", block)
        self.assertIn("import vault-worker-csp-app", block)

    def test_app_vault_path_requires_desktop_user_agent(self):
        web = Path(self.temp.name) / "web-root"
        vault = Path(self.temp.name) / "vault-etc"
        (web / "assets").mkdir(parents=True)
        vault.mkdir()
        (web / "vault.html").write_text("vault-document", encoding="utf-8")
        (web / "assets" / "worker.js").write_text("vault-worker", encoding="utf-8")
        (web / "vault-csp.caddy").write_text("import vault-csp-direct\n", encoding="utf-8")
        (vault / "vault-config.json").write_text('{"direct":true}', encoding="utf-8")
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

        for path in ("/app/unknown", "/app/vault-csp.caddy"):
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

    def test_multiuser_install_keeps_publishing_the_older_caddyfile_marker_and_refuses_direct_off(self):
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
