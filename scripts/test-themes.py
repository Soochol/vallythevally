import copy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest import mock
from urllib import parse


spec = importlib.util.spec_from_file_location("themes_cli", Path(__file__).with_name("themes.py"))
themes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(themes)


LISTED = [
    {"code": "005930", "name": "삼성전자", "kind": "common"},
    {"code": "005935", "name": "삼성전자우", "kind": "preferred"},
    {"code": "009150", "name": "삼성전기", "kind": "common"},
    {"code": "042700", "name": "한미반도체", "kind": "common"},
    {"code": "403870", "name": "HPSP", "kind": "common"},
    {"code": "0158S0", "name": "영숫자 종목", "kind": "common"},
    {"code": "IDX:001", "name": "코스피", "kind": "index"},
]


class FakeServer:
    def __init__(self, catalog_token=None):
        self.document = {"themes": [], "revision": 0}
        self.version = 1
        self.deleted = False
        self.seen = []
        self.theme_gets = 0
        self.puts = []
        self.before_put = []
        self.catalog = {"version": 0, "updatedAtMs": 0, "themes": []}
        self.catalog_token = catalog_token
        self.catalog_gets = 0
        self.catalog_puts = []
        self.before_catalog_put = []
        self.lock = threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def reply(self, status, body):
                raw = json.dumps(body, ensure_ascii=False).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def check_catalog_auth(self):
                if fake.catalog_token is None:
                    self.reply(404, {"code": "not_found", "message": "카탈로그 경로가 꺼져 있습니다"})
                    return False
                if self.headers.get("Authorization") != f"Bearer {fake.catalog_token}":
                    self.reply(401, {"code": "unauthorized", "message": "카탈로그 인증에 실패했습니다"})
                    return False
                return True

            def stored(self):
                return {
                    "kind": "heatmap_themes",
                    "id": "main",
                    "version": fake.version,
                    "deleted": fake.deleted,
                    "body": None if fake.deleted else copy.deepcopy(fake.document),
                    "updatedAtMs": 1,
                }

            def do_GET(self):
                url = parse.urlsplit(self.path)
                fake.seen.append((url.path, self.headers.get("Authorization")))
                if url.path.startswith("/internal/") and not self.check_catalog_auth():
                    return
                if url.path == themes.LEGACY_THEMES_PATH:
                    with fake.lock:
                        fake.theme_gets += 1
                        return self.reply(200, copy.deepcopy(fake.document))
                if url.path == themes.WORKSPACE_PATH:
                    with fake.lock:
                        fake.theme_gets += 1
                        if fake.version == 0:
                            return self.reply(404, {"code": "document_not_found", "message": "문서가 없습니다"})
                        return self.reply(200, self.stored())
                if url.path == themes.CATALOG_PATH:
                    with fake.lock:
                        fake.catalog_gets += 1
                        return self.reply(200, copy.deepcopy(fake.catalog))
                if url.path in (themes.SYMBOLS_PATH, themes.LEGACY_SYMBOLS_PATH):
                    query = parse.parse_qs(url.query).get("q", [""])[0]
                    return self.reply(200, [info for info in LISTED if query in info["name"] or query in info["code"]])
                symbol_prefix = next((prefix + "/" for prefix in (themes.SYMBOLS_PATH, themes.LEGACY_SYMBOLS_PATH) if url.path.startswith(prefix + "/")), None)
                if symbol_prefix:
                    code = parse.unquote(url.path.removeprefix(symbol_prefix))
                    found = [info for info in LISTED if info["code"] == code]
                    return self.reply(200, found[0]) if found else self.reply(404, {"error": {"code": "unknown_symbol", "message": f"없는 종목: {code}"}})
                self.reply(404, {"error": {"code": "not_found", "message": self.path}})

            def do_PUT(self):
                url = parse.urlsplit(self.path)
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.seen.append((url.path, self.headers.get("Authorization")))
                if url.path.startswith("/internal/") and not self.check_catalog_auth():
                    return
                if url.path == themes.CATALOG_PATH:
                    with fake.lock:
                        fake.catalog_puts.append(copy.deepcopy(body))
                        if fake.before_catalog_put:
                            fake.before_catalog_put.pop(0)(fake.catalog)
                        if body.get("baseVersion") != fake.catalog["version"]:
                            return self.reply(409, {"code": "version_conflict", "latest": copy.deepcopy(fake.catalog)})
                        note = body.get("note")
                        if note is not None and len(note) > 40:
                            return self.reply(400, {"code": "invalid_request", "message": "메모는 40자 이하여야 합니다"})
                        extra_fields = set(body) - {"baseVersion", "themes", "note", "reasons"}
                        if extra_fields:
                            return self.reply(400, {"code": "invalid_request", "message": "알 수 없는 필드가 있습니다"})
                        if "reasons" in body:
                            reasons = body["reasons"]
                            if not isinstance(reasons, list):
                                return self.reply(400, {"code": "invalid_request", "message": "reasons는 배열이어야 합니다"})
                            for entry in reasons:
                                if not isinstance(entry, dict) or set(entry) - {"theme", "symbol", "reason", "source"}:
                                    return self.reply(400, {"code": "invalid_request", "message": "사유 형식이 맞지 않습니다"})
                                if not all(isinstance(entry.get(key), str) and entry[key].strip() for key in ("theme", "symbol", "reason")):
                                    return self.reply(400, {"code": "invalid_request", "message": "사유 필수 항목이 비어 있습니다"})
                                if len(entry["reason"]) > 200:
                                    return self.reply(400, {"code": "invalid_request", "message": "사유는 200자 이하여야 합니다"})
                                source = entry.get("source")
                                if source is not None:
                                    if not isinstance(source, dict) or set(source) - {"name", "url"}:
                                        return self.reply(400, {"code": "invalid_request", "message": "출처 형식이 맞지 않습니다"})
                                    name = source.get("name")
                                    source_url = source.get("url")
                                    if not isinstance(name, str) or not name.strip() or len(name) > 40:
                                        return self.reply(400, {"code": "invalid_request", "message": "출처 이름은 1~40자여야 합니다"})
                                    if not isinstance(source_url, str) or not source_url.startswith("https://") or len(source_url) > 512:
                                        return self.reply(400, {"code": "invalid_request", "message": "출처 주소는 https://로 시작해야 합니다"})
                        fake.catalog = {
                            "version": fake.catalog["version"] + 1,
                            "updatedAtMs": int(time.time() * 1000),
                            "themes": copy.deepcopy(body["themes"]),
                        }
                        return self.reply(200, copy.deepcopy(fake.catalog))
                legacy = url.path == themes.LEGACY_THEMES_PATH
                if not legacy and url.path != themes.WORKSPACE_PATH:
                    return self.reply(404, {"code": "not_found", "message": self.path})
                with fake.lock:
                    document = body if legacy else body["body"]
                    fake.puts.append(copy.deepcopy(document))
                    if fake.before_put:
                        fake.before_put.pop(0)(fake.document)
                        fake.version += 1
                    stale = document["revision"] <= fake.document["revision"] if legacy else body["readVersion"] != fake.version
                    if stale:
                        return self.reply(409, {"error": {"code": "stale_revision", "message": "더 새 편집이 이미 저장돼 있습니다"}} if legacy else {"code": "version_conflict", "latest": self.stored()})
                    names = [theme["name"] for theme in document["themes"]]
                    if any(not name.strip() or name != name.strip() for name in names):
                        return self.reply(400, {"code": "invalid_request", "message": "테마 이름은 앞뒤 공백 없이 1~40자여야 합니다"})
                    fake.document = copy.deepcopy(document)
                    fake.deleted = False
                    fake.version += 1
                    return self.reply(200, document if legacy else self.stored())

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.http.server_address[1]}"
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()

    def stop(self):
        self.http.shutdown()
        self.http.server_close()

    def seed(self, *named):
        self.document = {"themes": [{"id": f"id-{name}", "name": name, "symbols": list(symbols)} for name, symbols in named], "revision": 5}

    def seed_catalog(self, version, *named):
        self.catalog = {
            "version": version,
            "updatedAtMs": 1_700_000_000_000 + version,
            "themes": [{"id": f"c-{name}", "name": name, "symbols": list(symbols)} for name, symbols in named],
        }


class ThemesCliTests(unittest.TestCase):
    TOKEN = "workspace-secret-token-0123456789abcdef"

    def setUp(self):
        self.server = FakeServer(catalog_token=self.TOKEN)
        self.addCleanup(self.server.stop)

    def run_cli(self, *argv, token=TOKEN, url_option="--url"):
        out, err = io.StringIO(), io.StringIO()
        env = {key: value for key, value in os.environ.items() if key != themes.CATALOG_TOKEN_ENV}
        if token is not None:
            env[themes.CATALOG_TOKEN_ENV] = token
        with mock.patch.dict(os.environ, env, clear=True):
            code = themes.main([url_option, self.server.url, *argv], out=out, err=err)
        if token and token.strip():
            for shown in (out.getvalue(), err.getvalue()):
                self.assertNotIn(token.strip(), shown)
        return code, out.getvalue(), err.getvalue()

    def names(self):
        return [theme["name"] for theme in self.server.document["themes"]]

    def symbols(self, name):
        return next(theme["symbols"] for theme in self.server.document["themes"] if theme["name"] == name)

    def test_create_then_add_by_name_and_code_saves_once_per_command_with_a_millisecond_revision(self):
        started = int(time.time() * 1000)
        self.assertEqual(self.run_cli("create", "반도체 소부장")[0], 0)
        code, out, _ = self.run_cli("add", "반도체 소부장", "한미반도체", "403870", "0158S0")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.symbols("반도체 소부장"), ["042700", "403870", "0158S0"])
        self.assertIn("반도체 소부장: + 한미반도체(042700)", out)
        self.assertEqual(len(self.server.puts), 2)
        self.assertGreaterEqual(self.server.document["revision"], started)
        self.assertTrue(self.server.document["themes"][0]["id"].startswith("t-"))

    def test_a_name_that_matches_one_stock_exactly_wins_over_partial_matches(self):
        self.server.seed(("AI 반도체", []))
        self.assertEqual(self.run_cli("add", "AI 반도체", "삼성전자")[0], 0)
        self.assertEqual(self.symbols("AI 반도체"), ["005930"])

    def test_an_ambiguous_name_shows_candidates_and_sends_nothing(self):
        self.server.seed(("AI 반도체", []))
        code, _, err = self.run_cli("add", "AI 반도체", "한미반도체", "삼성")
        self.assertEqual(code, 1)
        self.assertIn("삼성전자(005930)", err)
        self.assertIn("삼성전기(009150)", err)
        self.assertEqual(self.server.puts, [], "한 종목이라도 정해지지 않으면 아무것도 보내지 않는다")

    def test_an_index_or_an_unknown_code_is_refused(self):
        self.server.seed(("AI 반도체", []))
        for given, reason in [("코스피", "지수는"), ("IDX:001", "지수는"), ("999999", "없는 코드")]:
            code, _, err = self.run_cli("add", "AI 반도체", given)
            self.assertEqual(code, 1, given)
            self.assertIn(reason, err, given)
        self.assertEqual(self.server.puts, [])

    def test_adding_what_is_there_or_removing_what_is_not_changes_nothing(self):
        self.server.seed(("AI 반도체", ["005930"]))
        code, out, _ = self.run_cli("add", "AI 반도체", "005930")
        self.assertEqual(code, 0)
        self.assertIn("이미 AI 반도체에 있습니다", out)
        code, out, _ = self.run_cli("remove", "AI 반도체", "042700")
        self.assertEqual(code, 0)
        self.assertIn("AI 반도체에 없습니다", out)
        self.assertEqual(self.server.puts, [])

    def test_remove_takes_a_name_or_a_code_that_is_no_longer_listed(self):
        self.server.seed(("AI 반도체", ["005930", "123450", "042700"]))
        self.assertEqual(self.run_cli("remove", "AI 반도체", "한미반도체", "123450")[0], 0)
        self.assertEqual(self.symbols("AI 반도체"), ["005930"])

    def test_a_conflicting_save_is_retried_on_the_fresh_document_and_keeps_the_other_edit(self):
        self.server.seed(("AI 반도체", []), ("금융", []))

        def other_pc(document):
            document["themes"][1]["symbols"].append("009150")
            document["revision"] = int(time.time() * 1000) + 60_000

        self.server.before_put.append(other_pc)
        code, out, _ = self.run_cli("add", "AI 반도체", "삼성전자")
        self.assertEqual(code, 0, out)
        self.assertEqual(len(self.server.puts), 2)
        self.assertEqual(self.symbols("AI 반도체"), ["005930"])
        self.assertEqual(self.symbols("금융"), ["009150"], "다시 읽은 문서에 명령만 다시 적용한다")

    def test_three_conflicts_in_a_row_give_up(self):
        self.server.seed(("AI 반도체", []))

        def bump(document):
            document["revision"] = int(time.time() * 1000) + 60_000 * (len(self.server.puts) + 1)

        self.server.before_put.extend([bump] * themes.MAX_ATTEMPTS)
        code, _, err = self.run_cli("add", "AI 반도체", "삼성전자")
        self.assertEqual(code, 1)
        self.assertIn("겹쳐", err)
        self.assertEqual(len(self.server.puts), themes.MAX_ATTEMPTS)

    def test_dry_run_prints_the_change_and_sends_nothing(self):
        self.server.seed(("AI 반도체", ["005930"]))
        code, out, _ = self.run_cli("add", "AI 반도체", "한미반도체", "--dry-run")
        self.assertEqual(code, 0)
        self.assertIn("AI 반도체: + 한미반도체(042700)", out)
        self.assertIn("--dry-run", out)
        self.assertEqual(self.server.puts, [])

    def test_create_move_rename_and_delete_keep_the_order_they_say(self):
        self.server.seed(("A", []), ("B", []), ("C", []))
        self.assertEqual(self.run_cli("create", "D", "--after", "A")[0], 0)
        self.assertEqual(self.names(), ["A", "D", "B", "C"])
        self.assertEqual(self.run_cli("move", "C", "--first")[0], 0)
        self.assertEqual(self.names(), ["C", "A", "D", "B"])
        code, out, _ = self.run_cli("move", "C", "--last")
        self.assertEqual((code, self.names()), (0, ["A", "D", "B", "C"]))
        self.assertIn("~ 테마 순서", out)
        self.assertEqual(self.run_cli("rename", "D", "디")[0], 0)
        code, out, _ = self.run_cli("delete", "디")
        self.assertEqual((code, self.names()), (0, ["A", "B", "C"]))
        self.assertIn("- 테마 디", out)

    def test_a_missing_theme_or_a_taken_name_is_refused_before_sending(self):
        self.server.seed(("A", []), ("B", []))
        for argv in [("add", "없음", "삼성전자"), ("rename", "A", "B"), ("move", "A", "--before", "A"), ("delete", "없음")]:
            code, _, err = self.run_cli(*argv)
            self.assertEqual(code, 1, argv)
            self.assertTrue(err, argv)
        self.assertEqual(self.server.puts, [])
        code, out, _ = self.run_cli("create", "A")
        self.assertEqual(code, 0)
        self.assertIn("이미 있는 테마", out)

    def test_the_server_reason_for_a_refusal_is_shown(self):
        self.server.seed(("A", []))
        code, _, err = self.run_cli("rename", "A", " 공백")
        self.assertEqual(code, 1)
        self.assertIn("앞뒤 공백", err)

    def test_list_and_show_read_without_writing_and_json_is_machine_readable(self):
        self.server.seed(("AI 반도체", ["005930", "123450"]), ("빈 테마", []))
        code, out, _ = self.run_cli("list")
        self.assertEqual((code, out.splitlines()), (0, ["1. AI 반도체 (2종목)", "2. 빈 테마 (0종목)"]))
        code, out, _ = self.run_cli("show", "AI 반도체")
        self.assertEqual(out.splitlines(), ["AI 반도체 (2종목)", "1. 삼성전자(005930)", "2. 123450"])
        code, out, _ = self.run_cli("--json", "add", "AI 반도체", "한미반도체")
        answer = json.loads(out)
        self.assertEqual(answer["result"], "saved")
        self.assertEqual(answer["revision"], self.server.document["revision"])
        self.assertEqual(json.loads(self.run_cli("--json", "list")[1]), self.server.document)
        self.assertEqual(len(self.server.puts), 1)

    def test_every_workspace_call_carries_the_token_and_uses_the_internal_paths(self):
        self.server.seed(("AI 반도체", ["005930"]))
        self.assertEqual(self.run_cli("add", "AI 반도체", "한미반도체", "403870")[0], 0)
        self.assertEqual({authorization for _, authorization in self.server.seen}, {f"Bearer {self.TOKEN}"})
        self.assertEqual(
            {path for path, _ in self.server.seen},
            {themes.WORKSPACE_PATH, themes.SYMBOLS_PATH, themes.SYMBOLS_PATH + "/403870"},
        )

    def test_a_workspace_without_a_document_starts_empty(self):
        self.server.version = 0
        code, out, _ = self.run_cli("list")
        self.assertEqual((code, out.strip()), (0, "테마가 없습니다"))
        self.assertEqual(self.run_cli("create", "로봇")[0], 0)
        self.assertEqual(self.names(), ["로봇"])

    def test_without_a_usable_token_nothing_is_sent(self):
        for token in (None, "  ", "broken\ntoken-value-0123456789abcdef01234567"):
            code, out, err = self.run_cli("list", token=token)
            self.assertEqual((code, out), (1, ""), token)
            self.assertIn(themes.CATALOG_TOKEN_ENV, err)
            self.assertNotIn("0123456789abcdef", err)
        self.assertEqual(self.server.seen, [])
        code, _, err = self.run_cli("list", token="wrong-token-that-must-not-be-printed-000")
        self.assertEqual(code, 1)
        self.assertIn("401", err)

    def test_the_legacy_server_is_used_only_when_asked_and_gets_no_token(self):
        self.server.seed(("AI 반도체", []))
        code, out, _ = self.run_cli("add", "AI 반도체", "삼성전자", "042700", url_option="--legacy-url")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.symbols("AI 반도체"), ["005930", "042700"])
        self.assertEqual({authorization for _, authorization in self.server.seen}, {None})
        self.assertTrue(all(path.startswith("/api/") for path, _ in self.server.seen))

    def test_an_unreachable_server_exits_with_two(self):
        self.server.stop()
        code, _, err = self.run_cli("list")
        self.assertEqual(code, 2)
        self.assertIn("닿지 못했습니다", err)


class CatalogCliTests(unittest.TestCase):
    TOKEN = "catalog-secret-token-0123456789abcdef"

    def setUp(self):
        self.source = FakeServer(catalog_token=self.TOKEN)
        self.target = FakeServer(catalog_token=self.TOKEN)
        self.addCleanup(self.source.stop)
        self.addCleanup(self.target.stop)

    def run_cli(self, *argv, token=TOKEN, with_url=True):
        out, err = io.StringIO(), io.StringIO()
        full_argv = (["--url", self.source.url] if with_url else []) + list(argv)
        env = dict(os.environ)
        if token is None:
            env.pop(themes.CATALOG_TOKEN_ENV, None)
        else:
            env[themes.CATALOG_TOKEN_ENV] = token
        with mock.patch.dict(os.environ, env, clear=True):
            code = themes.main(full_argv, out=out, err=err)
        return code, out.getvalue(), err.getvalue()

    def test_catalog_show_handles_empty_v0_populated_vN_json_and_ignores_source_server(self):
        self.source.stop()

        code, out, err = self.run_cli("catalog", "show", "--to", self.target.url)
        self.assertEqual((code, out.strip(), err), (0, "게시된 추천 테마가 없습니다 (v0)", ""))

        code, out, _ = self.run_cli("--json", "catalog", "show", "--to", self.target.url)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), self.target.catalog)

        self.target.seed_catalog(3, ("AI 반도체", ["005930", "042700"]), ("금융", ["009150"]))
        code, out, _ = self.run_cli("catalog", "show", "--to", self.target.url)
        self.assertEqual(code, 0)
        self.assertEqual(
            out.splitlines(),
            [
                "카탈로그 v3 (2테마, 종목 3개)",
                "1. AI 반도체 (2종목)",
                "2. 금융 (1종목)",
            ],
        )

        code, out, _ = self.run_cli("--json", "catalog", "show", "--to", self.target.url)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), self.target.catalog)

        self.target.seed_catalog(4)
        code, out, _ = self.run_cli("catalog", "show", "--to", self.target.url)
        self.assertEqual(out.splitlines(), ["카탈로그 v4 (0테마, 종목 0개)", "테마가 없습니다"])

    def test_catalog_diff_reports_added_removed_changed_reordered_and_unchanged_by_name(self):
        self.target.seed_catalog(
            2,
            ("금융", ["009150"]),
            ("AI 반도체", ["005930", "042700", "403870"]),
            ("삭제될 테마", ["0158S0"]),
        )
        self.source.seed(
            ("AI 반도체", ["403870", "005930", "005935"]),
            ("금융", ["009150"]),
            ("로봇", ["0158S0", "042700"]),
        )

        code, out, err = self.run_cli("catalog", "diff", "--to", self.target.url)
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(
            out.splitlines(),
            [
                "+ 추가 1 · - 삭제 1 · ~ 변경 1 (총 3테마, 종목 6개)",
                "+ 로봇 (종목 2개)",
                "- 삭제될 테마 (종목 1개)",
                "~ AI 반도체",
                "  + 005935",
                "  - 042700",
                "  ~ 순서 변경",
                "~ 테마 순서: AI 반도체 · 금융 · 로봇",
            ],
        )

        code, out, _ = self.run_cli("--json", "catalog", "diff", "--to", self.target.url)
        self.assertEqual(code, 0)
        answer = json.loads(out)
        self.assertEqual(answer["version"], 2)
        self.assertEqual(answer["themes"], 3)
        self.assertEqual(answer["symbols"], 6)
        self.assertTrue(answer["hasChanges"])
        self.assertEqual(
            answer["diff"],
            {
                "added": ["로봇"],
                "removed": ["삭제될 테마"],
                "changed": [{"name": "AI 반도체", "plus": ["005935"], "minus": ["042700"], "moved": True}],
                "reordered": True,
            },
        )
        self.assertEqual(answer["changes"][0], "+ 추가 1 · - 삭제 1 · ~ 변경 1 (총 3테마, 종목 6개)")

        self.target.seed_catalog(
            5,
            ("AI 반도체", ["403870", "005930", "005935"]),
            ("금융", ["009150"]),
            ("로봇", ["0158S0", "042700"]),
        )
        code, out, _ = self.run_cli("catalog", "diff", "--to", self.target.url)
        self.assertEqual((code, out.strip()), (0, "바뀐 것이 없습니다 (v5, 3테마, 종목 6개)"))

        code, out, _ = self.run_cli("--json", "catalog", "diff", "--to", self.target.url)
        answer = json.loads(out)
        self.assertEqual(code, 0)
        self.assertFalse(answer["hasChanges"])
        self.assertEqual(answer["changes"], [])
        self.assertEqual(answer["diff"], {"added": [], "removed": [], "changed": [], "reordered": False})

    def test_catalog_publish_seeds_strips_extra_fields_supports_dry_run_unchanged_and_note_validation(self):
        self.source.document = {
            "themes": [
                {"id": "t-aaaa1111bbbb2222", "name": "AI 반도체", "symbols": ["005930", "042700"], "extraField": "strip-me"},
                {"id": "t-cccc3333dddd4444", "name": "금융", "symbols": ["009150"]},
            ],
            "revision": 10,
        }

        code, out, _ = self.run_cli("catalog", "publish", "--to", self.target.url, "--note", "초기 시드", "--dry-run")
        self.assertEqual(code, 0)
        self.assertIn("+ 추가 2 · - 삭제 0 · ~ 변경 0 (총 2테마, 종목 3개)", out)
        self.assertIn("--dry-run이라 게시하지 않았습니다", out)
        self.assertEqual(self.target.catalog_puts, [])

        code, out, _ = self.run_cli("--json", "catalog", "publish", "--to", self.target.url, "--dry-run")
        answer = json.loads(out)
        self.assertEqual((code, answer["result"], answer["version"]), (0, "dry_run", 0))
        self.assertEqual(self.target.catalog_puts, [])

        code, out, _ = self.run_cli("catalog", "publish", "--to", self.target.url, "--note", "초기 시드")
        self.assertEqual(code, 0)
        self.assertIn("게시했습니다(v1)", out)
        self.assertEqual(len(self.target.catalog_puts), 1)
        self.assertEqual(
            self.target.catalog_puts[0],
            {
                "baseVersion": 0,
                "themes": [
                    {"id": "t-aaaa1111bbbb2222", "name": "AI 반도체", "symbols": ["005930", "042700"]},
                    {"id": "t-cccc3333dddd4444", "name": "금융", "symbols": ["009150"]},
                ],
                "note": "초기 시드",
            },
        )
        self.assertEqual(self.target.catalog["version"], 1)

        code, out, _ = self.run_cli("catalog", "publish", "--to", self.target.url)
        self.assertEqual((code, out.strip()), (0, "바뀐 것이 없어 게시하지 않았습니다 (v1)"))
        self.assertEqual(len(self.target.catalog_puts), 1)

        code, out, _ = self.run_cli("--json", "catalog", "publish", "--to", self.target.url)
        answer = json.loads(out)
        self.assertEqual((code, answer["result"], answer["version"], answer["changes"]), (0, "unchanged", 1, []))
        self.assertEqual(len(self.target.catalog_puts), 1)

        self.source.document["themes"][1]["symbols"].append("403870")
        code, _, err = self.run_cli("catalog", "publish", "--to", self.target.url, "--note", "가" * 41)
        self.assertEqual(code, 1)
        self.assertIn("40자 이하", err)
        self.assertEqual(self.target.catalog["version"], 1)

        code, out, _ = self.run_cli("--json", "catalog", "publish", "--to", self.target.url, "--note", "종목 추가")
        answer = json.loads(out)
        self.assertEqual((code, answer["result"], answer["version"]), (0, "published", 2))
        self.assertEqual(self.target.catalog_puts[-1]["baseVersion"], 1)
        self.assertEqual(self.target.catalog_puts[-1]["note"], "종목 추가")

    def test_catalog_publish_conflict_rereads_latest_shows_fresh_diff_and_never_retries(self):
        self.target.seed_catalog(1, ("AI 반도체", ["005930"]))
        self.source.seed(("AI 반도체", ["005930", "042700"]), ("로봇", ["0158S0"]))

        def concurrent_publish(catalog):
            catalog["version"] = 2
            catalog["themes"] = [
                {"id": "c-AI 반도체", "name": "AI 반도체", "symbols": ["005930", "042700"]},
                {"id": "c-금융", "name": "금융", "symbols": ["009150"]},
            ]

        self.target.before_catalog_put.append(concurrent_publish)
        code, out, err = self.run_cli("catalog", "publish", "--to", self.target.url)
        self.assertEqual(code, 1)
        self.assertEqual(len(self.target.catalog_puts), 1)
        self.assertEqual(self.target.catalog_gets, 2)
        self.assertIn("v1 → v2", out)
        self.assertIn("+ 로봇 (종목 1개)", out)
        self.assertIn("- 금융 (종목 1개)", out)
        self.assertNotIn("~ AI 반도체", out)
        self.assertIn("v1 → v2", err)

        self.target.catalog_puts.clear()
        self.target.catalog_gets = 0
        self.target.seed_catalog(2, ("AI 반도체", ["005930"]))
        self.target.before_catalog_put.append(
            lambda catalog: catalog.update(
                {
                    "version": 3,
                    "themes": [
                        {"id": "c-AI 반도체", "name": "AI 반도체", "symbols": ["005930", "042700"]},
                        {"id": "c-로봇", "name": "로봇", "symbols": ["0158S0"]},
                    ],
                }
            )
        )
        code, out, err = self.run_cli("--json", "catalog", "publish", "--to", self.target.url)
        self.assertEqual(code, 1)
        self.assertEqual(len(self.target.catalog_puts), 1)
        self.assertEqual(self.target.catalog_gets, 2)
        answer = json.loads(out)
        self.assertEqual(answer["result"], "conflict")
        self.assertEqual(answer["baseVersion"], 2)
        self.assertEqual(answer["version"], 3)
        self.assertEqual(answer["changes"], [])
        self.assertIn("v2 → v3", err)

    def test_a_workspace_without_a_document_is_never_published_over_the_catalog(self):
        self.source.version = 0
        self.target.seed_catalog(3, ("AI 반도체", ["005930"]))
        code, _, err = self.run_cli("catalog", "publish", "--to", self.target.url)
        self.assertEqual(code, 1)
        self.assertIn("아직 없어", err)
        self.assertEqual(self.target.catalog_puts, [])

    def test_catalog_commands_use_the_one_address_when_no_target_is_given(self):
        self.source.seed(("AI 반도체", ["005930"]))
        code, out, err = self.run_cli("catalog", "publish")
        self.assertEqual((code, err), (0, ""), out)
        self.assertEqual(self.source.catalog["version"], 1)
        self.assertEqual(self.target.seen, [])

    def test_missing_or_blank_catalog_token_refuses_before_any_http_request(self):
        for token in (None, "", "   "):
            for sub in (("catalog", "show", "--to", self.target.url), ("catalog", "diff", "--to", self.target.url), ("catalog", "publish", "--to", self.target.url)):
                code, out, err = self.run_cli(*sub, token=token)
                self.assertEqual(code, 1, (token, sub))
                self.assertEqual(out, "", (token, sub))
                self.assertIn(themes.CATALOG_TOKEN_ENV, err, (token, sub))
        self.assertEqual(self.source.theme_gets, 0)
        self.assertEqual(self.target.catalog_gets, 0)
        self.assertEqual(self.target.catalog_puts, [])

    def test_invalid_token_disabled_endpoint_and_unreachable_target_never_leak_token(self):
        wrong_token = "wrong-secret-token-never-print-me"
        code, out, err = self.run_cli("catalog", "show", "--to", self.target.url, token=wrong_token)
        self.assertEqual(code, 1)
        self.assertIn("401", err)
        self.assertNotIn(wrong_token, out)
        self.assertNotIn(wrong_token, err)

        disabled = FakeServer(catalog_token=None)
        self.addCleanup(disabled.stop)
        code, out, err = self.run_cli("catalog", "show", "--to", disabled.url, token=self.TOKEN)
        self.assertEqual(code, 1)
        self.assertIn("404", err)
        self.assertNotIn(self.TOKEN, out)
        self.assertNotIn(self.TOKEN, err)

        self.target.stop()
        code, out, err = self.run_cli("catalog", "show", "--to", self.target.url, token=self.TOKEN)
        self.assertEqual(code, 2)
        self.assertIn("닿지 못했습니다", err)
        self.assertNotIn(self.TOKEN, out)
        self.assertNotIn(self.TOKEN, err)

    def test_catalog_refuses_302_redirect_without_leaking_authorization_token(self):
        received = []

        class TrapHandler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def capture(self):
                received.append((self.command, self.path, self.headers.get("Authorization")))
                raw = b'{"ok":true}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            do_GET = capture
            do_PUT = capture

        trap = ThreadingHTTPServer(("127.0.0.1", 0), TrapHandler)
        trap_url = f"http://127.0.0.1:{trap.server_address[1]}/steal"
        threading.Thread(target=trap.serve_forever, daemon=True).start()
        self.addCleanup(trap.server_close)
        self.addCleanup(trap.shutdown)

        class RedirectHandler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def redirect(self):
                self.send_response(302)
                self.send_header("Location", trap_url)
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_GET = redirect
            do_PUT = redirect

        redirector = ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        redirector_url = f"http://127.0.0.1:{redirector.server_address[1]}"
        threading.Thread(target=redirector.serve_forever, daemon=True).start()
        self.addCleanup(redirector.server_close)
        self.addCleanup(redirector.shutdown)

        code, out, err = self.run_cli("catalog", "show", "--to", redirector_url, token=self.TOKEN)
        self.assertEqual(code, 1)
        self.assertIn("302", err)
        self.assertEqual(received, [])
        self.assertNotIn(self.TOKEN, out)
        self.assertNotIn(self.TOKEN, err)

        self.source.seed(("AI 반도체", ["005930"]))
        code, out, err = self.run_cli("catalog", "publish", "--to", redirector_url, token=self.TOKEN)
        self.assertEqual(code, 1)
        self.assertIn("302", err)
        self.assertEqual(received, [])
        self.assertNotIn(self.TOKEN, out)
        self.assertNotIn(self.TOKEN, err)

    def test_catalog_publish_refuses_deleted_workspace_tombstone(self):
        self.source.deleted = True
        self.source.version = 3
        self.target.seed_catalog(2, ("AI 반도체", ["005930"]))

        code, out, err = self.run_cli("catalog", "publish", "--to", self.target.url)
        self.assertEqual((code, out), (1, ""))
        self.assertIn("아직 없어", err)
        self.assertEqual(self.target.catalog_puts, [])
        self.assertEqual([t["name"] for t in self.target.catalog["themes"]], ["AI 반도체"])

        code, _, err = self.run_cli("create", "새 테마")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.source.version, 4)
        self.assertFalse(self.source.deleted)

    def write_reasons_file(self, content):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / "reasons.json"
        if isinstance(content, str):
            path.write_text(content, encoding="utf-8")
        else:
            path.write_text(json.dumps(content, ensure_ascii=False), encoding="utf-8")
        return str(path)

    def test_catalog_publish_with_reasons_sends_normalized_reasons_array(self):
        self.source.seed(("AI 반도체", ["005930", "042700"]), ("금융", ["009150"]))
        reasons_path = self.write_reasons_file(
            [
                {
                    "theme": " AI 반도체 ",
                    "symbol": " 042700 ",
                    "reason": " HBM 본더 수주 확대 ",
                    "source": {"name": " 한국경제 ", "url": " https://www.hankyung.com/article/1 "},
                },
                {
                    "theme": "금융",
                    "symbol": "009150",
                    "reason": "배당 정책 변경",
                },
                {
                    "theme": "AI 반도체",
                    "symbol": "005930",
                    "reason": "대표 종목 유지",
                    "source": None,
                },
            ]
        )
        expected_reasons = [
            {
                "theme": "AI 반도체",
                "symbol": "042700",
                "reason": "HBM 본더 수주 확대",
                "source": {"name": "한국경제", "url": "https://www.hankyung.com/article/1"},
            },
            {
                "theme": "금융",
                "symbol": "009150",
                "reason": "배당 정책 변경",
            },
            {
                "theme": "AI 반도체",
                "symbol": "005930",
                "reason": "대표 종목 유지",
            },
        ]

        code, out, err = self.run_cli("catalog", "publish", "--to", self.target.url, "--note", "사유 포함", "--reasons", reasons_path)
        self.assertEqual((code, err), (0, ""))
        self.assertIn("사유 3건 포함", out)
        self.assertIn("게시했습니다(v1)", out)
        self.assertEqual(len(self.target.catalog_puts), 1)
        self.assertEqual(self.target.catalog_puts[0]["reasons"], expected_reasons)

        self.source.seed(("AI 반도체", ["005930", "042700", "403870"]), ("금융", ["009150"]))
        code, out, err = self.run_cli("--json", "catalog", "publish", "--to", self.target.url, "--reasons", reasons_path)
        self.assertEqual((code, err), (0, ""))
        answer = json.loads(out)
        self.assertEqual((answer["result"], answer["version"], answer["reasons"]), ("published", 2, 3))
        self.assertEqual(self.target.catalog_puts[-1]["reasons"], expected_reasons)

    def test_catalog_publish_with_reasons_dry_run_validates_and_sends_no_put(self):
        self.source.seed(("AI 반도체", ["005930", "042700"]))
        reasons_path = self.write_reasons_file(
            [
                {
                    "theme": "AI 반도체",
                    "symbol": "042700",
                    "reason": "신규 편입",
                    "source": {"name": "매일경제", "url": "https://www.mk.co.kr/news/1"},
                },
                {
                    "theme": "AI 반도체",
                    "symbol": "005930",
                    "reason": "핵심 종목",
                },
            ]
        )

        code, out, err = self.run_cli("catalog", "publish", "--to", self.target.url, "--reasons", reasons_path, "--dry-run")
        self.assertEqual((code, err), (0, ""))
        self.assertIn("+ AI 반도체 (종목 2개)", out)
        self.assertIn("사유 2건 포함", out)
        self.assertIn("--dry-run이라 게시하지 않았습니다", out)
        self.assertEqual(self.target.catalog_puts, [])

        code, out, err = self.run_cli("--json", "catalog", "publish", "--to", self.target.url, "--reasons", reasons_path, "--dry-run")
        self.assertEqual((code, err), (0, ""))
        answer = json.loads(out)
        self.assertEqual((answer["result"], answer["version"], answer["reasons"]), ("dry_run", 0, 2))
        self.assertEqual(self.target.catalog_puts, [])

    def test_catalog_publish_with_invalid_reasons_file_refuses_before_any_http_request(self):
        self.source.seed(("AI 반도체", ["005930"]))
        missing_dir = tempfile.TemporaryDirectory()
        self.addCleanup(missing_dir.cleanup)
        missing_path = str(Path(missing_dir.name) / "missing.json")

        bad_cases = [
            ("missing_file", missing_path),
            ("broken_json", self.write_reasons_file("{not json")),
            ("non_array", self.write_reasons_file({"theme": "AI 반도체"})),
            ("non_object_entry", self.write_reasons_file(["bad"])),
            ("unknown_entry_key", self.write_reasons_file([{"theme": "AI 반도체", "symbol": "005930", "reason": "사유", "extra": "x"}])),
            ("missing_theme", self.write_reasons_file([{"symbol": "005930", "reason": "사유"}])),
            ("blank_symbol", self.write_reasons_file([{"theme": "AI 반도체", "symbol": "   ", "reason": "사유"}])),
            ("non_string_reason", self.write_reasons_file([{"theme": "AI 반도체", "symbol": "005930", "reason": 123}])),
            ("non_object_source", self.write_reasons_file([{"theme": "AI 반도체", "symbol": "005930", "reason": "사유", "source": "https://example.com"}])),
            ("missing_source_url", self.write_reasons_file([{"theme": "AI 반도체", "symbol": "005930", "reason": "사유", "source": {"name": "매체"}}])),
            ("blank_source_name", self.write_reasons_file([{"theme": "AI 반도체", "symbol": "005930", "reason": "사유", "source": {"name": " ", "url": "https://example.com"}}])),
            ("unknown_source_key", self.write_reasons_file([{"theme": "AI 반도체", "symbol": "005930", "reason": "사유", "source": {"name": "매체", "url": "https://example.com", "date": "2026"}}])),
        ]

        for name, path in bad_cases:
            for extra_args in ((), ("--dry-run",)):
                code, out, err = self.run_cli("catalog", "publish", "--to", self.target.url, "--reasons", path, *extra_args)
                self.assertEqual((code, out), (1, ""), (name, extra_args))
                self.assertTrue(err.strip(), (name, extra_args))

        self.assertEqual(self.source.theme_gets, 0)
        self.assertEqual(self.target.catalog_gets, 0)
        self.assertEqual(self.target.catalog_puts, [])


if __name__ == "__main__":
    unittest.main()
