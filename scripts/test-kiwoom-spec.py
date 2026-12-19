#!/usr/bin/env python3
import argparse
import contextlib
import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parent / "kiwoom-spec.py"


def load_script():
    spec = importlib.util.spec_from_file_location("kiwoom_spec", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class KiwoomSpecTest(unittest.TestCase):
    def setUp(self):
        self.script = load_script()
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.vendor = Path(work.name) / "kiwoom-rest-api"
        self.vendor.mkdir()
        self.before = {"kiwoom_api_spec.json": b'{"apis": {}, "error_codes": []}', "LICENSE": b"old license", "NOTICE": b"old notice", "SOURCE.md": b"old source"}
        for name, data in self.before.items():
            (self.vendor / name).write_bytes(data)
        self.script.VENDOR_DIR = self.vendor
        self.script.SPEC_FILE = self.vendor / "kiwoom_api_spec.json"
        self.script.SOURCE_FILE = self.vendor / "SOURCE.md"

    def published(self):
        return {path.name: path.read_bytes() for path in self.vendor.iterdir()}

    def update(self):
        def gh_api(endpoint, *args):
            if "/commits/" in endpoint:
                return b"abc123\n"
            return json.dumps({"apis": {}, "error_codes": []}).encode() if "spec.json" in endpoint else b"new"

        with mock.patch.object(self.script, "gh_api", gh_api), contextlib.redirect_stdout(io.StringIO()):
            self.script.command_update(argparse.Namespace(ref="main"))

    def test_a_ref_with_query_and_fragment_characters_is_encoded_into_the_path(self):
        asked = []
        with mock.patch.object(self.script, "gh_api", lambda endpoint, *args: asked.append(endpoint) or b"abc\n"):
            self.script.latest_sha("fix/#12?x")
        self.assertEqual(asked, [f"repos/{self.script.REPO}/commits/fix/%2312%3Fx"])

    def test_our_tr_ids_are_read_from_the_api_id_source(self):
        ids = self.script.our_tr_ids()
        self.assertLessEqual({"au10001", "ka10004", "ka90002", "kt10000", "ka00001"}, ids)
        self.assertGreaterEqual(len(ids), 54)

    def test_finding_no_tr_of_ours_fails_the_diff(self):
        empty = self.vendor / "empty.rs"
        empty.write_text("", encoding="utf-8")
        self.script.OUR_TR_SOURCES = [empty]
        with self.assertRaises(SystemExit) as failed, contextlib.redirect_stdout(io.StringIO()):
            self.script.command_diff(argparse.Namespace(offline=False, ref="main"))
        self.assertIn("하나도 찾지 못했습니다", str(failed.exception.code))

    def test_update_replaces_every_vendored_file_together(self):
        self.update()
        after = self.published()
        self.assertEqual(after["LICENSE"], b"new")
        self.assertEqual(after["NOTICE"], b"new")
        self.assertIn("abc123", after["SOURCE.md"].decode())
        self.assertEqual([path.name for path in self.vendor.parent.iterdir()], [self.vendor.name])

    def test_an_update_that_fails_while_writing_leaves_the_vendored_files_as_they_were(self):
        write_bytes = Path.write_bytes

        def failing(path, data):
            if path.name == "NOTICE":
                raise OSError("disk full")
            return write_bytes(path, data)

        with mock.patch.object(Path, "write_bytes", failing), self.assertRaises(OSError):
            self.update()
        self.assertEqual(self.published(), self.before)
        self.assertEqual([path.name for path in self.vendor.parent.iterdir()], [self.vendor.name])

    def test_section_headers_are_not_fields(self):
        elements = [{"element": "조회 데이터", "depth": 0, "is_section": True}, {"element": "data", "depth": 0}, {"element": "jmcode", "depth": 1}]
        self.assertEqual(list(self.script.field_tree(elements)), ["data", "data.jmcode"])

    def test_portal_schema_skips_headers_and_tracks_dash_depth(self):
        elements = [
            {"itemId": "api-id", "type": "", "required": "Y"},
            {"itemId": "stk_cd", "type": "String", "required": "Y"},
            {"itemId": "result_list", "type": "List<Map>", "required": "N"},
            {"itemId": "- cur_prc", "type": "String", "required": "N"},
            {"itemId": "- - 10", "type": "String", "required": "N"},
        ]
        self.assertEqual(
            self.script.field_tree(elements),
            {
                "stk_cd": {"type": "String", "required": "Y"},
                "result_list": {"type": "List<Map>", "required": "N"},
                "result_list.cur_prc": {"type": "String", "required": "N"},
                "result_list.cur_prc.10": {"type": "String", "required": "N"},
            },
        )

    def test_portal_schema_diff_reads_tr_keys_and_error_code_list(self):
        saved = {
            "ka10081": {"url": "/api/dostk/chart", "method": "POST", "requestIo": [], "responseIo": []},
            "errorCodeList": [{"errCode": "1501", "errMsg": "old"}],
        }
        latest = {
            "ka10081": {
                "url": "/api/dostk/chart",
                "method": "POST",
                "requestIo": [{"itemId": "stk_cd", "type": "String", "required": "Y"}],
                "responseIo": [],
            },
            "errorCodeList": [
                {"errCode": "1501", "errMsg": "old"},
                {"errCode": "1904", "errMsg": "NXT"},
            ],
        }
        report = self.script.diff_specs(saved, latest, {"ka10081"})
        self.assertIn("  요청 추가: stk_cd (String, required=Y)", report)
        self.assertIn("오류코드 추가: 1904 NXT", report)

    def test_import_replaces_spec_and_updates_source_hash(self):
        incoming = self.vendor.parent / "incoming.json"
        payload = json.dumps({
            "ka10081": {"url": "/api/dostk/chart", "method": "POST", "requestIo": [], "responseIo": []},
            "errorCodeList": [{"errCode": "1501", "errMsg": "msg"}],
        }).encode("utf-8")
        incoming.write_bytes(payload)
        self.script.OUR_TR_SOURCES = [self.vendor / "trs.rs"]
        (self.vendor / "trs.rs").write_text('ApiId::Ka10081 => "ka10081",\n', encoding="utf-8")

        with contextlib.redirect_stdout(io.StringIO()):
            self.script.command_import(argparse.Namespace(path=str(incoming)))

        after = self.published()
        self.assertEqual(after["kiwoom_api_spec.json"], payload)
        self.assertEqual(after["LICENSE"], b"old license")
        self.assertEqual(after["NOTICE"], b"old notice")
        self.assertIn(hashlib.sha256(payload).hexdigest(), after["SOURCE.md"].decode())
        self.assertIn("TR 1개 · 오류코드 1개", after["SOURCE.md"].decode())
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.script.command_diff(argparse.Namespace(offline=True, ref="main"))
        self.assertIn("차이 없음 (우리 TR 1개)", out.getvalue())


if __name__ == "__main__":
    unittest.main()
