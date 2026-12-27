import contextlib
from dataclasses import replace
from datetime import datetime
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("perf", ROOT / "scripts/perf.py")
perf = importlib.util.module_from_spec(SPEC)
sys.modules["perf"] = perf
SPEC.loader.exec_module(perf)
import operator_parity


def tokens_of(crate):
    source = ROOT / "crates" / crate / "src"
    for file in sorted(source.rglob("*.rs")):
        if not operator_parity.is_excluded_source_path(file.relative_to(source)):
            yield operator_parity.strip_cfg_test(operator_parity.tokenize_rust(file.read_text(encoding="utf-8")))


def api_paths_quoted_in(tokens):
    return {token.value for token in tokens if token.kind == "STRING" and token.value.startswith("/api/")}


def routes_opened_by_name(tokens):
    return [tokens[index + 3].value for index in range(len(tokens) - 3) if [token.value for token in tokens[index:index + 3]] == [".", "route", "("] and tokens[index + 3].kind != "STRING"]


def server_routes():
    opened = {route for crate in ("server", "shared-reads") for route in operator_parity.discover_routes(ROOT / "crates" / crate / "src")}
    return opened.union(*map(api_paths_quoted_in, tokens_of("shared-reads")))


def coverage_problems(routes, reads, excluded):
    measured = {details["route"] for details in reads.values()}
    problems = {
        "표에 없는 경로": routes - measured - set(excluded),
        "재는 곳과 뺀 곳에 함께 있는 경로": measured & set(excluded),
        "이제 없는 경로": (measured | set(excluded)) - routes,
        "뺀 이유가 빈 경로": {route for route, reason in excluded.items() if not reason.strip()},
    }
    return [f"{kind}: {', '.join(sorted(found))}" for kind, found in problems.items() if found]


class ReadCoverageTests(unittest.TestCase):
    def test_every_server_route_is_measured_or_excluded_with_a_reason(self):
        table = json.loads((ROOT / "crates/server/tests/perf_reads/reads.json").read_text())
        self.assertEqual(coverage_problems(server_routes(), table["reads"], table["excluded"]), [])

    def test_a_shared_read_opened_through_a_constant_is_a_route_too(self):
        tokens = operator_parity.tokenize_rust('const POOL: [&str; 1] = ["/api/only-in-the-pool"]; fn open() { Router::new().route(POOL[0], get(forward)) }')
        self.assertEqual(api_paths_quoted_in(tokens), {"/api/only-in-the-pool"})
        self.assertEqual(routes_opened_by_name(tokens), ["POOL"])

    def test_the_server_opens_every_route_by_its_literal_path(self):
        self.assertEqual([name for tokens in tokens_of("server") for name in routes_opened_by_name(tokens)], [])

    def test_each_way_the_table_can_drift_names_the_route(self):
        reads = {"a": {"route": "/api/a"}, "gone": {"route": "/api/gone"}, "both": {"route": "/api/both"}}
        excluded = {"/api/both": "이유", "/api/blank": " "}
        self.assertEqual(coverage_problems({"/api/a", "/api/both", "/api/blank", "/api/new"}, reads, excluded), [
            "표에 없는 경로: /api/new",
            "재는 곳과 뺀 곳에 함께 있는 경로: /api/both",
            "이제 없는 경로: /api/gone",
            "뺀 이유가 빈 경로: /api/blank",
        ])


class ServerReadTests(unittest.TestCase):
    def test_every_read_has_a_first_and_an_again_item_with_its_target(self):
        for name, details in perf.READS.items():
            target = 1000 if details.get("scansMarket") else 200
            for phase in ("first", "again"):
                self.assertEqual(perf.ITEMS[f"sweep-read-{name}-{phase}"].target, target, name)

    def test_only_the_chosen_reads_are_asked_of_the_server(self):
        items = ["sweep-read-bars-daily-first", "sweep-read-bars-daily-again", "sweep-read-symbol-again"]
        output = "".join(f'PERF_READ {{"id":"{item}","ms":{index}.5}}\n' for index, item in enumerate(items))
        with patch.object(perf, "execute", return_value=(0, output)) as execute:
            self.assertEqual(perf.measure(perf.SERVER_READS, items, ROOT), {items[0]: 0.5, items[1]: 1.5, items[2]: 2.5})
        self.assertEqual(execute.call_args.args[2]["VALLY_PERF_READS"], "bars-daily,symbol")

    def test_a_read_that_fails_once_records_nothing_and_the_others_keep_their_middle(self):
        items = ["sweep-read-symbol-first", "sweep-read-symbols-first"]
        samples = [{items[0]: 1, items[1]: 9}, {items[0]: 3, items[1]: 9}, perf.PartlyMeasured({items[0]: 2}, [items[1]], 101, "첫 출력"), {items[0]: 5, items[1]: 9}, {items[0]: 4, items[1]: 9}]
        with patch.object(perf, "measure", side_effect=samples), self.assertRaisesRegex(perf.PartlyMeasured, "symbols") as raised:
            perf.measure_middle(perf.SERVER_READS, items, ROOT)
        self.assertEqual(raised.exception.values, {items[0]: 3})

    def test_reads_that_fail_in_different_repeats_are_all_named_with_one_output(self):
        items = ["sweep-read-symbol-first", "sweep-read-symbols-first", "sweep-read-quotes-first"]
        complete = dict.fromkeys(items, 1)
        samples = [perf.PartlyMeasured({items[1]: 1, items[2]: 1}, [items[0]], 101, "첫 출력"), complete, perf.PartlyMeasured({items[0]: 1, items[2]: 1}, [items[1]], 101, "둘째 출력"), complete, complete]
        with patch.object(perf, "measure", side_effect=samples), self.assertRaises(perf.PartlyMeasured) as raised:
            perf.measure_middle(perf.SERVER_READS, items, ROOT)
        self.assertEqual(str(raised.exception), f"측정값을 받지 못했습니다: {items[0]}, {items[1]} (종료 코드 101)\n첫 출력")
        self.assertEqual(raised.exception.values, {items[2]: 1})


def record(**values):
    return {"commit": "c", "values": {name.replace("_", "-"): value for name, value in values.items()}}


def series(*values):
    return perf.standings([record(journal=value) for value in values])[0]


class ReadTests(unittest.TestCase):
    def test_each_probe_reads_its_own_output(self):
        self.assertEqual(perf.SCREEN.read('noise\nPERF_SCREEN {"id":"open-chart","arms":[[3,1,2]]}\n'), {"open-chart": 2})
        self.assertEqual(perf.read_scrub('{"status":"passed"}\n{"bars":500,"pointerMoveToPaintedFrameMs":{"median":21.5}}'), {"indicator-scrub": 21.5})
        self.assertEqual(perf.read_feed('MEASURE_SEGMENTS {"label":"한가함 호가 → 호가 창","t1ToT6":{"p50":9.6}}\nMEASURE_SEGMENTS {"label":"다른 구간","t1ToT6":{"p50":1}}'), {"feed-book": 9.6})
        self.assertEqual(perf.read_script("식 32개, 종목 2500개 × 봉 2,500개: 전체 계산 1.5s(종목당 738.318µs, 마디 80000)"), {"script-market": 1500})
        self.assertEqual(perf.read_script("전체 계산 845.5ms(종목당"), {"script-market": 845.5})

    def test_rust_outputs_are_read(self):
        outputs = {
            "history-143d": "   1sym 143d: v2=10.64ms (min=10.31ms max=11.63ms)\n4330sym   1d: v2=154.14ms (min=1ms max=2ms)",
            "journal": "journal-core 200 fills x 390 bars: 7.58ms",
            "hub-tick": "연결 5000개(연결당 구독 20개): RSS 1 KiB → 2 KiB, 연결당 약 12031 B\n틱 200000개 수신: 틱당 1605 ns\n묶음 50번, 전달 프레임 5000000개: 묶음당 80.13 ms, 전달 프레임당 801 ns",
        }
        expected = {
            "history-143d": {"history-143d": 10.64, "history-market-day": 154.14},
            "journal": {"journal": 7.58},
            "hub-tick": {"hub-connection": 12031, "hub-tick": 1605, "hub-flush": 80.13},
        }
        for item, output in outputs.items():
            probe = next(probe for probe in perf.PROBES if any(entry.id == item for entry in probe.items))
            self.assertEqual(probe.read(output), expected[item])

    def test_first_load_counts_each_static_import_once(self):
        chunks = [
            {"file": "main.js", "name": "main", "entry": True, "gzipBytes": 1024, "imports": ["app.js", "vendor.js"]},
            {"file": "app.js", "name": "app", "entry": False, "gzipBytes": 2048, "imports": ["vendor.js"]},
            {"file": "vendor.js", "name": "vendor", "entry": False, "gzipBytes": 1024, "imports": []},
            {"file": "lazy.js", "name": "lazy", "entry": False, "gzipBytes": 9999, "imports": []},
        ]
        self.assertEqual(perf.first_load_kb(chunks, "main"), 4)
        with self.assertRaisesRegex(ValueError, "진입"):
            perf.first_load_kb(chunks, "vault")

    def test_a_run_that_measured_nothing_fails_even_with_exit_code_zero(self):
        probe = next(probe for probe in perf.PROBES if probe.items[0].id == "journal")
        with patch.object(perf, "execute", return_value=(0, "test result: ok. 0 passed")):
            with self.assertRaisesRegex(ValueError, "journal"):
                perf.measure(probe, ["journal"], ROOT)

    def test_rust_probes_are_built_like_a_release_and_away_from_the_development_target(self):
        for probe in perf.PROBES:
            is_rust = "cargo" in (*probe.command, *probe.prepare)
            self.assertEqual(probe.optimized, is_rust, probe.items[0].id)
            with patch.object(perf, "execute", return_value=(0, "")) as execute, contextlib.suppress(ValueError, OSError):
                perf.prepare(replace(probe, needs_web=False), ROOT)
                perf.measure(probe, [probe.items[0].id], ROOT)
            for call in execute.call_args_list:
                environment = call.args[2]
                if is_rust:
                    self.assertEqual(environment["CARGO_PROFILE_DEV_OPT_LEVEL"], "3")
                    self.assertEqual(environment["VALLY_CARGO_TARGET_DIR"], str(ROOT / "target/perf-optimized"))
                else:
                    self.assertIsNone(environment)

    def test_a_short_probe_records_the_middle_of_its_repeats(self):
        probe = next(probe for probe in perf.PROBES if probe.items[0].id == "journal")
        with patch.object(perf, "measure", side_effect=[{"journal": value} for value in (12, 5, 6, 5, 20)]):
            self.assertEqual(perf.measure_middle(probe, ["journal"], ROOT), {"journal": 6})

    def test_the_sweep_is_measured_with_its_own_spec(self):
        with patch.object(perf, "execute", return_value=(0, 'PERF_SCREEN {"id":"sweep-screen-window-book-open","arms":[[500]]}\n')) as execute:
            self.assertEqual(perf.measure(perf.SWEEP, ["sweep-screen-window-book-open"], ROOT), {"sweep-screen-window-book-open": 500})
        command = execute.call_args.args[0]
        self.assertIn(perf.SWEEP_SPEC, command)
        self.assertNotIn(perf.SCREEN_SPEC, command)

    def test_every_swept_screen_has_its_own_open_target_and_scrolls_within_eight_milliseconds(self):
        self.assertEqual({item.target for item in perf.SWEEP.items if item.id.endswith("-scroll")}, {8})
        for screen, details in perf.SWEEP_SCREENS.items():
            self.assertEqual(perf.ITEMS[f"sweep-screen-{screen}-open"].target, details["openTarget"])
            self.assertNotEqual(f"sweep-screen-{screen}-scroll" in perf.ITEMS, bool(details.get("noScroll")), screen)

    def test_item_names_and_prefixes_select_items(self):
        self.assertEqual(perf.choose([]), list(perf.ITEMS))
        self.assertEqual(perf.choose(["chart-zoom-bars500"]), ["chart-zoom-bars500"])
        self.assertEqual(perf.choose(["chart-zoom", "journal"]), ["chart-zoom-bars500", "chart-zoom-bars5000", "chart-zoom-windows8", "journal"])
        with self.assertRaisesRegex(ValueError, "없는것"):
            perf.choose(["없는것"])


class StandingTests(unittest.TestCase):
    def test_a_clear_slowdown_is_suspected(self):
        self.assertTrue(series(10, 10.1, 9.9, 12).suspected)

    def test_usual_wobble_or_a_short_history_is_not_suspected(self):
        self.assertFalse(series(8, 12, 9, 11, 12.5).suspected)
        self.assertFalse(series(10, 10.1, 9.9, 10.8).suspected)
        self.assertFalse(series(10, 10, 20).suspected)

    def test_farthest_from_target_comes_first_and_missing_items_are_left_out(self):
        rows = perf.standings([record(first_load=800, journal=2 * perf.ITEMS["journal"].target, chart_drag_bars500=3 * perf.ITEMS["chart-drag-bars500"].target, open_chart=0.5 * perf.ITEMS["open-chart"].target)])
        self.assertEqual([row.item.id for row in rows], ["chart-drag-bars500", "journal", "first-load", "open-chart"])

    def test_best_is_the_fastest_ever(self):
        row = series(5, *[10] * 20)
        self.assertEqual((row.latest, row.best), (10, 5))


class JudgeTests(unittest.TestCase):
    def test_a_consistent_change_over_ten_percent_is_a_verdict(self):
        self.assertEqual(perf.judge([[10] * 5, [8] * 5, [8] * 5, [10] * 5]).kind, "빨라짐")
        self.assertEqual(perf.judge([[8] * 5, [10] * 5, [10] * 5, [8] * 5]).kind, "느려짐")

    def test_a_small_change_is_not_a_verdict(self):
        self.assertEqual(perf.judge([[10] * 5, [9.2] * 5, [9.2] * 5, [10] * 5]).kind, "차이를 확인하지 못함")

    def test_a_change_within_the_gap_between_equal_builds_is_not_a_verdict(self):
        verdict = perf.judge([[12] * 5, [9] * 5, [9] * 5, [9] * 5])
        self.assertGreater(verdict.noise, verdict.saved)
        self.assertEqual(verdict.kind, "차이를 확인하지 못함")

    def test_rounds_that_disagree_are_not_a_verdict(self):
        after = [8, 8, 8, 12, 12]
        self.assertEqual(perf.judge([[10] * 5, after, after, [10] * 5]).kind, "차이를 확인하지 못함")

    def test_no_rounds_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "측정값"):
            perf.judge([[], [], [], []])


class CommandTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.state = Path(temporary.name)
        environment = patch.dict(os.environ, {"VALLY_PERF_STATE_DIR": str(self.state)})
        environment.start()
        self.addCleanup(environment.stop)

    def call(self, *arguments):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = perf.main(arguments)
        return code, output.getvalue()

    def test_a_busy_computer_is_not_measured_unless_asked(self):
        with patch.object(perf, "is_busy", return_value=True), patch.object(perf, "run") as run:
            self.assertEqual(self.call("run")[0], perf.BUSY_EXIT)
            run.assert_not_called()
            self.assertEqual(self.call("run", "--ignore-load")[0], 0)
            run.assert_called_once()

    def test_one_failed_probe_keeps_the_values_of_the_others(self):
        def measured(probe, items, root):
            if "journal" in items:
                raise ValueError("journal을 재지 못했습니다")
            return {item: 700 for item in items}
        with patch.object(perf, "is_busy", return_value=False), patch.object(perf, "prepare"), patch.object(perf, "measure", side_effect=measured):
            with self.assertRaisesRegex(ValueError, "journal"):
                self.call("run", "journal", "script-market")
        self.assertEqual([entry["values"] for entry in perf.load_history(self.state)], [{"script-market": 700}])
        self.assertIn("script-market", self.call("report")[1])

    def test_one_screen_that_does_not_open_keeps_the_other_swept_values(self):
        items = ["sweep-screen-window-book-open", "sweep-screen-window-whale-open"]
        output = 'PERF_SCREEN {"id":"sweep-screen-window-book-open","arms":[[500]]}\nwindow-whale가 열리지 않음'
        with patch.object(perf, "prepare"), patch.object(perf, "execute", return_value=(1, output)):
            values, failures = perf.record(items)
        self.assertEqual(values, {items[0]: 500})
        self.assertEqual(len(failures), 1)
        self.assertIn(f"받지 못했습니다: {items[1]} ", failures[0])

    def test_a_sweep_that_fails_after_every_value_is_not_recorded(self):
        output = 'PERF_SCREEN {"id":"sweep-screen-window-book-open","arms":[[500]]}\n'
        with patch.object(perf, "prepare"), patch.object(perf, "execute", return_value=(1, output)):
            values, failures = perf.record(["sweep-screen-window-book-open"])
        self.assertEqual((values, len(failures)), ({}, 1))

    def test_a_read_lost_in_one_round_does_not_discard_the_comparison_of_the_others(self):
        kept, lost = "sweep-read-symbol-first", "sweep-read-symbols-first"
        rounds = [{kept: 1, lost: 1}] * (4 * perf.OPTIMIZED_ALTERNATING_ROUNDS)
        rounds[29] = perf.PartlyMeasured({kept: 1}, [lost], 101, "symbols가 비었음")
        with patch.object(perf, "prepare"), patch.object(perf, "measure", side_effect=rounds):
            arms = perf.compare_probe(perf.SERVER_READS, [kept, lost], "old", "new")
        self.assertEqual({item: list(map(len, values)) for item, values in arms.items()}, {kept: [perf.OPTIMIZED_ALTERNATING_ROUNDS] * 4})

    def judged_reads(self, *comparisons):
        with patch.object(perf, "compare_probe", side_effect=comparisons) as compared:
            return perf.judged(perf.SERVER_READS, ["sweep-read-symbol-first", "sweep-read-symbols-first"], "old", "new"), compared

    def test_a_read_verdict_that_does_not_come_back_is_not_a_verdict(self):
        chance, steady = "sweep-read-symbol-first", "sweep-read-symbols-first"
        same, faster, slower = [[10] * 12] * 4, [[10] * 12, [8] * 12, [8] * 12, [10] * 12], [[8] * 12, [10] * 12, [10] * 12, [8] * 12]
        for second in ({chance: same}, {chance: slower}, {}):
            verdicts, compared = self.judged_reads({chance: faster, steady: same}, second)
            self.assertEqual([verdicts[item].kind for item in (chance, steady)], ["차이를 확인하지 못함"] * 2)
            self.assertEqual(compared.call_args.args[1], [chance])

    def test_a_read_verdict_that_comes_back_stays_and_an_undecided_one_is_not_measured_again(self):
        changed, steady = "sweep-read-symbol-first", "sweep-read-symbols-first"
        same, slower = [[10] * 12] * 4, [[8] * 12, [10] * 12, [10] * 12, [8] * 12]
        self.assertEqual(self.judged_reads({changed: slower, steady: same}, {changed: slower})[0][changed].kind, "느려짐")
        self.assertEqual(self.judged_reads({changed: same, steady: same})[1].call_count, 1)

    def test_the_other_items_are_compared_once_as_before(self):
        journal = next(probe for probe in perf.PROBES if probe.items[0].id == "journal")
        with patch.object(perf, "compare_probe", return_value={"journal": [[10] * 12, [8] * 12, [8] * 12, [10] * 12]}) as compared:
            self.assertEqual(perf.judged(journal, ["journal"], "old", "new")["journal"].kind, "빨라짐")
        compared.assert_called_once()

    def test_a_comparison_shows_its_verdicts_and_then_names_what_it_could_not_compare(self):
        verdict = perf.Verdict(10, 10, 0, 0.01, 0.5, "차이를 확인하지 못함")
        with patch.object(perf, "is_busy", return_value=False), patch.object(perf, "verdicts_between", return_value={"journal": verdict}), \
                contextlib.redirect_stdout(io.StringIO()) as shown, self.assertRaisesRegex(ValueError, "비교하지 못했습니다: script-market"):
            perf.main(["compare", "a", "b", "journal", "script-market"])
        self.assertIn("journal", shown.getvalue())

    def test_two_measurements_do_not_overlap(self):
        with perf.alone(self.state):
            second = subprocess.run([sys.executable, str(ROOT / "scripts/perf.py"), "nightly"], env={**os.environ, "VALLY_PERF_STATE_DIR": str(self.state)}, capture_output=True, text=True)
        self.assertEqual((second.returncode, second.stdout), (perf.BUSY_EXIT, ""))
        self.assertIn("다른 성능 측정", second.stderr)

    def test_comparison_alternates_the_two_commits(self):
        seen = []
        values = {"old": 10, "new": 8}
        probe = next(probe for probe in perf.PROBES if probe.items[0].id == "journal")
        def measured(probe, items, root):
            seen.append(root)
            return {"journal": values[root]}
        with patch.object(perf, "prepare"), patch.object(perf, "measure", side_effect=measured):
            arms = perf.compare_probe(probe, ["journal"], "old", "new")
        self.assertEqual(seen, ["old", "new", "new", "old"] * perf.OPTIMIZED_ALTERNATING_ROUNDS)
        self.assertEqual(perf.judge(arms["journal"]).kind, "빨라짐")

    def test_only_screen_items_have_a_profile(self):
        with patch.object(perf, "is_busy", return_value=False), self.assertRaisesRegex(ValueError, "화면 항목만"):
            self.call("profile", "journal")


class NightlyTests(unittest.TestCase):
    TUESDAY = datetime(2026, 12, 29, 4, 30)
    WEDNESDAY = datetime(2026, 12, 30, 4, 30)

    def night(self, history, today, failures=(), verdict="느려짐"):
        judged = perf.Verdict(10, 20, -1.0, 0.01, 1.0, verdict)
        with patch.object(perf, "record", return_value=({}, list(failures))), patch.object(perf, "load_history", return_value=history), \
                patch.object(perf, "verdicts_between", side_effect=lambda before, after, items: {item: judged for item in items}) as between, \
                patch.object(perf, "profiled", side_effect=lambda item: f"함수 {item}"), patch.object(perf, "git", return_value="- abc 나쁜 변경"):
            return perf.nightly(today), between

    @staticmethod
    def nights(*values, item="journal"):
        return [{"commit": f"c{index}", "nightly": True, "values": {item: value}} for index, value in enumerate(values)]

    def test_every_night_measures_the_daily_items_and_a_week_covers_the_sweep(self):
        week = [perf.nightly_items(datetime(2026, 12, 28 + day, 4, 30) if day < 4 else datetime(2027, 1, day - 3, 4, 30)) for day in range(7)]
        swept = {item.id for probe in (perf.SWEEP, perf.SERVER_READS) for item in probe.items}
        daily = set(perf.ITEMS) - swept
        for items in week:
            self.assertEqual(set(items) - swept, daily)
            self.assertEqual(len(items), len(set(items)))
        self.assertEqual(sorted(item for items in week for item in items if item in swept), sorted(swept))
        sizes = [len(items) for items in week]
        self.assertLessEqual(max(sizes) - min(sizes), 4)

    def test_the_night_measures_the_items_of_its_weekday(self):
        with patch.object(perf, "record", return_value=({}, [])) as record, patch.object(perf, "load_history", return_value=[]):
            perf.nightly(self.TUESDAY)
        record.assert_called_once_with(perf.nightly_items(self.TUESDAY), nightly=True)

    def test_a_screen_not_measured_tonight_is_neither_slow_nor_unmeasured(self):
        slow = self.nights(100, 100, 100, 100, 2000, item="sweep-screen-window-book-open")
        self.assertTrue(perf.standings(slow)[0].suspected)
        found, between = self.night([*slow, *self.nights(1)], self.TUESDAY)
        between.assert_not_called()
        self.assertIn("sweep-screen-window-book-open", found)
        self.assertNotIn("느려짐", found)
        self.assertNotIn("재지 못", found)

    def test_a_failed_second_measurement_does_not_hide_the_other_reports(self):
        with patch.object(perf, "record", return_value=({}, ["허브를 재지 못함"])), patch.object(perf, "load_history", return_value=self.nights(10, 9, 10, 10, 20)), \
                patch.object(perf, "verdicts_between", side_effect=ValueError("옛 화면이 열리지 않음")):
            found = perf.nightly(self.WEDNESDAY)
        self.assertIn("허브를 재지 못함", found)
        self.assertIn("느려짐을 다시 재지 못함", found)
        self.assertIn("옛 화면이 열리지 않음", found)

    def test_the_first_three_nights_only_measure(self):
        self.assertEqual(self.night(self.nights(10, 10, 30), self.TUESDAY)[0], "")

    def test_an_ordinary_night_says_nothing(self):
        self.assertEqual(self.night(self.nights(10, 10, 10, 10), self.WEDNESDAY)[0], "")

    def test_a_slowdown_is_reported_only_after_it_is_measured_again(self):
        history = self.nights(10, 9, 10, 10, 20)
        found, between = self.night(history, self.WEDNESDAY)
        between.assert_called_once_with("c1", "c4", ["journal"])
        self.assertIn("느려짐 확인", found)
        self.assertIn("나쁜 변경", found)
        self.assertEqual(self.night(history, self.WEDNESDAY, verdict="차이를 확인하지 못함")[0], "")

    def test_a_suspect_lost_while_measuring_again_is_reported_beside_the_confirmed_one(self):
        history = [{**entry, "values": {**entry["values"], "script-market": entry["values"]["journal"]}} for entry in self.nights(10, 9, 10, 10, 20)]
        judged = perf.Verdict(10, 20, -1.0, 0.01, 1.0, "느려짐")
        with patch.object(perf, "record", return_value=({}, [])), patch.object(perf, "load_history", return_value=history), \
                patch.object(perf, "verdicts_between", return_value={"journal": judged}), patch.object(perf, "git", return_value="- abc 변경"):
            found = perf.nightly(self.WEDNESDAY)
        self.assertIn("느려짐 확인", found)
        self.assertRegex(found, r"느려짐을 다시 재지 못함: c1 → c4\n\nscript-market")

    def test_the_same_commit_measured_slow_is_not_a_slowdown(self):
        history = [{**entry, "commit": "same"} for entry in self.nights(10, 10, 10, 10, 20)]
        found, between = self.night(history, self.WEDNESDAY)
        self.assertEqual(found, "")
        between.assert_not_called()

    def test_improvement_days_show_what_is_behind_the_target(self):
        found, _ = self.night(self.nights(*[30] * 4, item="chart-zoom-windows8"), self.TUESDAY)
        self.assertIn("개선할 차례", found)
        self.assertIn("함수 chart-zoom-windows8", found)
        self.assertIn("목표를 이뤘다", self.night(self.nights(*[1] * 4, item="chart-zoom-windows8"), self.TUESDAY)[0])

    def test_a_probe_that_cannot_measure_is_reported_even_in_the_first_nights(self):
        self.assertIn("허브를 재지 못함", self.night(self.nights(10), self.WEDNESDAY, failures=["허브를 재지 못함"])[0])


if __name__ == "__main__":
    unittest.main()
