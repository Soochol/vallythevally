import copy
import io
import shlex
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.append(str(Path(__file__).resolve().parents[2] / "retrading-story/scripts"))

import brief_checks
import brief_facts
import brief_flow
import brief_shape
import brief_writer
import remote_brief_reader
import remote_brief_writer
import remote_brief_withdrawer
import retrading_brief
import retrading_story
import scheduled_brief
import us_market
import world_press
import writer
from stored_brief import NotPublishable, schedule, stored_brief

DAYS = [20261224, 20261228, 20261229, 20261230]
THEMES = [{"name": "가나테마", "symbols": ["000001", "000002", "000003"]}, {"name": "다라테마", "symbols": ["000004"]}]
NAMES = {"000001": "가나전자", "000002": "나다전자", "000003": "다라전자", "000004": "라마전자"}


def rows(closes, highs=None, evenings=None, last=1199):
    return [{"day": day, "close": close, "high": (highs or closes)[place], "evening": (evenings or closes)[place], "last": last} for place, (day, close) in enumerate(zip(DAYS, closes))]


SERIES = {
    "000001": rows([100, 101, 103, 106]), "000002": rows([100, 102, 104, 107], evenings=[100, 102, 104, 110]),
    "000003": rows([100, 100, 99, 90], highs=[100, 100, 99, 120]), "000004": rows([100, 105, 110, 104]),
}


def market(level, rate):
    return {
        "index": {"level": level, "changeRate": rate, "tradeValueEok": 123456, "breadth": {"rising": 500, "falling": 300, "upperLimit": 1}},
        "investors": {"individualEok": 12345, "foreignEok": -4800, "institutionEok": 0},
        "buying": {"foreign": [{"name": "가나전자", "days": 5, "netEok": 900}], "institution": []},
    }


def both(level, rate):
    return {"kospi": market(level, rate), "kosdaq": market(level / 5, rate)}


SOURCE = {
    "date": "2026-12-30", "slot": "20", "previous": "2026-12-29", "days": DAYS, "themes": THEMES, "names": NAMES, "series": SERIES,
    "overview": {"previous": both(5000, 1.0), "today": both(5050, 1.0)},
    "calendar": [
        {"day": "2026-12-31", "timing": {"kind": "all_day"}, "region": "korea", "kind": "closure", "importance": "normal", "name": "휴장 (연말)"},
        {"day": "2027-01-04", "timing": {"kind": "undecided"}, "region": "korea", "kind": "indicator", "importance": "normal", "name": "수출입"},
        {"day": "2027-02-04", "timing": {"kind": "undecided"}, "region": "korea", "kind": "indicator", "importance": "normal", "name": "먼 일정"},
    ],
    "articles": [{"date": "2026-12-30", "time": "17:00:41", "seq": "1", "pressCode": "02", "categoryCode": "01", "pressName": "코스피공시", "title": "가나전자 공급계약", "body": "계약금액 273,772,577,364원"}],
}


def sentence(text, *sources):
    return {"text": text, "sources": list(sources)}


def titled(title, text, *sources, **linked):
    return {"title": title, "text": text, "sources": list(sources), **linked}


BRIEF = {
    "headline": {**sentence("가나전자가 마감 뒤 공급계약을 알렸다", "N1"), "stocks": ["가나전자"]}, "summary": sentence("가나전자가 2,738억원 공급계약을 맺었습니다.", "N1"),
    "issues": [titled("가나전자 계약", "상대는 밝히지 않았습니다.", "N1", stocks=["가나전자"]), titled("가나테마", "3일째 올랐습니다.", "F3", stocks=[]), titled("외국인", "가나전자를 5일째 샀습니다.", "F6", stocks=[])],
    "rest": [titled("수출입", "1월 4일 발표 예정", "F8", group="경제·정책", stocks=[])],
}


class Reading(unittest.TestCase):
    def test_close_decided_after_half_past_three_is_the_regular_close(self):
        bars = [(540, 90, 95, 92), (919, 92, 97, 96), (932, 95, 95, 95), (1199, 99, 120, 99)]
        self.assertEqual(remote_brief_reader.day_row(20261230, bars), {"day": 20261230, "close": 95, "high": 97, "evening": 99, "last": 1199})
        self.assertIsNone(remote_brief_reader.day_row(20261230, [(1000, 1, 1, 1)]))

    def test_growing_minute_file_is_read_for_krx_and_index_lines(self):
        lines = [
            '{"kind":"minute"}', '{"symbol":"000001","instrument":"stock","venue":"combined","minute":540,"open":1.0,"high":1.0,"low":1.0,"close":1.0}',
            '{"symbol":"000001","instrument":"stock","venue":"krx","minute":540,"open":2.0,"high":3.0,"low":2.0,"close":2.0}',
            '{"symbol":"000001","instrument":"stock","venue":"krx","minute":540,"open":2.0,"high":4.0,"low":2.0,"close":4.0}',
            '{"symbol":"001","instrument":"index","minute":541,"open":5.0,"high":6.0,"low":5.0,"close":6.0}', '{"symbol":"000001","instrument":"stock","venue":"krx","minute":54',
        ]
        with tempfile.TemporaryDirectory() as shared, mock.patch.object(remote_brief_reader, "SHARED", Path(shared)):
            folder = Path(shared) / "minute/20261230"
            folder.mkdir(parents=True)
            (folder / "a.jsonl").write_text("\n".join(lines))
            found = remote_brief_reader.live_minutes("2026-12-30", ["000001", "001", "000009"])
        self.assertEqual(found, {"000001": [(540, 2.0, 4.0, 4.0)], "001": [(541, 5.0, 6.0, 6.0)], "000009": []})

    def test_closed_days_are_named(self):
        events = [{"day": "2026-12-31", "region": "korea", "kind": "closure", "name": "휴장 (연말)"}, {"day": "2026-12-30", "region": "us", "kind": "closure", "name": "휴장"}]
        self.assertEqual([remote_brief_reader.closed_reason(day, events) for day in ("2026-12-30", "2026-12-31", "2027-01-02")], [None, "휴장 (연말)", "주말입니다"])

    def test_article_body_keeps_words_only(self):
        self.assertEqual(remote_brief_reader.plain("<style>p{}</style><p>매출&nbsp;1조</p><br>A&amp;B"), "매출 1조\nA&B")


class UsMarket(unittest.TestCase):
    def closes(self, last_move):
        days = [f"2026-{month:02d}-{day:02d}" for month in (9, 10, 11, 12) for day in range(1, 29)]
        steady, price = [], 100.0
        for place, day in enumerate(days):
            price *= 1.01 if place % 2 else 0.99
            steady.append((day, price))
        return [*steady, ("2026-12-29", price * (1 + last_move / 100))]

    def summary(self, brief_date="2026-12-30", moves=()):
        moves = dict(moves)
        tickers = [*us_market.GAUGES.values(), *(ticker for stocks in us_market.SECTORS.values() for ticker in stocks.values())]
        return us_market.summarized({ticker: self.closes(moves.get(ticker, 0.1)) for ticker in tickers}, brief_date)

    def test_falls_and_rises_both_stand_out(self):
        moves = [(ticker, -5) for ticker in us_market.SECTORS["양자"].values()] + [(ticker, 4) for ticker in us_market.SECTORS["보안"].values()]
        self.assertEqual([sector["name"] for sector in self.summary(moves=moves)["standouts"][:2]], ["양자", "보안"])

    def test_one_stock_does_not_move_its_sector(self):
        self.assertNotEqual(self.summary(moves=[("MRNA", -40)])["standouts"][0]["name"], "제약·바이오")

    def test_closed_night_is_told(self):
        self.assertTrue(self.summary()["overnight"])
        later = self.summary("2027-01-04")
        self.assertFalse(later["overnight"])
        self.assertIn("간밤에는 미국장이 열리지 않았고, 마지막으로 열린 12월 29일", brief_facts.us_facts(later)[0])

    def test_hourly_path_starts_at_the_first_trade_and_stops_at_the_close(self):
        opened = int(datetime.fromisoformat("2026-12-31T08:00+09:00").timestamp())
        chart = {"timestamp": [opened, opened + 3600, opened + 7200], "indicators": {"quote": [{"open": [100, 110, None], "close": [110, 121, None]}]}}
        found = us_market.hourly_path(chart, opened, opened + 5400, 100)
        self.assertEqual((found["opened"], [[minute, round(value, 2)] for minute, value in found["path"]]), (480, [[0, 0.0], [60, 10.0], [90, 21.0]]))
        self.assertIsNone(us_market.hourly_path(None, opened, opened, 100))

    def test_currency_value_is_taken_when_the_market_closes_but_futures_keep_the_settlement(self):
        gauges = dict.fromkeys(("원/달러", "WTI"), {"value": 102, "percent": 2, "difference": 2})
        found = us_market.at_the_close(gauges, dict.fromkeys(gauges, {"opened": 480, "path": [[0, 0], [60, 1]]}))
        self.assertEqual((found["원/달러"], found["WTI"]), ({"value": 101, "percent": 1, "difference": 1}, gauges["WTI"]))

    def test_missing_index_stops_the_brief(self):
        with self.assertRaises(us_market.UsMarketFailed):
            us_market.summarized({}, "2026-12-30")


class Facts(unittest.TestCase):
    def test_amounts_and_percents_read_naturally(self):
        self.assertEqual([brief_facts.won_text(value) for value in (12345, -20000, 0, 7.4)], ["+1조 2,345억원", "-2조원", "0억원", "+7억원"])
        self.assertEqual([brief_facts.percent_text(value) for value in (1.234, -0.001)], ["+1.23%", "0.00%"])

    def test_theme_uses_middle_stock_and_counts_days(self):
        prices = brief_facts.Prices(SOURCE)
        entry = prices.theme_day(THEMES[0], 20261230)
        self.assertEqual((round(entry["median"], 2), entry["rising"], entry["falling"]), (2.88, 2, 1))
        self.assertEqual(prices.streak(THEMES[0], 20261230)[0], 3)
        self.assertEqual(prices.streak(THEMES[1], 20261230)[0], -1)

    def test_missing_previous_day_is_not_compared_with_an_older_one(self):
        series = {**SERIES, "000004": [row for row in SERIES["000004"] if row["day"] != 20261229]}
        self.assertIsNone(brief_facts.Prices({**SOURCE, "series": series}).change("000004", 20261230))

    def test_evening_facts_tell_turns_moves_and_near_schedule(self):
        text = "\n".join(brief_facts.build(SOURCE).values())
        for expected in ("다라테마 +4.76% → -5.45%", "나다전자 +2.88% → +5.77%", "가나전자 5일째 +900억원", "1/4 월 시각 미정 한국 수출입"):
            self.assertIn(expected, text)
        self.assertNotIn("먼 일정", text)

    def test_closing_bell_facts_tell_the_day(self):
        path = [(540, 5010.0), (570, 4990.0), (930, 5049.0), (932, 5049.5)]
        source = {**SOURCE, "slot": "16", "indexPath": {"kospi": path, "kosdaq": []}, "investorPath": {"kospi": [["09:00", 10, -5, 3], ["14:05", -900, 20, 5]], "kosdaq": []}, "leaders": []}
        text = "\n".join(brief_facts.build(source).values())
        for expected in ("최저 09:30 4,990.00(-0.20%)", "최고 15:30 5,050.00(+1.00%)", "외국인 최저 14:05 -900억원", "다라전자 +21.21% → -9.09%"):
            self.assertIn(expected, text)


class Flow(unittest.TestCase):
    def test_words_follow_the_turns(self):
        text = brief_flow.told("지수", [[0, -0.1], [60, -0.6], [120, -0.25], [180, -1.0], [390, -0.9]], 1410)
        self.assertIn("23:30 -0.10%로 출발 → 00:30 -0.60%: 그때까지 가장 낮은 값으로 밀림 → 01:30 -0.25%: 직전에 밀린 폭의 절반 넘게 되찾음 → 02:30 -1.00%: 앞선 저점 아래로 더 내려감", text)

    def test_recovery_below_the_previous_close_says_so(self):
        text = brief_flow.told("지수", [[0, -1.0], [60, -1.5], [390, -0.5]], 540)
        self.assertIn("직전에 밀린 만큼 되찾음, 아직 전일 종가보다 낮음", text)

    def test_reversal_is_the_farthest_point_from_the_close(self):
        self.assertEqual(brief_flow.reversal([[0, -0.1], [60, -1.5], [390, -0.5]]), (60, -1.5))
        self.assertIsNone(brief_flow.reversal([[0, -1.5], [60, -0.9], [390, -0.5]]))
        self.assertIsNone(brief_flow.reversal([[0, -0.5], [60, -0.7], [390, -0.5]]))

    def test_only_session_times_are_inside(self):
        source = {"slot": "06", "us": {"intraday": {"opened": 1410, "paths": {"나스닥": [[0, 0.1], [390, 0.2]]}}}}
        self.assertEqual([brief_flow.inside(source, clock) for clock in ("21:16", "23:30", "04:25", "06:00", "06:23")], [False, True, True, True, False])

    def test_path_is_measured_from_the_previous_close(self):
        chart = {"timestamp": [1000, 1300, 1000 + us_market.SESSION_SECS], "indicators": {"quote": [{"close": [99.0, 98.0, 50.0]}]}}
        path = us_market.session_path(chart, 1000, {"value": 97.0, "difference": -3.0, "percent": -3.0})
        self.assertEqual([[minute, round(value, 2)] for minute, value in path], [[0, -1.0], [5, -2.0], [10, -3.0]])


def texts():
    return {**brief_writer.fact_texts(SOURCE), **brief_writer.article_texts(SOURCE["articles"])}


class Checks(unittest.TestCase):
    def found(self, **changes):
        return [label for label, _ in brief_checks.problems({**BRIEF, **changes}, texts(), SOURCE)]

    def test_good_brief_passes_with_rounded_amount(self):
        self.assertEqual((self.found(), brief_checks.style(BRIEF)), ([], []))

    def test_forecast_unknown_number_stock_time_and_surge_are_caught(self):
        self.assertEqual(self.found(summary=sentence("수출이 늘어날 전망입니다.", "F8")), ["summary"])
        self.assertEqual(self.found(rest=[titled("가나전자", "9,999억원 계약", "N1")]), ["rest 1"])
        self.assertEqual(self.found(korea=[titled("묶음", "계약 공시", "N1", us=["없는회사"], stocks=["없는종목"])]), ["korea 1", "korea 1"])
        self.assertEqual(self.found(beats=[{"time": "09:17", "text": "계약 공시", "sources": ["N1"]}]), ["beats 1"])
        self.assertEqual(self.found(surges=[{"name": "가나전자", "text": "공급계약", "sources": ["N1"]}]), ["surges 1"])

    def test_long_and_repeated_words_are_style(self):
        beats = [{"time": "17:00", "text": "1.50% 내렸습니다.", "sources": ["N1"]}, {"time": "17:00", "text": "1.50%로 마쳤습니다.", "sources": ["N1"]}]
        found = brief_checks.style({**BRIEF, "summary": sentence("가" * 151, "N1"), "rest": [titled("가나전자", "계약", "N1")], "beats": beats})
        self.assertEqual([label for label, _ in found], ["summary", "rest 1", "beats 2"])

    def test_plain_endings_are_style(self):
        found = brief_checks.style({**BRIEF, "summary": sentence("계약을 맺었다. 상대는 밝히지 않았습니다.", "N1")})
        self.assertEqual([label for label, _ in found], ["summary"])

    def test_names_without_prices_are_removed_before_checking(self):
        brief = {**BRIEF, "korea": [titled("묶음", "계약 공시", "N1", us=["없는회사"], stocks=["가나전자", "없는종목"]), titled("묶음", "계약 공시", "N1", us=[], stocks=["없는종목"])]}
        kept = brief_checks.with_known_names(brief, SOURCE)
        self.assertEqual([(item["us"], item["stocks"]) for item in kept["korea"]], [([], ["가나전자"]), ([], [])])
        self.assertEqual([label for label, _ in brief_checks.problems(kept, texts(), SOURCE)], ["korea 2"])
        lead = {**BRIEF, "headline": {**BRIEF["headline"], "stocks": ["없는종목"]}}
        self.assertEqual(brief_checks.with_known_names(lead, SOURCE)["headline"]["stocks"], [])

    def test_large_tech_move_with_an_article_must_be_told(self):
        source = {"slot": "06", "us": {"sectors": {"대형 기술주": {"알파벳": -1.59, "메타": -0.97, "테슬라": 3.0}}}}
        articles = {"N1": "구글 코드 유출", "N2": "메타 소식"}
        brief = {"story": [titled("금리", "금리가 올랐습니다.", "N1")]}
        self.assertEqual([gap.split(":")[0] for gap in brief_checks.unsaid_large_tech(brief, source, articles)], ["알파벳 -1.59%"])
        self.assertEqual(brief_checks.unsaid_large_tech({"story": [titled("구글 해킹", "코드가 나갔습니다.", "N1")]}, source, articles), [])

    def test_unusual_gauge_is_told_under_its_other_names(self):
        source = {"us": {"unusual": [{"name": "미국 10년 금리"}, {"name": "구리"}]}}
        brief = {"story": [titled("물가 걱정", "10년물 금리가 올랐습니다.", "N1")]}
        found = brief_checks.unsaid_gauges(brief, source, {"N1": "국채금리", "N2": "구리 관세"})
        self.assertEqual((len(found), "지표 구리" in found[0], "기사 N2를" in found[0]), (1, True, True))

    def test_large_theme_move_with_an_article_is_asked_for(self):
        source = {**SOURCE, "slot": "16", "themes": [*THEMES, {"name": "신규상장", "symbols": ["000002"]}]}
        found = brief_checks.unexplained_themes({"issues": [], "causes": []}, source, {"N1": "가나전자 계약"})
        self.assertEqual(([gap.split(":")[0] for gap in found], "기사 N1에" in found[0]), (["가나테마 +2.88%"], True))
        in_issue = {"issues": [titled("묶음", "계약", "N1", themes=["가나테마"])], "causes": []}
        in_table = {"issues": [], "causes": [{"name": "가나테마", **sentence("공급계약", "N1")}]}
        self.assertEqual([brief_checks.unexplained_themes(brief, source, {"N1": "가나전자 계약"}) for brief in (in_issue, in_table)], [[], []])
        self.assertEqual(brief_checks.unexplained_themes(in_issue, SOURCE, {}), [])

    def test_causes_company_news_and_beats_need_an_article(self):
        unread, read = sentence("약세", "F1"), sentence("계약", "N1", "F1")
        brief = {"beats": [unread, read], "causes": [unread], "company": [read], "rest": [unread]}
        self.assertEqual(brief_checks.without_unreported(brief), {"beats": [read], "causes": [], "company": [read], "rest": [unread]})

    def test_record_high_is_allowed_only_when_said_so(self):
        self.assertIsNone(brief_checks.FORECAST.search("사상 최고치를 넘었습니다"))
        self.assertIsNotNone(brief_checks.FORECAST.search("하루 최고치로 마감"))


def patch(**changes):
    return {**{field: [] for field in BRIEF}, "removed": [], **changes}


def doubt(label):
    return {"problems": [{"where": label, "quote": "알렸다", "problem": "자료에 없음"}]}


class Writing(unittest.TestCase):
    def write(self, answers, verdicts):
        prompts = []

        def ask(model, prompt, instructions, schema):
            prompts.append(prompt)
            if "problems" in schema["properties"]:
                return {"missed": [], "problems": [], **verdicts.pop(0)}, {"usd": 0.1}
            return copy.deepcopy(answers.pop(0)), {"usd": 0.1}

        result = brief_writer.write_brief(SOURCE, ask=ask)
        return result, prompts, [spent["role"] for spent in result["attempts"]]

    def test_checked_brief_is_written_once(self):
        result, _, roles = self.write([BRIEF], [{}])
        self.assertEqual((result["held"], roles, result["brief"]), (False, ["write", "check"], BRIEF))

    def test_only_the_wrong_item_is_sent_back_and_rechecked(self):
        fixed = titled("가나전자 계약", "2,738억원 계약입니다.", "N1", stocks=["가나전자"])
        result, prompts, roles = self.write([BRIEF, patch(issues=[{"at": 1, **fixed}])], [doubt("issues 1"), {}])
        self.assertEqual((roles, result["brief"]["issues"]), (["write", "check", "fix", "recheck"], [fixed, *BRIEF["issues"][1:]]))
        self.assertEqual(("issues 1" in prompts[3], "issues 2" in prompts[3]), (True, False))

    def test_item_wrong_after_the_fix_is_removed_without_another_call(self):
        wrong = {**BRIEF, "rest": [titled("가나전자", "9,999억원 공급계약", "N1")]}
        result, _, roles = self.write([wrong, patch()], [{}])
        self.assertEqual((roles, result["held"], result["brief"]["rest"], len(result["problems"]["final"])), (["write", "check", "fix"], False, [], 1))

    def test_doubt_about_an_unchanged_core_item_stays_and_is_asked_once_more(self):
        added = {"at": 0, **titled("가나전자", "상대 미공개", "N1")}
        result, _, roles = self.write([BRIEF, patch(rest=[added]), patch()], [doubt("issues 3"), {}])
        self.assertEqual(roles, ["write", "check", "fix", "recheck", "fix"])
        self.assertEqual(([label for label, _ in result["problems"]["final"]], len(result["brief"]["issues"]), len(result["brief"]["rest"])), (["issues 3"], 2, 2))

    def test_missed_news_is_asked_for(self):
        missed = {"missed": [{"source": "N1", "why": "큰 계약"}, {"source": "N99", "why": "없는 기사"}]}
        added = {"at": 0, **titled("가나전자", "상대 미공개", "N1")}
        for changes, left in ((patch(rest=[added]), 0), (patch(), 1)):
            result, prompts, _ = self.write([BRIEF, changes], [copy.deepcopy(missed), {}])
            fixing = prompts[2].split("[고칠 것]")[1]
            self.assertEqual(("빠진 큰 소식 N1: 큰 계약" in fixing, "N99" in fixing, len(result["problems"]["missed"])), (True, False, left))

    def test_wrong_headline_rewrites_the_whole_then_only_itself_then_holds(self):
        wrong = {**BRIEF, "headline": sentence("9,999억원 계약을 알렸다", "N1")}
        for last, held in ((BRIEF["headline"], False), (sentence("8,888억원 계약을 알렸다", "N1"), True)):
            result, _, roles = self.write([wrong, wrong, patch(headline=[last])], [{}, {}, {}])
            self.assertEqual((roles, result["held"]), (["write", "check", "write", "check", "fix", "recheck"], held))

    def test_too_few_issues_left_are_held(self):
        verdict = {"problems": [*doubt("issues 1")["problems"], *doubt("issues 2")["problems"]]}
        self.assertTrue(self.write([BRIEF, patch(), patch()], [verdict])[0]["held"])

    def test_patch_keeps_places_removes_and_stays_within_size(self):
        whole = brief_shape.schema("20", [])
        brief = {**BRIEF, "rest": [titled(str(number), "글", "N1") for number in range(14)]}
        new = {"at": 0, **titled("새", "글", "N1")}
        changes = patch(rest=[{"at": 3, **titled("고침", "글", "N1")}, new, new], removed=["rest 1"])
        self.assertEqual([item["title"] for item in brief_shape.patched(brief, changes, whole)["rest"]], ["1", "고침", *map(str, range(3, 14)), "새"])
        shape = brief_shape.patch_schema(whole, brief)["properties"]
        self.assertEqual((shape["issues"]["items"]["properties"]["at"]["minimum"], shape["removed"]["items"]["enum"][0]), (1, "rest 1"))
        quiet = {"headline": BRIEF["headline"], "summary": BRIEF["summary"], **{field: [] for field in ("beats", "issues", "causes", "company", "surges")}}
        self.assertNotIn("beats", brief_shape.patch_schema(brief_shape.schema("16", [], has_flow=False), quiet)["properties"])

    def test_long_break_titles_are_picked_in_rounds(self):
        news = [{"date": "2026-12-30", "time": "20:00:00", "pressName": "시험", "title": f"소식 {number}"} for number in range(5)] + [{"date": "2026-12-30", "time": "20:00:00", "pressName": "시험", "title": "오늘의 운세"}]
        asked = []

        def ask(model, prompt, instructions, schema):
            asked.append(prompt)
            return {"picks": [1, 1, 99]}, {"usd": 0.1}

        with mock.patch.object(brief_writer, "TITLES_AT_ONCE", 2):
            picked, _ = brief_writer.pick(news, "06", "2027-01-04", ask)
        self.assertEqual(([item["title"] for item in picked], "운세" in "".join(asked)), (["소식 0"], False))

    def test_guides_keep_only_their_own_slot(self):
        text = brief_writer.guide("writer.md", "16")
        self.assertIn("- surges:", text)
        self.assertIn("- beats:", text)
        self.assertNotIn("- korea:", text)


class Picking(unittest.TestCase):
    def item(self, number, title="소식"):
        return {"date": "2026-12-30", "time": "10:00:00", "seq": str(number), "pressCode": "01", "categoryCode": "01", "pressName": "시험", "title": title}

    def test_empty_articles_are_replaced(self):
        news = [self.item(number) for number in range(30)]
        bodies = lambda request: {"bodies": ["" if int(item["seq"]) < 10 else "가" * 200 for item in request["articles"]]}
        asked = []

        def ask(model, prompt, instructions, schema):
            count = schema["properties"]["picks"]["maxItems"]
            asked.append(count)
            return {"picks": list(range(1, count + 1))}, {"usd": 0.1}

        with mock.patch.object(retrading_brief, "from_server", bodies), mock.patch.object(retrading_brief.writer, "ask", ask):
            articles, spent = retrading_brief.read_articles(news, "20", "2026-12-30", "모델", {})
        self.assertEqual((asked, len(articles), len({item["seq"] for item in articles}), len(spent)), ([24, 10], 20, 20, 2))

    def test_explained_moves_are_joined_to_listed_news(self):
        explained = [{**self.item(1), "moves": {"가나전자": 21.0}}, {**self.item(9), "moves": {"다라전자": 8.0}}]
        joined = remote_brief_reader.with_moves([self.item(1), self.item(2)], explained)
        self.assertEqual([(item["seq"], item["moves"]) for item in joined], [("1", {"가나전자": 21.0}), ("2", {}), ("9", {"다라전자": 8.0})])

    def test_unexplained_surges_are_searched_by_name(self):
        series = {**SERIES, "000001": rows([100, 101, 100, 125]), "000002": rows([100, 102, 100, 122])}
        source = {**SOURCE, "slot": "16", "series": series, "articles": [{**self.item(1, "나다전자 수주"), "body": "본문"}]}
        requests = []

        def server(request):
            requests.append(request)
            return {"bodies": ["나" * 200]} if "articles" in request else {"bySymbol": {"000001": [self.item(1), self.item(5, "가나전자 허가")]}}

        with mock.patch.object(retrading_brief, "from_server", server), mock.patch.object(retrading_brief.writer, "ask", lambda *_: ({"picks": [1]}, {"usd": 0.1})):
            found, _ = retrading_brief.explain_surges(source, "모델")
        self.assertEqual((requests[0]["symbols"], [item["title"] for item in found]), (["000001", "000003"], ["가나전자 허가"]))


def written(source, brief, **changes):
    articles = {"N1": {key: SOURCE["articles"][0][key] for key in ("date", "time", "pressName", "title", "seq", "pressCode", "categoryCode")}}
    return {"date": source["date"], "slot": source["slot"], "held": False, "brief": brief, "articles": articles, **changes}


class AlreadyTold(unittest.TestCase):
    def test_news_told_at_the_close_is_handed_to_the_next_writers(self):
        brief = {"issues": [titled("결합 불허", "금지했습니다.", "N1", "F1")], "company": [titled("가나전자", "공급계약", "N2")]}
        articles = {key: {**SOURCE["articles"][0], "seq": key} for key in ("N1", "N2", "N3")}
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(retrading_brief, "KEPT", Path(folder)):
            self.assertEqual(retrading_brief.told_at_close("2026-12-30"), ([], set()))
            path = Path(folder) / "2026-12-30/16/brief.json"
            retrading_brief.save(path, {"held": False, "brief": brief, "articles": articles})
            lines, used = retrading_brief.told_at_close("2026-12-30")
            retrading_brief.save(path, {"held": True, "brief": brief, "articles": articles})
            self.assertEqual(retrading_brief.told_at_close("2026-12-30"), ([], set()))
        self.assertEqual((lines, {seq for _, seq, _ in used}), (["결합 불허: 금지했습니다.", "가나전자: 공급계약"], {"N1", "N2"}))
        self.assertIn("[정규장 마감 시황에 이미 쓴 소식]\n- 결합 불허", brief_writer.material({**SOURCE, "told": lines}, {}, {}))
        self.assertNotIn("이미 쓴 소식", brief_writer.material(SOURCE, {}, {}))


class Publishing(unittest.TestCase):
    def test_evening_board_adds_numbers_and_keeps_only_article_sources(self):
        stored = stored_brief(written(SOURCE, BRIEF), SOURCE)
        board = stored["board"]
        self.assertEqual((board["slot"], stored["summary"]["sources"], board["issues"][1]["sources"], stored["sources"][0]["time"]), ("20", ["N1"], [], "17:00"))
        self.assertEqual(board["issues"][0]["stocks"], [{"code": "000001", "name": "가나전자", "percent": 2.91, "evening": 2.91}])
        self.assertEqual((board["lead"], board["streaks"][0]), (board["issues"][0]["stocks"], {"theme": "가나테마", "days": 3, "percent": 5.95}))
        self.assertEqual([(group["name"], [note["title"] for note in group["notes"]]) for group in board["rest"]], [("경제·정책", ["수출입"])])
        self.assertEqual(board["turned"], [{"theme": "다라테마", "before": 4.76, "now": -5.45}])
        self.assertIn({"code": "000002", "name": "나다전자", "close": 2.88, "evening": 5.77}, board["eveningStocks"])
        self.assertEqual([(event["time"], event["name"]) for event in board["schedule"]], [("휴장", "연말"), ("미정", "수출입")])

    def test_evening_schedule_starts_the_next_day(self):
        today = {"day": "2026-12-30", "timing": {"kind": "all_day"}, "region": "korea", "kind": "indicator", "importance": "normal", "name": "오늘 일정"}
        calendar = [today, *SOURCE["calendar"]]
        listed = {slot: [event["name"] for event in schedule({**SOURCE, "slot": slot, "calendar": calendar})] for slot in ("06", "20")}
        self.assertEqual(listed, {"06": ["오늘 일정", "연말", "수출입"], "20": ["연말", "수출입"]})

    def test_closing_board_ends_lines_at_the_bell_and_keeps_unexplained_surges(self):
        series = {**SERIES, "000001": rows([100, 101, 100, 125]), "000002": rows([100, 102, 100, 121])}
        source = {**SOURCE, "slot": "16", "series": series, "indexPath": {"kospi": [(540, 5010.0), (600, 4900.0), (932, 5049.0)], "kosdaq": []}}
        source["investorPath"] = {"kospi": [["09:00", 10, -5, 3], ["10:00", -900, 20, 5], ["15:59", -950, 30, 5]], "kosdaq": []}
        source["leaders"] = [{"investor": who, **{market: {side: [{"code": "000001", "name": "가나전자", "netEok": 9.5, "changeRate": None}] * 5 for side in ("netBuy", "netSell")} for market in ("kospi", "kosdaq")}} for who in ("foreign", "pensionFund")]
        said = sentence("문장입니다.", "N1")
        brief = {
            "headline": said, "summary": said, "beats": [{"time": "15:30", **said}, {"time": "09:00", **said}],
            "issues": [titled("묶음", "문장입니다.", "N1", themes=["가나테마"], stocks=["가나전자"])], "causes": [{"name": "다라테마", **said}], "company": [titled("라마전자", "문장입니다.", "N1", stocks=["라마전자"])], "surges": [{"name": "가나전자", **said}],
        }
        board = stored_brief(written(source, brief), source)["board"]
        self.assertEqual(board["flow"]["lines"], [{"name": "코스피", "percent": 1.0, "path": [[0, 0.2], [60, -2.0], [390, 1.0]]}])
        self.assertEqual(board["flow"]["turns"], [{"time": "10:00", "name": "코스피", "percent": -2.0, "low": True, "foreignEok": -900, "institutionEok": 20}])
        self.assertEqual(board["flow"]["supply"], [{"name": "외국인", "path": [[0, 10], [60, -900]]}, {"name": "기관", "path": [[0, -5], [60, 20]]}])
        self.assertEqual([(entry["market"], entry["investor"], len(entry["bought"]), entry["sold"][0]) for entry in board["leaders"]], [(market, "외국인", 3, {"code": "000001", "name": "가나전자", "netEok": 9.5}) for market in ("코스피", "코스닥")])
        self.assertEqual(board["themes"]["fallen"], [{"name": "다라테마", "percent": -5.45, "rising": 0, "total": 1, "text": "문장입니다.", "sources": ["N1"]}])
        self.assertEqual([(entry["name"], entry["text"]) for entry in board["themes"]["risen"]], [("가나테마", None)])
        self.assertEqual((board["flow"]["opened"], [moment["time"] for moment in board["flow"]["beats"]]), (540, ["09:00", "15:30"]))
        self.assertEqual((board["issues"][0]["themes"], board["company"][0]["stocks"]), ([{"name": "가나테마", "percent": 21.0}], [{"code": "000004", "name": "라마전자", "percent": -5.45, "evening": None}]))
        self.assertEqual([(surge["name"], surge["high"], surge["percent"], surge["text"]) for surge in board["surges"]], [("가나전자", 25.0, 25.0, "문장입니다."), ("나다전자", 21.0, 21.0, None), ("다라전자", 21.21, -9.09, None)])
        self.assertEqual((board["kospi"]["individualEok"], board["kospi"]["upperLimit"]), (12345, 1))

    def test_morning_story_crosses_midnight_and_carries_figures_and_foreign_lines(self):
        us = {**UsMarket().summary("2026-12-30"), "intraday": {"opened": 1410, "paths": {"S&P500": [[0, 0.123], [190, -1.514], [390, -0.5]]}, "rate": [[0, 5.1754]]}, "hourly": {"WTI": {"opened": 480, "path": [[0, 0.5]]}}}
        source = {**SOURCE, "slot": "06", "us": us}
        said = sentence("문장입니다.", "N1")
        brief = {
            "headline": said, "summary": said, "rest": [], "company": [titled("가나전자", "문장입니다.", "N1", stocks=["가나전자"])],
            "story": [titled("첫 줄입니다", "문장입니다.", "N1", when="23:30", figures=["S&P500 저점", "미국 10년 금리"]), titled("둘째 줄입니다", "문장입니다.", "N1", when="같은 밤", figures=["모더나"])],
            "abroad": [{"step": 2, **sentence("드문 일이라고 짚었습니다.", "N2")}], "korea": [titled("묶음", "문장입니다.", "N1", "F1", us=["모더나"], stocks=["가나전자", "없는전자"])],
        }
        result = written(source, brief)
        result["articles"]["N2"] = {"date": "2026-12-31", "time": "05:09", "pressName": "WSJ", "title": "Stocks Fall", "link": "https://example.com/a"}
        stored = stored_brief(result, source)
        board = stored["board"]
        gauges = {gauge["name"]: gauge for gauge in board["gauges"]}
        self.assertEqual([[(figure["name"], figure["kind"], figure["value"]) for figure in step["figures"]] for step in board["story"]], [[("S&P500 저점", "change", -1.51), ("10년 금리", "level", gauges["10년 금리"]["value"])], [("모더나", "change", 0.1)]])
        self.assertEqual(([len(step["abroad"]) for step in board["story"]], stored["sources"][1]["article"], board["priced"]), ([0, 1], {"link": "https://example.com/a"}, "2026-12-30"))
        self.assertEqual((board["linked"][0]["stocks"], board["linked"][0]["sources"]), ([{"code": "000001", "name": "가나전자", "percent": 2.91, "evening": None}], ["N1"]))
        self.assertEqual(([note["title"] for note in board["company"]], gauges["10년 금리"]["chart"]), (["가나전자"], {"opened": 1410, "path": [[0, 5.175]], "settled": False}))
        self.assertEqual((gauges["WTI"]["chart"], gauges["나스닥"]["chart"]), ({"opened": 480, "path": [[0, 0.5]], "settled": True}, None))
        self.assertEqual((len(board["gauges"]), [gauge["name"] for gauge in board["gauges"][-2:]]), (8, ["WTI", "원/달러"]))

    def test_held_or_mismatched_brief_is_not_published(self):
        with self.assertRaises(NotPublishable):
            stored_brief(written(SOURCE, BRIEF, held=True), SOURCE)
        with self.assertRaises(NotPublishable):
            stored_brief(written(SOURCE, BRIEF, slot="16"), SOURCE)

    def test_writer_replaces_the_same_slot(self):
        with tempfile.TemporaryDirectory() as shared:
            for headline in ("처음", "다시"):
                remote_brief_writer.store(shared, {"date": "2026-12-30", "headline": headline, "board": {"slot": "20"}})
            files = list((Path(shared) / "market-briefs").iterdir())
            self.assertEqual([path.name for path in files], ["20261230-20.json"])
            self.assertIn("다시", files[0].read_text())


class Abroad(unittest.TestCase):
    FEED = """<rss><item><title><![CDATA[Copper &amp; oil jump]]></title><link>https://example.com/a</link><description>&lt;p&gt;Tariff from January 1&lt;/p&gt;</description><pubDate>Thu, 31 Dec 2026 20:31:00 GMT</pubDate></item>
    <item><title>Opinion | Buy now</title><link>https://example.com/b</link><description>x</description><pubDate>Thu, 31 Dec 2026 20:31:00 GMT</pubDate></item><item><title>No date</title><link>https://example.com/c</link></item></rss>"""

    def test_feed_items_become_articles_with_korean_time_and_month(self):
        self.assertEqual(world_press.entries("FT", self.FEED), [{"date": "2027-01-01", "time": "05:31", "pressName": "FT", "title": "Copper & oil jump", "body": "Tariff from January 1 (달: 1월)", "link": "https://example.com/a"}])

    def test_unreadable_press_is_named_and_others_are_kept(self):
        def feed(url):
            if "ft.com" in url:
                raise OSError
            return self.FEED

        with mock.patch.object(world_press, "feed_text", feed):
            found, failed = world_press.read("2026-12-31 06:50", "2027-01-01 06:50")
            self.assertEqual(world_press.read("2026-12-30 06:50", "2026-12-31 06:50")[0], [])
        self.assertEqual((failed, {item["pressName"] for item in found}), (["FT"], set(world_press.FEEDS) - {"FT"}))

    def test_foreign_lines_need_foreign_sources_and_real_steps(self):
        source = {**SOURCE, "slot": "06", "us": {**UsMarket().summary("2026-12-30"), "intraday": {"opened": 1410, "paths": {}, "rate": []}}}
        brief = {
            "headline": BRIEF["headline"], "summary": BRIEF["summary"], "story": [titled("줄", "계약을 맺었습니다.", "N1", when="저녁", figures=[])],
            "abroad": [{"step": 2, **sentence("계약을 전했습니다.", "N1")}],
        }
        self.assertEqual([label for label, _ in brief_checks.problems(brief, texts(), source)], ["story 1", "abroad 1", "abroad 1"])

    def test_foreign_lines_follow_their_step_when_one_is_dropped(self):
        brief = {"story": [{}, {}, {}], "abroad": [{"step": 1}, {"step": 2}, {"step": 3}]}
        self.assertEqual(brief_shape.without(brief, {"story 2"})["abroad"], [{"step": 1}, {"step": 2}])


class Running(unittest.TestCase):
    def test_brief_is_not_written_before_its_material_exists(self):
        now = datetime(2027, 1, 4, 16, 0, tzinfo=retrading_brief.KST)
        self.assertEqual([retrading_brief.too_early(date, slot, now) for date, slot in (("2027-01-04", "06"), ("2027-01-04", "16"), ("2027-01-05", "06"))], [False, True, True])

    def test_show_prints_saved_brief(self):
        result = {"date": "2026-12-30", "slot": "20", "held": False, "brief": BRIEF, "problems": {"final": [], "missed": ["빠진 큰 소식 N1: 계약"], "style": []}}
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(retrading_brief, "KEPT", Path(folder)), redirect_stdout(io.StringIO()) as printed:
            args = retrading_brief.parser().parse_args(["show", "20", "--date", "2026-12-30"])
            retrading_brief.save(retrading_brief.kept(args, "brief.json"), result)
            args.run(args)
        self.assertIn("가나전자 계약 상대는 밝히지 않았습니다. · 가나전자 [N1]", printed.getvalue())
        self.assertIn("빠진 큰 소식 N1: 계약", printed.getvalue())



class Scheduled(unittest.TestCase):
    def posted(self, outcomes, minute="06:51"):
        calls, told, rested = [], [], []
        left = iter(outcomes)

        def run(command, slot, date, *options):
            calls.append((command, *options))
            if command == "publish":
                return None
            outcome = next(left)
            if isinstance(outcome, BaseException):
                raise outcome
            return outcome

        def clock():
            return datetime.strptime(f"2027-01-04 {minute}", "%Y-%m-%d %H:%M") + timedelta(seconds=sum(rested))

        with mock.patch.object(scheduled_brief, "run", run), mock.patch.object(scheduled_brief, "tell", told.append), redirect_stdout(io.StringIO()):
            try:
                scheduled_brief.post("06", "2027-01-04", clock, rested.append)
                ended = "끝"
            except SystemExit as failure:
                ended = str(failure)
        return calls, told, ended

    @staticmethod
    def result(held=False, missed=()):
        return {"held": held, "problems": {"final": [["headline", "틀린 숫자"]] if held else [], "missed": list(missed)}}

    def test_passed_brief_is_published_quietly(self):
        self.assertEqual(self.posted([self.result()]), ([("propose",), ("publish",)], [], "끝"))

    def test_held_brief_is_written_once_more_and_never_published(self):
        calls, told, _ = self.posted([self.result(held=True), self.result(held=True)])
        self.assertEqual((calls, len(told)), ([("propose",), ("propose", "--rewrite")], 1))
        self.assertIn("틀린 숫자", told[0])

    def test_missed_news_is_published_and_told(self):
        calls, told, _ = self.posted([self.result(missed=["빠진 큰 소식 N1: 계약"])])
        self.assertEqual((calls[-1], len(told)), (("publish",), 1))

    def test_failure_is_retried_and_told_once(self):
        calls, told, ended = self.posted([SystemExit("뉴스"), writer.WriterFailed("한도"), OSError("끊김"), self.result()])
        self.assertEqual((calls[-1], len(told), ended), (("publish",), 1, "끝"))

    def test_failure_gives_up_at_the_deadline(self):
        calls, _, ended = self.posted([OSError("끊김")] * 9, minute="08:24")
        self.assertEqual((len(calls), ended), (2, "08:30까지 올리지 못했습니다"))

    def test_closed_day_is_left_quietly(self):
        self.assertEqual(self.posted([retrading_brief.NothingToWrite("휴장")]), ([("propose",)], [], "끝"))

    def test_slot_follows_the_clock(self):
        self.assertEqual([scheduled_brief.slot_at(datetime(2027, 1, 4, hour, minute)) for hour, minute in ((6, 50), (6, 51), (16, 1), (20, 1))], [None, "06", "16", "20"])

    def test_withdrawn_brief_is_hidden_and_not_posted_again(self):
        with tempfile.TemporaryDirectory() as shared, mock.patch.object(scheduled_brief, "SHARED", Path(shared)):
            self.assertFalse(scheduled_brief.already_posted("2027-01-04", "06"))
            remote_brief_writer.store(shared, {"date": "2027-01-04", "board": {"slot": "06"}})
            wanted = {"date": "2027-01-04", "slot": "06"}
            self.assertEqual([remote_brief_withdrawer.withdraw(shared, wanted)["withdrawn"] for _ in range(2)], ["20270104-06.json", None])
            self.assertEqual((list((Path(shared) / "market-briefs").iterdir()), scheduled_brief.already_posted("2027-01-04", "06")), ([], True))

    def test_server_programs_run_in_place_on_the_server(self):
        with mock.patch.dict("os.environ", {"RETRADING_ON_SERVER": "1"}):
            command = retrading_story.ssh("python3", "-I", "-c", shlex.quote("import sys; print(sys.argv[1])"), "a")
        self.assertEqual(subprocess.run(command, capture_output=True, text=True).stdout, "a\n")


if __name__ == "__main__":
    unittest.main()
