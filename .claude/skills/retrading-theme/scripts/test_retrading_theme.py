import argparse
from contextlib import contextmanager
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock
from urllib import error

import retrading_theme as review

WORDS = {"themes": {"원전": ["원전"], "로봇": ["로봇"], "로봇-대형주": ["로봇"], "유리기판": ["유리기판주"], "기판": ["기판주"]}, "watch": {"초전도체": ["초전도체"]}}


def stock(code, name, themes=(), listed="20200101"):
    return {"code": code, "name": name, "themes": list(themes), "listed": listed, "past": []}


def judged(stocks, articles, market=()):
    names = {held["name"]: {"code": held["code"]} for held in stocks} | {name: {"code": name} for name in market}
    held = {name: [{"at": at, "title": title} for at, title in rows] for name, rows in articles.items()}
    return review.judge({"date": "20261221", "candidates": stocks, "market": names}, {"freshFrom": "2026-11-23", "articles": held}, WORDS)


def ranking_row(code, change_rate, hundred_millions):
    return {"code": code, "changeRate": change_rate, "figures": {"tradeAmount": hundred_millions * 100_000_000}}


def change(action, theme, code):
    return {"action": action, "theme": theme, "code": code}


class CandidatesTest(unittest.TestCase):
    def test_either_ranking_is_enough_but_the_trade_amount_floor_always_applies(self):
        rows = [ranking_row("000010", -2.0, 900), ranking_row("000020", 1.0, 500), ranking_row("000030", 29.0, 100), ranking_row("000040", 30.0, 99)]
        gainers = sorted(rows, key=lambda row: -row["changeRate"])
        symbols = [{"code": row["code"], "name": row["code"], "marketCode": "0", "regDay": "20200101"} for row in rows]
        day = {"symbols": symbols, "rankings": {"tradeAmount": {"rows": rows}, "gainers": {"rows": gainers}}}
        with mock.patch.object(review, "RANK_LIMIT", 2):
            picked, _ = review.candidates(day, [], {})
        self.assertEqual([(held["code"], held["amountRank"], held["gainRank"], held["changeRate"]) for held in picked], [("000010", 1, None, -2.0), ("000020", 2, 3, 1.0), ("000030", 3, 2, 29.0)])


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

    def moves(self, rows, themes=("기판",), past=()):
        held = stock("1", "가나금속", themes) | {"past": list(past)}
        return [label for _, label, _ in judged([held], {"가나금속": rows})[0]]

    def test_a_held_stock_moves_only_after_the_story_has_moved(self):
        steady = [("2026-12-18", "가나금속 원전주 강세"), ("2026-12-10", "원전 테마 가나금속"), ("2026-12-04", "가나금속 원전 기대")]
        self.assertEqual(self.moves([*steady, ("2026-12-06", "가나금속 기판주")]), ["원전"])
        self.assertEqual(self.moves([*steady, ("2026-12-07", "가나금속 기판주")]), [])
        self.assertEqual(self.moves([*steady[:2], ("2026-12-18", "가나금속 원전 급등")]), [])

    def test_a_recently_placed_stock_or_a_theme_without_words_stays(self):
        steady = [("2026-12-18", "가나금속 원전주 강세"), ("2026-12-10", "원전 테마 가나금속"), ("2026-12-04", "가나금속 원전 기대")]
        placed = {"action": "add", "theme": "기판", "approved": True}
        self.assertEqual(self.moves(steady, past=[placed | {"date": "20261124"}]), [])
        self.assertEqual(self.moves(steady, past=[placed | {"date": "20261123"}]), ["원전"])
        self.assertEqual(self.moves(steady, themes=("플랫폼",)), [])

    def test_a_newly_listed_stock_moves_with_two_articles(self):
        self.assertEqual(self.moves([("2026-12-18", "가나금속 원전주"), ("2026-12-18", "원전 가나금속")], themes=("신규상장",)), ["원전"])

    def test_only_the_newest_theme_is_suggested(self):
        rows = {"가나금속": [("2026-12-18", "가나금속 원전주"), ("2026-12-04", "원전 가나금속"), ("2026-12-10", "가나금속 기판주"), ("2026-12-09", "기판주 가나금속")]}
        self.assertEqual([label for _, label, _ in judged([stock("1", "가나금속")], rows)[0]], ["원전"])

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


class SingleThemeTest(unittest.TestCase):
    themes = [{"name": "원전", "symbols": ["1"]}, {"name": "로봇", "symbols": ["2"]}]

    def moved(self):
        added = [proposed("add", "로봇", "1", "가"), proposed("new", "새것", "2", "나"), proposed("new", "새것", "3", "다"), proposed("hold", None, "4", "라")]
        return review.with_leaving(added, review.themes_by_stock(self.themes), {"1", "2"})

    def test_a_held_stock_is_not_moved_unless_named(self):
        with self.assertRaisesRegex(review.Refused, "--move"):
            review.with_leaving([proposed("add", "로봇", "1", "가")], {"1": ["원전"]}, set())
        self.assertEqual(len(review.with_leaving([proposed("add", "로봇", "1", "가")], {"1": ["신규상장"]}, set())), 2)

    def test_a_move_is_one_number_that_leaves_the_old_theme(self):
        groups = [[(item["action"], item["theme"], item["code"]) for item in group] for group in review.numbered({"items": self.moved()})]
        self.assertEqual(groups, [[("add", "로봇", "1"), ("remove", "원전", "1")], [("new", "새것", "2"), ("new", "새것", "3"), ("remove", "로봇", "2")]])
        self.assertEqual(self.moved()[-1]["action"], "hold")

    def test_undoing_a_move_returns_the_stock(self):
        undone = [(item["action"], item["theme"], item["code"]) for item in review.undo_items(self.moved()[:2])]
        self.assertEqual(undone, [("remove", "로봇", "1"), ("add", "원전", "1")])

    def test_two_themes_for_one_stock_are_refused(self):
        with self.assertRaisesRegex(review.Refused, "한 테마"):
            review.with_leaving([proposed("add", "로봇", "3", "다"), proposed("add", "원전", "3", "다")], {}, set())

    def test_a_second_theme_is_not_saved_without_leaving_the_first(self):
        self.assertIn("다른 테마", review.apply_refusal(self.themes, [change("add", "로봇", "1")]))
        self.assertIsNone(review.apply_refusal(self.themes, [change("add", "로봇", "1"), change("remove", "원전", "1")]))

    def test_duplicates_keep_the_theme_named_most_recently(self):
        index = review.word_index(WORDS)
        rows = [{"at": "2026-12-18", "title": "가 원전주"}, {"at": "2026-12-10", "title": "가 기판주"}, {"at": "2026-12-09", "title": "가 기판주 강세"}]
        self.assertEqual(review.theme_to_keep("가", ["기판", "원전"], rows, index, "2026-11-23")[0], "원전")
        self.assertIsNone(review.theme_to_keep("가", ["기판", "원전"], [], index, "2026-11-23")[0])
        self.assertEqual(review.theme_to_keep("가", ["신규상장", "원전"], [], index, "2026-11-23")[0], "원전")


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

    def test_link_source_filters_dirty_urls_and_cleans_valid_sources(self):
        invalid = [
            "not-a-dict",
            article("가", None),
            article("가", "https://news.example/1 2"),
            article("가", "https://news.example/1\x00"),
            article("가", "https://user@host/1"),
            article("가", "https://"),
            article("가", "https://exa<mple.com/1"),
            article("가", "https://exa%20mple.com/1"),
            article("가", "https://999.999.999.999/1"),
            article("가", "https://example.123/1"),
            article("가", "https://1.2.3.4.5/1"),
            article("가", "https://[::1%25eth0]/1"),
            article("가", "https://xn--invalid--/1"),
            article("가", "https://\u200b.com/1"),
            article("가", "https://\u00ad/1"),
            article("가", "HTTPS://news.example/1"),
            article("가", "https://news.example/1", press="언" * 41),
        ]
        self.assertIsNone(review.link_source(invalid))
        self.assertEqual(
            review.link_source([*invalid, article("가", "https://127.0.0.1/1", press="가나\x00일보\t")]),
            {"name": "가나 일보", "url": "https://127.0.0.1/1"},
        )
        self.assertEqual(
            review.link_source([article("가", "https://[::1]/1", press="다라\n뉴스")]),
            {"name": "다라 뉴스", "url": "https://[::1]/1"},
        )

    def test_catalog_reasons_sanitizes_text_caps_length_and_drops_bad_sources(self):
        long_reason = "가" * 205
        changes = [
            change("add", "원전", "000010") | {"reason": "   "},
            change("add", "원전", "000020") | {"reason": "\x00\t\n"},
            change("add", "원전", "000030") | {"reason": "원전\x00 수주\t확대", "source": {"name": "매체", "url": "http://news.example/1"}},
            change("new", "새것", "000040") | {"reason": long_reason, "source": {"name": "가나\x00일보", "url": "https://news.example/4"}},
            change("add", "로봇", "000050") | {"reason": "로봇 수주", "source": "bad-source"},
        ]
        reasons = review.catalog_reasons(changes)
        self.assertEqual([entry["symbol"] for entry in reasons], ["000030", "000040", "000050"])
        self.assertEqual(reasons[0], {"theme": "원전", "symbol": "000030", "reason": "원전 수주 확대"})
        self.assertEqual(len(reasons[1]["reason"]), review.REASON_CHARS)
        self.assertTrue(reasons[1]["reason"].endswith("…"))
        self.assertEqual(reasons[1]["source"], {"name": "가나 일보", "url": "https://news.example/4"})
        self.assertEqual(reasons[2], {"theme": "로봇", "symbol": "000050", "reason": "로봇 수주"})

    def test_reasons_by_name_strips_control_chars_and_refuses_control_only_input(self):
        self.assertEqual(review.reasons_by_name(["가=원전\x00기자재\t\n수주"]), {"가": "원전 기자재 수주"})
        with self.assertRaisesRegex(review.Refused, "200"):
            review.reasons_by_name(["가=\x00\t\n"])


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PublishFlowTest(unittest.TestCase):
    TOKEN = "test-catalog-token-0123456789abcdef"

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        self.reviews = self.root / "reviews"
        day = self.reviews / "2026-12-21-tikk-theme"
        day.mkdir(parents=True)
        (day / "theme-words.json").write_text(json.dumps({"themes": {"AI 반도체": ["AI반도체"]}, "watch": {}}, ensure_ascii=False), encoding="utf-8")
        (day / "candidates.json").write_text(
            json.dumps(
                {
                    "date": "20261221",
                    "candidates": [stock("042700", "한미반도체")],
                    "themes": ["AI 반도체"],
                    "held": {},
                    "market": {"한미반도체": {"code": "042700", "amountRank": 1, "gainRank": 1}},
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        (day / "news.json").write_text(
            json.dumps(
                {
                    "freshFrom": "2026-11-23",
                    "articles": {
                        "한미반도체": [
                            article("한미반도체 AI반도체 수주", "https://news.example/1", "가나일보"),
                            article("AI반도체 강세 한미반도체", "https://news.example/2", "가나일보"),
                        ]
                    },
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        self.test_themes = load_module("themes_test_fixture", review.REPO / "scripts" / "test-themes.py")

    @contextmanager
    def env_context(self):
        yield {**os.environ, "TIKK_API_CATALOG_TOKEN": self.TOKEN}

    def start_server(self):
        server = self.test_themes.FakeServer(catalog_token=self.TOKEN)
        self.addCleanup(server.stop)
        return server

    def test_propose_writes_reasons_without_opening_server_or_cli(self):
        with (
            mock.patch.object(review, "REVIEWS", self.reviews),
            mock.patch.object(review, "forwarded_env", side_effect=AssertionError("server opened")) as forwarded,
            mock.patch.object(review, "themes_json", side_effect=AssertionError("cli called")) as cli,
            mock.patch("builtins.print"),
        ):
            review.run_propose(argparse.Namespace(date="20261221", take="1", add=[], new=[], move=[], why=["한미반도체=HBM 본더 수주"]))
        forwarded.assert_not_called()
        cli.assert_not_called()
        proposals = list((self.reviews / "2026-12-21-tikk-theme").glob("proposal-*.json"))
        self.assertEqual(len(proposals), 1)
        saved = json.loads(proposals[0].read_text(encoding="utf-8"))
        self.assertEqual(len(saved["items"]), 1)
        item = saved["items"][0]
        self.assertEqual((item["code"], item["theme"], item["reason"], item["approved"]), ("042700", "AI 반도체", "HBM 본더 수주", False))
        self.assertEqual(item["source"], {"name": "가나일보", "url": "https://news.example/1"})

    def test_register_dry_run_skips_writes_and_live_publishes_loadable_reasons(self):
        server = self.start_server()
        server.seed(("AI 반도체", ["005930"]))
        server.seed_catalog(1, ("AI 반도체", ["005930"]))
        real_themes_json = review.themes_json
        calls = []
        loaded_reasons = []
        reason_paths = []

        def run_real_cli(env, *args):
            calls.append(args)
            if "--reasons" in args:
                path = Path(args[args.index("--reasons") + 1])
                reason_paths.append(path)
                loaded_reasons.append(self.test_themes.themes.load_reasons(path))
            return real_themes_json(env, "--url", server.url, *args)

        with (
            mock.patch.object(review, "REVIEWS", self.reviews),
            mock.patch.object(review, "forwarded_env", self.env_context),
            mock.patch.object(review, "themes_json", side_effect=run_real_cli),
            mock.patch.object(review, "server_takes_reasons", return_value=True),
            mock.patch("builtins.print"),
        ):
            review.run_register(argparse.Namespace(date="20261221", take="1", add=[], new=[], move=[], why=["한미반도체=HBM 본더 수주"], dry_run=True))
            self.assertEqual(server.puts, [])
            self.assertEqual(server.catalog_puts, [])
            self.assertFalse(any(args[:2] == ("catalog", "publish") for args in calls))

            review.run_register(argparse.Namespace(date="20261221", take="1", add=[], new=[], move=[], why=["한미반도체=HBM 본더 수주"], dry_run=False))

        expected = [{"theme": "AI 반도체", "symbol": "042700", "reason": "HBM 본더 수주", "source": {"name": "가나일보", "url": "https://news.example/1"}}]
        self.assertEqual(len(server.puts), 1)
        self.assertEqual(server.document["themes"][0]["symbols"], ["005930", "042700"])
        self.assertEqual(len(server.catalog_puts), 1)
        self.assertEqual(server.catalog_puts[0]["reasons"], expected)
        self.assertEqual(loaded_reasons, [expected])
        self.assertEqual(len(reason_paths), 1)
        self.assertFalse(reason_paths[0].exists())

    def test_publish_dry_run_sends_no_put_and_live_sends_reasons_and_cleans_temp_file(self):
        server = self.start_server()
        server.seed(("AI 반도체", ["005930", "042700"]))
        server.seed_catalog(1, ("AI 반도체", ["005930"]))
        proposal_path = self.root / "approved.json"
        proposal_path.write_text(
            json.dumps(
                {
                    "date": "20261221",
                    "items": [
                        {
                            "code": "042700",
                            "name": "한미반도체",
                            "action": "add",
                            "theme": "AI 반도체",
                            "reason": "HBM\x00 본더 수주",
                            "source": {"name": "가나\t일보", "url": "https://news.example/1"},
                            "approved": True,
                        }
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        real_themes_json = review.themes_json
        reason_paths = []

        def run_real_cli(env, *args):
            if "--reasons" in args:
                reason_paths.append(Path(args[args.index("--reasons") + 1]))
            return real_themes_json(env, "--url", server.url, *args)

        with (
            mock.patch.object(review, "forwarded_env", self.env_context),
            mock.patch.object(review, "themes_json", side_effect=run_real_cli),
            mock.patch.object(review, "server_takes_reasons", return_value=True),
            mock.patch("builtins.print"),
        ):
            review.run_publish(argparse.Namespace(proposal=[str(proposal_path)], note="12월 21일 테마", dry_run=True))
            self.assertEqual(server.catalog_puts, [])
            self.assertEqual(server.catalog["version"], 1)
            self.assertEqual(len(reason_paths), 1)
            self.assertFalse(reason_paths[0].exists())

            review.run_publish(argparse.Namespace(proposal=[str(proposal_path)], note="12월 21일 테마", dry_run=False))

        expected = [{"theme": "AI 반도체", "symbol": "042700", "reason": "HBM 본더 수주", "source": {"name": "가나 일보", "url": "https://news.example/1"}}]
        self.assertEqual(len(server.catalog_puts), 1)
        self.assertEqual(server.catalog_puts[0]["reasons"], expected)
        self.assertEqual(server.catalog["version"], 2)
        self.assertEqual(len(reason_paths), 2)
        self.assertFalse(reason_paths[1].exists())


class NewsTest(unittest.TestCase):
    FEED = "<rss><channel><item><title>가나금속 원전주 강세 - 가나일보</title><pubDate>Fri, 18 Dec 2026 01:00:00 GMT</pubDate><source>가나일보</source><link>https://news.example/1</link></item></channel></rss>"

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.partial = Path(folder.name) / "news-partial.json"
        sleeping = mock.patch.object(review.time, "sleep")
        self.sleep = sleeping.start()
        self.addCleanup(sleeping.stop)

    def reply(self, read):
        opened = mock.MagicMock()
        opened.__enter__.return_value.read.side_effect = [read]
        return opened

    def fetch(self, names, *replies):
        with mock.patch.object(review.request, "urlopen", side_effect=replies) as urlopen:
            try:
                return review.fetch_news(names, 28, self.partial), urlopen.call_count
            except review.Refused as refused:
                return str(refused), urlopen.call_count

    def test_a_slow_or_busy_reply_is_asked_again(self):
        busy = error.HTTPError("https://news.example", 503, "busy", {}, None)
        self.addCleanup(busy.close)
        found, asked = self.fetch(["가나금속"], self.reply(TimeoutError("read timed out")), busy, self.reply(self.FEED))
        self.assertEqual([held["title"] for held in found["가나금속"]], ["가나금속 원전주 강세"])
        self.assertEqual(asked, 3)

    def test_a_refused_request_is_not_repeated(self):
        refused = error.HTTPError("https://news.example", 403, "forbidden", {}, None)
        self.addCleanup(refused.close)
        message, asked = self.fetch(["가나금속"], refused)
        self.assertIn("0/1종목", message)
        self.assertEqual(asked, 1)

    def test_the_next_run_asks_only_for_what_is_missing(self):
        slow = [TimeoutError("read timed out")] * (len(review.NEWS_BACKOFF_SECS) + 1)
        message, _ = self.fetch(["가나금속", "다라봇"], self.reply(self.FEED), *slow)
        self.assertIn("1/2종목", message)
        found, asked = self.fetch(["가나금속", "다라봇"], self.reply(self.FEED))
        self.assertEqual((len(found["가나금속"]), found["다라봇"], asked), (1, [], 1))

    def test_news_received_over_an_hour_ago_is_asked_again(self):
        self.fetch(["가나금속"], self.reply(self.FEED))
        old = self.partial.stat().st_mtime - review.NEWS_RESUME_SECS - 1
        os.utime(self.partial, (old, old))
        self.assertEqual(self.fetch(["가나금속"], self.reply(self.FEED))[1], 1)


class QuietTest(unittest.TestCase):
    def peaks(self, *last, days=review.QUIET_DAYS):
        calm = {"high": 100, "close": 100, "tradeAmount": 1_000_000_000}
        return review.quiet_peaks([calm] * (days + 1 - len(last)) + [calm | bar for bar in last])

    def test_a_stock_with_neither_a_big_day_nor_a_big_rise_is_quiet(self):
        self.assertEqual(self.peaks({"high": 107, "tradeAmount": 9_900_000_000}), (9_900_000_000, (107 / 100 - 1) * 100))

    def test_one_big_day_or_one_big_rise_at_the_high_keeps_the_stock(self):
        self.assertIsNone(self.peaks({"tradeAmount": 10_000_000_000}))
        self.assertIsNone(self.peaks({"high": 109}))

    def test_days_before_the_window_do_not_count_and_a_new_stock_is_not_judged(self):
        big = {"high": 130, "close": 100, "tradeAmount": 50_000_000_000}
        calm = {"high": 100, "close": 100, "tradeAmount": 0}
        self.assertIsNotNone(review.quiet_peaks([big] + [calm] * review.QUIET_DAYS))
        self.assertIsNone(self.peaks(days=review.QUIET_DAYS - 1))

    def test_a_stock_is_not_asked_about_again_for_four_weeks(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(review, "REVIEWS", Path(folder)):
            for date, code in (("20261123", "1"), ("20261124", "2"), ("20261221", "3")):
                review.write_json(review.review_folder(date) / review.QUIET_PROPOSAL, {"date": date, "items": [{"code": code}]})
            self.assertEqual(review.asked_recently("20261221"), {"2"})


class StaleTest(unittest.TestCase):
    def test_themes_without_a_candidate_are_stale_unless_new(self):
        symbols = [{"code": code, "name": code, "marketCode": "0"} for code in ("000010", "000020")]
        rows = [ranking_row("000010", 3.0, 100), ranking_row("000020", -1.0, 99)]
        history = {"symbols": symbols, "days": {"20261221": {"tradeAmount": rows, "gainers": rows}}}
        themes = [{"name": "산것", "symbols": ["000010"]}, {"name": "식은것", "symbols": ["000020"]}, {"name": "새것", "symbols": ["000020"]}]
        self.assertEqual([theme["name"] for theme in review.stale_themes(themes, history, {"새것"})], ["식은것"])


class WordsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.path = self.home / "vally-data/tikk-theme/theme-words.json"
        for patch in (
            mock.patch.object(review, "server_host", return_value="server"),
            mock.patch.object(review, "ssh", side_effect=lambda host, *command: ["env", f"HOME={self.home}", *command]),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def run_words(self, *args):
        with mock.patch("builtins.print") as printed:
            parsed = review.parser().parse_args(["words", *args])
            parsed.run(parsed)
        return "\n".join(str(call.args[0]) for call in printed.call_args_list)

    def held(self):
        return json.loads(self.path.read_text())

    def test_a_missing_list_stops_instead_of_starting_empty(self):
        with self.assertRaisesRegex(review.Refused, "없습니다"):
            self.run_words("add", "원전", "SMR")
        self.assertFalse(self.path.exists())

    def test_words_are_added_removed_and_undone_on_the_server(self):
        review.save_words("", review.words_text(WORDS))
        self.assertEqual(self.held(), WORDS)
        self.run_words("add", "원전", "SMR", "원전")
        self.assertEqual(self.held()["themes"]["원전"], ["원전", "SMR"])
        self.run_words("remove", "원전", "SMR")
        self.assertEqual(self.held(), WORDS)
        self.run_words("undo")
        self.assertEqual(self.held()["themes"]["원전"], ["원전", "SMR"])

    def test_a_watched_theme_moves_with_its_words_once_it_is_ours(self):
        review.save_words("", review.words_text(WORDS))
        self.run_words("add", "초전도체", "LK-99")
        self.assertEqual(self.held()["themes"]["초전도체"], ["초전도체", "LK-99"])
        self.assertEqual(self.held()["watch"], {})

    def test_removing_without_words_or_the_last_word_drops_the_theme(self):
        review.save_words("", review.words_text(WORDS))
        self.run_words("remove", "원전")
        self.run_words("remove", "초전도체", "초전도체")
        self.assertNotIn("원전", self.held()["themes"])
        self.assertEqual(self.held()["watch"], {})

    def test_unknown_words_and_unchanged_lists_write_nothing(self):
        review.save_words("", review.words_text(WORDS))
        for args in (("remove", "원전", "SMR"), ("remove", "없는테마"), ("add", "새테마")):
            with self.assertRaises(review.Refused):
                self.run_words(*args)
        self.run_words("add", "원전", "원전")
        self.assertEqual(list((self.path.parent / "backups").iterdir()), [])

    def test_a_list_changed_in_between_is_not_overwritten(self):
        review.save_words("", review.words_text(WORDS))
        before = self.path.read_text()
        self.run_words("add", "원전", "SMR")
        with self.assertRaisesRegex(review.Refused, "바뀌었습니다"):
            review.save_words(before, review.words_text(WORDS))
        self.assertIn("SMR", self.held()["themes"]["원전"])

    def test_broken_lists_are_refused(self):
        for text in ("{", "[]", '{"themes": {}}', '{"themes": {"원전": []}, "watch": {}}', '{"themes": {"원전": [""]}, "watch": {}}'):
            with self.assertRaises(review.Refused):
                review.parse_words(text)

    def test_words_shared_by_themes_are_shown(self):
        review.save_words("", review.words_text(WORDS))
        self.assertIn("로봇: 로봇 | 로봇-대형주", self.run_words("show", "로봇"))


if __name__ == "__main__":
    unittest.main()
