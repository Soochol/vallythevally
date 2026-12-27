import importlib.util
from pathlib import Path
import tempfile
import unittest


spec = importlib.util.spec_from_file_location("check_counted_waits", Path(__file__).with_name("check-counted-waits.py"))
waits = importlib.util.module_from_spec(spec)
spec.loader.exec_module(waits)


class CountedWaits(unittest.TestCase):
    def test_a_counted_loop_that_sleeps_is_found_with_its_function(self):
        source = "fn first() {}\nasync fn until() { for _ in 0..1_000 { if done() { return; } sleep(TICK).await; } }"
        self.assertEqual(waits.counted_waits(source), ["until"])

    def test_loops_without_a_sleep_or_without_a_count_are_left_alone(self):
        source = "fn a() { for _ in 0..3 { step(); } sleep(TICK); while !done() { sleep(TICK); } for x in items { sleep(TICK); } }"
        self.assertEqual(waits.counted_waits(source), [])

    def test_text_inside_strings_and_comments_is_ignored(self):
        source = 'fn a() { for _ in 0..3 { log("sleep(1) }"); /* sleep(2) */ let brace = \'}\'; } }\n// for _ in 0..3 { sleep(1) }\nfn b() { let raw = r#"for _ in 0..2 { sleep(1) }"#; }'
        self.assertEqual(waits.counted_waits(source), [])

    def test_a_brace_in_a_string_does_not_end_the_loop_early(self):
        source = 'fn a() { for _ in 0..3 { log("}"); sleep(TICK); } }'
        self.assertEqual(waits.counted_waits(source), ["a"])

    def test_lifetimes_are_not_read_as_character_literals(self):
        source = "fn a<'a>(x: &'a str) { for _ in 0..3 { sleep(TICK); } }"
        self.assertEqual(waits.counted_waits(source), ["a"])


class Allowlist(unittest.TestCase):
    def test_scan_counts_loops_per_function(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "crates/x/tests").mkdir(parents=True)
            loop = "for _ in 0..3 { sleep(TICK); }"
            (root / "crates/x/tests/a.rs").write_text(f"fn a() {{ {loop} {loop} }}", encoding="utf-8")
            self.assertEqual(waits.scan(root), ["crates/x/tests/a.rs a 2"])

    def test_new_and_stale_lines_are_told_apart(self):
        self.assertEqual(waits.compare(["a 1", "b 2"], ["a 1", "b 1"]), (["b 2"], ["b 1"]))

    def test_an_unsorted_list_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "list.txt"
            path.write_text("b 1\na 1\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                waits.read_allowlist(path)


if __name__ == "__main__":
    unittest.main()
