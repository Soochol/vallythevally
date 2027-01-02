import datetime
import json
import pathlib
import re
import sqlite3
import sys

LOCK_WAIT_SECONDS = 30
PAST_YEARS = 5
STORY_COLUMNS = ("code", "date", "type", "model", "title")
MOST_ARTICLES = 10
WHOLE_ARTICLE_CHARS = 30000
BEFORE_NAME_CHARS = 120
REPORT_DAYS = 30
PERIODIC = re.compile(r"(?:분기|반기|사업)보고서 \((\d{4})\.(\d{2})\)")
REPORT_QUARTERS = {"11013": 1, "11012": 2, "11014": 3, "11011": 4}
ARTICLE_KEY = ("date", "seq", "pressCode", "categoryCode")
STORY_PARTS = {"why", "yearScenes", "fiveYearScenes", "questions", "sources"}


def opened(path):
    return sqlite3.connect(f"file:{pathlib.Path(path)}?mode=ro", uri=True, timeout=LOCK_WAIT_SECONDS)


def compact(day):
    return day.replace("-", "")


def dashed(day):
    return f"{day[:4]}-{day[4:6]}-{day[6:]}"


def latest_stories(shared, today):
    database = opened(shared / "stock-stories" / "stories.db")
    try:
        rows = database.execute(f"SELECT {', '.join(STORY_COLUMNS)}, body, MAX(date) FROM stories WHERE date <= ? GROUP BY code", (today,)).fetchall()
    finally:
        database.close()
    return {row[0]: {**dict(zip(STORY_COLUMNS, row)), **json.loads(row[5])} for row in rows}


def filings_of(financials, receipts):
    database = opened(financials)
    try:
        rows = database.execute(f"SELECT receipt_no, title, body FROM notable_filings WHERE receipt_no IN ({', '.join('?' * len(receipts))})", receipts).fetchall()
    finally:
        database.close()
    return {receipt: {"title": title, "body": body or ""} for receipt, title, body in rows}


def read_facts(shared):
    path = shared / "stock-stories" / "facts.db"
    if not path.exists():
        return [], set()
    database = opened(path)
    try:
        rows = database.execute("SELECT receipt_no, code, date, line, weight FROM facts WHERE weight = 'rewrite' OR (line IS NOT NULL AND weight = 'listed') ORDER BY date, receipt_no").fetchall()
        seen = {receipt for (receipt,) in database.execute("SELECT receipt_no FROM seen")}
    finally:
        database.close()
    return [{"receiptNo": receipt, "code": code, "date": dashed(date), "line": line, "weight": weight} for receipt, code, date, line, weight in rows], seen


def corporations_of(database):
    securities = [(code, json.loads(body)["company"]) for code, body in database.execute("SELECT stock_code, body FROM securities ORDER BY stock_code DESC")]
    return {company["corp_code"]: code for code, company in securities if company}


def months_of(starts, ends):
    return (int(ends[:4]) - int(starts[:4])) * 12 + int(ends[4:6]) - int(starts[4:6]) + 1


def report_receipts(financials, today):
    first = (datetime.date.fromisoformat(today) - datetime.timedelta(days=REPORT_DAYS)).strftime("%Y%m%d")
    database = opened(financials)
    try:
        corporations = corporations_of(database)
        announced = {(corporation, ends[:6]) for corporation, starts, ends in database.execute("SELECT corp_code, starts_on, ends_on FROM earnings_announcements WHERE operating_profit IS NOT NULL") if months_of(starts, ends) == 3}
        rows = [(corporation, row) for corporation, rows in database.execute("SELECT corp_code, disclosures FROM company_disclosures") if corporation in corporations for row in json.loads(rows) if row["rcept_dt"] >= first]
    finally:
        database.close()
    found = []
    for corporation, row in rows:
        named = PERIODIC.fullmatch(row["report_nm"].strip())
        if named and (corporation, "".join(named.groups())) not in announced:
            found.append({"receiptNo": row["rcept_no"], "code": corporations[corporation], "date": dashed(row["rcept_dt"]), "isReport": True})
    return found


def earnings_receipts(financials):
    database = opened(financials)
    try:
        corporations = corporations_of(database)
        rows = database.execute("SELECT receipt_no, corp_code, announced_on, starts_on, ends_on FROM earnings_announcements WHERE operating_profit IS NOT NULL ORDER BY announced_on, receipt_no").fetchall()
    finally:
        database.close()
    found = []
    for receipt, corporation, announced, starts, ends in rows:
        if corporation in corporations and months_of(starts, ends) == 3:
            found.append({"receiptNo": receipt, "code": corporations[corporation], "date": dashed(announced), "isReport": False})
    return found


def article_key(item):
    return {key: item[key] for key in ARTICLE_KEY}


def article_of(receipt):
    day, *rest = receipt.split(":")
    return dict(zip(ARTICLE_KEY, (dashed(day), *rest)))


def is_news(fact):
    return ":" in fact["receiptNo"]


def about(text, name):
    at = text.find(name)
    start = max(0, at - BEFORE_NAME_CHARS) if at > ARTICLE_CHARS - BEFORE_NAME_CHARS else 0
    return text[start:start + ARTICLE_CHARS]


def key_of(item):
    return tuple(article_key(item).values())


def big_article(port, code, fact, news):
    wanted = article_of(fact["receiptNo"])
    same = lambda items: next((item for item in items or [] if key_of(item) == tuple(wanted.values())), None)
    found = same(news) or same(news_pages(port, code, wanted["date"], wanted["date"], NEAR_PAGES)[0])
    return {**wanted, "title": fact["line"], "pressName": found["pressName"] if found else "뉴스"}


def articles_after(port, story, stocks, today, bars, big_news):
    code, name, move_days = story["code"], story["name"], big_move_days(bars)
    news = news_since(port, code, story["date"], today, move_days)
    if news is None:
        return None
    longer = [stock["name"] for stock in stocks if name in stock["name"] and stock["name"] != name]
    cited = [source["article"] for source in story["sources"]]
    picked = pick_articles([item for item in news if article_key(item) not in cited and explains(item, name, ALIASES.get(code, []), longer)], name, move_days)[-MOST_ARTICLES:]
    big = [big_article(port, code, fact, news) for fact in big_news]
    lines = {key_of(item): item["title"] for item in big}
    told = [{"date": item["date"], "title": item["title"], "press": item["pressName"], "body": about(body(port, item, WHOLE_ARTICLE_CHARS) or lines.get(key_of(item), ""), name), "article": article_key(item)} for item in [*(item for item in picked if key_of(item) not in lines), *big]]
    return [item for item in told if item["body"]]


def figures_of(port, code):
    series, page = api(port, f"symbols/{code}/financials?period=Q"), api(port, f"symbols/{code}/company-figures")
    if series is None or page is None or "restated" not in page:
        return None
    series = retold(series, page["restated"])
    return {"quarters": {"series": [entry for entry in series["series"] if entry["metric"] == "operating_income"]}, "announced": page["announcedProfits"], "reported": page["quarters"]}


def closes(shared, code, first, last):
    database = opened(shared / "history" / "history.db")
    try:
        return database.execute("SELECT day, close / 100.0 FROM daily_bars WHERE symbol = ? AND venue = 0 AND day BETWEEN ? AND ? ORDER BY day", (code, first, last)).fetchall()
    finally:
        database.close()


def reported_earnings(receipts, figures):
    values = {(point["businessYear"], REPORT_QUARTERS[point["reportCode"]]): point["value"] for entry in figures["quarters"]["series"] for point in entry["points"] if point["status"] == "available"}
    found = []
    for item in receipts:
        quarter = next(((one["year"], one["quarter"]) for one in figures["reported"] if one["disclosedAt"] == item["date"]), None)
        if quarter in values:
            found.append({"receiptNo": item["receiptNo"], "date": item["date"], "year": quarter[0], "quarter": quarter[1], "operatingProfit": values[quarter], "isPreliminary": False})
    return found


def case_of(request, home, story, stocks, facts, receipts, seen):
    shared, financials, today, port = home / request["shared"], home / request["financials"], request["today"], request["port"]
    figures = figures_of(port, story["code"])
    if figures is None:
        return {"failed": "실적을 받지 못했습니다"}
    reported = reported_earnings([item for item in receipts if item["isReport"]], figures)
    dates = {item["receiptNo"]: item["date"] for item in receipts if not item["isReport"]}
    earnings = [{**one, "date": dates[one["receiptNo"]], "isPreliminary": True} for one in figures["announced"] if one["receiptNo"] in dates] + reported
    settled = [*dates, *(item["receiptNo"] for item in reported)]
    big_news = [item for item in facts if is_news(item) and item["weight"] == "rewrite"]
    filed = [item for item in facts if not is_news(item)]
    if not any(item["receiptNo"] not in seen for item in [*earnings, *(fact for fact in facts if fact["weight"] == "rewrite")]):
        return None
    now_seen = [*settled, *(item["receiptNo"] for item in facts)]
    if not STORY_PARTS <= set(story):
        return {"code": story["code"], "isOld": True, "seen": now_seen}
    last = int(compact(today))
    bars = closes(shared, story["code"], last - PAST_YEARS * 10000, last)
    articles = articles_after(port, story, stocks, today, bars, big_news)
    if articles is None:
        return {"failed": "기사를 받지 못했습니다"}
    filings = filings_of(financials, [item["receiptNo"] for item in filed])
    told = [{**item, "line": item["line"] or filings[item["receiptNo"]]["title"], "body": filings.get(item["receiptNo"], {"body": ""})["body"]} for item in filed if item["line"] or item["receiptNo"] in filings]
    return {"story": story, "date": today, "longBars": bars, **figures, "articles": articles, "facts": told, "earnings": earnings, "seen": now_seen}


def by_size(shared, codes, today):
    database = opened(shared / "history" / "history.db")
    try:
        return largest_codes(database, [{"code": code} for code in sorted(codes)], len(codes), int(compact(today)))
    finally:
        database.close()


def waiting(request, home):
    stories = latest_stories(home / request["shared"], request["today"])
    facts, seen = read_facts(home / request["shared"])
    receipts = earnings_receipts(home / request["financials"]) + report_receipts(home / request["financials"], request["today"])

    def ahead(item):
        told_on = stories[item["code"]]["date"] if item["code"] in stories else request["today"]
        return item["code"] in stories and item["date"] <= request["today"] and (item["date"] > told_on or item["date"] == told_on and item["receiptNo"] not in seen)

    facts, receipts = [item for item in facts if ahead(item)], [item for item in receipts if ahead(item)]
    due = {item["code"] for item in [*receipts, *(fact for fact in facts if fact["weight"] == "rewrite")] if item["receiptNo"] not in seen}
    codes = by_size(home / request["shared"], due & set(request["codes"]) if request.get("codes") else due, request["today"])
    stocks = universe() if codes else []
    for code in codes:
        found = case_of(request, home, stories[code], stocks, [item for item in facts if item["code"] == code], [item for item in receipts if item["code"] == code], seen)
        if found is not None:
            yield {"name": stories[code]["name"], **found}


if __name__ == "__main__":
    for found in waiting(json.loads(sys.argv[1]), pathlib.Path.home()):
        print(json.dumps(found, ensure_ascii=False), flush=True)
