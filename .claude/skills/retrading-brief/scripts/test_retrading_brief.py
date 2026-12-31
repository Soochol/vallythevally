import copy
import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.path.append(str(Path(__file__).resolve().parents[2] / "retrading-story/scripts"))

import brief_checks
import brief_facts
import brief_shape
import brief_writer
import remote_brief_reader
import remote_brief_writer
import retrading_brief
import us_market
from stored_brief import NotPublishable, stored_brief

DAYS = [20261224, 20261228, 20261229, 20261230]
THEMES = [{"name": "가나테마", "symbols": ["000001", "000002", "000003"]}, {"name": "다라테마", "symbols": ["000004"]}]
NAMES = {"000001": "가나전자", "000002": "나다전자", "000003": "다라전자", "000004": "라마전자"}


def rows(closes, highs=None, evenings=None, last=1199):
    return [{"day": day, "close": close, "high": (highs or closes)[place], "evening": (evenings or closes)[place], "last": last} for place, (day, close) in enumerate(zip(DAYS, closes))]


SERIES = {
    "000001": rows([100, 101, 103, 106]), "000002": rows([100, 102, 104, 107], evenings=[100, 102, 104, 110]),
    "000003": rows([100, 100, 99, 90], highs=[100, 100, 99, 108]), "000004": rows([100, 105, 110, 104]),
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


BRIEF = {
    "headline": sentence("가나전자가 마감 뒤 공급계약을 알렸다", "N1"),
    "lines": [sentence("가나테마가 3일째 올랐습니다.", "F3"), sentence("외국인이 가나전자를 5일째 샀습니다.", "F6"), sentence("새해 첫 거래일이 다가옵니다.", "F9")],
    "streak": sentence("가나테마는 3일째 올랐습니다.", "F3"), "evening": sentence("나다전자가 저녁에 더 올랐습니다.", "F8"),
    "flows": sentence("개인은 1조 2,345억원을 순매수했습니다.", "F1"),
    "filings": [{"source": "N1", "text": "가나전자, 2,738억원 공급계약", "theme": "가나테마"}], "news": [], "next": sentence("1월 4일에 수출입이 나옵니다.", "F9"),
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
        for expected in ("최저 09:30 4,990.00(-0.20%)", "최고 15:30 5,050.00(+1.00%)", "외국인 최저 14:05 -900억원", "다라전자 +9.09% → -9.09%"):
            self.assertIn(expected, text)


class Checks(unittest.TestCase):
    def found(self, **changes):
        texts = {**brief_facts.build(SOURCE), **brief_writer.article_texts(SOURCE["articles"])}
        return brief_checks.problems({**BRIEF, **changes}, texts, set(NAMES.values()))

    def test_good_brief_passes_with_rounded_amount(self):
        self.assertEqual(self.found(), [])

    def test_forecast_unknown_number_stock_and_time_are_caught(self):
        self.assertEqual([label for label, _ in self.found(next=sentence("수출이 늘어날 전망입니다.", "F9"))], ["next"])
        self.assertEqual([label for label, _ in self.found(filings=[{"source": "N1", "text": "9,999억원 계약", "theme": "가나테마"}])], ["filings 1"])
        self.assertEqual([label for label, _ in self.found(linked=[{"title": "묶음", "news": "계약", "also": "공시", "stocks": ["없는종목"], "sources": ["N1"]}])], ["linked 1"])
        self.assertEqual([label for label, _ in self.found(events=[{"time": "09:17", "text": "계약 공시", "sources": ["N1"]}])], ["events 1"])
        self.assertEqual(self.found(events=[{"time": "17:00", "text": "계약 공시", "sources": ["N1"]}]), [])

    def test_record_high_is_allowed_only_when_said_so(self):
        self.assertIsNone(brief_checks.FORECAST.search("사상 최고치를 넘었습니다"))
        self.assertIsNotNone(brief_checks.FORECAST.search("하루 최고치로 마감"))


class Writing(unittest.TestCase):
    def write(self, briefs, verdicts):
        prompts = []

        def ask(model, prompt, instructions, schema):
            prompts.append(prompt)
            return ({"problems": verdicts.pop(0)} if "problems" in schema["properties"] else copy.deepcopy(briefs.pop(0))), {"usd": 0.1}

        return brief_writer.write_brief(SOURCE, ask=ask), prompts

    def test_checked_brief_is_written_once(self):
        result, prompts = self.write([BRIEF], [[]])
        self.assertEqual((result["held"], len(prompts), result["brief"]), (False, 2, BRIEF))

    def test_problem_is_fixed_once_and_leftover_item_is_dropped(self):
        wrong = {**BRIEF, "filings": [{"source": "N1", "text": "9,999억원 계약", "theme": "가나테마"}]}
        result, prompts = self.write([wrong, wrong], [[], []])
        self.assertIn("9,999억", prompts[2].split("[고칠 것]")[1])
        self.assertEqual((result["held"], result["brief"]["filings"], len(result["problems"]["final"])), (False, [], 1))

    def test_headline_that_stays_wrong_is_held(self):
        verdict = [{"where": "headline", "quote": "알렸다", "problem": "자료에 없음"}]
        self.assertTrue(self.write([BRIEF, BRIEF], [verdict, verdict])[0]["held"])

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
        self.assertIn("- flow:", text)
        self.assertNotIn("- linked:", text)
        self.assertNotIn("- filings:", text)


def written(source, brief, **changes):
    articles = {"N1": {key: SOURCE["articles"][0][key] for key in ("date", "time", "pressName", "title", "seq", "pressCode", "categoryCode")}}
    return {"date": source["date"], "slot": source["slot"], "held": False, "brief": brief, "articles": articles, **changes}


class Publishing(unittest.TestCase):
    def test_evening_board_adds_numbers_and_keeps_only_article_sources(self):
        stored = stored_brief(written(SOURCE, BRIEF), SOURCE)
        board = stored["board"]
        self.assertEqual((board["slot"], board["streak"]["sources"], stored["sources"][0]["time"]), ("20", [], "17:00"))
        self.assertEqual(board["streaks"][0], {"theme": "가나테마", "days": 3, "percent": 5.95, "daily": [1.0, 1.96, 2.88]})
        self.assertEqual([entry["theme"] for entry in board["turned"]], ["다라테마"])
        self.assertIn({"code": "000002", "name": "나다전자", "close": 2.88, "evening": 5.77}, board["eveningStocks"])
        self.assertEqual([(event["time"], event["name"]) for event in board["schedule"]], [("휴장", "연말"), ("미정", "수출입")])

    def test_closing_board_ends_lines_at_the_bell(self):
        source = {**SOURCE, "slot": "16", "indexPath": {"kospi": [(540, 5010.0), (932, 5049.0)], "kosdaq": []}, "investorPath": {"kospi": [["09:00", 10, -5, 3], ["15:59", -900, 20, 5]], "kosdaq": []}}
        said = sentence("문장입니다.", "N1")
        brief = {"headline": said, "lines": [said], "flow": said, "cooled": said, "events": [{"time": "17:00", **said}, {"time": "09:00", **said}], "reasons": [{"theme": "가나테마", **said}]}
        board = stored_brief(written(source, brief), source)["board"]
        self.assertEqual(board["kospi"]["path"], [[540, 0.2], [930, 1.0]])
        self.assertEqual(board["investors"][-1], {"minute": 930, "foreignEok": -900, "institutionEok": 20})
        self.assertEqual([moment["time"] for moment in board["events"]], ["09:00", "17:00"])
        self.assertEqual((board["reasons"][0]["percent"], board["reasons"][0]["rising"], board["reasons"][0]["total"]), (2.88, 2, 3))

    def test_morning_board_carries_us_moves_and_linked_stocks(self):
        source = {**SOURCE, "slot": "06", "us": UsMarket().summary("2026-12-30")}
        said = sentence("문장입니다.", "N1")
        brief = {
            "headline": said, "lines": [said], "us": said, "usStocks": [{"name": "모더나", **said}, {"name": "없는회사", **said}], "news": [{"source": "N1", "text": "소식", "theme": "가나테마"}],
            "linked": [{"title": "묶음", "news": "소식", "also": "사실", "stocks": ["가나전자"], "sources": ["N1", "F1"]}],
        }
        board = stored_brief(written(source, brief), source)["board"]
        self.assertEqual([mover["percent"] for mover in board["movers"]], [0.1, None])
        self.assertEqual(board["linked"][0]["stocks"], [{"code": "000001", "name": "가나전자", "percent": 2.91}])
        self.assertEqual((board["linked"][0]["sources"], [sector["name"] for sector in board["sectors"]]), (["N1"], ["반도체", "대형 기술주"]))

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


class Running(unittest.TestCase):
    def test_brief_is_not_written_before_its_material_exists(self):
        now = datetime(2027, 1, 4, 16, 0, tzinfo=retrading_brief.KST)
        self.assertEqual([retrading_brief.too_early(date, slot, now) for date, slot in (("2027-01-04", "06"), ("2027-01-04", "16"), ("2027-01-05", "06"))], [False, True, True])

    def test_show_prints_saved_brief(self):
        result = {"date": "2026-12-30", "slot": "20", "held": False, "brief": BRIEF, "problems": {"final": []}}
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(retrading_brief, "KEPT", Path(folder)), redirect_stdout(io.StringIO()) as printed:
            args = retrading_brief.parser().parse_args(["show", "20", "--date", "2026-12-30"])
            retrading_brief.save(retrading_brief.kept(args, "brief.json"), result)
            args.run(args)
        self.assertIn("가나테마: 가나전자, 2,738억원 공급계약 [N1]", printed.getvalue())


if __name__ == "__main__":
    unittest.main()
