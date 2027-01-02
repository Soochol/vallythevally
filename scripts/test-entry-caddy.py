import gzip
import http.client
import json
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


REPO = Path(__file__).resolve().parent.parent
IMAGE = "caddy:2.11.9-alpine"
APP = "retrading.io"
GATEWAY = "gw.retrading.io"
INDEX = "<!doctype html><title>tikk</title>" + "x" * 2000
ROBOTS = "User-agent: *\nAllow: /\n"
SPOOFED = {"X-Tikk-Client-Ip": "203.0.113.66", "CF-Connecting-IP": "198.51.100.7", "X-Forwarded-For": "203.0.113.67"}
LIVE_BEFORE = """{
\tauto_https off
\tadmin unix//tmp/caddy-admin.sock
}

http://retrading.io:__TUNNEL__ {
\thandle /api/* {
\t\treverse_proxy 127.0.0.1:__API__
\t}
\thandle {
\t\troot * /opt/tikk/web
\t\tfile_server
\t}
}

http://vault.retrading.io:__TUNNEL__ {
\troot * /opt/tikk/web
\tfile_server
}

http://rt.retrading.io:__TUNNEL__ {
\treverse_proxy 127.0.0.1:__FEED__
}
"""


def docker(*arguments):
    return subprocess.run(["docker", *arguments], capture_output=True, text=True)


def image_available():
    return shutil.which("docker") is not None and docker("image", "inspect", IMAGE).returncode == 0


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Upstream:
    def __init__(self, label, status=200):
        owner = self
        self.seen = []

        class Handler(BaseHTTPRequestHandler):
            def answer(self):
                owner.seen.append({name.lower(): self.headers.get_all(name) for name in self.headers.keys()})
                self.rfile.read(int(self.headers.get("content-length", 0)))
                body = json.dumps({"upstream": label, "path": self.path}).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = answer
            do_POST = answer
            do_PUT = answer

            def log_message(self, format, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def local_copy_of(caddyfile):
    replaced = caddyfile
    for old, new in (
        ("\tcert_issuer acme {\n\t\tdisable_http_challenge\n\t}\n", "\tlocal_certs\n\tskip_install_trust\n\tdefault_bind 127.0.0.1\n"),
        ("\tservers :{$TIKK_ENTRY_HTTPS_PORT:8444} {", "\tservers 127.0.0.1:{$TIKK_ENTRY_HTTPS_PORT:8444} {"),
    ):
        assert old in replaced, old
        replaced = replaced.replace(old, new)
    return replaced


class DefaultImageTest(unittest.TestCase):
    def test_the_server_runs_the_image_these_tests_run(self):
        self.assertIn(f'image="${{TIKK_CADDY_IMAGE:-{IMAGE}}}"', (REPO / "deploy" / "entry" / "caddyctl").read_text().splitlines())


@unittest.skipUnless(image_available(), f"docker 이미지 {IMAGE}가 없습니다")
class EntryCaddyTest(unittest.TestCase):
    def setUp(self):
        (REPO / "target").mkdir(exist_ok=True)
        self.folder = Path(tempfile.mkdtemp(prefix="entry-caddy-", dir=REPO / "target"))
        self.addCleanup(self.remove_folder)
        self.name = f"entry-caddy-test-{uuid.uuid4().hex[:8]}"
        self.addCleanup(lambda: docker("rm", "-f", self.name, f"{self.name}-prev"))
        self.api, self.feed = Upstream("api"), Upstream("feed", status=401)
        for upstream in (self.api, self.feed):
            self.addCleanup(upstream.close)
        self.tunnel_port, self.https_port = free_port(), free_port()
        deploy = self.folder / "deploy"
        shutil.copytree(REPO / "deploy" / "entry", deploy / "entry")
        (deploy / "multiuser").mkdir()
        self.repo_caddyfile = deploy / "multiuser" / "Caddyfile"
        self.repo_caddyfile.write_text(local_copy_of((REPO / "deploy" / "multiuser" / "Caddyfile").read_text()))
        self.caddyctl_path = deploy / "entry" / "caddyctl"
        web, vault, self.caddy_dir = self.folder / "web", self.folder / "vault", self.folder / "caddy"
        for folder in (web / "assets", vault, self.caddy_dir):
            folder.mkdir(parents=True)
        (web / "index.html").write_text(INDEX)
        (web / "robots.txt").write_text(ROBOTS)
        (web / "vault.html").write_text("<!doctype html>vault")
        (web / "assets" / "engine.wasm").write_bytes(b"\0asm" + b"\0" * 4000)
        (web / "assets" / "feedWorker-abcd1234.js").write_text("self")
        (web / "vault-csp.caddy").write_text("import vault-csp-direct\n")
        (vault / "vault-config.json").write_text("{}")
        self.live = self.caddy_dir / "Caddyfile"
        self.before = LIVE_BEFORE.replace("__TUNNEL__", str(self.tunnel_port)).replace("__API__", str(self.api.port)).replace("__FEED__", str(self.feed.port))
        self.live.write_text(self.before)
        self.env_file = self.folder / "entry.env"
        self.write_env()
        self.environment = {
            "PATH": "/usr/bin:/bin",
            "HOME": str(self.folder),
            "TIKK_ENTRY_ENV_FILE": str(self.env_file),
            "TIKK_CADDY_DIR": str(self.caddy_dir),
            "TIKK_WEB_DIR": str(web),
            "TIKK_VAULT_DIR": str(vault),
            "TIKK_CADDY_IMAGE": IMAGE,
            "TIKK_CADDY_NAME": self.name,
            "TIKK_ENTRY_WAIT": "8",
        }
        started = docker("run", "-d", "--name", self.name, "--network", "host", "--restart", "unless-stopped", "-v", f"{self.live}:/etc/caddy/Caddyfile:ro", "-v", f"{web}:/opt/tikk/web:ro", IMAGE)
        self.assertEqual(started.returncode, 0, started.stderr)
        self.wait_for_port(self.tunnel_port)

    def write_env(self, https_port=None):
        self.env_file.write_text(
            "TIKK_ACME_EMAIL=ops@example.test\n"
            f"TIKK_ENTRY_HTTPS_PORT={https_port or self.https_port}\n"
            f"TIKK_ENTRY_TUNNEL_PORT={self.tunnel_port}\n"
            f"TIKK_API_UPSTREAM=127.0.0.1:{self.api.port}\n"
            f"TIKK_FEED_UPSTREAM=127.0.0.1:{self.feed.port}\n"
        )

    def remove_folder(self):
        docker("run", "--rm", "--network", "none", "-v", f"{self.folder}:/x", IMAGE, "rm", "-rf", "/x/caddy/data", "/x/caddy/config")
        shutil.rmtree(self.folder)

    def wait_for_port(self, port):
        for _ in range(200):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                return
            except OSError:
                threading.Event().wait(0.05)
        self.fail(f"포트 {port}가 열리지 않습니다: {docker('logs', self.name).stderr[-2000:]}")

    def caddyctl(self, *arguments):
        return subprocess.run([str(self.caddyctl_path), *arguments], env=self.environment, capture_output=True, text=True, timeout=120)

    def applied(self):
        result = self.caddyctl("apply")
        self.assertEqual(result.returncode, 0, result.stderr)

    def tunnel(self, host, path, headers=None, method="GET"):
        connection = http.client.HTTPConnection("127.0.0.1", self.tunnel_port, timeout=5)
        try:
            connection.request(method, path, headers={"Host": host, **(headers or {})})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def direct(self, host, path, headers=None, method="GET"):
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        context.set_alpn_protocols(["http/1.1"])
        for _ in range(100):
            try:
                raw = socket.create_connection(("127.0.0.1", self.https_port), timeout=5)
                secured = context.wrap_socket(raw, server_hostname=host)
                break
            except (ssl.SSLError, ConnectionError):
                threading.Event().wait(0.05)
        else:
            self.fail(f"{host}의 TLS 연결이 되지 않습니다")
        connection = http.client.HTTPConnection(host, timeout=5)
        connection.sock = secured
        try:
            connection.request(method, path, headers={"Host": host, **(headers or {})})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def upload(self, size):
        body = self.folder / "upload"
        body.write_bytes(b"x" * size)
        sent = subprocess.run(["curl", "-sk", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "20", "--resolve", f"{APP}:{self.https_port}:127.0.0.1", "--data-binary", f"@{body}", f"https://{APP}:{self.https_port}/v1/session"], capture_output=True, text=True)
        return sent.stdout

    def inspect(self, template, name=None):
        return docker("inspect", "--format", template, name or self.name).stdout.strip()

    def test_apply_serves_both_entrances_with_the_same_handling_and_rewrites_the_client_address(self):
        self.applied()

        for send in (self.tunnel, self.direct):
            with self.subTest(entrance=send.__name__):
                status, headers, body = send(APP, "/")
                self.assertEqual((status, body.decode()), (200, INDEX))
                self.assertIn("frame-src https://vault.retrading.io", headers["content-security-policy"])
                self.assertNotIn("gw.retrading.io", headers["content-security-policy"])
                self.assertIsNone(headers["server"])
                self.assertEqual(send(APP, "/internal/v1/health")[0], 404)
                self.assertEqual(send(APP, "/vault-csp.caddy")[0], 404)
                self.assertEqual(send(APP, "/vault-app-direct")[0], 404)
                desktop = {"User-Agent": "TikkDesktop/0.1.0"}
                self.assertEqual(send("vault.retrading.io", "/app/vault.html")[0], 404)
                status, headers, _ = send("vault.retrading.io", "/app/vault.html", desktop)
                self.assertEqual((status, headers["cache-control"]), (200, "private"))
                self.assertIn("http://127.0.0.1:*", headers["content-security-policy"])
                self.assertEqual(send("vault.retrading.io", "/app/vault-config.json", desktop)[0], 200)
                status, headers, _ = send("vault.retrading.io", "/app/assets/engine.wasm", desktop)
                self.assertEqual(status, 200)
                self.assertIn("http://127.0.0.1:*", headers["content-security-policy"])
                self.assertNotIn("http://127.0.0.1:*", send("vault.retrading.io", "/assets/engine.wasm", desktop)[1]["content-security-policy"])
                self.assertEqual(json.loads(send(APP, "/v1/session")[2])["upstream"], "api")
                self.assertEqual(send("rt.retrading.io", "/v1/feed")[0], 401)
                self.assertEqual(send("rt.retrading.io", "/other")[0], 404)
                status, headers, _ = send("vault.retrading.io", "/vault.html")
                self.assertEqual((status, headers["origin-agent-cluster"]), (200, "?1"))
                self.assertIn("frame-ancestors https://retrading.io", headers["content-security-policy"])

        for send in (self.tunnel, self.direct):
            for host, path, cached in (
                (APP, "/assets/engine.wasm", "public, max-age=31536000, immutable"),
                (APP, "/assets/feedWorker-abcd1234.js", None),
                (APP, "/", None),
                ("vault.retrading.io", "/assets/engine.wasm", None),
            ):
                with self.subTest(entrance=send.__name__, host=host, cached=path):
                    status, headers, _ = send(host, path)
                    self.assertEqual((status, headers["cache-control"]), (200, cached))

        for send in (self.tunnel, self.direct):
            for path in ("/assets/gone-abcd1234.js", "/assets/gone", "/sitemap.xml"):
                with self.subTest(entrance=send.__name__, missing=path):
                    status, headers, body = send(APP, path)
                    self.assertEqual((status, headers["cache-control"], body), (404, None, b""))
            for path in ("/chart", "/stock/005930"):
                with self.subTest(entrance=send.__name__, screen=path):
                    status, _, body = send(APP, path)
                    self.assertEqual((status, body.decode()), (200, INDEX))
            status, headers, body = send(APP, "/robots.txt")
            self.assertEqual((status, body), (200, ROBOTS.encode()))
            self.assertTrue(headers["content-type"].startswith("text/plain"))

        for upstream, host, path in ((self.api, APP, "/api/server-mode"), (self.api, APP, "/v1/session"), (self.feed, "rt.retrading.io", "/v1/feed")):
            with self.subTest(host=host, path=path):
                self.direct(host, path, SPOOFED)
                seen = upstream.seen[-1]
                self.assertEqual((seen["x-tikk-client-ip"], seen["cf-connecting-ip"]), (["127.0.0.1"], ["127.0.0.1"]))
                self.tunnel(host, path, SPOOFED)
                seen = upstream.seen[-1]
                self.assertEqual((seen["x-tikk-client-ip"], seen["cf-connecting-ip"]), (["198.51.100.7"], ["198.51.100.7"]))

        self.tunnel(APP, "/api/server-mode", {"X-Tikk-Client-Ip": "203.0.113.66"})
        self.assertEqual(self.api.seen[-1]["x-tikk-client-ip"], ["127.0.0.1"])

        reached = (len(self.api.seen), len(self.feed.seen))
        for send in (self.tunnel, self.direct):
            for host in (APP, "rt.retrading.io"):
                for path in ("/internal/v1/limits", "/internal/v1/health"):
                    for method in ("GET", "PUT"):
                        with self.subTest(entrance=send.__name__, host=host, path=path, method=method):
                            self.assertEqual(send(host, path, method=method)[0], 404)
        self.assertEqual((len(self.api.seen), len(self.feed.seen)), reached)

        asked = {"Accept-Encoding": "gzip"}
        for path in ("/", "/assets/engine.wasm"):
            with self.subTest(compressed=path):
                _, headers, body = self.direct(APP, path, asked)
                self.assertEqual(headers["content-encoding"], "gzip")
                self.assertGreater(len(gzip.decompress(body)), len(body))
                self.assertIsNone(self.tunnel(APP, path, asked)[1]["content-encoding"])

        self.assertEqual((self.upload(8 * 1024 * 1024), self.upload(8 * 1024 * 1024 + 1)), ("200", "413"))
        self.assertIsNone(self.direct(APP, "/")[1]["alt-svc"])
        listening = subprocess.run(["ss", "-ltnH"], capture_output=True, text=True).stdout.split()
        self.assertEqual(sorted(word for word in listening if word.endswith(f":{self.tunnel_port}")), sorted([f"127.0.0.1:{self.tunnel_port}", f"[::1]:{self.tunnel_port}"]))
        mounts = self.inspect("{{range .Mounts}}{{.Destination}} {{end}}").split()
        self.assertEqual(sorted(mounts), ["/config", "/data", "/etc/caddy/Caddyfile", "/etc/caddy/entry.d", "/etc/tikk/vault", "/opt/tikk/web"])
        self.assertEqual(self.inspect("{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}", f"{self.name}-prev"), "false no")

    def restart_with(self, live_text):
        self.live.write_text(live_text)
        restarted = docker("restart", self.name)
        self.assertEqual(restarted.returncode, 0, restarted.stderr)
        self.wait_for_port(self.tunnel_port)

    def gateway_sites(self):
        for label, directive in (("blocked", "respond 404"), ("dead upstream", f"reverse_proxy 127.0.0.1:{free_port()}"), ("answering", 'respond "gateway"')):
            yield label, f"\nhttp://{GATEWAY}:{self.tunnel_port} {{\n\t{directive}\n}}\n"

    def assert_gateway_has_no_site(self):
        for path in ("/internal/probe", "/v1/gateway"):
            status, _, body = self.tunnel(GATEWAY, path)
            self.assertEqual((status, body), (200, b""), path)

    def test_apply_accepts_the_server_file_without_a_gateway_site_and_leaves_none_behind(self):
        self.assertNotIn(GATEWAY, self.live.read_text())
        self.assert_gateway_has_no_site()

        self.applied()

        self.assert_gateway_has_no_site()
        with socket.create_connection(("127.0.0.1", self.https_port), timeout=5) as raw:
            context = ssl.create_default_context()
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            with self.assertRaises((ssl.SSLError, ConnectionError)):
                context.wrap_socket(raw, server_hostname=GATEWAY)
        health = self.caddyctl("health")
        self.assertEqual(health.returncode, 0, health.stderr)

    def test_apply_changes_nothing_while_something_still_answers_for_the_gateway(self):
        for label, site in self.gateway_sites():
            with self.subTest(gateway=label):
                self.restart_with(self.before + site)
                running = self.inspect("{{.Id}} {{.State.StartedAt}}")

                result = self.caddyctl("apply")

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("아무것도 바꾸지 않았습니다", result.stderr)
                self.assertEqual(self.inspect("{{.Id}} {{.State.StartedAt}}"), running)

    def test_a_new_file_that_brings_the_gateway_back_is_undone_by_itself(self):
        original = self.inspect("{{.Id}}")
        clean = self.repo_caddyfile.read_text()
        for label, site in self.gateway_sites():
            with self.subTest(gateway=label):
                self.repo_caddyfile.write_text(clean + site)

                result = self.caddyctl("apply")

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("이전 상태로 되돌립니다", result.stderr)
                self.assertEqual(self.live.read_text(), self.before)
                self.assertEqual(self.inspect("{{.Id}} {{.State.Running}}"), f"{original} true")

    def test_a_test_host_serves_the_app_and_the_feed_until_it_is_turned_off(self):
        self.assertNotEqual(self.caddyctl("test-host", "direct.retrading.io").returncode, 0)
        self.applied()

        added = self.caddyctl("test-host", "direct.retrading.io")
        self.assertEqual(added.returncode, 0, added.stderr)
        self.assertEqual(json.loads(self.direct("direct.retrading.io", "/api/server-mode")[2])["upstream"], "api")
        self.assertEqual(json.loads(self.direct("direct.retrading.io", "/v1/feed")[2])["upstream"], "feed")

        removed = self.caddyctl("test-host", "off")
        self.assertEqual(removed.returncode, 0, removed.stderr)
        self.assertFalse((self.caddy_dir / "entry.d" / "test-host.caddy").exists())
        for name in (APP, "rt.retrading.io", GATEWAY, "nodot", "a b.example.test", "x/y.example.test"):
            with self.subTest(refused=name):
                self.assertNotEqual(self.caddyctl("test-host", name).returncode, 0)

    def test_a_switch_from_another_name_checks_that_name_before_and_after_rollback(self):
        renamed = self.before.replace(APP, "tikk.trading")
        self.live.write_text(renamed)
        self.assertEqual(docker("restart", self.name).returncode, 0)
        self.wait_for_port(self.tunnel_port)
        self.assertNotEqual(self.caddyctl("apply").returncode, 0)

        self.environment["TIKK_PREVIOUS_PUBLIC_HOST"] = "tikk.trading"
        self.applied()
        self.assertEqual(self.tunnel(APP, "/")[0], 200)

        result = self.caddyctl("rollback")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.live.read_text(), renamed)
        self.assertEqual(self.tunnel("tikk.trading", "/")[0], 200)

    def test_rollback_brings_the_previous_container_and_file_back(self):
        original = self.inspect("{{.Id}}")
        self.applied()
        self.assertNotEqual(self.caddyctl("apply").returncode, 0)

        result = self.caddyctl("rollback")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.live.read_text(), self.before)
        self.assertEqual(self.inspect("{{.Id}} {{.State.Running}} {{.HostConfig.RestartPolicy.Name}}"), f"{original} true unless-stopped")
        self.assertEqual(self.tunnel(APP, "/")[0], 200)

    def test_rollback_after_the_switch_was_confirmed_restarts_with_the_previous_file(self):
        self.applied()
        confirmed = self.inspect("{{.Id}}")
        docker("rm", f"{self.name}-prev")

        result = self.caddyctl("rollback")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.live.read_text(), self.before)
        self.assertEqual(self.inspect("{{.Id}} {{.State.Running}}"), f"{confirmed} true")

    def test_a_new_entrance_that_cannot_listen_is_undone_by_itself(self):
        original = self.inspect("{{.Id}}")
        with socket.socket() as taken:
            taken.bind(("127.0.0.1", 0))
            taken.listen()
            self.write_env(https_port=taken.getsockname()[1])

            result = self.caddyctl("apply")

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.live.read_text(), self.before)
        self.assertEqual(self.inspect("{{.Id}} {{.State.Running}}"), f"{original} true")
        self.assertNotEqual(docker("inspect", f"{self.name}-prev").returncode, 0)

    def test_an_invalid_new_file_or_missing_email_changes_nothing(self):
        original = self.inspect("{{.Id}} {{.State.StartedAt}}")
        self.repo_caddyfile.write_text(self.repo_caddyfile.read_text() + "\nbroken.example.test {\n\tno_such_directive\n}\n")
        self.assertNotEqual(self.caddyctl("apply").returncode, 0)
        self.env_file.write_text("TIKK_ACME_EMAIL=<채우기>\n")
        self.assertNotEqual(self.caddyctl("apply").returncode, 0)

        self.assertEqual(self.live.read_text(), self.before)
        self.assertEqual(self.inspect("{{.Id}} {{.State.StartedAt}}"), original)


if __name__ == "__main__":
    unittest.main()
