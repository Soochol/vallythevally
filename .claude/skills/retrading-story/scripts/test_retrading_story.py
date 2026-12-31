import copy
import unittest

import checks
import facts
import selection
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
    "articles": [news("가나전자 3분기 영업이익 107조원", date="2026-12-02"), news("가나전자 수주 9,262억원"), news("가나전자 목표가 35만원")], "filings": [],
}
STORY = {
    "title": "이익은 늘었습니다", "lead": "3분기 영업이익은 107조원으로 1년 전의 8.8배입니다.", "headlineSources": ["F2"],
    "up": [{"title": "이익이 늘었다", "text": "3분기 영업이익이 107조원입니다.", "status": "확인됨", "sources": ["N1"]}],
    "down": [], "events": [{"date": "2026-12-02", "text": "실적을 냈습니다.", "direction": "up", "sources": ["N1"]}], "watch": [], "breaks": ["이익이 줄 때"],
}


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


class Facts(unittest.TestCase):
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

    def test_wrong_source_advice_and_closed_day_are_caught(self):
        story = copy.deepcopy(STORY)
        story["up"][0].update(text="지금이 매수 기회입니다.", sources=["N9"])
        story["events"][0]["date"] = "2026-12-31"
        problems = checks.story_problems(story, SOURCE, facts.build(SOURCE))
        self.assertEqual({(group, index) for group, index, _ in problems}, {("up", 0), ("events", 0)})
        self.assertEqual(checks.without_failed(story, problems)["up"], [])


class Writer(unittest.TestCase):
    def test_failed_story_is_written_once_more(self):
        wrong = copy.deepcopy(STORY)
        wrong["up"][0]["text"] = "영업이익이 210조원입니다."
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


if __name__ == "__main__":
    unittest.main()
