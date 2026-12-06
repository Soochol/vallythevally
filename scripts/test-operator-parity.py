import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT_PATH = Path(__file__).with_name("operator_parity.py")
spec = importlib.util.spec_from_file_location("operator_parity", SCRIPT_PATH)
operator_parity = importlib.util.module_from_spec(spec)
sys.modules["operator_parity"] = operator_parity
spec.loader.exec_module(operator_parity)


class OperatorParityTests(unittest.TestCase):
    def make_tree(self, files: dict[str, str], table_toml: str) -> tuple[Path, Path]:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        src_dir = root / "src"
        src_dir.mkdir()
        for rel, content in files.items():
            target = src_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        table_path = root / "operator-parity.toml"
        table_path.write_text(table_toml, encoding="utf-8")
        return src_dir, table_path

    def run_cli(self, src_dir: Path, table_path: Path, *extra: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        code = operator_parity.main(["--src", str(src_dir), "--table", str(table_path), *extra], out=out, err=err)
        return code, out.getvalue(), err.getvalue()

    def test_classified_tree_passes_with_zero_warnings(self):
        src_dir, table_path = self.make_tree(
            {
                "http.rs": (
                    'pub fn router() {\n'
                    '    Router::new()\n'
                    '        .route("/api/bars", get(bars))\n'
                    '        .route("/api/orders/place", post(place));\n'
                    '}\n'
                )
            },
            (
                '[[route]]\n'
                'path = "/api/bars"\n'
                'class = "front-door"\n'
                'where = "crates/shared-reads"\n'
                '\n'
                '[[route]]\n'
                'prefix = "/api/orders"\n'
                'class = "user-pc"\n'
                'where = "local engine"\n'
            ),
        )
        code, out, err = self.run_cli(src_dir, table_path)
        self.assertEqual((code, err), (0, ""))
        self.assertIn("2 routes classified", out)

    def test_unclassified_route_fails_and_names_route_and_file(self):
        src_dir, table_path = self.make_tree(
            {
                "routes/extra.rs": (
                    'pub fn routes() {\n'
                    '    Router::new()\n'
                    '        .route("/api/known", get(a))\n'
                    '        .route("/api/new-unclassified", post(b));\n'
                    '}\n'
                )
            },
            (
                '[[route]]\n'
                'path = "/api/known"\n'
                'class = "front-door"\n'
                'where = "crates/shared-reads"\n'
            ),
        )
        code, _, err = self.run_cli(src_dir, table_path)
        self.assertEqual(code, 1)
        self.assertIn("/api/new-unclassified", err)
        self.assertIn("routes/extra.rs", err)

    def test_ignores_test_code_excluded_files_and_comments_while_keeping_routes_after_inline_cfg_test(self):
        src_dir, table_path = self.make_tree(
            {
                "pattern_like.rs": (
                    '#[cfg(test)]\n'
                    'mod tests;\n'
                    '\n'
                    '#[cfg(test)]\n'
                    'type TestHook = fn();\n'
                    '\n'
                    'pub struct Service {\n'
                    '    live: usize,\n'
                    '    #[cfg(test)]\n'
                    '    probe: usize,\n'
                    '}\n'
                    '\n'
                    'impl Service {\n'
                    '    fn new() -> Self {\n'
                    '        #[cfg(test)]\n'
                    '        let _fake = Router::new().route("/api/cfg-let", get(x));\n'
                    '        #[cfg(test)]\n'
                    '        {\n'
                    '            let _b = Router::new().route("/api/cfg-block", get(x));\n'
                    '        }\n'
                    '        Self {\n'
                    '            live: 1,\n'
                    '            #[cfg(test)]\n'
                    '            probe: 0,\n'
                    '        }\n'
                    '    }\n'
                    '\n'
                    '    #[cfg(test)]\n'
                    '    #[allow(dead_code)]\n'
                    '    fn helper() {\n'
                    '        let _ = Router::new().route("/api/cfg-fn", get(x));\n'
                    '    }\n'
                    '\n'
                    '    #[cfg(all(unix, test))]\n'
                    '    fn unix_helper() {\n'
                    '        let _ = Router::new().route("/api/cfg-all-test", get(x));\n'
                    '    }\n'
                    '}\n'
                    '\n'
                    '#[cfg(not(test))]\n'
                    'pub fn prod_only() {\n'
                    '    let _ = Router::new().route("/api/not-test-prod", get(ok));\n'
                    '}\n'
                    '\n'
                    'pub fn routes() {\n'
                    '    let _not_comment = "/* fake */ // still string";\n'
                    '    let _quote_char = \'"\';\n'
                    '    let _not_route = ".route(\\"/api/in-string\\", get(x))";\n'
                    '    // .route("/api/line-comment", get(x))\n'
                    '    /* outer /* nested */ .route("/api/block-comment", get(x)) */\n'
                    '    Router::new()\n'
                    '        .route("/api/after-inline-cfg", post(run))\n'
                    '        .route(r#"/api/raw-string"#, get(raw));\n'
                    '}\n'
                    '\n'
                    '#[cfg(test)]\n'
                    'mod inline_tests {\n'
                    '    fn t() { let _ = Router::new().route("/api/cfg-mod", get(x)); }\n'
                    '}\n'
                ),
                "inner_cfg_test.rs": (
                    '#![cfg(test)]\n'
                    'fn helper() { let _ = Router::new().route("/api/inner-cfg-file", get(x)); }\n'
                ),
                "tests.rs": 'fn t() { Router::new().route("/api/in-tests-rs", get(x)); }\n',
                "foo_test.rs": 'fn t() { Router::new().route("/api/in-foo-test", get(x)); }\n',
                "foo_tests.rs": 'fn t() { Router::new().route("/api/in-foo-tests", get(x)); }\n',
                "tests/sub.rs": 'fn t() { Router::new().route("/api/in-tests-dir", get(x)); }\n',
                "http_log.rs": 'fn t() { Router::new().route("/api/in-http-log", get(x)); }\n',
                "public/mod.rs": 'fn t() { Router::new().route("/api/in-public-mod", get(x)); }\n',
                "public/nested/routes.rs": 'fn t() { Router::new().route("/api/in-public-nested", get(x)); }\n',
            },
            (
                '[[route]]\n'
                'path = "/api/after-inline-cfg"\n'
                'class = "front-door"\n'
                'where = "crates/shared-reads"\n'
                '\n'
                '[[route]]\n'
                'path = "/api/not-test-prod"\n'
                'class = "front-door"\n'
                'where = "crates/shared-reads"\n'
                '\n'
                '[[route]]\n'
                'path = "/api/raw-string"\n'
                'class = "front-door"\n'
                'where = "crates/shared-reads"\n'
            ),
        )
        code, out, err = self.run_cli(src_dir, table_path)
        self.assertEqual((code, err), (0, ""))
        self.assertIn("3 routes classified", out)

    def test_stale_entry_warns_to_stderr_and_exits_zero(self):
        src_dir, table_path = self.make_tree(
            {"http.rs": 'fn r() { Router::new().route("/api/live", get(a)); }\n'},
            (
                '[[route]]\n'
                'path = "/api/live"\n'
                'class = "front-door"\n'
                'where = "crates/shared-reads"\n'
                '\n'
                '[[route]]\n'
                'path = "/api/gone"\n'
                'class = "retired"\n'
                'where = "removed"\n'
            ),
        )
        code, _, err = self.run_cli(src_dir, table_path)
        self.assertEqual(code, 0)
        self.assertIn("warning:", err)
        self.assertIn("/api/gone", err)

    def test_exact_beats_prefix_and_longer_prefix_beats_shorter_prefix(self):
        src_dir, table_path = self.make_tree(
            {
                "http.rs": (
                    'fn r() {\n'
                    '    Router::new()\n'
                    '        .route("/api/sys", get(a))\n'
                    '        .route("/api/sys/sub/item", get(b))\n'
                    '        .route("/api/sys/sub/exact", get(c));\n'
                    '}\n'
                )
            },
            (
                '[[route]]\n'
                'prefix = "/api/sys"\n'
                'class = "user-pc"\n'
                'where = "short prefix"\n'
                'pending = "should-not-match"\n'
                '\n'
                '[[route]]\n'
                'path = "/api/sys"\n'
                'class = "front-door"\n'
                'where = "exact root override"\n'
                '\n'
                '[[route]]\n'
                'prefix = "/api/sys/sub"\n'
                'class = "admin-channel"\n'
                'where = "longer prefix"\n'
                '\n'
                '[[route]]\n'
                'path = "/api/sys/sub/exact"\n'
                'class = "retired"\n'
                'where = "exact child override"\n'
            ),
        )
        code, out, err = self.run_cli(src_dir, table_path)
        self.assertEqual(code, 0)
        self.assertIn("admin-channel=1, front-door=1, retired=1, user-pc=0", out)
        self.assertIn('prefix = "/api/sys"', err)

    def test_prefix_respects_path_segment_boundaries(self):
        src_dir, table_path = self.make_tree(
            {
                "http.rs": (
                    'fn r() {\n'
                    '    Router::new()\n'
                    '        .route("/api/bar", get(a))\n'
                    '        .route("/api/bar/detail", get(b))\n'
                    '        .route("/api/bars", get(c))\n'
                    '        .route("/api/items", get(d))\n'
                    '        .route("/api/items/1", get(e));\n'
                    '}\n'
                )
            },
            (
                '[[route]]\n'
                'prefix = "/api/bar"\n'
                'class = "front-door"\n'
                'where = "segment prefix"\n'
                '\n'
                '[[route]]\n'
                'prefix = "/api/items/"\n'
                'class = "front-door"\n'
                'where = "slash prefix"\n'
            ),
        )
        code, _, err = self.run_cli(src_dir, table_path)
        self.assertEqual(code, 1)
        self.assertIn("unclassified: /api/bars", err)
        self.assertIn("unclassified: /api/items (", err)
        self.assertNotIn("unclassified: /api/bar ", err)
        self.assertNotIn("unclassified: /api/bar/detail", err)
        self.assertNotIn("unclassified: /api/items/1", err)

    def test_strict_flag_controls_pending_entries(self):
        src_dir, clean_table = self.make_tree(
            {"http.rs": 'fn r() { Router::new().route("/api/ok", get(a)); }\n'},
            (
                '[[route]]\n'
                'path = "/api/ok"\n'
                'class = "front-door"\n'
                'where = "crates/api"\n'
            ),
        )
        code, _, err = self.run_cli(src_dir, clean_table, "--strict")
        self.assertEqual((code, err), (0, ""))

        src_dir2, pending_table = self.make_tree(
            {"http.rs": 'fn r() { Router::new().route("/api/todo", get(a)); }\n'},
            (
                '[[route]]\n'
                'path = "/api/todo"\n'
                'class = "front-door"\n'
                'where = "crates/api GET /v1/ops/status"\n'
                'pending = "ops-api-2"\n'
                '\n'
                '[[route]]\n'
                'path = "/api/stale-pending"\n'
                'class = "front-door"\n'
                'where = "declared pending"\n'
                'pending = "ops-api-9"\n'
            ),
        )
        code, _, _ = self.run_cli(src_dir2, pending_table)
        self.assertEqual(code, 0)

        code, _, err = self.run_cli(src_dir2, pending_table, "--strict")
        self.assertEqual(code, 1)
        self.assertIn("ops-api-2", err)
        self.assertIn("/api/todo", err)
        self.assertIn("ops-api-9", err)
        self.assertIn("/api/stale-pending", err)

    def test_invalid_schema_and_missing_inputs_exit_one(self):
        bad_tables = [
            (
                "bad_class",
                '[[route]]\npath = "/api/a"\nclass = "bogus"\nwhere = "x"\n',
            ),
            (
                "missing_where",
                '[[route]]\npath = "/api/a"\nclass = "front-door"\n',
            ),
            (
                "blank_where",
                '[[route]]\npath = "/api/a"\nclass = "front-door"\nwhere = "   "\n',
            ),
            (
                "both_path_and_prefix",
                '[[route]]\npath = "/api/a"\nprefix = "/api/a"\nclass = "front-door"\nwhere = "x"\n',
            ),
            (
                "neither_path_nor_prefix",
                '[[route]]\nclass = "front-door"\nwhere = "x"\n',
            ),
            (
                "duplicate_path",
                (
                    '[[route]]\npath = "/api/a"\nclass = "front-door"\nwhere = "x"\n'
                    '[[route]]\npath = "/api/a"\nclass = "retired"\nwhere = "y"\n'
                ),
            ),
            (
                "duplicate_prefix",
                (
                    '[[route]]\nprefix = "/api/a"\nclass = "front-door"\nwhere = "x"\n'
                    '[[route]]\nprefix = "/api/a"\nclass = "user-pc"\nwhere = "y"\n'
                ),
            ),
            (
                "blank_pending",
                '[[route]]\npath = "/api/a"\nclass = "front-door"\nwhere = "x"\npending = "  "\n',
            ),
            (
                "unknown_key",
                '[[route]]\npath = "/api/a"\nclass = "front-door"\nwhere = "x"\nextra = "nope"\n',
            ),
            (
                "invalid_toml",
                '[[route]\npath = "/api/a"\n',
            ),
        ]
        for label, toml_text in bad_tables:
            with self.subTest(case=label):
                src_dir, table_path = self.make_tree(
                    {"http.rs": 'fn r() { Router::new().route("/api/a", get(a)); }\n'},
                    toml_text,
                )
                code, _, err = self.run_cli(src_dir, table_path)
                self.assertEqual(code, 1, label)
                self.assertIn("error:", err, label)

        empty_src, valid_table = self.make_tree(
            {"lib.rs": "pub fn nothing() {}\n"},
            '[[route]]\npath = "/api/a"\nclass = "front-door"\nwhere = "x"\n',
        )
        code, _, err = self.run_cli(empty_src, valid_table)
        self.assertEqual(code, 1)
        self.assertIn("no production routes", err)

        code, _, err = self.run_cli(empty_src / "missing-dir", valid_table)
        self.assertEqual(code, 1)
        self.assertIn("error:", err)

        code, _, err = self.run_cli(empty_src, valid_table.with_name("missing.toml"))
        self.assertEqual(code, 1)
        self.assertIn("error:", err)

    def test_real_repository_passes_default_and_reports_pending_in_strict(self):
        normal = subprocess.run(
            [sys.executable, str(SCRIPT_PATH)],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(normal.returncode, 0, normal.stderr)
        self.assertEqual(normal.stderr, "")
        self.assertIn("OK:", normal.stdout)

        strict = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "--strict"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(strict.returncode, 1)
        for pr_id in ("ops-api-1", "ops-api-2", "ops-api-3", "userdata-1", "userdata-2", "userdata-4"):
            self.assertIn(pr_id, strict.stderr)


if __name__ == "__main__":
    unittest.main()
