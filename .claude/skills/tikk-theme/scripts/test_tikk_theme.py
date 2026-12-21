import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import tikk_theme as review

WORDS = {"themes": {"원전": ["원전"], "로봇": ["로봇"], "로봇-대형주": ["로봇"], "유리기판": ["유리기판주"], "기판": ["기판주"]}, "watch": {"초전도체": ["초전도체"]}}


def stock(code, name, themes=(), listed="20200101"):
    return {"code": code, "name": name, "themes": list(themes), "listed": listed, "past": []}


def judged(stocks, articles, market=()):
    names = {held["name"]: {"code": held["code"]} for held in stocks} | {name: {"code": name} for name in market}
    held = {name: [{"at": at, "title": title} for at, title in rows] for name, rows in articles.items()}
    return review.judge({"date": "20261221", "candidates": stocks, "market": names}, {"freshFrom": "2026-11-23", "articles": held}, WORDS)


def change(action, theme, code):
    return {"action": action, "theme": theme, "code": code}


class JudgeTest(unittest.TestCase):
    def test_two_recent_articles_suggest_the_theme(self):
        adds, _, unclear, _ = judged([stock("1", "가나금속")], {"가나금속": [("2026-12-18", "가나금속 원전주 강세"), ("2026-12-04", "원전 테마 가나금속")]})
        self.assertEqual([(held["code"], label) for held, label, _ in adds], [("1", "원전")])
        self.assertEqual(unclear, [])

    def test_one_article_or_old_articles_need_judgment(self):
        adds, _, unclear, _ = judged([stock("1", "가나금속")], {"가나금속": [("2026-12-18", "가나금속 원전주"), ("2026-10-01", "가나금속 원전 수주")]})
        self.assertEqual(adds, [])
        self.assertEqual(len(unclear), 1)

    def test_a_word_shared_by_two_themes_is_a_choice_unless_one_already_holds_the_stock(self):
        rows = {"다라봇": [("2026-12-18", "다라봇 로봇주"), ("2026-12-17", "로봇 테마 다라봇")]}
        _, choices, _, _ = judged([stock("1", "다라봇")], rows)
        self.assertEqual(choices[0][1], ["로봇", "로봇-대형주"])
        adds, choices, _, _ = judged([stock("1", "다라봇", ["로봇"])], rows)
        self.assertEqual((adds, choices), ([], []))

    def test_a_longer_stock_name_or_longer_word_is_not_the_short_one(self):
        rows = {"브이엠": [("2026-12-18", "에이치브이엠 원전주"), ("2026-12-17", "에이치브이엠 원전 강세")]}
        self.assertEqual(judged([stock("1", "브이엠", ["기판"])], rows, ["에이치브이엠"])[0], [])
        rows = {"마바": [("2026-12-18", "마바 유리기판주"), ("2026-12-17", "유리기판주 마바 강세")]}
        self.assertEqual([label for _, label, _ in judged([stock("1", "마바")], rows)[0]], ["유리기판"])

    def test_words_without_our_theme_are_watched(self):
        watched = judged([stock("1", "사아")], {"사아": [("2026-12-18", "초전도체주 사아 상승")]})[3]
        self.assertEqual([held["code"] for held, _ in watched["초전도체"]], ["1"])


class PublishTest(unittest.TestCase):
    before = [{"name": "원전", "symbols": ["1"]}, {"name": "로봇", "symbols": ["2"]}]

    def test_only_approved_changes_are_published(self):
        now = [{"name": "원전", "symbols": ["1", "3"]}, {"name": "새것", "symbols": ["4"]}, {"name": "로봇", "symbols": ["2"]}]
        approved = [change("add", "원전", "3"), change("new", "새것", "4")]
        self.assertIsNone(review.publish_refusal(now, self.before, approved))
        self.assertIn("승인하지 않은", review.publish_refusal(now, self.before, approved[:1]))

    def test_unsaved_or_reordered_workspaces_are_refused(self):
        self.assertIn("저장되지", review.publish_refusal(self.before, self.before, [change("add", "원전", "3")]))
        self.assertIn("순서", review.publish_refusal(self.before[::-1], self.before, []))

    def test_an_approved_deletion_passes_and_an_unapproved_one_is_refused(self):
        now = self.before[:1]
        delete = {"action": "delete", "theme": "로봇", "code": None, "stocks": ["2"]}
        self.assertIsNone(review.publish_refusal(now, self.before, [delete]))
        self.assertIn("승인하지 않은", review.publish_refusal(now, self.before, []))
        self.assertIn("저장되지", review.publish_refusal(self.before, self.before, [delete]))


class DeleteTest(unittest.TestCase):
    themes = [{"name": "원전", "symbols": ["1"]}, {"name": "로봇", "symbols": ["2"]}]

    def test_a_theme_changed_after_approval_is_not_deleted(self):
        self.assertIsNone(review.apply_refusal(self.themes, [{"action": "delete", "theme": "로봇", "stocks": ["2"]}]))
        self.assertIn("바뀐", review.apply_refusal(self.themes, [{"action": "delete", "theme": "로봇", "stocks": ["2", "3"]}]))

    def test_adding_to_a_theme_being_deleted_or_missing_is_refused(self):
        delete = {"action": "delete", "theme": "로봇", "stocks": ["2"]}
        self.assertIn("지울 테마", review.apply_refusal(self.themes, [delete, change("add", "로봇", "3")]))
        self.assertIn("없는 테마", review.apply_refusal(self.themes, [change("add", "없음", "3")]))


class RegisterTest(unittest.TestCase):
    def test_stocks_already_in_the_theme_are_not_registered_again(self):
        themes = [{"name": "원전", "symbols": ["1"]}]
        items = [change("add", "원전", "1"), change("add", "원전", "2"), change("hold", None, "3")]
        self.assertEqual([item["code"] for item in review.only_new(items, themes)], ["2", "3"])

    def test_undo_removes_added_stocks_and_deletes_created_themes(self):
        changes = [change("add", "원전", "3") | {"name": "가"}, change("new", "새것", "4") | {"name": "나"}, change("new", "새것", "5") | {"name": "다"}]
        found = [(item["action"], item["theme"], item["code"], item.get("stocks")) for item in review.undo_items(changes)]
        self.assertEqual(found, [("delete", "새것", None, ["4", "5"]), ("remove", "원전", "3", None)])


def article(title, link="https://news.example/1", press="가나일보"):
    return {"at": "2026-12-18", "title": title, "press": press, "link": link}


def proposed(action, theme, code, name, *about):
    return review.proposal_item({"code": code, "name": name}, action, theme, list(about), list(about))


class ReasonTest(unittest.TestCase):
    def test_a_stock_reason_wins_over_the_theme_reason(self):
        items = [proposed("add", "원전", "1", "가"), proposed("add", "원전", "2", "나"), proposed("add", "로봇", "3", "다")]
        review.attach_reasons(items, ["원전=원전 기자재", "나=원전 정비", "3=로봇 = 감속기"])
        self.assertEqual([item["reason"] for item in items], ["원전 기자재", "원전 정비", "로봇 = 감속기"])

    def test_missing_unknown_and_long_reasons_are_refused(self):
        for texts, message in (([], "가"), (["가=사유", "라=사유"], "라"), (["가=" + "글" * 201], "200"), (["가= "], "200")):
            with self.assertRaisesRegex(review.Refused, message):
                review.attach_reasons([proposed("add", "원전", "1", "가")], texts)

    def test_stocks_sharing_a_theme_reason_share_the_article_naming_most_of_them(self):
        items = [proposed("new", "새것", "1", "가나", article("가나 상승")), proposed("new", "새것", "2", "다라", article("가나·다라 상승", "https://news.example/2")), proposed("new", "새것", "3", "마바")]
        review.attach_reasons(items, ["새것=함께 상승"])
        self.assertEqual({item["source"]["url"] for item in items}, {"https://news.example/2"})

    def test_only_articles_about_the_theme_become_the_source(self):
        about = review.articles_about("가나", {"원전"}, [article("가나 신제품"), article("가나 원전주", "https://news.example/2"), article("큰가나 원전주")], ["가나", "큰가나"], WORDS)
        self.assertEqual([held["link"] for held in about], ["https://news.example/2"])

    def test_links_the_server_refuses_are_skipped(self):
        refused = [article("가", "http://news.example/1"), article("가", "https://news.example/" + "a" * 512), article("가", press="")]
        self.assertIsNone(review.link_source(refused))
        self.assertEqual(review.link_source([*refused, article("가")]), {"name": "가나일보", "url": "https://news.example/1"})

    def test_reasons_are_sent_once_for_added_stocks_in_the_shape_the_cli_reads(self):
        added = proposed("add", "원전", "000010", "가", article("가 원전주"))
        review.attach_reasons([added], ["가=원전 기자재"])
        reasons = review.catalog_reasons([added, added, change("remove", "로봇", "000020"), change("add", "로봇", "000030")])
        self.assertEqual([(entry["symbol"], entry["reason"]) for entry in reasons], [("000010", "원전 기자재")])
        spec = importlib.util.spec_from_file_location("themes_cli", review.THEMES_CLI)
        cli = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cli)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "reasons.json"
            path.write_text(json.dumps(reasons), encoding="utf-8")
            self.assertEqual(cli.load_reasons(path), reasons)

    def test_a_server_without_reasons_still_gets_the_themes(self):
        for takes, sent in ((True, True), (False, False)):
            with mock.patch.object(review, "server_takes_reasons", return_value=takes), mock.patch.object(review, "themes_json") as cli, mock.patch("builtins.print"):
                review.publish_catalog({}, "메모", [{"theme": "원전"}], [])
            self.assertEqual("--reasons" in cli.call_args.args, sent)


class StaleTest(unittest.TestCase):
    def test_themes_without_a_candidate_are_stale_unless_new(self):
        symbols = [{"code": code, "name": code, "marketCode": "0"} for code in ("000010", "000020")]
        rows = [{"code": "000010", "changeRate": 3.0}, {"code": "000020", "changeRate": -1.0}]
        history = {"symbols": symbols, "days": {"20261221": {"tradeAmount": rows, "gainers": rows}}}
        themes = [{"name": "산것", "symbols": ["000010"]}, {"name": "식은것", "symbols": ["000020"]}, {"name": "새것", "symbols": ["000020"]}]
        self.assertEqual([theme["name"] for theme in review.stale_themes(themes, history, {"새것"})], ["식은것"])


if __name__ == "__main__":
    unittest.main()
