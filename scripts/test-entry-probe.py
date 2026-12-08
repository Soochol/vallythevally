import base64
import hashlib
import importlib.util
import io
import json
import socket
import struct
import threading
import unittest
from contextlib import redirect_stderr
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


SCRIPT = Path(__file__).resolve().parent / "entry-probe.py"
TICKET = "synthetic.ticket+value/0123="


def load_module():
    spec = importlib.util.spec_from_file_location("entry_probe", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


probe = load_module()


class FakeEntry:
    def __init__(self, statuses=(), trace="colo=LAX\n", cf_ray=None, upgrade_status=101, close_after=None):
        self.statuses = list(statuses)
        self.requests = []
        self.pings = 0
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def reply(self, status, body):
                self.send_response(status)
                if cf_ray:
                    self.send_header("cf-ray", cf_ray)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                owner.requests.append((self.path, self.client_address[1]))
                if self.path.startswith("/v1/feed"):
                    self.feed()
                elif self.path == "/cdn-cgi/trace":
                    self.reply(200, trace.encode())
                else:
                    self.reply(owner.statuses.pop(0) if owner.statuses else 200, b"{}")

            def feed(self):
                if upgrade_status != 101:
                    self.reply(upgrade_status, b"")
                    return
                accept = base64.b64encode(hashlib.sha1((self.headers["Sec-WebSocket-Key"] + probe.WS_ACCEPT_GUID).encode()).digest()).decode()
                self.send_response(101)
                self.send_header("upgrade", "websocket")
                self.send_header("connection", "Upgrade")
                self.send_header("sec-websocket-accept", accept)
                self.end_headers()
                self.close_connection = True
                while True:
                    head = self.rfile.read(2)
                    if len(head) < 2:
                        return
                    mask = self.rfile.read(4)
                    payload = bytes(byte ^ mask[index % 4] for index, byte in enumerate(self.rfile.read(head[1] & 0x7F)))
                    if head[0] & 0x0F != probe.OP_PING:
                        continue
                    if close_after is not None and owner.pings >= close_after:
                        self.wfile.write(bytes([0x80 | probe.OP_CLOSE, 2]) + struct.pack("!H", 4008))
                        return
                    owner.pings += 1
                    self.wfile.write(bytes([0x81, 2]) + b"{}")
                    self.wfile.write(bytes([0x80 | probe.OP_PONG, len(payload)]) + payload)

            def log_message(self, format, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True)

    def __enter__(self):
        self.thread.start()
        port = self.server.server_address[1]
        self.base = f"http://127.0.0.1:{port}"
        self.ws_url = f"ws://127.0.0.1:{port}/v1/feed"
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()


class FakeClock:
    def __init__(self, step=0.0):
        self.now = 0.0
        self.step = step
        self.slept = []

    def __call__(self):
        self.now += self.step
        return self.now

    def sleep(self, seconds):
        self.slept.append(seconds)
        self.now += seconds


def measured(p50, p99=None, failures=None):
    latency = None if p50 is None else {"count": 10, "p50Ms": p50, "p99Ms": p99 or p50, "maxMs": p99 or p50}
    return {"latency": latency, "failures": failures or {}}


def socket_result(p50: float | None = 10.0, seconds=probe.FULL_DAY_SECONDS, drops=0, refused=None):
    return {"latency": None if p50 is None else {"count": 10, "p50Ms": p50, "p99Ms": p50, "maxMs": p50}, "seconds": seconds, "drops": drops, "reason": "사유" if drops or refused else None, "refused": refused}


def verdicts(checks):
    return [item["verdict"] for item in checks]


class PercentileTest(unittest.TestCase):
    def test_nearest_rank(self):
        samples = [float(value) for value in range(100, 0, -1)]
        self.assertEqual(probe.summarize(samples), {"count": 100, "p50Ms": 50.0, "p99Ms": 99.0, "maxMs": 100.0})

    def test_empty_samples_have_no_summary(self):
        self.assertIsNone(probe.summarize([]))


class JudgeTest(unittest.TestCase):
    def test_values_on_the_limit_pass(self):
        checks = probe.judge(measured(20, 60), measured(100), socket_result(p50=40.0))
        self.assertEqual(verdicts(checks), ["pass"] * 5)
        self.assertEqual(probe.overall(checks), "pass")

    def test_values_over_the_limit_fail(self):
        checks = probe.judge(measured(20.01, 60.01), measured(100.01), socket_result(p50=40.02))
        self.assertEqual(verdicts(checks), ["fail", "fail", "fail", "fail", "pass"])
        self.assertEqual(probe.overall(checks), "fail")

    def test_any_request_failure_fails_even_when_fast(self):
        checks = probe.judge(measured(1, failures={"HTTP 530": 1}), measured(1), None)
        self.assertEqual(verdicts(checks)[:3], ["fail", "fail", "pass"])
        self.assertIn("HTTP 530 1건", checks[0]["note"])

    def test_without_a_ticket_the_websocket_lines_are_unmeasured_not_passed(self):
        checks = probe.judge(measured(1), measured(1), None)
        self.assertEqual(verdicts(checks)[3:], ["unmeasured", "unmeasured"])
        self.assertEqual(probe.overall(checks), "unmeasured")

    def test_a_short_run_without_drops_does_not_prove_a_day(self):
        checks = probe.judge(measured(1), measured(1), socket_result(seconds=600))
        self.assertEqual(verdicts(checks)[3:], ["pass", "unmeasured"])

    def test_a_drop_fails_however_short_the_run(self):
        checks = probe.judge(measured(1), measured(1), socket_result(seconds=3, drops=1))
        self.assertEqual(verdicts(checks)[4], "fail")

    def test_a_refused_ticket_is_unmeasured_but_a_broken_path_fails(self):
        self.assertEqual(verdicts(probe.websocket_checks(socket_result(p50=None, refused=401))), ["unmeasured", "unmeasured"])
        self.assertEqual(verdicts(probe.websocket_checks(socket_result(p50=None, refused=530))), ["fail", "fail"])


class HttpMeasureTest(unittest.TestCase):
    def test_requests_reuse_one_connection_and_leave_the_first_out(self):
        clock = FakeClock(step=0.005)
        with FakeEntry() as entry:
            result = probe.measure_requests(entry.base, 3, 0.1, 5, clock=clock, sleep=clock.sleep)
        self.assertEqual(len(entry.requests), 4)
        self.assertEqual(len({port for _, port in entry.requests}), 1)
        self.assertEqual(result["latency"]["count"], 3)
        self.assertEqual(result["latency"]["p50Ms"], 5.0)
        self.assertEqual(clock.slept, [0.1, 0.1])

    def test_each_new_connection_sample_opens_its_own_connection(self):
        with FakeEntry() as entry:
            result = probe.measure_connects(entry.base, 3, 0, 5, sleep=lambda seconds: None)
        self.assertEqual(len({port for _, port in entry.requests}), 3)
        self.assertEqual(result["latency"]["count"], 3)

    def test_a_down_service_is_not_hammered(self):
        with FakeEntry(statuses=[530] * 100) as entry:
            result = probe.measure_connects(entry.base, 50, 0, 5, sleep=lambda seconds: None)
        self.assertEqual(len(entry.requests), probe.MAX_CONSECUTIVE_FAILURES)
        self.assertEqual(result, {"latency": None, "failures": {"HTTP 530": probe.MAX_CONSECUTIVE_FAILURES}})

    def test_a_rate_limit_stops_at_once(self):
        with FakeEntry(statuses=[200, 429]) as entry:
            result = probe.measure_connects(entry.base, 50, 0, 5, sleep=lambda seconds: None)
        self.assertEqual(len(entry.requests), 2)
        self.assertEqual(result["failures"], {"HTTP 429": 1})

    def test_route_reads_the_colo(self):
        with FakeEntry() as entry:
            route = probe.read_route(entry.base, 5)
        self.assertEqual(route, {"colo": "LAX", "cloudflare": True, "family": "ipv4", "error": None})

    def test_an_index_page_in_place_of_the_trace_means_a_direct_path(self):
        with FakeEntry(trace="<!doctype html>") as entry:
            route = probe.read_route(entry.base, 5)
        self.assertEqual((route["colo"], route["cloudflare"]), (None, False))


class WebSocketTest(unittest.TestCase):
    def test_round_trips_are_sampled_for_the_asked_time_and_the_ticket_is_encoded(self):
        clock = FakeClock()
        with FakeEntry() as entry:
            result = probe.measure_websocket(entry.ws_url, TICKET, 3, 1, 5, clock=clock, sleep=clock.sleep)
        self.assertEqual((result["latency"]["count"], result["drops"], result["seconds"]), (4, 0, 3.0))
        self.assertEqual(entry.requests[0][0], "/v1/feed?ticket=synthetic.ticket%2Bvalue%2F0123%3D")

    def test_a_server_close_is_a_drop(self):
        with FakeEntry(close_after=2) as entry:
            result = probe.measure_websocket(entry.ws_url, TICKET, 100, 1, 5, sleep=lambda seconds: None)
        self.assertEqual((result["latency"]["count"], result["drops"], result["reason"]), (2, 1, "서버 종료 코드 4008"))

    def test_a_refused_upgrade_keeps_the_status(self):
        with FakeEntry(upgrade_status=401) as entry:
            result = probe.measure_websocket(entry.ws_url, TICKET, 1, 1, 5)
        self.assertEqual((result["refused"], result["drops"]), (401, 0))


    def test_an_answer_that_is_not_http_is_a_failed_check_with_its_reason(self):
        for answer in (b"garbage\r\n\r\n", b"SSH-2.0 abc\r\n\r\n", b"HTTP/1.1 abc\r\n\r\n", b"\r\n\r\n"):
            with self.subTest(answer=answer), socket.create_server(("127.0.0.1", 0)) as server:
                def reply():
                    client, _ = server.accept()
                    with client:
                        client.recv(65536)
                        client.sendall(answer)

                thread = threading.Thread(target=reply, daemon=True)
                thread.start()
                result = probe.measure_websocket(f"ws://127.0.0.1:{server.getsockname()[1]}/v1/feed", TICKET, 1, 1, 5)
                thread.join(5)
                self.assertEqual((result["refused"], result["drops"], result["reason"]), (None, 1, "WebSocket 응답이 HTTP가 아님"))
                self.assertEqual(verdicts(probe.websocket_checks(result)), ["fail", "fail"])


class CommandTest(unittest.TestCase):
    def test_the_report_never_carries_the_ticket(self):
        output = io.StringIO()
        with FakeEntry() as entry:
            code = probe.main(["--base", entry.base, "--ws-url", entry.ws_url, "--requests", "2", "--connects", "1", "--ws-seconds", "0", "--json"], environ={probe.TICKET_ENV: TICKET}, output=output)
        report = json.loads(output.getvalue())
        self.assertEqual(code, probe.EXIT_CODES[report["verdict"]])
        self.assertEqual(report["websocket"]["latency"]["count"], 1)
        self.assertNotIn("synthetic", output.getvalue())

    def test_a_down_service_exits_with_failure_and_prints_the_reason(self):
        output = io.StringIO()
        with FakeEntry(statuses=[530] * 100, cf_ray="0-LAX") as entry:
            code = probe.main(["--base", entry.base, "--ws-url", entry.ws_url], environ={}, output=output)
        self.assertEqual(code, 1)
        self.assertIn("HTTP 530", output.getvalue())
        self.assertIn("판정: fail", output.getvalue())

    def test_limits_and_unsafe_ticket_paths_are_refused(self):
        refused = (
            ["--requests", str(probe.MAX_REQUESTS + 1)],
            ["--connects", str(probe.MAX_CONNECTS + 1)],
            ["--interval", "0"],
            ["--ws-url", "ws://rt.example.test/v1/feed"],
            ["--ws-url", "wss://rt.example.test/v1/feed?ticket=x"],
            ["--base", "tikk.trading"],
        )
        for argv in refused:
            with self.subTest(argv=argv), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                probe.parse_arguments(argv)

    def test_the_feed_address_follows_the_base_host(self):
        self.assertEqual(probe.parse_arguments([]).ws_url, "wss://rt.tikk.trading/v1/feed")


if __name__ == "__main__":
    unittest.main()
