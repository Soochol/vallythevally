import copy
import unittest

import leading_sectors as leading

DATE = "20261229"


def bars(before, high, close, day=20261229):
    return [{"day": 20261228, "high": before * 100, "close": before * 100, "tradeAmount": 0}, {"day": day, "high": high * 100, "close": close * 100, "tradeAmount": 5_000_000_000}]


def day_with(traded=(), gainers=()):
    symbols = [{"code": code, "name": f"종목{code}"} for code in "ABCDE"]
    return {"symbols": symbols, "rankings": {"tradeAmount": {"rows": list(traded), "receivedAt": 2}, "gainers": {"rows": list(gainers), "receivedAt": 1}}}


def note(name="원전", **changes):
    stars = {key: {"met": key in ("recent", "settled"), "reason": "이유"} for key in leading.STARS}
    return {"name": name, "summary": "새 원전을 짓기로 해, 기자재 주문이 늘 수 있습니다", "article": {"press": "가나일보", "url": "https://news.example/1", "date": "2026-12-29"}, "stars": stars} | changes


HELD = {"date": DATE, "asOf": 1, "clusters": [{"name": "원전", "members": []}, {"name": "로봇", "members": []}]}


class ClusterTest(unittest.TestCase):
    def test_a_theme_leads_when_three_surged_half_are_firm_and_the_average_is_high(self):
        found = {code: bars(1000, 1080, 1050) for code in "ABC"} | {"D": bars(1000, 1079, 1079), "E": bars(1000, 1080, 1010)}
        themes = [{"name": "원전", "symbols": ["A", "B", "C", "D"]}, {"name": "로봇", "symbols": ["A", "B", "D"]}, {"name": "방산", "symbols": ["A", "B", "E"]}]
        clusters = leading.clusters_of(day_with(), themes, found, DATE, {})
        self.assertEqual([cluster["name"] for cluster in clusters], ["원전"])
        self.assertEqual([member["symbol"] for member in clusters[0]["members"]], ["D", "A", "B", "C"])

    def test_a_theme_that_led_during_the_day_stays_after_it_fades(self):
        found = {code: bars(1000, 1080, 990) for code in "ABC"}
        clusters = leading.clusters_of(day_with(), [{"name": "원전", "symbols": ["A", "B", "C"]}], found, DATE, {"원전": "새 원전 승인"})
        self.assertEqual([(cluster["name"], cluster["daytime"]) for cluster in clusters], [("원전", "새 원전 승인")])

    def test_the_ranking_price_sets_the_base_and_the_amount(self):
        gainer = {"code": "A", "price": 1200, "changeRate": 20.0, "figures": {"priceChange": 200}}
        traded = {"code": "A", "price": 1200, "changeRate": 20.0, "figures": {"tradeAmount": 90_000_000_000}}
        member = leading.member_of("A", "가", bars(999, 1250, 1190), {"A": traded}, {"A": gainer}, DATE)
        self.assertEqual((member["price"], member["changeRate"], member["highRate"], member["tradedMillionWon"]), (1200, 20.0, 25.0, 90_000))

    def test_a_stock_without_a_bar_today_is_left_out_and_a_day_without_bars_stops(self):
        self.assertIsNone(leading.member_of("A", "가", bars(1000, 1100, 1100, day=20261224), {}, {}, DATE))
        with self.assertRaises(leading.Refused):
            leading.clusters_of(day_with(), [{"name": "원전", "symbols": ["A"]}], {"A": bars(1000, 1100, 1100, day=20261224)}, DATE, {})


class SaveTest(unittest.TestCase):
    def refused(self, *notes):
        with self.assertRaises(leading.Refused):
            leading.leading_day(HELD, list(notes))

    def test_sectors_with_fewer_than_two_stars_are_left_out(self):
        weak = note("로봇")
        weak["stars"] = {key: {"met": key == "direct", "reason": "이유"} for key in leading.STARS}
        day = leading.leading_day(HELD, [note(), weak])
        self.assertEqual((day["date"], [sector["name"] for sector in day["sectors"]]), ("2026-12-29", ["원전"]))

    def test_an_old_story_is_kept_for_three_weeks_but_is_not_new_after_one(self):
        old = note(article=note()["article"] | {"date": "2026-12-21"})
        self.refused(old)
        old["stars"] = copy.deepcopy(old["stars"]) | {"recent": {"met": False, "reason": "1주가 지남"}, "direct": {"met": True, "reason": "이유"}}
        self.assertEqual(len(leading.leading_day(HELD, [old])["sectors"]), 1)
        self.refused(note(article=note()["article"] | {"date": "2026-12-07"}))
        self.refused(note(article=note()["article"] | {"date": "2026-12-30"}))

    def test_unknown_sectors_links_and_missing_answers_are_refused(self):
        self.refused(note("없는 테마"))
        self.refused(note(), note())
        self.refused(note(article=note()["article"] | {"url": "http://news.example/1"}))
        self.refused(note(summary=" "))
        self.refused(note(stars={"recent": {"met": True, "reason": "이유"}}))


if __name__ == "__main__":
    unittest.main()
