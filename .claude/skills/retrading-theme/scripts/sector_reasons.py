import argparse
import html
import json
import os
from pathlib import Path
import re
import sys
import time
from datetime import date as calendar_date, datetime, timedelta
from urllib import parse, request

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE.parents[1] / "retrading-story/scripts"))

import writer
from retrading_story import KST, PREVIEW_PORT, SERVED_SHARED_DIR

MODEL = "claude-haiku-5-5"
PROMPT = HERE.parent / "sector-reason.md"
KEPT = Path.home() / ".local/state/vallythevally/sector-reasons"
SUMMARY_CHARS = 90
STRONGEST = 5
TITLES_PER_STOCK = 3
ARTICLES = 6
PAGES_PER_STOCK = 3
NEWS_DAYS = 14
THEMED_DAYS = 2
PAUSE_SECS = 1
ASKS_UNTIL = ((9, 1), (16, 3), (24, 5))
ARTICLE_KEYS = ("date", "seq", "pressCode", "categoryCode")
SKIP = re.compile(r"상위|시황|52주|신고가|신저가|변동성|거래량|현재 코스|[상하]한가 진입|기록중|폭 확대|증시요약|마감체크|수급포착|연속 상승|연속 하락|증시일정|특정증권등|순매수|급등락|베스트|상승세|하락세|급등 출발|급락 출발|[+-]\d+\.\d+%|지분|대량보유|담보|자사주|자기주식|소유상황|AI시그널|기술적 분석")
THEMED = re.compile(r"특징주|테마동향|특징 테마")
SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["common", "article", "cause"],
    "properties": {"common": {"type": "boolean"}, "article": {"type": "integer"}, "cause": {"type": "string"}},
}


def most_asks(hour):
    return next(asks for until, asks in ASKS_UNTIL if hour < until)


def news_api(path, query):
    time.sleep(PAUSE_SECS)
    with request.urlopen(f"http://127.0.0.1:{PREVIEW_PORT}/api/{path}?{parse.urlencode(query)}", timeout=25) as reply:
        return json.loads(reply.read())


def listed_news(api, symbol, day, oldest):
    query, items = {"date": day, "symbol": symbol}, []
    for _ in range(PAGES_PER_STOCK):
        page = api("news", query)
        items += page["items"]
        if not page.get("nextCursor") or not page["items"] or page["items"][-1]["date"] < oldest:
            break
        query["cursor"] = page["nextCursor"]
    return items


def told_about(api, member, day):
    since = calendar_date.fromisoformat(day)
    oldest, themed_since = ((since - timedelta(days=days)).isoformat() for days in (NEWS_DAYS, THEMED_DAYS))
    kept = []
    for item in listed_news(api, member["symbol"], day, oldest):
        title = html.unescape(item["title"])
        named = member["name"] in title
        themed = THEMED.search(title) and item["date"] >= themed_since
        if oldest <= item["date"] <= day and "공시" not in item["pressName"] and not SKIP.search(title) and (named or themed):
            kept.append({**item, "title": title, "named": named, "stock": member["name"]})
    return kept[:TITLES_PER_STOCK]


def article_id(article):
    return f"{article['date']}:{article['seq']}"


def strongest(sector):
    return sorted(sector["members"], key=lambda member: -member["changeRate"])[:STRONGEST]


def newest_articles(api, sector, day):
    found = {}
    for member in strongest(sector):
        for article in told_about(api, member, day):
            found.setdefault(article_id(article), article)
    return sorted(found.values(), key=lambda article: (article["date"], article["time"]), reverse=True)[:ARTICLES]


def opening(api, article):
    page = re.sub(r"<style[\s\S]*?</style>|<[^>]+>", " ", api("news/article", {key: article[key] for key in ARTICLE_KEYS})["bodyHtml"])
    text = re.sub(r"\s+", " ", html.unescape(page)).strip()
    if article["named"]:
        return " ".join(re.split(r"(?<=다\.)\s", text)[:2])[:220]
    at = text.find(article["stock"])
    return text[max(0, at - 120):at + 100] if at >= 0 else ""


def question(sector, articles):
    return json.dumps({
        "테마": sector["name"],
        "종목": [f"{member['name']} {member['changeRate']:+.1f}%" for member in strongest(sector)],
        "기사": [{"번호": number, "때": f"{article['date'][5:]} {article['time'][:5]}", "제목": article["title"], "앞부분": article["text"]} for number, article in enumerate(articles, 1)],
    }, ensure_ascii=False)


def reason_in(answer, articles):
    cause = answer["cause"].strip()[:SUMMARY_CHARS]
    if not answer["common"] or not cause or not 1 <= answer["article"] <= len(articles):
        return None
    article = articles[answer["article"] - 1]
    reference = {key: str(article[key]) for key in ARTICLE_KEYS}
    return {"summary": cause, "press": article["pressName"], "date": article["date"], "article": {"kind": "news", "article": reference}}


def read_json(path, missing):
    return json.loads(path.read_text()) if path.exists() else missing


def replace_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    draft = path.with_suffix(".json.next")
    draft.write_text(json.dumps(value, ensure_ascii=False))
    os.replace(draft, path)


def find_reason(sector, day, asked, api, ask):
    articles = newest_articles(api, sector, day)
    if {article_id(article) for article in articles} <= set(asked["seen"]):
        return None
    readable = [{**article, "text": text} for article in articles if (text := opening(api, article))]
    if not readable:
        return None
    answer, spent = ask(MODEL, question(sector, readable), PROMPT.read_text(), SCHEMA)
    asked["count"] += 1
    asked["seen"] = sorted({*asked["seen"], *map(article_id, articles)})
    reason = reason_in(answer, readable)
    print(f"{sector['name']}: {reason['summary'] if reason else '함께 오른 이유를 찾지 못함'} (읽음 {spent['input']:,} · 씀 {spent['output']:,})")
    return reason


def find_reasons(shared, kept, day, hour, api=news_api, ask=writer.ask):
    name = f"{day.replace('-', '')}.json"
    answers_path, asked_path = shared / "leading-sectors-answers" / name, kept / name
    asked, failures = read_json(asked_path, {}), 0
    for sector in read_json(shared / "leading-sectors-intraday" / name, {"sectors": []})["sectors"]:
        held = asked.setdefault(sector["name"], {"count": 0, "seen": []})
        if sector["reason"] is not None or held["count"] >= most_asks(hour):
            continue
        try:
            reason = find_reason(sector, day, held, api, ask)
        except (OSError, ValueError, KeyError, writer.WriterFailed, writer.subprocess.TimeoutExpired) as failure:
            failures += 1
            print(f"{sector['name']}: {type(failure).__name__}: {failure}", file=sys.stderr)
            continue
        if reason:
            others = [answer for answer in read_json(answers_path, []) if answer["sector"] != sector["name"]]
            replace_json(answers_path, [*others, {"sector": sector["name"], "reason": reason}])
        replace_json(asked_path, asked)
    return failures


def main():
    options = argparse.ArgumentParser(description="이유를 찾지 못한 장중 주도섹터의 이유를 키움 뉴스에서 찾는다")
    options.add_argument("--shared-dir", default=SERVED_SHARED_DIR)
    options.add_argument("--kept-dir", type=Path, default=KEPT)
    options.add_argument("--date", help="YYYY-MM-DD")
    args = options.parse_args()
    now = datetime.now(KST)
    return 1 if find_reasons(Path.home() / args.shared_dir, args.kept_dir, args.date or now.date().isoformat(), now.hour) else 0


if __name__ == "__main__":
    sys.exit(main())
