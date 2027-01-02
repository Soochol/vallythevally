import argparse
import contextlib
import copy
import json
import sqlite3
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest import mock

import business_reader
import checks
import editor
import fact_reader
import facts
import remote_edits
import remote_facts
import remote_news
import remote_reader
import remote_writer
import nightly
import retrading_story
import selection
import stored_story
import writer


def news(title, press="이데일리", date="2026-12-01", time="09:00:00"):
    return {"id": title, "title": title, "pressName": press, "date": date, "time": time, "body": title}


def quarter(year, report, value):
    return {"businessYear": year, "reportCode": report, "status": "available", "value": value}


SOURCE = {
    "code": "000001", "name": "가나전자", "date": "2026-12-30", "status": [],
    "bars": [[20261201 + index, 10000 + index * 200, 5e9] for index in range(28)],
    "flows": [], "foreign": [], "peers": [], "reasons": [], "fundamentals": {"marketCap": 1.2e12, "per": 8.1, "pbr": 0.9},
    "quarters": {"series": [{"metric": "operating_income", "points": [quarter(2025, "11014", "12166062000000"), quarter(2026, "11014", "107440482000000")]}]},
    "years": {"series": []},
    "market": "kospi", "index": [[20261201, 4000], [20261228, 4400]], "past": [],
    "longBars": [[20261201 + index, 10000 + index * 200] for index in range(28)],
    "articles": [news("가나전자 3분기 영업이익 107조원", date="2026-12-02"), news("가나전자 수주 9,262억원", date="2026-12-15"), news("가나전자 목표가 35만원")], "filings": [],
}
SCENES = [
    {"from": "2026-12-01", "name": "이익 확인", "title": "이익이 크게 늘었습니다", "happened": "3분기 영업이익이 107조원으로 나왔습니다.", "thought": "많이 벌었다", "sources": ["N1"]},
    {"from": "2026-12-14", "name": "수주", "title": "이어서 수주가 나와 주가가 올랐습니다", "happened": "9,262억원을 수주했습니다.", "thought": "일감이 늘었다", "sources": ["N2"]},
]
STORY = {
    "title": "이익은 늘었습니다", "lead": "3분기 영업이익은 107조원으로 1년 전의 8.8배입니다.", "why": "이익과 주가가 함께 늘었습니다.", "headlineSources": ["F2"],
    "yearScenes": SCENES, "fiveYearScenes": [],
    "questions": [{"title": "4분기 이익", "when": "날짜 미정", "due": "", "quarter": "2026Q4", "known": "3분기 영업이익은 107조원입니다.", "unknown": "4분기 실적은 아직 나오지 않았습니다.", "sources": ["N1"]}],
}


class Restated(unittest.TestCase):
    SERIES = {"period": "Q", "series": [{"metric": "operating_income", "points": [quarter(2024, "11014", 90), quarter(2025, "11014", 100), quarter(2025, "11011", 50), quarter(2026, "11014", 84)]}]}
    LATER = [{"metric": "operating_income", "year": 2025, "quarter": 3, "value": 80}, {"metric": "operating_income", "year": 2025, "quarter": 4, "value": None}, {"metric": "operating_income", "year": 2025, "quarter": None, "value": 7}]

    def test_the_year_ago_number_is_the_one_told_again(self):
        told = remote_reader.retold(self.SERIES, self.LATER)
        self.assertEqual(facts.profit_direction(self.SERIES), "down")
        self.assertEqual(facts.profit_direction(told), "up")
        line = facts.quarters_fact(told, "operating_income", "영업이익")
        self.assertIn("5% 증가", line)
        self.assertIn("2025년 3분기 영업이익은 회사가 나중 보고서에서 고쳐 적은 값", line)
        self.assertNotIn("2025년 4분기", line)

    def test_a_yearly_number_is_told_again_only_by_a_yearly_report(self):
        yearly = {"period": "Y", "series": [{"metric": "operating_income", "points": [quarter(2025, "11011", 50)]}]}
        self.assertEqual(remote_reader.retold(yearly, self.LATER)["series"][0]["points"][0]["value"], 7)


class Selection(unittest.TestCase):
    def test_name_inside_another_word_is_not_the_stock(self):
        self.assertFalse(selection.names_stock("용산돌봄카페 조성", "산돌", [], []))
        self.assertTrue(selection.names_stock("'산돌' 글꼴 구독 늘어", "산돌", [], []))

    def test_longer_stock_name_is_another_stock(self):
        self.assertFalse(selection.names_stock("삼성전자우 강세", "삼성전자", [], ["삼성전자우"]))

    def test_automatic_and_holding_titles_do_not_explain(self):
        for title in ("[AI시그널] 가나전자, 하락세 지속", "가나전자, 최대주주등 소유주식수 증가", "다라 +4.22%, 가나전자 +2.22%", "30일, 기관 거래소에서 가나전자 등 순매도"):
            self.assertFalse(selection.explains(news(title), "가나전자", [], []), title)
        self.assertTrue(selection.explains(news("가나전자, 9천억 수주에 급등"), "가나전자", [], []))

    def test_routine_filings_are_left_out_and_corrections_replace(self):
        picked = selection.pick_filings([
            news("가나전자(주) 주주명부폐쇄기간 또는 기준일 설정", "코스피공시"),
            news("가나전자(주) 유상증자결정", "코스피공시", "2026-11-19"),
            news("가나전자(주) (정정)유상증자결정", "코스피공시", "2026-12-15"),
            news("가나전자(주) 횡령ㆍ배임사실확인", "코스피공시", "2026-11-23"),
        ])
        self.assertEqual([(item["date"], item["weight"]) for item in picked], [("2026-11-23", "severe"), ("2026-12-15", "bad")])

    def test_same_story_from_many_papers_is_taken_once(self):
        picked = selection.pick_articles([news("가나전자 9천억 공급계약 체결"), news("[특징주] 가나전자, 9천억 공급계약 체결", "연합뉴스")], "가나전자", set())
        self.assertEqual(len(picked), 1)


    def test_turning_points_keep_the_ends_and_the_big_swings(self):
        self.assertEqual(selection.turning_points([100, 130, 128, 90, 95, 140], 0.1, 9), [0, 1, 3, 5])
        self.assertEqual(selection.turning_points([100, 130, 90, 140, 100, 101], 0.1, 3), [0, 2, 5])
        self.assertEqual(selection.turning_points([100, 101], 0.1, 9), [0, 1])

    def test_a_split_or_a_new_owner_is_kept_among_the_past_filings(self):
        filed = lambda title: {**news(title), "pressName": "공시"}
        found = [filed("가나전자 주요사항보고서(분할결정)"), filed("가나전자 최대주주변경"), filed("가나전자 기타 경영사항(특허권 취득)")]
        self.assertEqual([selection.past_score(item, "가나전자", set()) > 0 for item in found], [True, True, False])

    def test_past_news_prefers_the_stock_over_the_market_and_skips_repeats(self):
        found = [news("코스피 급락, 가나전자 3% 내려"), news("가나전자, 9천억 수주에 급등"), news("[특징주] 가나전자, 9천억 수주에 급등", "연합뉴스")]
        self.assertEqual([item["title"] for item in selection.pick_past(found, "가나전자", [], [], set(), 1)], ["가나전자, 9천억 수주에 급등"])
        self.assertEqual(len(selection.pick_past(found[1:], "가나전자", [], [], set(), 2)), 1)

    def test_writer_gets_every_near_month_and_one_item_a_quarter_before(self):
        months = {month: [{**news(f"{month} {score}", date=f"{month}-03"), "score": score} for score in scores] for month, scores in {"2025-01": [5], "2025-02": [8], "2025-04": [6], "2026-01": [7, 5]}.items()}
        self.assertEqual([item["title"] for item in selection.past_for_writer(months, "2026-01")], ["2025-02 8", "2025-04 6", "2026-01 7", "2026-01 5"])


class Facts(unittest.TestCase):
    def test_turns_are_set_beside_the_market(self):
        self.assertEqual(facts.turns_fact(SOURCE, SOURCE["longBars"], facts.YEAR_TURNS), "2026년 12월 1일 10,000원 → 2026년 12월 28일 15,400원(+54.0%, 같은 기간 코스피 +10.0%)")
        self.assertEqual(facts.five_year_window(SOURCE), [])

    def test_losses_are_named_instead_of_divided(self):
        self.assertEqual(facts.compared(10, -5), "흑자 전환")
        self.assertEqual(facts.compared(-10, -5), "적자 확대")
        self.assertEqual(facts.compared(107.4, 12.2), "8.8배")

    def test_shrinking_loss_is_not_called_profit(self):
        points = [quarter(2025, "11014", "-9000000000"), quarter(2026, "11014", "-1000000000")]
        shrinking = {**SOURCE, "quarters": {"series": [{"metric": "operating_income", "points": points}]}}
        self.assertEqual(facts.story_type(shrinking), "적자 속 기대로 오름")

    def test_type_joins_price_and_profit(self):
        self.assertEqual(facts.story_type(SOURCE), "숫자가 받쳐 주는 상승")
        self.assertEqual(facts.story_type({**SOURCE, "articles": []}), "뚜렷한 이야기 없음")


    def test_market_status_reaches_the_writer(self):
        halted = facts.build({**SOURCE, "status": ["거래정지"]})
        self.assertEqual((halted[0]["name"], halted[0]["text"]), ("지정 상태", "2026-12-30 기준 거래소 지정 상태: 거래정지"))
        self.assertNotIn("지정 상태", [fact["name"] for fact in facts.build({**SOURCE, "status": ["정상"]})])


class Checks(unittest.TestCase):
    def test_korean_amounts_are_read_as_one_number(self):
        self.assertEqual([entry["value"] for entry in checks.amounts("10조 1,102억원에서 1조 5,851억원")], [10.1102e12, 1.5851e12])
        self.assertEqual([entry["value"] for entry in checks.amounts("12만 5,000원")], [125000])

    def test_rounding_passes_and_invention_fails(self):
        self.assertEqual(checks.missing_numbers("9천억원 넘게 팔았고 107조원을 벌었습니다", "9천262억원 순매도, 107조4405억원"), [])
        self.assertEqual(checks.missing_numbers("영업이익이 37% 늘었습니다", "영업이익이 27% 늘었습니다"), ["37"])

    def test_dates_and_ordinals_are_not_amounts(self):
        self.assertEqual(checks.missing_numbers("2028년 3월 15일, 3분기 HBM 7세대 2027~2029년", ""), [])

    def test_trading_day_count_matches_day_count(self):
        self.assertEqual(checks.missing_numbers("90거래일 안에 45거래일 이상", "90일(매매거래일 기준) 이내 45일(매매거래일 기준) 이상"), [])
        self.assertEqual(checks.missing_numbers("80거래일 안에", "90일(매매거래일 기준) 이내"), ["80"])

    def test_describing_buyers_is_not_advice(self):
        self.assertIsNone(checks.ADVICE.search("저가 매수세가 들어왔습니다"))
        self.assertIsNotNone(checks.ADVICE.search("저가 매수할 때입니다"))

    def test_good_story_has_no_problem(self):
        self.assertEqual(checks.story_problems(STORY, SOURCE, facts.build(SOURCE)), [])

    def problems(self, **changes):
        scenes = [dict(scene) for scene in SCENES]
        scenes[1].update(changes)
        story = {**STORY, "yearScenes": scenes}
        return story, checks.story_problems(story, SOURCE, facts.build(SOURCE))

    def test_one_wrong_scene_takes_the_whole_flow_away(self):
        for changes in ({"from": "2026-12-31"}, {"from": "2026-12-03"}, {"title": "주가가 내렸습니다"}, {"happened": "9,999억원을 수주했습니다."}, {"sources": ["F1"]}):
            story, problems = self.problems(**changes)
            self.assertEqual({group for group, _, _ in problems}, {"yearScenes"}, changes)
            self.assertEqual(checks.without_failed(story, problems)["yearScenes"], [])

    def test_scene_change_starts_from_the_close_before_it(self):
        peak = [100, 110, 120, 130, 140, 150, 164, 200, 195, 190, 188, 186, 184, 182, 180]
        window = [[20261201 + index, close] for index, close in enumerate(peak)]
        scenes = [{**SCENES[0], "title": "처음입니다"}, {**SCENES[1], "from": "2026-12-08", "title": "주가가 떨어졌습니다"}]
        told = lambda: checks.scene_problems("yearScenes", scenes, window, checks.source_texts(SOURCE, []), checks.source_dates(SOURCE))
        self.assertEqual([index for _, index, text in told() if "방향" in text], [1])
        scenes[1]["title"] = "주가가 뛰었습니다"
        self.assertEqual([index for _, index, text in told() if "방향" in text], [])

    def test_wrong_question_is_left_out_alone(self):
        story = copy.deepcopy(STORY)
        story["questions"].append({**story["questions"][0], "unknown": "지금이 매수 기회입니다.", "sources": ["N9"]})
        problems = checks.story_problems(story, SOURCE, facts.build(SOURCE))
        self.assertEqual({(group, index) for group, index, _ in problems}, {("questions", 1)})
        kept = checks.without_failed(story, problems)
        self.assertEqual((len(kept["questions"]), len(kept["yearScenes"])), (1, 2))

    def test_first_scene_opens_on_the_first_trading_day(self):
        started = checks.with_window_starts({**STORY, "yearScenes": [{**SCENES[0], "from": "2026-11-20"}, SCENES[1]], "fiveYearScenes": SCENES}, SOURCE)
        self.assertEqual(([scene["from"] for scene in started["yearScenes"]], started["fiveYearScenes"]), (["2026-12-01", "2026-12-14"], []))


    def test_halted_stock_must_say_so_in_the_headline(self):
        halted = {**SOURCE, "status": ["거래정지"]}
        said = {**STORY, "lead": f"거래가 멈춰 있습니다. {STORY['lead']}"}
        self.assertEqual([group for group, _, _ in checks.story_problems(STORY, halted, facts.build(SOURCE))], ["headline"])
        self.assertEqual(checks.story_problems(said, halted, facts.build(SOURCE)), [])


class Writer(unittest.TestCase):
    def test_failed_story_is_written_once_more(self):
        wrong = copy.deepcopy(STORY)
        wrong["yearScenes"][0]["happened"] = "영업이익이 210조원입니다."
        replies, prompts = [wrong, STORY], []

        def asking(model, prompt):
            prompts.append(prompt)
            return replies.pop(0), {"usd": 0.1}

        result = writer.write_story(SOURCE, "시험", asking)
        self.assertIn("210조", prompts[1].split("[고칠 것]")[1])
        self.assertEqual((len(result["attempts"]), result["problems"]["final"], result["held"]), (2, [], False))

    def test_headline_that_stays_wrong_is_held(self):
        wrong = {**STORY, "lead": "영업이익이 210조원입니다."}
        self.assertTrue(writer.write_story(SOURCE, "시험", lambda model, prompt: (wrong, {"usd": 0.1}))["held"])


class Past(unittest.TestCase):
    def past_with_lost_bodies(self, lost):
        bars = [[20260100 + day, 100 + day] for day in range(1, 29)] + [[20260200 + day, 100 + day] for day in range(1, 29)]
        pages = lambda port, code, day, start, most: ([{**news(f"가나전자 {word} 수주", date=day), "id": f"{day}{word}"} for word in ("반도체 장비", "조선 기자재")], True)
        bodies = iter([None] * lost + ["본문"] * 100)
        borrowed = {name: value for name, value in vars(selection).items() if not name.startswith("_")}
        with mock.patch.multiple(remote_reader, create=True, **borrowed), mock.patch.object(remote_reader, "news_pages", pages), mock.patch.object(remote_reader, "body", lambda *_: next(bodies)):
            return remote_reader.past_news(8082, {"code": "000001", "name": "가나전자"}, bars, [], [], "2026-01", "2026-03-01", "2026-03-30")

    def test_many_lost_bodies_fail_the_stock_instead_of_being_kept_as_no_news(self):
        self.assertIsNone(self.past_with_lost_bodies(3))
        self.assertEqual(sorted(self.past_with_lost_bodies(1)), ["2026-01", "2026-02"])

    def test_story_written_in_the_old_shape_is_written_again(self):
        with tempfile.TemporaryDirectory() as kept:
            path = Path(kept) / "story.json"
            retrading_story.save(path, {"story": {"up": []}})
            self.assertIsNone(retrading_story.written(path))
        with self.assertRaises(stored_story.NotPublishable):
            stored_story.stored_story({"held": False, "code": "000001", "story": {"up": []}}, SOURCE)

    def test_kept_months_are_reused_and_old_ones_are_dropped(self):
        item = {**news("가나전자 수주", date="2026-11-03"), "score": 5}
        with tempfile.TemporaryDirectory() as kept, mock.patch.object(retrading_story, "KEPT", Path(kept)):
            retrading_story.save(retrading_story.past_path("000001"), {"through": "2026-10", "months": {"2021-11": [item], "2026-09": [{**item, "title": "지난 글"}]}})
            source = retrading_story.with_past({**SOURCE, "since": "2026-11-01", "past": {"2026-11": [item]}})
            self.assertEqual([found["title"] for found in source["past"]], ["지난 글", "가나전자 수주"])
            self.assertEqual((sorted(retrading_story.known_past("000001")["months"]), retrading_story.known_past("000001")["through"]), (["2026-09", "2026-11"], "2026-11"))


class Nightly(unittest.TestCase):
    GIVEN = argparse.Namespace(date="2026-12-30", financials="f", shared="s")

    EVENING = datetime(2026, 12, 30, 21, 0, tzinfo=retrading_story.KST)

    def update(self, unfinished=None, left_out=None, now=EVENING, missing=()):
        ran, told, rewritten = [], [], []

        def run(given, *words):
            ran.append(words)
            return (dict(unfinished or {}), list(missing)) if words[0] == "edit" else None

        def rewrite(seen, args):
            rewritten.append(seen)
            return left_out or {}, []

        with mock.patch.multiple(nightly, run=run, tell=told.append), mock.patch.multiple(nightly.story, WRITERS=1, rewrite=rewrite):
            nightly.update(self.GIVEN, lambda: now, nightly.end_of(self.EVENING))
        return ran, rewritten, told

    def test_reading_comes_before_editing(self):
        self.assertEqual([words[0] for words in self.update()[0]], ["read", "read-business", "read-news", "edit"])

    def test_held_and_old_stories_are_written_again_until_the_night_ends(self):
        unfinished = {"000001": ["1"], "000002": ["2"]}
        self.assertEqual(self.update(unfinished)[1], [{"000001": ["1"]}, {"000002": ["2"]}])
        self.assertEqual(self.update(unfinished, now=self.EVENING.replace(hour=23, minute=35))[1], [])
        self.assertIn("지난 글을 그대로 둡니다", self.update({"000001": ["1"]}, {"000001": "검사에 걸렸습니다"})[2][0])

    def test_the_night_ends_even_when_the_last_story_ran_past_midnight(self):
        self.assertEqual(self.update({"000001": ["1"]}, now=self.EVENING.replace(hour=23, minute=52))[1], [])
        self.assertEqual(self.update({"000001": ["1"]}, now=self.EVENING.replace(day=31, hour=0, minute=5))[1], [])

    def test_stories_that_got_no_answer_make_the_night_try_again(self):
        with self.assertRaises(SystemExit):
            self.update(missing=("가나전자",))

    def test_only_a_story_that_was_written_again_marks_its_facts_as_seen(self):
        put, args = [], argparse.Namespace(date="2026-12-30", model="m", shared="s")
        with tempfile.TemporaryDirectory() as kept, mock.patch.object(retrading_story, "KEPT", Path(kept)):
            def propose(chosen):
                retrading_story.save(retrading_story.story_path("2026-12-30", "000001", "m"), {"attempts": [{"input": 1, "output": 2, "usd": 0.1}, {"input": 1, "output": 2, "usd": 0.1}]})
                retrading_story.save(retrading_story.source_path("2026-12-30", "000003"), {"articles": [], "filings": []})

            with mock.patch.multiple(retrading_story, propose=propose, publishable=lambda day, codes, model: ([{"code": codes[0]}], []), send=mock.Mock(), server_facts=lambda request, sent: put.extend(sent)):
                left_out, missing = retrading_story.rewrite({"000001": ["1"], "000002": ["2"], "000003": ["3"]}, args)
        self.assertEqual([(one["code"], one["seen"], one["call"]["usd"], one["call"]["input"]) for one in put], [("000001", ["1"], 0.2, 2), ("000003", ["3"], 0, 0)])
        self.assertEqual((list(left_out), missing), (["000003"], ["000002"]))

    def test_a_failure_is_tried_again_and_told_once(self):
        told, at = [], datetime(2026, 12, 30, 21, 0, tzinfo=retrading_story.KST)
        with mock.patch.multiple(nightly, update=mock.Mock(side_effect=[SystemExit("서버"), OSError("서버"), OSError("서버"), None]), tell=told.append):
            nightly.keep_trying(self.GIVEN, clock=lambda: at, rest=lambda _: None)
        self.assertEqual(len(told), 1)
        with mock.patch.multiple(nightly, update=mock.Mock(side_effect=OSError("서버")), tell=told.append), self.assertRaises(SystemExit):
            nightly.keep_trying(self.GIVEN, clock=lambda: at.replace(hour=23, minute=35), rest=lambda _: None)


class Asking(unittest.TestCase):
    def test_todays_price_in_the_headline_is_refused(self):
        for lead in ("12월 30일 종가는 낮습니다.", "주가는 최고가보다 51.3% 낮습니다.", "주가가 최근 1년 최고보다 60.4% 낮아졌습니다.", "주가는 176,500원입니다."):
            self.assertTrue(checks.price_problem(lead), lead)
        self.assertEqual(checks.price_problem("영업이익은 1년 전보다 20% 늘었지만 주가는 힘을 쓰지 못했습니다."), [])

    def test_answer_date_must_be_ahead_and_quarter_must_be_readable(self):
        self.assertEqual(checks.question_problems({"due": "2027-01-31", "quarter": "2026Q4"}, "2026-12-30"), [])
        self.assertEqual(len(checks.question_problems({"due": "2026-12-23", "quarter": "4분기"}, "2026-12-30")), 2)
        self.assertEqual(len(checks.question_problems({"due": "1월 말", "quarter": ""}, "2026-12-30")), 1)

    def test_question_is_stored_with_what_answers_it(self):
        stored = stored_story.stored_question(STORY["questions"][0])
        self.assertEqual((stored["due"], stored["answeredBy"]), (None, {"year": 2026, "quarter": 4}))


class Filings(unittest.TestCase):
    def filing(self, number, title="신규시설투자등", body="투자금액 44,555,485,000원, 변경 전 28,480,000,000원. 종료일 2027.04.30"):
        return {"receiptNo": str(number), "code": "000001", "date": "20261209", "title": title, "body": body, "name": "가나전자"}

    def answer(self, number, line="공장 투자금 44,555,485,000원으로 늘림", evidence="투자금액 44,555,485,000원", weight="rewrite"):
        return {"no": number, "line": line, "evidence": evidence, "weight": weight}

    def read(self, filings, *replies):
        waiting, asked = list(replies), []

        def asking(model, prompt, instructions, schema):
            asked.append(prompt)
            return {"items": waiting.pop(0)}, {"input": 10, "output": 5, "usd": 0.01, "seconds": 1}

        batches = fact_reader.read_batch(filings, asking)
        return {fact["receiptNo"]: fact for batch in batches for fact in batch["facts"]}, batches, asked

    def test_line_is_shortened_after_it_is_checked_against_the_body(self):
        facts_read, _, asked = self.read([self.filing(1)], [self.answer(1)])
        self.assertEqual((facts_read["1"]["line"], facts_read["1"]["weight"], len(asked)), ("공장 투자금 446억원으로 늘림", "rewrite", 1))

    def test_invented_number_or_phrase_is_asked_again_and_then_held(self):
        wrong = [self.answer(1, line="공장 투자금 500억원"), self.answer(2), self.answer(3, evidence="없는 말")]
        facts_read, batches, asked = self.read([self.filing(1), self.filing(2), self.filing(3)], wrong, [self.answer(1), self.answer(2, evidence="또 없는 말")])
        self.assertEqual([facts_read[key]["line"] is None for key in "123"], [False, False, True])
        self.assertIn("본문에 없는 숫자", asked[1])
        self.assertEqual((len(batches), facts_read["3"]["problem"]), (2, "본문에 없는 근거 구절"))

    def test_missing_answer_is_held_and_grave_filings_are_always_a_rewrite(self):
        facts_read, _, _ = self.read([self.filing(1), self.filing(2, title="횡령ㆍ배임혐의발생")], [self.answer(2, weight="routine")], [])
        self.assertEqual((facts_read["1"]["problem"], facts_read["2"]["weight"]), ("답이 빠짐", "rewrite"))

    def test_a_day_that_is_not_in_the_body_is_refused(self):
        body = "주주총회일 5월 12일, 종료일 2027-02-15, 기한 '27.01.22, 오는 20일 이사회"
        self.assertEqual(checks.missing_dates("5월 12일 주주총회, 2월 15일 종료, 1월 22일 기한, 5월 20일 이사회", body), [])
        self.assertEqual(checks.missing_dates("3월 12일로 미룸", body), ["3월 12일"])
        facts_read, _, _ = self.read([self.filing(1)], [self.answer(1, line="종료일을 5월 30일로 미룸")], [self.answer(1)])
        self.assertIsNotNone(facts_read["1"]["line"])

    def test_one_unreadable_filing_does_not_hold_back_the_others(self):
        def asking(model, prompt, instructions, schema):
            if "(000001) 20261209 | 나쁜 공시" in prompt:
                raise fact_reader.writer.WriterFailed("실패")
            return {"items": [self.answer(number) for number in range(1, prompt.count("| ") + 1)]}, {"input": 1, "output": 1, "usd": 0.01}

        filings = [self.filing(number, title="나쁜 공시" if number == 3 else "신규시설투자등") for number in range(1, 14)]
        read = [fact["receiptNo"] for batches in fact_reader.read(filings, asking) for batch in batches for fact in batch["facts"]]
        self.assertEqual(sorted(read, key=int), [str(number) for number in range(1, 14) if number != 3])

    def test_sizes_are_written_short(self):
        for long, short in (("622,183,620,541원", "6,222억원"), ("7,874,048,000원", "78.7억원"), ("1,200,000,000,000원", "1.2조원"), ("3,533,488원", "3,533,488원"), ("20,000,000,000원", "200억원")):
            self.assertEqual(fact_reader.LONG_WON.sub(fact_reader.short_won, long), short)

    def test_amounts_that_would_look_the_same_stay_long(self):
        line = "배당금 1,712,345,000원에서 1,709,645,000원으로 정정"
        self.assertEqual(fact_reader.shortened(line), line)

    def test_read_filings_are_not_asked_again(self):
        with tempfile.TemporaryDirectory() as home:
            financials = Path(home) / "financials.db"
            with contextlib.closing(sqlite3.connect(financials)) as database:
                database.execute("CREATE TABLE notable_filings (receipt_no TEXT, stock_code TEXT, filed_on TEXT, title TEXT, body TEXT)")
                database.execute("CREATE TABLE market_disclosures (rcept_no TEXT, corp_name TEXT)")
                database.executemany("INSERT INTO notable_filings VALUES (?, '000001', ?, '제목', ?)", [("1", "20261208", "본문"), ("2", "20261209", "본문"), ("3", "20261210", None)])
                database.commit()
            self.assertEqual([filing["receiptNo"] for filing in remote_facts.pending(financials, home, 10)], ["2", "1"])
            _, batches, _ = self.read([{**self.filing(2), "receiptNo": "2"}], [self.answer(1)])
            self.assertEqual(remote_facts.put(home, batches), {"written": 1})
            self.assertEqual([filing["receiptNo"] for filing in remote_facts.pending(financials, home, 10)], ["1"])


class Business(unittest.TestCase):
    REPORT = {
        "code": "000001", "name": "가나전자", "receiptNo": "7", "year": 2026, "quarter": 3, "revenue": 1000e8, "revenueBefore": 800e8,
        "body": "(단위: 백만원)\n가전 | 60,000 | 50,000 | 70,000\n부품 | 40,000 | 30,000 | 45,000\n합계 | 100,000 | 80,000 | 115,000",
    }

    def answer(self, *parts, line="가전과 부품을 만들어 파는 회사입니다", basis="segment"):
        return {"line": line, "basis": basis, "parts": [dict(zip(("name", "about", "amount", "before"), part)) for part in parts]}

    def read(self, *replies):
        waiting, asked = list(replies), []

        def asking(model, prompt, instructions, schema):
            asked.append(prompt)
            return waiting.pop(0), {"input": 10, "output": 5, "usd": 0.01, "seconds": 1}

        return business_reader.read_one(self.REPORT, asking), asked

    def test_amounts_are_kept_in_won_only_when_they_add_up_to_the_reported_revenue(self):
        batch, asked = self.read(self.answer(("부품", "부속", "40,000", "30,000"), ("가전", "냉장고", "60,000", "50,000")))
        told = batch["business"]
        self.assertEqual([(part["name"], part["share"], part["amount"], part["before"]) for part in told["parts"]], [("가전", 0.6, 600e8, 500e8), ("부품", 0.4, 400e8, 300e8)])
        self.assertEqual((told["overlaps"], told["problem"], len(asked)), (False, None, 1))

    def test_a_whole_year_written_as_the_same_period_is_dropped(self):
        batch, _ = self.read(self.answer(("가전", "", "60,000", "70,000"), ("부품", "", "40,000", "45,000")))
        self.assertEqual([part["before"] for part in batch["business"]["parts"]], [None, None])

    def test_an_invented_or_partial_split_is_asked_again_and_then_hidden(self):
        batch, asked = self.read(self.answer(("가전", "", "61,234", "")), self.answer(("가전", "", "60,000", "")))
        self.assertIn("본문에 없는 금액 61,234", asked[1])
        self.assertEqual((batch["business"]["line"] is None, batch["business"]["parts"], batch["call"]["usd"]), (False, [], 0.02))
        self.assertIn("맞지 않음", batch["business"]["problem"])

    def test_one_part_that_is_nearly_everything_is_split_further_when_possible(self):
        batch, asked = self.read(self.answer(("전자", "", "100,000", "")), self.answer(("가전", "", "60,000", ""), ("부품", "", "40,000", ""), basis="product"))
        self.assertEqual((len(asked), batch["business"]["basis"], len(batch["business"]["parts"])), (2, "product", 2))
        batch, _ = self.read(self.answer(("전자", "", "100,000", "")), self.answer(basis="none"))
        self.assertEqual((batch["business"]["parts"], batch["business"]["basis"], batch["business"]["problem"]), ([], None, None))

    def test_a_line_with_an_unknown_number_or_ending_is_held(self):
        good = (("가전", "", "60,000", ""), ("부품", "", "40,000", ""))
        batch, _ = self.read(self.answer(*good, line="세계 1,234곳에 파는 회사입니다"), self.answer(*good, line="가전을 만들어 팝니다, 아주 많이"))
        self.assertIsNone(batch["business"]["line"])

    def test_told_companies_come_first_and_read_reports_are_not_asked_again(self):
        with tempfile.TemporaryDirectory() as home:
            home = Path(home)
            self.assertEqual(remote_facts.pending_businesses(home / "financials.db", home, 10), [])
            with contextlib.closing(sqlite3.connect(home / "financials.db")) as database:
                database.execute("CREATE TABLE securities (stock_code TEXT, body TEXT)")
                database.execute("CREATE TABLE business_reports (corp_code TEXT, receipt_no TEXT, business_year INTEGER, quarter INTEGER, revenue REAL, revenue_before REAL, body TEXT)")
                database.executemany("INSERT INTO securities VALUES (?, ?)", [(code, json.dumps({"company": {"corp_code": corp, "name": code}})) for code, corp in (("000001", "1"), ("000005", "1"), ("000002", "2"), ("000003", "3"))])
                database.executemany("INSERT INTO business_reports VALUES (?, ?, 2025, 4, 1.0, NULL, ?)", [("1", "7", "본문"), ("2", "8", "본문"), ("3", "9", None)])
                database.commit()
            remote_writer.store(home, [{"code": "000002", "date": "2026-12-20", "type": "유형", "model": "시험", "title": "제목"}])
            self.assertEqual([report["code"] for report in remote_facts.pending_businesses(home / "financials.db", home, 10)], ["000002", "000001"])
            batch, _ = self.read(self.answer(("가전", "", "60,000", ""), ("부품", "", "40,000", "")))
            remote_facts.put(home, [batch])
            self.assertEqual([report["code"] for report in remote_facts.pending_businesses(home / "financials.db", home, 10)], ["000002"])


class Wording(unittest.TestCase):
    def test_relative_years_and_broker_views_are_refused_but_the_company_itself_is_not(self):
        self.assertEqual(len(checks.wording_problems("하나증권은 내년 이익이 는다고 봅니다", "가나전자")), 2)
        self.assertEqual(checks.wording_problems("가나증권은 2027년에 합병할 계획입니다", "가나증권"), [])
        self.assertEqual(checks.wording_problems("목표주가를 올렸습니다", "가나전자"), ["증권사의 전망이나 의견 '목표주가'"])

    def test_a_short_flat_ending_joins_the_scene_before_it(self):
        bars = [[20261201 + index, 10000 + (index if index < 20 else 20) * 200] for index in range(28)]
        scene = lambda start, name: {"from": start, "name": name, "title": name, "happened": f"{name} 일.", "thought": name, "sources": [name]}
        story = {"yearScenes": [scene("2026-12-01", "가"), scene("2026-12-08", "나"), scene("2026-12-22", "다")]}
        joined = checks.without_flat_ending(story, {**SOURCE, "longBars": bars})["yearScenes"]
        self.assertEqual([(one["name"], one["happened"], one["sources"]) for one in joined][-1], ("나", "나 일. 다 일.", ["나", "다"]))
        rising = [[day, close + (index * 300 if index > 20 else 0)] for index, (day, close) in enumerate(bars)]
        self.assertEqual(len(checks.without_flat_ending(story, {**SOURCE, "longBars": rising})["yearScenes"]), 3)


class Editing(unittest.TestCase):
    def case(self, **changes):
        scenes = [{**SCENES[0], "from": "2026-12-01"}, {**SCENES[1], "from": "2026-12-08"}]
        question = {"title": "4분기 이익", "when": "1월 초", "due": "2027-01-10", "answeredBy": {"year": 2026, "quarter": 4}, "known": "3분기 영업이익은 107조원입니다.", "unknown": "4분기는 아직입니다.", "sources": ["N1"]}
        sources = [{"id": "N1", "kind": "article", "label": "기사", "date": "2026-12-02", "press": "이데일리", "article": None}, {"id": "N2", "kind": "article", "label": "수주", "date": "2026-12-15", "press": "이데일리", "article": None}]
        story = {"code": "000001", "name": "가나전자", "date": "2026-12-20", "type": "이익은 느는데 외면받음", "model": "시험", "title": STORY["title"], "lead": STORY["lead"], "why": STORY["why"], "yearScenes": scenes, "fiveYearScenes": [], "questions": [question], "sources": sources}
        fact = {"receiptNo": "7", "code": "000001", "date": "2026-12-22", "line": "미국 회사와 1,200억원 공급계약", "weight": "rewrite", "body": "계약금액 1,200억원, 상대 미국 회사, 종료일 2027-06-30"}
        return {"story": story, "date": "2026-12-28", "longBars": SOURCE["longBars"], "quarters": SOURCE["quarters"], "facts": [fact], "announced": [], "earnings": [], "articles": [], "seen": ["7"], **changes}

    def earnings(self):
        return [{"receiptNo": "8", "code": "000001", "date": "2026-12-24", "year": 2026, "quarter": 4, "operatingProfit": 110e12, "isPreliminary": True}]

    def edit(self, case, *replies):
        waiting, asked = list(replies), []

        def asking(model, prompt, instructions, schema):
            asked.append(prompt)
            return waiting.pop(0), {"input": 10, "output": 5, "usd": 0.01, "seconds": 1}

        return editor.edit(case, "시험", stored_story.stored_question, asking), asked

    def scene(self, **changes):
        return {"from": "2026-12-08", "name": "수주", "title": "이어서 미국에서도 계약했습니다", "happened": "1,200억원 공급계약을 맺었습니다.", "thought": "일감이 늘었다", "sources": ["N2", "E1"], **changes}

    def test_only_the_changed_part_is_replaced_and_its_source_is_added(self):
        case = self.case()
        result, _ = self.edit(case, {"changed": ["lastScene"], "lastScene": self.scene()})
        story = result["story"]
        self.assertEqual({name: story[name] for name in ("title", "lead", "why", "questions")}, {name: case["story"][name] for name in ("title", "lead", "why", "questions")})
        self.assertEqual((story["date"], story["yearScenes"][0], story["yearScenes"][1]["title"]), ("2026-12-28", case["story"]["yearScenes"][0], "이어서 미국에서도 계약했습니다"))
        self.assertEqual([source["id"] for source in story["sources"]], ["N1", "N2", "E1"])
        self.assertEqual(result["seen"], ["7"])

    def test_nothing_to_change_keeps_the_story_and_marks_the_fact_as_seen(self):
        result, asked = self.edit(self.case(), {"changed": []})
        self.assertEqual((result["story"], result["seen"], len(asked)), (None, ["7"], 1))

    def test_invented_number_is_asked_again_and_then_the_old_story_stays(self):
        wrong = {"changed": ["lastScene"], "lastScene": self.scene(happened="1,500억원 공급계약을 맺었습니다.")}
        fixed, asked = self.edit(self.case(), wrong, {"changed": ["lastScene"], "lastScene": self.scene()})
        self.assertIsNotNone(fixed["story"])
        self.assertIn("자료에 없는 숫자 1,500억", asked[1])
        held, _ = self.edit(self.case(), wrong, wrong)
        self.assertEqual((held["story"], held["changed"], held["call"]["usd"]), (None, [], 0.02))

    def test_earnings_must_change_the_headline_and_close_its_question(self):
        case = self.case(earnings=self.earnings(), announced=self.earnings(), facts=[])
        headline = {"title": "이익은 늘었습니다", "lead": "4분기 영업이익은 110조원입니다.", "why": "까닭은 자료에서 확인되지 않습니다."}
        result, asked = self.edit(case, {"changed": ["headline"], **headline}, {"changed": ["headline", "questions"], **headline, "questions": []})
        self.assertIn("2026년 4분기 110.0조원", asked[0])
        self.assertIn("이미 나온 실적을 묻는 질문", asked[1])
        self.assertEqual((result["story"]["lead"], result["story"]["questions"]), (headline["lead"], []))
        self.assertIn("제목과 설명: 새 실적이 나왔는데 고치지 않음", editor.edit_problems({"changed": ["questions"], "questions": []}, case, editor.new_facts(case)))

    def test_new_articles_and_filing_bodies_reach_the_writer_and_back_its_numbers(self):
        article = {"date": "2026-12-23", "title": "가나전자 증설", "press": "이데일리", "body": "공장에 3,400억원을 넣는다.", "article": None}
        reply = {"changed": ["lastScene"], "lastScene": self.scene(happened="3,400억원을 들여 공장을 늘립니다.", sources=["E2"])}
        result, asked = self.edit(self.case(articles=[article]), reply)
        self.assertEqual(result["problems"]["first"], [])
        self.assertIn("종료일 2027-06-30", asked[0])
        self.assertIn("지난 글 뒤 주가: 2026년 12월 20일", asked[0])

    def test_new_scene_needs_room_on_both_sides(self):
        case, added = self.case(), editor.new_facts(self.case())
        reply = lambda day: {"changed": ["newScene"], "newScene": self.scene(**{"from": day, "sources": ["E1"]})}
        self.assertEqual(editor.edit_problems(reply("2026-12-22"), case, added), [])
        self.assertTrue(editor.edit_problems(reply("2026-12-10"), case, added))
        self.assertTrue(editor.edit_problems(reply("2026-12-27"), case, added))

    def test_scenes_older_than_a_year_are_dropped_or_cut(self):
        days = ["2026-01-02", "2026-02-02", "2026-03-02", "2026-04-02"]
        scenes = [{"from": "2026-01-02"}, {"from": "2026-02-02"}, {"from": "2026-04-02"}]
        self.assertEqual([scene["from"] for scene in editor.inside_window(scenes, days, "2026-02-20")], ["2026-03-02", "2026-04-02"])

    def server(self, home, stories, facts, receipts=(), reports=False):
        (home / "shared" / "history").mkdir(parents=True)
        remote_writer.store(home / "shared", stories)
        remote_facts.put(home / "shared", [{"call": self.CALL, "facts": facts}])
        with contextlib.closing(sqlite3.connect(home / "shared" / "history" / "history.db")) as database:
            database.execute("CREATE TABLE daily_bars (symbol TEXT, venue INTEGER, day INTEGER, close INTEGER)")
            database.commit()
        with contextlib.closing(sqlite3.connect(home / "financials.db")) as database:
            database.execute("CREATE TABLE securities (stock_code TEXT, body TEXT)")
            database.execute("CREATE TABLE notable_filings (receipt_no TEXT, title TEXT, body TEXT)")
            database.executemany("INSERT INTO notable_filings VALUES (?, '제목', ?)", [("1", "본문"), ("2", None)])
            database.execute("CREATE TABLE company_disclosures (corp_code TEXT, disclosures TEXT)")
            filed = [{"rcept_no": "90", "rcept_dt": "20261224", "report_nm": "분기보고서 (2026.09)"}, {"rcept_no": "91", "rcept_dt": "20261224", "report_nm": "[기재정정]분기보고서 (2026.06)"}]
            database.execute("INSERT INTO company_disclosures VALUES ('9', ?)", (json.dumps(filed if reports else []),))
            database.execute("CREATE TABLE earnings_announcements (receipt_no TEXT, corp_code TEXT, announced_on TEXT, starts_on TEXT, ends_on TEXT, operating_profit REAL)")
            database.execute("INSERT INTO securities VALUES ('000001', ?)", (json.dumps({"company": {"corp_code": "9"}}),))
            database.executemany("INSERT INTO earnings_announcements VALUES (?, '9', '20261224', ?, '20261130', 1.0)", receipts)
            database.commit()

    CALL = {"task": "공시 읽기", "model": "시험", "input": 1, "output": 1, "usd": 0.1}

    def fact(self, receipt, code, date, weight="rewrite", line="일"):
        return {"receiptNo": receipt, "code": code, "date": date, "line": line, "evidence": line, "weight": weight, "problem": None}

    def waiting(self, home, announced=(), failing=(), reported=(), series=(), **request):
        def answers(port, path):
            code = path.split("/")[1]
            return None if code in failing else {"period": "Q", "series": list(series)} if "financials" in path else {"announcedProfits": list(announced), "quarters": list(reported), "restated": []}

        request = {"shared": "shared", "financials": "financials.db", "port": 1, "today": "2026-12-28", **request}
        sizes = lambda database, stocks, count, day: sorted((stock["code"] for stock in stocks), reverse=True)
        with mock.patch.multiple(remote_edits, create=True, largest_codes=sizes, api=answers, universe=lambda: [], retold=remote_reader.retold, articles_after=lambda *_: []):
            return list(remote_edits.waiting(request, home))

    def test_server_finds_only_stories_with_an_unseen_big_fact(self):
        with tempfile.TemporaryDirectory() as home:
            home, old = Path(home), self.case()["story"]
            facts = [self.fact("1", "000001", "20261222"), self.fact("2", "000001", "20261223", "listed"), self.fact("3", "000002", "20261222", "listed"), self.fact("4", "000003", "20261219")]
            self.server(home, [old, {**old, "code": "000002"}, {**old, "code": "000003"}], facts)
            found = self.waiting(home)
            self.assertEqual([(case["story"]["code"], [(item["receiptNo"], item["body"]) for item in case["facts"]]) for case in found], [("000001", [("1", "본문"), ("2", "")])])
            remote_facts.put(home / "shared", [{"call": self.CALL, "code": "000001", "seen": found[0]["seen"]}])
            self.assertEqual(self.waiting(home), [])

    def test_a_filing_on_the_day_of_the_story_and_one_without_a_line_are_still_found(self):
        with tempfile.TemporaryDirectory() as home:
            home = Path(home)
            self.server(home, [self.case()["story"]], [self.fact("1", "000001", "20261220", line=None)])
            self.assertEqual([item["line"] for item in self.waiting(home)[0]["facts"]], ["제목"])
            remote_facts.put(home / "shared", [{"call": self.CALL, "code": "000001", "seen": ["1"]}])
            self.assertEqual(self.waiting(home), [])

    def test_earnings_come_from_the_server_and_both_statements_are_marked_as_seen(self):
        with tempfile.TemporaryDirectory() as home:
            home = Path(home)
            self.server(home, [self.case()["story"]], [], [("5", "20260901"), ("6", "20260901"), ("7", "20261101")])
            consolidated = {"year": 2026, "quarter": 3, "announcedAt": "2026-12-24", "operatingProfit": 5.0, "receiptNo": "5"}
            case = self.waiting(home, [consolidated])[0]
            self.assertEqual([(item["quarter"], item["operatingProfit"], item["date"]) for item in case["earnings"]], [(3, 5.0, "2026-12-24")])
            self.assertEqual(case["seen"], ["5", "6"])

    def test_a_periodic_report_counts_only_without_earlier_earnings_and_once_its_profit_arrived(self):
        quarter = {"year": 2026, "quarter": 3, "disclosedAt": "2026-12-24"}
        series = [{"metric": "operating_income", "points": [{"businessYear": 2026, "reportCode": "11014", "status": "available", "value": 7.0}]}]
        with tempfile.TemporaryDirectory() as home:
            home = Path(home)
            self.server(home, [self.case()["story"]], [], reports=True)
            self.assertEqual(self.waiting(home, reported=[quarter]), [])
            case = self.waiting(home, reported=[quarter], series=series)[0]
            self.assertEqual([(item["quarter"], item["operatingProfit"], item["isPreliminary"]) for item in case["earnings"]], [(3, 7.0, False)])
            self.assertEqual(case["seen"], ["90"])
            self.assertNotIn("잠정", editor.earnings_line(case["earnings"][0]))

    def test_one_month_of_earnings_does_not_hide_the_quarterly_report(self):
        quarter = {"year": 2026, "quarter": 3, "disclosedAt": "2026-12-24"}
        series = [{"metric": "operating_income", "points": [{"businessYear": 2026, "reportCode": "11014", "status": "available", "value": 7.0}]}]
        for starts, found in (("20260901", ["90"]), ("20260701", [])):
            with tempfile.TemporaryDirectory() as home:
                home = Path(home)
                self.server(home, [self.case()["story"]], [], reports=True)
                with contextlib.closing(sqlite3.connect(home / "financials.db")) as database:
                    database.execute("INSERT INTO earnings_announcements VALUES ('5', '9', '20261215', ?, '20260930', 1.0)", (starts,))
                    database.commit()
                self.assertEqual([item["receiptNo"] for case in self.waiting(home, reported=[quarter], series=series) for item in case["earnings"]], found)

    def test_a_quarter_left_empty_by_a_later_report_stays_empty(self):
        empty = {"businessYear": 2026, "reportCode": "11011", "status": "not_calculable", "value": None}
        told = [{"year": 2026, "quarter": 4, "operatingProfit": 5.0}]
        points = lambda **extra: editor.with_earnings({"series": [{"metric": "operating_income", "points": [{**empty, **extra}]}]}, told)["series"][0]["points"]
        self.assertEqual((len(points(isRestated=True)), len(points())), (0, 1))

    def test_larger_companies_come_first(self):
        with tempfile.TemporaryDirectory() as home:
            home, old = Path(home), self.case()["story"]
            self.server(home, [old, {**old, "code": "000002"}], [self.fact("1", "000001", "20261222"), self.fact("8", "000002", "20261222")])
            self.assertEqual([case["story"]["code"] for case in self.waiting(home)], ["000002", "000001"])

    def test_big_news_reaches_the_editor_as_an_article_told_by_its_line(self):
        item = {"date": "2026-12-23", "seq": "5", "pressCode": "04", "categoryCode": "01", "title": "오전장 특징주", "pressName": "인포스탁"}
        receipt = "20261223:5:04:01:000001"
        story = self.case()["story"]
        long_body = "다른 회사 이야기. " * 300 + "가나전자는 허가를 신청했다."
        with mock.patch.multiple(remote_edits, create=True, ALIASES={}, ARTICLE_CHARS=1400, big_move_days=lambda _: set(), news_since=lambda *_: [item], explains=lambda *_: False, pick_articles=lambda items, *_: list(items), body=lambda *_: long_body):
            told = remote_edits.articles_after(1, story, [], "2026-12-28", [], [{"receiptNo": receipt, "line": "항암제 허가 신청"}])
            with mock.patch.multiple(remote_edits, create=True, NEAR_PAGES=3, news_since=lambda *_: [], news_pages=lambda *_: (None, False), body=lambda *_: None):
                unreached = remote_edits.articles_after(1, story, [], "2026-12-28", [], [{"receiptNo": receipt, "line": "항암제 허가 신청"}])
        self.assertEqual((told[0]["title"], told[0]["press"], "가나전자는 허가를" in told[0]["body"]), ("항암제 허가 신청", "인포스탁", True))
        self.assertEqual([(item["title"], item["body"], item["article"]["seq"]) for item in unreached], [("항암제 허가 신청", "항암제 허가 신청", "5")])

    def test_only_unread_company_news_after_the_story_is_read(self):
        detail = lambda number, reason, kind="infostock_featured": {"detail": {"detail_type": "news", "reason": reason, "source_kind": kind, "article_id": f"20261223:{number}:04:01", "article_title": "특징주"}}
        day = lambda date, *reasons: json.dumps({"date": date, "moves": [{"reasons": list(reasons)}]})
        with tempfile.TemporaryDirectory() as home:
            home = Path(home)
            self.server(home, [self.case()["story"]], [self.fact("20261223:1:04:01:000001", "000001", "20261223")])
            folder = home / "shared" / remote_news.HISTORY
            folder.mkdir()
            days = [day("20261218", detail(9, "지난 일")), day("20261223", detail(1, "읽은 일"), detail(2, "허가 신청"), detail(3, "공시", "exchange_disclosure")), day("20261224", detail(4, "허가 신청"))]
            (folder / "000001.jsonl").write_text("\n".join(days) + "\n")
            borrowed = {name: getattr(remote_edits, name) for name in ("opened", "latest_stories", "read_facts", "compact", "article_of", "about", "WHOLE_ARTICLE_CHARS")}
            with mock.patch.multiple(remote_news, create=True, datetime=remote_edits.datetime, body=lambda _, article, __: "가나전자 허가 신청" if article["date"] == "2026-12-23" else None, **borrowed), mock.patch.multiple(remote_edits, create=True, ARTICLE_CHARS=1400):
                found = list(remote_news.unread_news({"shared": "shared", "port": 1, "today": "2026-12-28", "most": 10}, home))
        self.assertEqual([item["receiptNo"] for item in found], ["20261223:2:04:01:000001"])
        self.assertIn(self.case()["story"]["title"], found[0]["told"])

    def test_one_failing_stock_or_an_old_story_does_not_stop_the_others(self):
        with tempfile.TemporaryDirectory() as home:
            home, old = Path(home), self.case()["story"]
            plain = {name: value for name, value in old.items() if name != "yearScenes"}
            self.server(home, [old, {**old, "code": "000002"}, {**old, "code": "000003"}], [self.fact("1", "000001", "20261222"), self.fact("8", "000002", "20261222"), self.fact("9", "000003", "20261222")])
            stories = remote_edits.latest_stories(home / "shared", "2026-12-28")
            with mock.patch.object(remote_edits, "latest_stories", return_value={**stories, "000002": {**plain, "code": "000002"}}):
                found = self.waiting(home, failing=("000001",))
            self.assertEqual([(case.get("isOld", False), "failed" in case, "story" in case) for case in found], [(False, False, True), (True, False, False), (False, True, False)])
            self.assertEqual(found[1]["seen"], ["8"])


class Publishing(unittest.TestCase):
    def source(self):
        coded = {"seq": "00012", "pressCode": "06", "categoryCode": "02"}
        return {**SOURCE, "articles": [{**item, **coded} for item in SOURCE["articles"]], "filings": [{**news("가나전자(주) 유상증자결정", "코스피공시"), **coded}], "past": [{**news("가나전자 공장 증설", date="2026-03-02"), **coded}]}

    def result(self, **changes):
        story = {**STORY, "yearScenes": [{**SCENES[0], "sources": ["P1", "N1"]}, {**SCENES[1], "sources": ["D1", "F1"]}], "questions": []}
        return {"code": "000001", "name": "가나전자", "date": "2026-12-30", "type": "숫자가 받쳐 주는 상승", "model": "시험", "held": False, "story": story, "facts": [{"id": "F1", "name": "주가", "text": "올랐다"}, {"id": "F2", "name": "수급", "text": "샀다"}], **changes}

    def test_story_keeps_only_cited_sources(self):
        stored = stored_story.stored_story(self.result(), self.source())
        self.assertEqual([(item["id"], item["kind"], item["label"]) for item in stored["sources"]], [("F1", "fact", "주가"), ("N1", "article", "가나전자 3분기 영업이익 107조원"), ("D1", "filing", "가나전자(주) 유상증자결정"), ("P1", "article", "가나전자 공장 증설")])
        self.assertIsNone(stored["sources"][0]["article"])
        self.assertEqual(stored["sources"][1]["article"], {"date": "2026-12-02", "seq": "00012", "pressCode": "06", "categoryCode": "02"})
        self.assertEqual(set(stored), {"code", "name", "date", "type", "model", "title", "lead", "why", "yearScenes", "fiveYearScenes", "questions", "sources"})

    def test_held_missing_and_unknown_source_stories_are_left_out(self):
        unknown = self.result()
        unknown["story"]["yearScenes"][0]["sources"] = ["N99"]
        saved = {"000001": self.result(), "000002": self.result(held=True), "000003": unknown}
        with tempfile.TemporaryDirectory() as kept, mock.patch.object(retrading_story, "KEPT", Path(kept)):
            for code, result in saved.items():
                retrading_story.save(retrading_story.story_path("2026-12-30", code, "m"), {**result, "code": code})
                retrading_story.save(retrading_story.source_path("2026-12-30", code), {**self.source(), "code": code})
            ready, left_out = retrading_story.publishable("2026-12-30", [*saved, "000004"], "m")
        self.assertEqual([story["code"] for story in ready], ["000001"])
        self.assertEqual([code for code, _ in left_out], ["000002", "000003", "000004"])

    def stored(self, code, date="2026-12-30", **changes):
        return {**stored_story.stored_story(self.result(), self.source()), "code": code, "date": date, **changes}

    def rows(self, shared, columns="code, date, title"):
        with contextlib.closing(sqlite3.connect(Path(shared) / "stock-stories" / "stories.db")) as database:
            return database.execute(f"SELECT {columns} FROM stories ORDER BY code, date").fetchall()

    def test_server_keeps_every_date_and_replaces_the_same_date(self):
        with tempfile.TemporaryDirectory() as shared:
            self.assertEqual(remote_writer.store(shared, [self.stored("000001"), self.stored("000002")]), {"written": 2})
            remote_writer.store(shared, [self.stored("000001", title="고친 글"), self.stored("000001", "2026-12-29", title="지난 글")])
            self.assertEqual(self.rows(shared), [("000001", "2026-12-29", "지난 글"), ("000001", "2026-12-30", "고친 글"), ("000002", "2026-12-30", "이익은 늘었습니다")])
            kind, model, body = self.rows(shared, "type, model, body")[0]
            self.assertEqual((kind, model), ("숫자가 받쳐 주는 상승", "시험"))
            self.assertEqual(set(json.loads(body)), {"name", "lead", "why", "yearScenes", "fiveYearScenes", "questions", "sources"})
            self.assertEqual([path.name for path in (Path(shared) / "stock-stories").iterdir()], ["stories.db"])

    def test_one_refused_story_leaves_the_server_as_it_was(self):
        mixed = [self.stored("000002"), self.stored("000003", "20261230")]
        with tempfile.TemporaryDirectory() as shared:
            with self.assertRaises(sqlite3.IntegrityError):
                remote_writer.store(shared, mixed)
            self.assertFalse((Path(shared) / "stock-stories" / "stories.db").exists())
            remote_writer.store(shared, [self.stored("000001")])
            with self.assertRaises(sqlite3.IntegrityError):
                remote_writer.store(shared, mixed)
            self.assertEqual([code for code, _, _ in self.rows(shared)], ["000001"])

    def test_another_schema_version_is_not_written(self):
        with tempfile.TemporaryDirectory() as shared:
            remote_writer.store(shared, [self.stored("000001")])
            with contextlib.closing(sqlite3.connect(Path(shared) / "stock-stories" / "stories.db")) as database:
                database.execute("PRAGMA user_version = 2")
            with self.assertRaises(SystemExit):
                remote_writer.store(shared, [self.stored("000002")])
            self.assertEqual(len(self.rows(shared)), 1)


if __name__ == "__main__":
    unittest.main()
