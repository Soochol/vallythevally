import copy
import importlib.machinery
import importlib.util
import io
import json
import subprocess
import tempfile
import threading
import unittest
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


ENTRY = Path(__file__).resolve().parent.parent / "deploy" / "entry"
TOKEN = "synthetic-dns-token-0123456789"
TARGET = "11111111-2222-3333-4444-555555555555.cfargotunnel.com"
OTHER_TARGET = "99999999-2222-3333-4444-555555555555.cfargotunnel.com"
NAMES = ["tikk.trading", "rt.tikk.trading", "vault.tikk.trading"]
RETIRED = "gw.tikk.trading"
HOME = "8.8.4.4"
OLD_HOME = "8.8.8.8"


def load_module():
    loader = importlib.machinery.SourceFileLoader("entrydns", str(ENTRY / "entrydns"))
    spec = importlib.util.spec_from_loader("entrydns", loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


entrydns = load_module()


class FakeCloudflare:
    def __init__(self):
        self.records = {}
        self.sequence = 0
        self.batches = []
        self.requests = []
        self.addresses = [HOME, HOME]
        self.ignores_name_filter = False
        self.rejects_batch = False
        self.before_batch: Callable[[], None] | None = None
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def reply(self, status, body):
                data = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                url = urlsplit(self.path)
                owner.requests.append((url.path, self.headers.get("authorization")))
                if url.path.startswith("/ip/"):
                    answer = owner.addresses[int(url.path[-1])]
                    self.reply(200 if answer else 503, f"{answer}\n".encode())
                    return
                if self.headers.get("authorization") != f"Bearer {TOKEN}":
                    self.reply(403, {"success": False, "errors": [{"code": 9109, "message": "Invalid access token"}]})
                    return
                query = {key: values[0] for key, values in parse_qs(url.query).items()}
                if url.path == "/zones":
                    self.reply(200, {"success": True, "result": [{"id": "zone1", "name": "tikk.trading"}]})
                    return
                found = [record for record in owner.records.values() if owner.ignores_name_filter or record["name"] == query["name.exact"]]
                self.reply(200, {"success": True, "result": found, "result_info": {"total_pages": 1}})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"])))
                owner.requests.append((self.path, self.headers.get("authorization")))
                owner.batches.append(body)
                if owner.before_batch:
                    owner.before_batch()
                try:
                    owner.apply(body)
                except ValueError as error:
                    self.reply(400, {"success": False, "errors": [{"code": 81044, "message": str(error)}]})
                    return
                self.reply(200, {"success": True, "result": {}})

            def log_message(self, format, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()

    def add(self, name, kind, content, proxied=False, ttl=60):
        self.sequence += 1
        identifier = f"record{self.sequence}"
        self.records[identifier] = {"id": identifier, "name": name, "type": kind, "content": content, "proxied": proxied, "ttl": ttl}

    def apply(self, body):
        if self.rejects_batch:
            raise ValueError("rejected")
        saved = copy.deepcopy(self.records)
        try:
            for item in body.get("deletes", []):
                if self.records.pop(item["id"], None) is None:
                    raise ValueError("Record does not exist.")
            for item in body.get("patches", []):
                if item["id"] not in self.records:
                    raise ValueError("Record does not exist.")
                self.records[item["id"]].update(item)
            for item in body.get("posts", []):
                kinds = {record["type"] for record in self.records.values() if record["name"] == item["name"] and record["type"] in entrydns.ADDRESS_TYPES}
                if kinds and (item["type"] == "CNAME" or "CNAME" in kinds):
                    raise ValueError("An A, AAAA, or CNAME record with that host already exists.")
                self.add(item["name"], item["type"], item["content"], item["proxied"], item["ttl"])
        except ValueError:
            self.records = saved
            raise

    def shape(self, name):
        return sorted((record["type"], record["content"], record["proxied"], record["ttl"]) for record in self.records.values() if record["name"] == name)

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def shielded(target=TARGET):
    return [("CNAME", target, True, 1)]


def direct(address=HOME):
    return [("A", address, False, 60)]


class EntryDnsTest(unittest.TestCase):
    def setUp(self):
        self.cloudflare = FakeCloudflare()
        self.addCleanup(self.cloudflare.close)
        self.cloudflare.add("tikk.trading", "MX", "mail.example.test")
        self.cloudflare.add("tikk.trading", "TXT", "v=spf1 -all")
        self.mail = self.cloudflare.shape("tikk.trading")

    def seed(self, kind, content, proxied=False, ttl=60, names=NAMES):
        for name in names:
            self.cloudflare.add(name, kind, content, proxied, ttl)

    def run_tool(self, argument, **environment):
        output, errors = io.StringIO(), io.StringIO()
        environ = {entrydns.TOKEN_NAME: TOKEN, "TIKK_ENTRY_TUNNEL_TARGET": TARGET, **environment}
        sources = (self.cloudflare.url + "/ip/0", self.cloudflare.url + "/ip/1")
        code = entrydns.main([argument], environ=environ, api=self.cloudflare.url, sources=sources, output=output, errors=errors)
        text = output.getvalue() + errors.getvalue()
        self.assertNotIn(TOKEN, text)
        for address in (HOME, OLD_HOME):
            self.assertNotIn(address, text)
        return code, text

    def addresses_of(self, name):
        return [shape for shape in self.cloudflare.shape(name) if shape[0] in entrydns.ADDRESS_TYPES]

    def assert_all(self, expected, names=NAMES):
        for name in names:
            self.assertEqual(self.addresses_of(name), expected, name)

    def assert_mail_untouched(self):
        self.assertEqual([shape for shape in self.cloudflare.shape("tikk.trading") if shape[0] in ("MX", "TXT")], self.mail)

    def test_ddns_moves_only_direct_records_and_leaves_proxied_ones(self):
        self.seed("A", OLD_HOME, names=NAMES[:2])
        self.seed("CNAME", TARGET, proxied=True, ttl=1, names=NAMES[2:])

        code, text = self.run_tool("ddns")

        self.assertEqual(code, 0, text)
        self.assert_all(direct(), NAMES[:2])
        self.assert_all(shielded(), NAMES[2:])
        self.assertEqual(len(self.cloudflare.batches), 1)
        self.assertEqual(list(self.cloudflare.batches[0]), ["patches"])
        self.assert_mail_untouched()

    def test_ddns_writes_nothing_when_the_records_already_match(self):
        self.seed("A", HOME)

        self.assertEqual(self.run_tool("ddns"), (0, ""))
        self.assertEqual(self.cloudflare.batches, [])

    def test_ddns_writes_nothing_unless_two_sources_agree_on_a_public_address(self):
        self.seed("A", OLD_HOME)
        for answers in ([HOME, "9.9.9.9"], [HOME, None], ["192.168.0.2", "192.168.0.2"], ["100.64.1.1", "100.64.1.1"], ["2001:4860:4860::8888"] * 2, ["<html>", HOME]):
            with self.subTest(answers=answers):
                self.cloudflare.addresses = answers
                self.assertEqual(self.run_tool("ddns")[0], 1)
                self.assertEqual(self.cloudflare.batches, [])
        self.assert_all(direct(OLD_HOME))

    def test_ddns_does_not_ask_for_the_address_while_everything_is_shielded(self):
        self.seed("CNAME", TARGET, proxied=True, ttl=1)

        self.assertEqual(self.run_tool("ddns"), (0, ""))
        self.assertFalse([path for path, _ in self.cloudflare.requests if path.startswith("/ip/")])

    def test_ddns_never_sends_the_token_to_the_address_sources(self):
        self.seed("A", OLD_HOME)

        self.run_tool("ddns")

        self.assertEqual({authorization for path, authorization in self.cloudflare.requests if path.startswith("/ip/")}, {None})

    def test_ddns_reports_a_missing_record_but_still_updates_the_others(self):
        self.seed("A", OLD_HOME, names=NAMES[1:])

        code, text = self.run_tool("ddns")

        self.assertEqual(code, 1)
        self.assertIn("tikk.trading: 주소 레코드 없음", text)
        self.assert_all(direct(), NAMES[1:])
        self.assertEqual(self.addresses_of("tikk.trading"), [])

    def test_a_shield_that_lands_between_read_and_write_wins_over_ddns(self):
        self.seed("A", OLD_HOME)

        def shield_in_between():
            self.cloudflare.before_batch = None
            self.cloudflare.records = {key: record for key, record in self.cloudflare.records.items() if record["type"] != "A"}
            self.seed("CNAME", TARGET, proxied=True, ttl=1)

        self.cloudflare.before_batch = shield_in_between

        self.assertEqual(self.run_tool("ddns")[0], 1)
        self.assert_all(shielded())

    def test_shield_on_and_off_swap_every_name_in_one_batch_each(self):
        self.seed("A", HOME)
        self.cloudflare.add("rt.tikk.trading", "AAAA", "2001:db8::1")

        code, text = self.run_tool("on")

        self.assertEqual(code, 0, text)
        self.assert_all(shielded())
        self.assertEqual(len(self.cloudflare.batches), 1)
        self.assert_mail_untouched()

        code, text = self.run_tool("off")

        self.assertEqual(code, 0, text)
        self.assert_all(direct())
        self.assertEqual(len(self.cloudflare.batches), 2)
        self.assert_mail_untouched()

    def test_repeating_a_switch_changes_nothing(self):
        self.seed("A", HOME)

        self.assertEqual(self.run_tool("off")[0], 0)
        self.run_tool("on")
        self.assertEqual(self.run_tool("on")[0], 0)

        self.assertEqual(len(self.cloudflare.batches), 1)

    def test_one_name_can_be_switched_alone(self):
        self.seed("CNAME", TARGET, proxied=True, ttl=1)

        code, text = self.run_tool("off:rt.tikk.trading")

        self.assertEqual(code, 0, text)
        self.assert_all(direct(), ["rt.tikk.trading"])
        self.assert_all(shielded(), ["tikk.trading", "vault.tikk.trading"])

    def test_a_refused_batch_leaves_every_record_as_it_was(self):
        self.seed("A", HOME)
        self.cloudflare.rejects_batch = True

        code, text = self.run_tool("on")

        self.assertEqual(code, 1)
        self.assertIn("81044", text)
        self.assert_all(direct())

    def test_a_listing_that_ignores_the_name_filter_still_touches_only_the_asked_name(self):
        self.seed("A", HOME)
        self.cloudflare.add("www.tikk.trading", "A", "9.9.9.9")
        self.cloudflare.ignores_name_filter = True

        code, text = self.run_tool("on:rt.tikk.trading")

        self.assertEqual(code, 0, text)
        self.assert_all(shielded(), ["rt.tikk.trading"])
        self.assert_all(direct(), ["tikk.trading", "vault.tikk.trading"])
        self.assertEqual(self.addresses_of("www.tikk.trading"), [("A", "9.9.9.9", False, 60)])
        self.assert_mail_untouched()

    def test_switching_needs_a_tunnel_target_that_matches_the_live_one(self):
        self.seed("CNAME", TARGET, proxied=True, ttl=1)
        for argument, target in (("on", ""), ("off", ""), ("off", "example.test"), ("off", OTHER_TARGET)):
            with self.subTest(argument=argument, target=target):
                self.assertEqual(self.run_tool(argument, TIKK_ENTRY_TUNNEL_TARGET=target)[0], 1)
        self.assertEqual(self.cloudflare.batches, [])

    def test_status_shows_each_name_without_changing_it(self):
        self.seed("A", OLD_HOME, names=NAMES[:1])
        self.seed("CNAME", TARGET, proxied=True, ttl=1, names=NAMES[1:2])
        self.seed("A", OLD_HOME, proxied=True, ttl=1, names=NAMES[2:])

        code, text = self.run_tool("status", TIKK_ENTRY_TUNNEL_TARGET="", TIKK_ENTRY_DNS_NAMES=",".join([*NAMES, "direct.tikk.trading"]))

        self.assertEqual(code, 0, text)
        self.assertEqual(text.splitlines(), [
            "tikk.trading: 직접(A, 프록시 끔, TTL 60)",
            f"rt.tikk.trading: 방패(터널 CNAME {TARGET})",
            "vault.tikk.trading: 프록시 켬(A 프록시 켬)",
            "direct.tikk.trading: 주소 레코드 없음",
        ])
        self.assertEqual(self.cloudflare.batches, [])

    def test_the_default_names_leave_the_retired_gateway_record_alone(self):
        self.seed("CNAME", TARGET, proxied=True, ttl=1)
        self.seed("CNAME", TARGET, proxied=True, ttl=1, names=[RETIRED])

        for argument in ("off", "ddns", "on"):
            code, text = self.run_tool(argument)
            self.assertEqual(code, 0, text)
            self.assertNotIn(RETIRED, text)
            self.assert_all(shielded(), [RETIRED])

        self.assertFalse([path for path, _ in self.cloudflare.requests if RETIRED in path])

    def test_a_deleted_gateway_record_is_neither_reported_nor_recreated(self):
        self.seed("A", HOME)

        for argument in ("ddns", "on", "off"):
            code, text = self.run_tool(argument)
            self.assertEqual(code, 0, text)
        self.assertEqual(self.addresses_of(RETIRED), [])

    def test_bad_settings_are_refused_before_any_change(self):
        self.seed("A", HOME)
        for argument, environment in (
            ("on", {entrydns.TOKEN_NAME: ""}),
            ("on", {"TIKK_ENTRY_DNS_NAMES": "tikk.trading,evil.example.test"}),
            ("on", {"TIKK_ENTRY_DNS_NAMES": " , "}),
            ("on:other.tikk.trading", {}),
        ):
            with self.subTest(argument=argument, environment=environment):
                self.assertEqual(self.run_tool(argument, **environment)[0], 1)
        self.assertEqual(self.run_tool("on", **{entrydns.TOKEN_NAME: "wrong"})[0], 1)
        for argument in ("", "delete", "ddns:rt.tikk.trading"):
            with self.subTest(usage=argument):
                self.assertEqual(self.run_tool(argument)[0], 2)
        self.assertEqual(self.cloudflare.batches, [])


class AlertTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.log = self.folder / "alerts.log"

    def sender(self, path, status=0):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f'#!/bin/sh\necho "$1" >> {self.log}\nexit {status}\n')
        path.chmod(0o700)
        return path

    def sent(self):
        return self.log.read_text().splitlines() if self.log.exists() else []

    def ddns(self, records, sender):
        cloudflare = FakeCloudflare()
        self.addCleanup(cloudflare.close)
        for name, (content, ttl) in zip(NAMES, records):
            cloudflare.add(name, "A", content, False, ttl)
        output, errors = io.StringIO(), io.StringIO()
        environ = {entrydns.TOKEN_NAME: TOKEN, "TIKK_ENTRY_ALERT_COMMAND": str(sender)}
        sources = (cloudflare.url + "/ip/0", cloudflare.url + "/ip/1")
        code = entrydns.main(["ddns"], environ=environ, api=cloudflare.url, sources=sources, output=output, errors=errors)
        return code, output.getvalue() + errors.getvalue()

    def test_a_changed_address_is_announced_once_with_names_and_no_addresses(self):
        sender = self.sender(self.folder / "alert")

        self.assertEqual(self.ddns([(OLD_HOME, 60), (OLD_HOME, 60), (HOME, 60)], sender)[0], 0)

        [message] = self.sent()
        self.assertIn("공인 IP 변경", message)
        self.assertIn("tikk.trading, rt.tikk.trading의", message)
        for address in (HOME, OLD_HOME):
            self.assertNotIn(address, message)

    def test_nothing_is_announced_when_the_address_did_not_change(self):
        sender = self.sender(self.folder / "alert")

        for records in ([(HOME, 60)] * 3, [(HOME, 300)] * 3):
            self.assertEqual(self.ddns(records, sender)[0], 0)

        self.assertEqual(self.sent(), [])

    def test_an_alert_that_cannot_be_sent_is_said_and_does_not_undo_the_update(self):
        for sender in (self.sender(self.folder / "alert", status=1), self.folder / "absent"):
            code, text = self.ddns([(OLD_HOME, 60)] * 3, sender)

            self.assertEqual(code, 0, text)
            self.assertIn("알림을 보내지 못했습니다", text)

    def test_the_unit_announces_a_failing_streak_once_and_retries_an_unsent_alert(self):
        lines = (ENTRY / "vally-entry-ddns.service").read_text().splitlines()
        self.assertIn("Environment=TIKK_ENTRY_ALERT_COMMAND=%h/.local/bin/vally-collector-alert-telegram", lines)
        [script] = [line.removeprefix("ExecStopPost=/bin/sh -c '").removesuffix("'") for line in lines if line.startswith("ExecStopPost=")]
        script = script.replace("%t", str(self.folder)).replace("%h", str(self.folder))
        sender = self.folder / ".local" / "bin" / "vally-collector-alert-telegram"

        def run(result, status=0):
            self.sender(sender, status)
            subprocess.run(["/bin/sh", "-c", script], env={"SERVICE_RESULT": result, "PATH": "/usr/bin:/bin"}, check=False)
            return len(self.sent())

        self.assertEqual(run("success"), 0)
        self.assertEqual(run("exit-code", status=1), 1)
        self.assertEqual(run("exit-code"), 2)
        self.assertEqual(run("timeout"), 2)
        self.assertEqual(run("success"), 2)
        self.assertEqual(run("exit-code"), 3)


class UnitTest(unittest.TestCase):
    def test_the_example_env_lists_the_default_names(self):
        self.assertIn(f"TIKK_ENTRY_DNS_NAMES={entrydns.DEFAULT_NAMES}", (ENTRY / "entry.env.example").read_text().splitlines())
        self.assertEqual(entrydns.DEFAULT_NAMES.split(","), NAMES)

    def test_units_take_the_token_from_the_env_file_and_never_on_the_command_line(self):
        for name, action in (("vally-entry-ddns.service", "ddns"), ("vally-entry-shield@.service", "%i")):
            with self.subTest(unit=name):
                lines = (ENTRY / name).read_text().splitlines()
                self.assertIn("EnvironmentFile=%h/.config/vally/cloudflare-dns.env", lines)
                self.assertIn("EnvironmentFile=%h/.config/vally/tikk-entry.env", lines)
                self.assertEqual([line for line in lines if line.startswith("ExecStart=")], [f"ExecStart=/usr/bin/python3 -I %h/apps/vallythevally/deploy/entry/entrydns {action}"])

    def test_the_timer_runs_every_minute(self):
        self.assertIn("OnUnitActiveSec=1min", (ENTRY / "vally-entry-ddns.timer").read_text().splitlines())


if __name__ == "__main__":
    unittest.main()
