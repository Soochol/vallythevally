import json
from pathlib import Path
import tempfile
import unittest

import sector_reasons as reasons

DAY = "2026-12-30"
ARTICLE = {"date": DAY, "time": "08:10:00", "seq": 7, "pressCode": "07", "categoryCode": "01", "pressName": "머니투데이", "title": "로봇전자, 정부 로봇 구매에 선정"}
SPENT = {"input": 1, "output": 1}


def sector(name, reason=None):
    return {"name": name, "reason": reason, "members": [{"symbol": "000001", "name": "로봇전자", "changeRate": 12.0}]}


class SectorReasonsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.shared, self.kept = Path(folder.name) / "shared", Path(folder.name) / "kept"
        self.items, self.prompts = [ARTICLE], []
        self.answer = {"common": True, "article": 1, "cause": "정부 로봇 구매"}
        reasons.replace_json(self.shared / "leading-sectors-intraday/20261230.json", {"sectors": [sector("로봇"), sector("원전", {"summary": "이미 있음"})]})

    def api(self, path, query):
        if path == "news":
            return {"items": self.items, "nextCursor": None}
        return {"bodyHtml": "<p>로봇전자가 정부 구매 사업에 선정됐다. 둘째 문장이다.</p>"}

    def ask(self, model, prompt, instructions, schema):
        self.prompts.append(json.loads(prompt))
        return self.answer, SPENT

    def run_at(self, hour):
        return reasons.find_reasons(self.shared, self.kept, DAY, hour, self.api, self.ask)

    def answers(self):
        return reasons.read_json(self.shared / "leading-sectors-answers/20261230.json", [])

    def test_only_a_sector_without_a_reason_is_asked_and_its_article_is_kept(self):
        self.assertEqual(self.run_at(8), 0)
        self.assertEqual([prompt["테마"] for prompt in self.prompts], ["로봇"])
        self.assertEqual(self.answers(), [{"sector": "로봇", "reason": {"summary": "정부 로봇 구매", "press": "머니투데이", "date": DAY, "article": {"kind": "news", "article": {"date": DAY, "seq": "7", "pressCode": "07", "categoryCode": "01"}}}}])

    def test_the_same_articles_are_not_asked_again_and_new_ones_wait_for_the_next_part_of_the_day(self):
        self.answer = {"common": False, "article": 0, "cause": ""}
        self.run_at(8)
        self.run_at(9)
        self.assertEqual(len(self.prompts), 1)
        self.items = [{**ARTICLE, "seq": 8}]
        self.run_at(8)
        self.assertEqual(len(self.prompts), 1)
        self.run_at(9)
        self.assertEqual((len(self.prompts), self.answers()), (2, []))

    def test_a_failed_sector_is_counted_and_asked_next_time(self):
        def broken(*_):
            raise reasons.writer.WriterFailed("끊김")

        self.assertEqual(reasons.find_reasons(self.shared, self.kept, DAY, 10, self.api, broken), 1)
        self.assertEqual(self.run_at(10), 0)
        self.assertEqual(len(self.answers()), 1)

    def test_an_answer_that_points_to_no_article_is_dropped(self):
        self.answer = {"common": True, "article": 9, "cause": "정부 로봇 구매"}
        self.run_at(10)
        self.assertEqual(self.answers(), [])


if __name__ == "__main__":
    unittest.main()
