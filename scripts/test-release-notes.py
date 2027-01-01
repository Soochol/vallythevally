import unittest

import release_notes

PULLS = [{"number": 7, "title": "feat(chart): 평단", "body": "차트에 평단 선"}]
GOOD = {"kind": "new", "title": "차트에 내 평단을 표시할 수 있습니다", "body": "차트 설정에서 켭니다.", "place": "window:chart", "pulls": [7]}


class Writing(unittest.TestCase):
    def test_a_new_feature_pops_up_and_a_fix_alone_does_not(self):
        self.assertTrue(release_notes.write(PULLS, lambda prompt: [GOOD])["big"])
        self.assertFalse(release_notes.write(PULLS, lambda prompt: [{**GOOD, "kind": "fixed"}])["big"])

    def test_wrong_words_lengths_places_and_sources_are_found(self):
        for wrong in ({"title": "키움 시세를 봅니다"}, {"title": "가" * 41}, {"body": "가" * 121}, {"body": "#3182에서 바꿈"}, {"place": "page:ops"}, {"pulls": [8]}, {"pulls": []}):
            self.assertEqual(len(release_notes.problems([{**GOOD, **wrong}], {7})), 1, wrong)
        self.assertEqual(release_notes.problems([GOOD], {7}), [])

    def test_a_wrong_answer_is_asked_again_once_then_given_up(self):
        answers = [[{**GOOD, "title": ""}], [GOOD]]
        self.assertEqual(release_notes.write(PULLS, lambda prompt: answers.pop(0))["items"][0]["title"], GOOD["title"])
        with self.assertRaises(release_notes.WriterFailed):
            release_notes.write(PULLS, lambda prompt: [{**GOOD, "title": ""}])

    def test_no_merged_change_asks_nothing(self):
        self.assertEqual(release_notes.write([], lambda prompt: self.fail("묻지 않는다"))["items"], [])


if __name__ == "__main__":
    unittest.main()
