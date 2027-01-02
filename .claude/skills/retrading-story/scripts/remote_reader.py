import datetime
import json
import pathlib
import re
import sqlite3
import sys
import time
import urllib.parse
import urllib.request

PAGE_GAP_SECS = 1.05
WHOLE_NEWS_PAGES = 6
SPACED_NEWS_DAYS = 3
ARTICLE_CHARS = 1400
FILING_CHARS = 1600
PAST_CHARS = 700
PAST_YEARS = 5
MOST_LOST_BODIES = 2
NEAR_DAYS = 365
NEAR_PAGES = 3
TURNS = ((250, 0.1, 9), (None, 0.2, 9))
INDEX_SYMBOLS = {"kospi": "IDX:001", "kosdaq": "IDX:101"}
INDEX_VENUE = 3
REPORT_ORDER = {"11013": 1, "11012": 2, "11014": 3, "11011": 4}
BIG_MOVE_PERCENT = 4
DATA = pathlib.Path.home() / "vally-data/hoga"
SHARED = DATA / "shared"


def api(port, path):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}", timeout=25) as reply:
                return json.loads(reply.read())
        except OSError:
            time.sleep(3 * (attempt + 1))
    return None


def plain(html):
    text = re.sub(r"<style[\s\S]*?</style>|<[^>]+>|&nbsp;|\x07", " ", html)
    return re.sub(r"\s+", " ", text.replace("&amp;", "&")).strip()


def news_pages(port, code, date, start, most):
    found, cursor = [], None
    for _ in range(most):
        page = api(port, "news?" + urllib.parse.urlencode({"date": date, "symbol": code, **({"cursor": cursor} if cursor else {})}))
        time.sleep(PAGE_GAP_SECS)
        if page is None:
            return None, True
        found += page["items"]
        cursor = page.get("nextCursor")
        if not cursor or not page["items"] or page["items"][-1]["date"] < start:
            return found, True
    return found, False


def news_since(port, code, start, today, move_days):
    found, reached = news_pages(port, code, today, start, WHOLE_NEWS_PAGES)
    if found is None:
        return None
    if not reached:
        first, last = datetime.date.fromisoformat(start), datetime.date.fromisoformat(found[-1]["date"])
        spaced = {(last - datetime.timedelta(days=step)).isoformat() for step in range(0, (last - first).days + 1, SPACED_NEWS_DAYS)}
        for date in sorted(spaced | {day for day in move_days if start <= day < last.isoformat()}):
            more, _ = news_pages(port, code, date, date, 1)
            found += more or []
    return list({item["id"]: item for item in found if start <= item["date"] <= today}.values())


def body(port, item, limit):
    query = urllib.parse.urlencode({key: item[key] for key in ("date", "seq", "pressCode", "categoryCode")})
    reply = api(port, "news/article?" + query)
    time.sleep(PAGE_GAP_SECS)
    return plain(reply["bodyHtml"])[:limit] if reply else None


def big_move_days(bars):
    days = set()
    for before, after in zip(bars[-45:], bars[-44:]):
        if before[1] and abs(after[1] / before[1] - 1) * 100 >= BIG_MOVE_PERCENT:
            text = str(after[0])
            days.add(f"{text[:4]}-{text[4:6]}-{text[6:]}")
    return days


def iso(day):
    text = str(day)
    return f"{text[:4]}-{text[4:6]}-{text[6:]}"


def turning_days(bars):
    days = set()
    for count, smallest, most in TURNS:
        window = bars[-count:] if count else bars
        days |= {iso(window[index][0]) for index in turning_points([bar[1] for bar in window], smallest, most)}
    return days


def month_days(bars, month):
    days = [(iso(after[0]), abs(after[1] / before[1] - 1)) for before, after in zip(bars, bars[1:]) if before[1] and iso(after[0]).startswith(month)]
    return [day for day, _ in days], max(days, key=lambda day: day[1])[0] if days else None


def months_since(bars, first_month, last_month):
    return sorted({month for month in (iso(bar[0])[:7] for bar in bars) if first_month <= month <= last_month})


def past_news(port, stock, bars, aliases, longer, first_month, start, today):
    near = (datetime.date.fromisoformat(today) - datetime.timedelta(days=NEAR_DAYS)).isoformat()
    turns, found, lost = turning_days(bars), {}, 0
    for month in months_since(bars, first_month, start[:7]):
        days, biggest = month_days(bars, month)
        is_near = month >= near[:7]
        asked = {biggest} | {day for day in turns if day.startswith(month)}
        if is_near:
            asked |= {days[len(days) * part // NEAR_PAGES - 1] for part in range(1, NEAR_PAGES + 1)}
        items = {}
        for day in sorted(day for day in asked if day and day < start):
            page, _ = news_pages(port, stock["code"], day, day, 1)
            if page is None:
                return None
            items |= {item["id"]: item for item in page if item["date"].startswith(month) and item["date"] < start}
        picked = pick_past(items.values(), stock["name"], aliases, longer, turns | {biggest}, PAST_PER_NEAR_MONTH if is_near else PAST_PER_FAR_MONTH)
        for item in picked:
            item["body"] = body(port, item, PAST_CHARS)
        lost += sum(item["body"] is None for item in picked)
        if lost > MOST_LOST_BODIES:
            return None
        found[month] = [item for item in picked if item["body"]]
    return found


def universe():
    path = sorted((DATA / "universe").glob("*.json"))[-1]
    return [stock for stock in json.loads(path.read_text())["stocks"] if stock["kind"] == "common"]


def top_codes(db, stocks, count, day):
    amounts = dict(db.execute("select symbol, traded_won from daily_bars where venue=0 and day=(select max(day) from daily_bars where venue=0 and day<=?)", (day,)))
    codes = [stock["code"] for stock in stocks]
    return sorted(codes, key=lambda code: -(amounts.get(code) or 0))[:count]


def largest_codes(db, stocks, count, day):
    listing = json.loads(sorted((SHARED / "symbols").glob("*.json"))[-1].read_text())["body"]["rows"]
    shares = {row["code"]: int(row["listCount"]) for row in listing}
    closes = dict(db.execute("select symbol, close from daily_bars where venue=0 and day=(select max(day) from daily_bars where venue=0 and day<=?)", (day,)))
    codes = [stock["code"] for stock in stocks]
    return sorted(codes, key=lambda code: -shares.get(code, 0) * closes.get(code, 0))[:count]


def long_bars(db, symbol, venue, day):
    first = day - PAST_YEARS * 10000
    return db.execute("select day, close/100.0 from daily_bars where symbol=? and venue=? and day between ? and ? order by day", (symbol, venue, first, day)).fetchall()


def retold(series, restated):
    if series is None:
        return None
    later = {(one["metric"], one["year"], one["quarter"]): one["value"] for one in restated if (one["quarter"] is None) == (series["period"] == "Y")}

    def point_of(metric, point):
        key = (metric, point["businessYear"], REPORT_ORDER[point["reportCode"]] if series["period"] == "Q" else None)
        if key not in later or point["status"] != "available":
            return point
        return {**point, "isRestated": True, "value": later[key], "status": "available" if later[key] is not None else "not_calculable"}

    return {**series, "series": [{**entry, "points": [point_of(entry["metric"], point) for point in entry["points"]]} for entry in series["series"]]}


def collect(db, port, stock, stocks, themes, start, today, known_month):
    code, name, day = stock["code"], stock["name"], int(today.replace("-", ""))
    bars = db.execute("select day, close/100.0, traded_won from daily_bars where symbol=? and venue=0 and day<=? order by day desc limit 250", (code, day)).fetchall()[::-1]
    flows = db.execute("select day, side, individual, foreign_, institution from investor_days where symbol=? and venue=0 and unit=1 and day<=? order by day desc limit 122", (code, day)).fetchall()[::-1]
    foreign = db.execute("select day, weight_bp from foreign_days where symbol=? and day<=? order by day desc limit 61", (code, day)).fetchall()[::-1]
    move_days = big_move_days(bars)
    news = news_since(port, code, start, today, move_days)
    if news is None or not bars:
        return {"code": code, "name": name, "failed": "뉴스나 가격을 받지 못했습니다"}
    longer = [other["name"] for other in stocks if name in other["name"] and other["name"] != name]
    aliases = ALIASES.get(code, [])
    explaining = [item for item in news if explains(item, name, aliases, longer)]
    articles = pick_articles(explaining, name, move_days)
    filings = pick_filings([item for item in news if is_filing(item)])
    long = long_bars(db, code, 0, day)
    past = past_news(port, stock, long, aliases, longer, known_month or iso(long[0][0])[:7], start, today)
    if past is None:
        return {"code": code, "name": name, "failed": "지난 기사를 받지 못했습니다"}
    for item in articles:
        item["body"] = body(port, item, ARTICLE_CHARS)
    for item in filings:
        item["body"] = body(port, item, FILING_CHARS)
    named = {other["code"]: other["name"] for other in stocks}
    peers = []
    for theme in themes:
        if code in theme["symbols"]:
            for symbol in theme["symbols"]:
                closes = [row[0] for row in db.execute("select close from daily_bars where symbol=? and venue=0 and day<=? order by day desc limit 21", (symbol, day))]
                if len(closes) == 21 and closes[20]:
                    peers.append({"theme": theme["name"], "name": named.get(symbol, symbol), "change": (closes[0] / closes[20] - 1) * 100})
    restated = (api(port, f"symbols/{code}/company-figures") or {}).get("restated", [])
    reasons = SHARED / "move-reason-history" / f"{code}.jsonl"
    return {
        "code": code, "name": name, "market": stock["market"], "status": stock["status"], "date": today, "since": start,
        "longBars": long, "index": long_bars(db, INDEX_SYMBOLS[stock["market"]], INDEX_VENUE, day), "past": past,
        "bars": bars, "flows": flows, "foreign": foreign, "peers": peers,
        "fundamentals": api(port, f"symbols/{code}/fundamentals"),
        "quarters": retold(api(port, f"symbols/{code}/financials?period=Q"), restated),
        "years": retold(api(port, f"symbols/{code}/financials?period=Y"), restated),
        "reasons": [json.loads(line) for line in reasons.read_text().splitlines()] if reasons.exists() else [],
        "counts": {"all": len(news), "explaining": len(explaining), "filings": sum(is_filing(item) for item in news)},
        "articles": [item for item in articles if item["body"]], "filings": [item for item in filings if item["body"]],
    }


def main():
    request = json.loads(sys.argv[1])
    db = sqlite3.connect(f"file:{SHARED / 'history/history.db'}?mode=ro", uri=True)
    stocks = universe()
    by_key = {key: stock for stock in stocks for key in (stock["code"], stock["name"])}
    day = int(request["today"].replace("-", ""))
    if request.get("largest"):
        wanted = largest_codes(db, stocks, request["largest"], day)
    else:
        wanted = top_codes(db, stocks, request["top"], day) if request.get("top") else request["stocks"]
    if request.get("list"):
        print(json.dumps([{"code": by_key[key]["code"], "name": by_key[key]["name"]} if key in by_key else {"missing": key} for key in wanted], ensure_ascii=False))
        return
    themes = json.loads((SHARED / "recommended-themes.json").read_text())["themes"]
    for key in wanted:
        if key not in by_key:
            print(json.dumps({"code": key, "failed": "종목을 찾지 못했습니다"}, ensure_ascii=False), flush=True)
            continue
        print(json.dumps(collect(db, request["port"], by_key[key], stocks, themes, request["since"], request["today"], request.get("known", {}).get(key)), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
