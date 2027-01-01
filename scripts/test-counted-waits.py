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


class FixedWaits(unittest.TestCase):
    def found(self, source):
        return waits.fixed_waits(source, True)

    def test_a_fixed_sleep_is_found_with_its_function(self):
        source = "#[tokio::test]\nasync fn a() { act(); tokio::time::sleep(Duration::from_millis(50)).await; check(); }\nfn b() { std::thread::sleep(SETTLE); }"
        self.assertEqual(self.found(source), ["a", "b"])

    def test_polling_computed_lengths_and_timers_in_select_are_left_alone(self):
        source = "#[tokio::test]\nasync fn a() { while !done() { sleep(Duration::from_millis(5)).await; } sleep(left).await; select! { _ = sleep(LIMIT) => {} } }"
        self.assertEqual(self.found(source), [])

    def test_paused_time_is_left_alone(self):
        paused = "#[tokio::test(start_paused = true)]\nasync fn a() { sleep(Duration::from_secs(5)).await; }"
        by_hand = "#[tokio::test]\nasync fn b() { tokio::time::pause(); sleep(Duration::from_secs(5)).await; }"
        self.assertEqual(self.found(f"{paused}\n{by_hand}"), [])

    def test_a_helper_is_left_alone_only_while_every_test_in_the_file_is_paused(self):
        helper = "async fn settle() { sleep(Duration::from_millis(50)).await; }"
        paused = "#[tokio::test(start_paused = true)]\nasync fn a() { settle().await; }"
        self.assertEqual(self.found(f"{helper}\n{paused}"), [])
        self.assertEqual(self.found(f"{helper}\n{paused}\n#[tokio::test]\nasync fn b() {{ settle().await; }}"), ["settle"])

    def test_a_wait_after_each_case_of_a_for_is_found(self):
        source = "#[tokio::test]\nasync fn a() { for case in [1, 2] { act(case); sleep(Duration::from_millis(50)).await; check(); } }"
        self.assertEqual(self.found(source), ["a"])

    def test_an_impl_of_a_trait_is_not_a_loop(self):
        source = "impl Settle for Rig { async fn settle(&self) { sleep(Duration::from_millis(50)).await; } }"
        self.assertEqual(self.found(source), ["settle"])

    def test_a_thread_sleep_is_found_even_on_paused_time(self):
        source = "#[tokio::test(start_paused = true)]\nasync fn a() { act(); std::thread::sleep(Duration::from_millis(50)); check(); }"
        self.assertEqual(self.found(source), ["a"])

    def test_a_wait_after_time_resumes_is_found(self):
        source = "#[tokio::test]\nasync fn a() { tokio::time::pause(); tokio::time::resume(); sleep(Duration::from_millis(50)).await; }"
        self.assertEqual(self.found(source), ["a"])

    def test_a_visible_test_module_is_read(self):
        source = "#[cfg(test)]\npub(crate) mod tests { fn a() { thread::sleep(Duration::from_secs(1)); } }"
        self.assertEqual(waits.fixed_waits(source, False), ["a"])

    def test_product_code_outside_the_test_module_is_left_alone(self):
        source = "async fn retry() { sleep(Duration::from_secs(1)).await; }\n#[cfg(test)]\nmod tests { #[test]\nfn a() { thread::sleep(Duration::from_secs(1)); } }"
        self.assertEqual(waits.fixed_waits(source, False), ["a"])

    def test_web_waits_longer_than_a_turn_are_counted(self):
        self.assertEqual(waits.web_fixed_waits("const settle = () => new Promise<void>((done) => setTimeout(done, 30));"), 1)
        self.assertEqual(waits.web_fixed_waits("await new Promise((resolve) => { setTimeout(resolve, WAIT_MS); });"), 1)
        self.assertEqual(waits.web_fixed_waits("await new Promise((done) => setTimeout(done, 0)); // new Promise((done) => setTimeout(done, 5))"), 0)


class Allowlist(unittest.TestCase):
    def test_scan_counts_loops_per_function(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "crates/x/tests").mkdir(parents=True)
            loop = "for _ in 0..3 { sleep(TICK); }"
            (root / "crates/x/tests/a.rs").write_text(f"fn a() {{ {loop} {loop} }}", encoding="utf-8")
            self.assertEqual(waits.scan(root), ["crates/x/tests/a.rs a 2"])

    def test_scan_reads_desktop_and_web_tests_for_fixed_waits(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "desktop/src-tauri/src/bridge/tests").mkdir(parents=True)
            (root / "web/src/x").mkdir(parents=True)
            (root / "desktop/src-tauri/src/bridge/tests/a.rs").write_text("fn a() { sleep(Duration::from_millis(5)); }", encoding="utf-8")
            (root / "web/src/x/b.dom.test.tsx").write_text("await new Promise((r) => setTimeout(r, 5));", encoding="utf-8")
            (root / "web/src/x/b.tsx").write_text("await new Promise((r) => setTimeout(r, 5));", encoding="utf-8")
            self.assertEqual(waits.scan_fixed(root), ["desktop/src-tauri/src/bridge/tests/a.rs a 1", "web/src/x/b.dom.test.tsx 1"])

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
