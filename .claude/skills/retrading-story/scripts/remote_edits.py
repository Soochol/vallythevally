import json
import pathlib
import sqlite3
import sys

LOCK_WAIT_SECONDS = 30
PAST_YEARS = 5
STORY_COLUMNS = ("code", "date", "type", "model", "title")
MOST_ARTICLES = 10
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


def earnings_receipts(financials):
    database = opened(financials)
    try:
        securities = [(code, json.loads(body)["company"]) for code, body in database.execute("SELECT stock_code, body FROM securities ORDER BY stock_code DESC")]
        corporations = {company["corp_code"]: code for code, company in securities if company}
        rows = database.execute("SELECT receipt_no, corp_code, announced_on, starts_on, ends_on FROM earnings_announcements WHERE operating_profit IS NOT NULL ORDER BY announced_on, receipt_no").fetchall()
    finally:
        database.close()
    found = []
    for receipt, corporation, announced, starts, ends in rows:
        months = (int(ends[:4]) - int(starts[:4])) * 12 + int(ends[4:6]) - int(starts[4:6]) + 1
        if corporation in corporations and months == 3:
            found.append({"receiptNo": receipt, "code": corporations[corporation], "date": dashed(announced)})
    return found


def article_key(item):
    return {key: item[key] for key in ARTICLE_KEY}


def articles_after(port, story, stocks, today, bars):
    code, name, move_days = story["code"], story["name"], big_move_days(bars)
    news = news_since(port, code, story["date"], today, move_days)
    if news is None:
        return None
    longer = [stock["name"] for stock in stocks if name in stock["name"] and stock["name"] != name]
    cited = [source["article"] for source in story["sources"]]
    picked = pick_articles([item for item in news if article_key(item) not in cited and explains(item, name, ALIASES.get(code, []), longer)], name, move_days)[-MOST_ARTICLES:]
    told = [{"date": item["date"], "title": item["title"], "press": item["pressName"], "body": body(port, item, ARTICLE_CHARS), "article": article_key(item)} for item in picked]
    return [item for item in told if item["body"]]


def figures_of(port, code):
    series, page = api(port, f"symbols/{code}/financials?period=Q"), api(port, f"symbols/{code}/company-figures")
    if series is None or page is None:
        return None
    return {"quarters": {"series": [entry for entry in series["series"] if entry["metric"] == "operating_income"]}, "announced": page["announcedProfits"]}


def closes(shared, code, first, last):
    database = opened(shared / "history" / "history.db")
    try:
        return database.execute("SELECT day, close / 100.0 FROM daily_bars WHERE symbol = ? AND venue = 0 AND day BETWEEN ? AND ? ORDER BY day", (code, first, last)).fetchall()
    finally:
        database.close()


def case_of(request, home, story, stocks, facts, receipts, seen):
    shared, financials, today, port = home / request["shared"], home / request["financials"], request["today"], request["port"]
    if not STORY_PARTS <= set(story):
        return {"failed": "옛 모양의 글이라 통째로 다시 써야 합니다"}
    figures = figures_of(port, story["code"])
    if figures is None:
        return {"failed": "실적을 받지 못했습니다"}
    dates = {item["receiptNo"]: item["date"] for item in receipts}
    earnings = [{**one, "date": dates[one["receiptNo"]]} for one in figures["announced"] if one["receiptNo"] in dates]
    if not any(item["receiptNo"] not in seen for item in [*earnings, *(fact for fact in facts if fact["weight"] == "rewrite")]):
        return None
    last = int(compact(today))
    bars = closes(shared, story["code"], last - PAST_YEARS * 10000, last)
    articles = articles_after(port, story, stocks, today, bars)
    if articles is None:
        return {"failed": "기사를 받지 못했습니다"}
    filings = filings_of(financials, [item["receiptNo"] for item in facts])
    told = [{**item, "line": item["line"] or filings[item["receiptNo"]]["title"], "body": filings.get(item["receiptNo"], {"body": ""})["body"]} for item in facts if item["line"] or item["receiptNo"] in filings]
    return {"story": story, "date": today, "longBars": bars, **figures, "articles": articles, "facts": told, "earnings": earnings, "seen": [item["receiptNo"] for item in [*receipts, *facts]]}


def waiting(request, home):
    stories = latest_stories(home / request["shared"], request["today"])
    facts, seen = read_facts(home / request["shared"])
    receipts = earnings_receipts(home / request["financials"])

    def ahead(item):
        told_on = stories[item["code"]]["date"] if item["code"] in stories else request["today"]
        return item["code"] in stories and item["date"] <= request["today"] and (item["date"] > told_on or item["date"] == told_on and item["receiptNo"] not in seen)

    facts, receipts = [item for item in facts if ahead(item)], [item for item in receipts if ahead(item)]
    due = {item["code"] for item in [*receipts, *(fact for fact in facts if fact["weight"] == "rewrite")] if item["receiptNo"] not in seen}
    codes = sorted(due & set(request["codes"]) if request.get("codes") else due)
    stocks = universe() if codes else []
    for code in codes:
        found = case_of(request, home, stories[code], stocks, [item for item in facts if item["code"] == code], [item for item in receipts if item["code"] == code], seen)
        if found is not None:
            yield {"name": stories[code]["name"], **found}


if __name__ == "__main__":
    for found in waiting(json.loads(sys.argv[1]), pathlib.Path.home()):
        print(json.dumps(found, ensure_ascii=False), flush=True)
