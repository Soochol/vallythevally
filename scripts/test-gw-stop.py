import datetime
import importlib.machinery
import importlib.util
import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from urllib.parse import parse_qs, urlparse


SCRIPT = Path(__file__).resolve().parent.parent / "deploy" / "gw-stop"
TOKEN = "synthetic-internal-token-0123456789abcdef"


def load_module():
    loader = importlib.machinery.SourceFileLoader("gw_stop", str(SCRIPT))
    spec = importlib.util.spec_from_loader("gw_stop", loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


gw_stop = load_module()


class FakeApi:
    def __init__(self, reply, status=200):
        self.reply = reply
        self.status = status
        self.requests = []
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                parsed = urlparse(self.path)
                owner.requests.append({"path": parsed.path, "query": parse_qs(parsed.query), "authorization": self.headers.get("authorization")})
                body = json.dumps(owner.reply).encode()
                self.send_response(owner.status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def drained(events=0, unresolved=0, last=None):
    return {"gatewayEvents": events, "lastGatewayEventAtMs": last, "unresolvedGatewayIntents": unresolved}


class GwStopCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.api_env = self.base / "api.env"
        self.api_env.write_text(f"TIKK_API_BIND=127.0.0.1:1\nTIKK_API_INTERNAL_TOKEN={TOKEN}\n")
        self.calendar = self.base / "calendar"
        self.calendar.mkdir()

    def serve(self, reply, status=200):
        api = FakeApi(reply, status)
        self.addCleanup(api.close)
        return api

    def run_check(self, api, *extra):
        result = subprocess.run([str(SCRIPT), "check", "--url", api.url, "--api-env", str(self.api_env), "--calendar-dir", str(self.calendar), *extra], capture_output=True, text=True, timeout=60)
        self.assertNotIn(TOKEN, result.stdout + result.stderr)
        return result


class CheckVerdictTest(GwStopCase):
    def test_both_zero_exits_zero_and_prints_the_table(self):
        api = self.serve(drained())
        result = self.run_check(api, "--since", "2026-11-20")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("게이트웨이 감사 사건(연결·해제·의도)", result.stdout)
        self.assertIn("결과 없는 게이트웨이 의도", result.stdout)
        self.assertIn("정지 가능", result.stdout)

    def test_a_single_gateway_connection_event_exits_one(self):
        last = int(datetime.datetime(2026, 12, 4, 10, 30, tzinfo=gw_stop.KST).timestamp() * 1000)
        result = self.run_check(self.serve(drained(events=1, last=last)), "--since", "2026-11-20")
        self.assertEqual(result.returncode, 1)
        self.assertIn("아직 아님", result.stdout)

    def test_a_gateway_event_exits_one_and_shows_when_it_was_last_seen(self):
        last = int(datetime.datetime(2026, 12, 4, 10, 30, tzinfo=gw_stop.KST).timestamp() * 1000)
        result = self.run_check(self.serve(drained(events=3, last=last)), "--since", "2026-11-20")
        self.assertEqual(result.returncode, 1)
        self.assertIn("2026-12-04 10:30:00 KST", result.stdout)
        self.assertIn("아직 아님", result.stdout)

    def test_an_unresolved_gateway_intent_alone_exits_one(self):
        self.assertEqual(self.run_check(self.serve(drained(unresolved=1)), "--since", "2026-11-20").returncode, 1)

    def test_the_request_carries_the_token_and_the_start_of_the_since_day_in_kst(self):
        api = self.serve(drained())
        self.run_check(api, "--since", "2026-11-20")
        request = api.requests[0]
        self.assertEqual(request["path"], "/internal/v1/gateway/drain-status")
        self.assertEqual(request["authorization"], f"Bearer {TOKEN}")
        expected = int(datetime.datetime(2026, 11, 20, tzinfo=gw_stop.KST).timestamp() * 1000)
        self.assertEqual(request["query"], {"since_ms": [str(expected)]})

    def test_only_one_read_request_is_made(self):
        api = self.serve(drained())
        self.run_check(api, "--since", "2026-11-20")
        self.assertEqual(len(api.requests), 1)


class CheckFailureTest(GwStopCase):
    def test_a_refusal_from_the_api_exits_two_without_the_token(self):
        result = self.run_check(self.serve({"error": "x"}, status=401), "--since", "2026-11-20")
        self.assertEqual(result.returncode, 2)
        self.assertIn("401", result.stderr)

    def test_an_answer_without_the_counts_exits_two(self):
        self.assertEqual(self.run_check(self.serve({"gatewayEvents": 0}), "--since", "2026-11-20").returncode, 2)

    def test_a_missing_api_env_exits_two(self):
        self.api_env.unlink()
        self.assertEqual(self.run_check(self.serve(drained()), "--since", "2026-11-20").returncode, 2)

    def test_an_api_env_without_the_token_exits_two(self):
        self.api_env.write_text("TIKK_API_BIND=127.0.0.1:1\n")
        self.assertEqual(self.run_check(self.serve(drained()), "--since", "2026-11-20").returncode, 2)

    def test_a_non_loopback_url_is_refused_before_any_request(self):
        result = subprocess.run([str(SCRIPT), "check", "--url", "http://10.0.0.5:8790", "--api-env", str(self.api_env), "--since", "2026-11-20"], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 2)
        self.assertIn("루프백", result.stderr)

    def test_the_url_defaults_to_the_bind_in_the_api_env(self):
        api = self.serve(drained())
        port = api.server.server_port
        self.api_env.write_text(f"TIKK_API_BIND=127.0.0.1:{port}\nTIKK_API_INTERNAL_TOKEN={TOKEN}\n")
        result = subprocess.run([str(SCRIPT), "check", "--api-env", str(self.api_env), "--calendar-dir", str(self.calendar), "--since", "2026-11-20"], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(api.requests), 1)

    def test_a_bad_since_exits_two(self):
        self.assertEqual(self.run_check(self.serve(drained()), "--since", "2026-13-40").returncode, 2)

    def test_nothing_that_stops_or_changes_a_service_is_run(self):
        text = SCRIPT.read_text()
        for forbidden in ("systemctl", "subprocess", "os.system", "write_text"):
            self.assertNotIn(forbidden, text)
        self.assertIsNone(re.search(r"(?<![\w.])open\(", text))


class TradingDayWindowTest(unittest.TestCase):
    def market(self, holidays=None, overrides=None):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        directory = Path(temp.name)
        for year, dates in (holidays or {}).items():
            (directory / f"holidays-{year}.json").write_text(json.dumps({"version": 1, "year": year, "holidays": [{"date": date} for date in dates]}))
        if overrides:
            (directory / "overrides.json").write_text(json.dumps({"version": 1, "days": [{"kind": kind, "date": date} for kind, date in overrides]}))
        return gw_stop.MarketCalendar(directory)

    def test_ten_trading_days_back_skip_weekends(self):
        market = self.market()
        today = datetime.date(2026, 12, 7)
        self.assertEqual(gw_stop.window_start(today, 10, market), datetime.date(2026, 11, 23))

    def test_a_holiday_in_the_cache_is_not_counted(self):
        market = self.market(holidays={2026: [20261125]})
        self.assertEqual(gw_stop.window_start(datetime.date(2026, 12, 7), 10, market), datetime.date(2026, 11, 20))

    def test_an_open_override_makes_a_weekend_a_trading_day(self):
        market = self.market(overrides=[("open", 20261128)])
        self.assertEqual(gw_stop.window_start(datetime.date(2026, 12, 7), 10, market), datetime.date(2026, 11, 24))

    def test_a_closed_override_removes_a_weekday(self):
        market = self.market(overrides=[("closed", 20261130)])
        self.assertEqual(gw_stop.window_start(datetime.date(2026, 12, 7), 10, market), datetime.date(2026, 11, 20))

    def test_without_a_calendar_folder_the_weekday_rule_is_used_and_said_so(self):
        market = gw_stop.MarketCalendar(Path("/nonexistent-calendar-folder"))
        self.assertEqual(gw_stop.window_start(datetime.date(2026, 12, 7), 10, market), datetime.date(2026, 11, 23))
        self.assertFalse(market.files_used)

    def test_the_window_crosses_the_year_using_each_years_cache(self):
        market = self.market(holidays={2026: [20261231], 2027: [20270101]})
        self.assertEqual(gw_stop.window_start(datetime.date(2027, 1, 5), 3, market), datetime.date(2026, 12, 29))

    def test_a_cache_for_another_year_or_an_empty_one_is_ignored(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        directory = Path(temp.name)
        (directory / "holidays-2026.json").write_text(json.dumps({"version": 1, "year": 2025, "holidays": [{"date": 20261125}]}))
        market = gw_stop.MarketCalendar(directory)
        self.assertTrue(market.is_trading_day(datetime.date(2026, 11, 25)))
        (directory / "holidays-2026.json").write_text(json.dumps({"version": 1, "year": 2026, "holidays": []}))
        self.assertTrue(gw_stop.MarketCalendar(directory).is_trading_day(datetime.date(2026, 11, 25)))


class DaysOptionTest(GwStopCase):
    def test_days_picks_the_start_from_the_calendar_folder(self):
        (self.calendar / "holidays-2026.json").write_text(json.dumps({"version": 1, "year": 2026, "holidays": [{"date": 20261125}]}))
        api = self.serve(drained())
        class Arguments:
            days = 10
            since = None
            url = api.url
            api_env = str(self.api_env)
            calendar_dir = str(self.calendar)
        import io
        out = io.StringIO()
        code = gw_stop.run_check(Arguments, today=datetime.date(2026, 12, 7), out=out)
        self.assertEqual(code, 0)
        expected = int(datetime.datetime(2026, 11, 20, tzinfo=gw_stop.KST).timestamp() * 1000)
        self.assertEqual(api.requests[0]["query"], {"since_ms": [str(expected)]})
        self.assertIn("최근 10거래일(calendar 캐시)", out.getvalue())


if __name__ == "__main__":
    unittest.main()
