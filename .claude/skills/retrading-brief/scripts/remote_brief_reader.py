import datetime
import json
import pathlib
import re
import sqlite3
import sys
import time
import urllib.parse
import urllib.request
from compression import zstd

PAGE_GAP_SECS = 1.0
MAX_PAGES_PER_DAY = 220
ARTICLE_CHARS = 2600
LONG_ARTICLE_CHARS = 5000
LONG_PRESS = "인포스탁"
HISTORY_DAYS = 16
REGULAR_OPEN = 540
REGULAR_END = 939
KST = datetime.timezone(datetime.timedelta(hours=9))
SHARED = pathlib.Path.home() / "vally-data/hoga/shared"
INDICES = {"kospi": "001", "kosdaq": "101"}


class Unready(Exception):
    pass


class Closed(Unready):
    pass


def clock(seconds):
    return datetime.datetime.fromtimestamp(seconds, KST).strftime("%H:%M")


def compact(day):
    return day.replace("-", "")


def dashed(day):
    text = str(day)
    return f"{text[:4]}-{text[4:6]}-{text[6:]}"


def api(port, path):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}", timeout=25) as reply:
                return json.loads(reply.read())
        except OSError:
            time.sleep(4 * (attempt + 1))
    return None


def plain(html):
    text = re.sub(r"(?is)<(style|script)[^>]*>.*?</\1>", " ", html)
    text = re.sub(r"(?i)<(?:br|/p|/tr|/div)[^>]*>", "\n", text)
    text = re.sub(r"<[^>]+>", " ", text)
    for mark, letter in (("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&amp;", "&")):
        text = text.replace(mark, letter)
    text = "".join(letter if letter == "\n" or ord(letter) >= 32 else " " for letter in text)
    return re.sub(r"\s*\n\s*", "\n", re.sub(r"[ \t]+", " ", text)).strip()


def shared_file(folder, day):
    path = SHARED / folder / f"{compact(day)}.json"
    return json.loads(path.read_text()) if path.exists() else None


def shared_lines(folder, day):
    path = SHARED / folder / f"{compact(day)}.jsonl"
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def calendar(day):
    paths = [path for path in sorted((SHARED / "market-calendar").glob("*.json")) if path.stem <= compact(day)]
    feeds = json.loads(paths[-1].read_text())["body"]["feeds"] if paths else []
    return [event for feed in feeds for event in feed["events"]]


def closed_reason(day, events):
    if datetime.date.fromisoformat(day).weekday() >= 5:
        return "주말입니다"
    closure = next((event for event in events if event["day"] == day and event["region"] == "korea" and event["kind"] == "closure"), None)
    return closure["name"] if closure else None


def decoded_minutes(blob):
    raw, position = zstd.decompress(blob[1:]), 0

    def number():
        nonlocal position
        value = shift = 0
        while True:
            byte = raw[position]
            position += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value

    def signed():
        value = number()
        return (value >> 1) ^ -(value & 1)

    count = number()
    minutes, now = [], 0
    for _ in range(count):
        now += number()
        minutes.append(now)
    opens = [signed() for _ in range(count)]
    closes = [signed() for _ in range(count)]
    above = [number() for _ in range(count)]
    bars, before = [], 0
    for index, minute in enumerate(minutes):
        opened = before + opens[index]
        before = opened + closes[index]
        bars.append((minute, opened / 100, (max(opened, before) + above[index]) / 100, before / 100))
    return bars


def stored_minutes(db, symbol, venue, day):
    row = db.execute("select body from minute_days where symbol=? and venue=? and day=?", (symbol, venue, day)).fetchone()
    return decoded_minutes(row[0]) if row else []


def live_minutes(day, wanted):
    found = {symbol: {} for symbol in wanted}
    for path in sorted((SHARED / "minute" / compact(day)).glob("*.jsonl")):
        with path.open() as lines:
            next(lines, None)
            for line in lines:
                symbol = line[11:line.find('"', 11)]
                if symbol not in found or ('"venue"' in line and '"venue":"krx"' not in line):
                    continue
                try:
                    bar = json.loads(line)
                except ValueError:
                    continue
                found[symbol][bar["minute"]] = (bar["minute"], bar["open"], bar["high"], bar["close"])
    return {symbol: [bars[minute] for minute in sorted(bars)] for symbol, bars in found.items()}


def day_row(day, bars):
    regular = [bar for bar in bars if REGULAR_OPEN <= bar[0] <= REGULAR_END]
    if not regular:
        return None
    return {"day": day, "close": regular[-1][3], "high": max(bar[2] for bar in regular), "evening": bars[-1][3], "last": bars[-1][0]}


def traded_days(db, until, inclusive):
    sign = "<=" if inclusive else "<"
    rows = db.execute(f"select day from minute_days where symbol='005930' and venue=0 and day{sign}? order by day desc limit ?", (until, HISTORY_DAYS)).fetchall()
    return [row[0] for row in rows][::-1]


def priced(db, codes, day, slot):
    number, days = int(compact(day)), traded_days(db, int(compact(day)), slot != "06")
    series = {code: [row for past in days if (row := day_row(past, stored_minutes(db, code, 0, past)))] for code in codes}
    index_minutes = {market: stored_minutes(db, f"IDX:{symbol}", 3, number) for market, symbol in INDICES.items()} if slot != "06" else {}
    if slot != "06" and number not in days:
        live = live_minutes(day, [*codes, *INDICES.values()])
        days = [*days, number][-HISTORY_DAYS:]
        for code in codes:
            if row := day_row(number, live[code]):
                series[code].append(row)
        index_minutes = {market: live[symbol] for market, symbol in INDICES.items()}
    path = {market: [(minute, close) for minute, _, _, close in bars if REGULAR_OPEN <= minute <= REGULAR_END] for market, bars in index_minutes.items()}
    return days, series, path


def news_between(port, day, first, last):
    found, cursor = [], f"{compact(day)}{last.replace(':', '')}009999999999"
    for _ in range(MAX_PAGES_PER_DAY):
        page = api(port, "news?" + urllib.parse.urlencode({"date": day, "cursor": cursor}))
        if page is None:
            raise Unready(f"{day} 뉴스를 받지 못했습니다")
        found += [item for item in page["items"] if item["date"] == day and first <= item["time"][:5] <= last]
        cursor = page.get("nextCursor")
        if not cursor or not page["items"] or page["items"][-1]["date"] != day or page["items"][-1]["time"][:5] < first:
            return found
        time.sleep(PAGE_GAP_SECS)
    raise Unready(f"{day} 뉴스가 너무 많아 다 받지 못했습니다")


def explained_moves(day, last):
    found = {}
    for event in shared_lines("move-reasons", day):
        if event["event"] != "reason_opened" or event["kind"] != "news" or clock(event["at"]) > last:
            continue
        detail = event["detail"]
        key = detail.get("article_id")
        if not key:
            continue
        written, sequence, press, category = key.split(":")
        item = found.setdefault(key, {"date": dashed(written), "seq": sequence, "pressCode": press, "categoryCode": category, "time": detail.get("article_time") or "", "pressName": detail.get("press") or "", "title": detail.get("article_title") or "", "moves": {}})
        item["moves"].setdefault(event["name"], round(event["change_pct"], 2))
    return list(found.values())


def with_moves(news, explained):
    moves = {(item["seq"], item["pressCode"]): item["moves"] for item in explained}
    listed = {(item["seq"], item["pressCode"]) for item in news}
    return [{**item, "moves": moves.get((item["seq"], item["pressCode"]), {})} for item in news] + [item for item in explained if (item["seq"], item["pressCode"]) not in listed]


def symbol_news(request):
    found = {}
    for code in request["symbols"]:
        page = api(request["port"], "news?" + urllib.parse.urlencode({"date": request["date"], "symbol": code}))
        found[code] = [item for item in (page or {"items": []})["items"] if item["date"] == request["date"] and item["time"][:5] <= request["last"]]
        time.sleep(PAGE_GAP_SECS)
    return {"bySymbol": found}


def investor_samples(day, last):
    found = {"kospi": [], "kosdaq": []}
    for sample in shared_lines("market-samples", day):
        value, at = sample["value"], clock(sample["at"])
        if value["kind"] == "investors" and "09:00" <= at <= last:
            found[sample["market"]].append([at, value["foreign_eok"], value["institution_eok"], value["individual_eok"]])
    return found


def overview(day):
    stored = shared_file("market-overview", day)
    if not stored:
        raise Unready(f"{day} 시장 자료가 없습니다")
    body = stored["body"]
    return {market: {"index": body[market]["index"]["index"]["value"], "investors": body[market]["index"]["investors"]["value"], "buying": body[market]["streaks"]["buying"].get("value") or {}} for market in INDICES}


def listed_names():
    rows = json.loads(sorted((SHARED / "symbols").glob("*.json"))[-1].read_text())["body"]["rows"]
    return {row["code"]: row["name"] for row in rows}


def overnight_news(port, since, day, last):
    first_day, first_time = since.split(" ")
    start, end = datetime.date.fromisoformat(first_day), datetime.date.fromisoformat(day)
    found = []
    for step in range((end - start).days + 1):
        current = (start + datetime.timedelta(days=step)).isoformat()
        found += news_between(port, current, first_time if current == first_day else "00:00", last if current == day else "23:59")
    return found


def collect(request):
    day, slot, port, last = request["date"], request["slot"], request["port"], request["last"]
    events = calendar(day)
    reason = closed_reason(day, events)
    if slot != "06" and reason:
        raise Closed(f"{day}은 거래일이 아닙니다: {reason}")
    db = sqlite3.connect(f"file:{SHARED / 'history/history.db'}?mode=ro", uri=True)
    themes = [{"name": theme["name"], "symbols": theme["symbols"]} for theme in json.loads((SHARED / "recommended-themes.json").read_text())["themes"]]
    codes = sorted({code for theme in themes for code in theme["symbols"]})
    days, series, index_path = priced(db, codes, day, slot)
    previous = dashed(days[-1] if slot == "06" else days[-2])
    names = listed_names()
    source = {
        "date": day, "slot": slot, "previous": previous, "days": days, "themes": themes, "calendar": events,
        "names": {code: names.get(code, code) for code in codes}, "series": series, "indexPath": index_path,
        "overview": {"previous": overview(previous)}, "closed": reason,
    }
    if slot == "06":
        source["news"] = overnight_news(port, max(f"{previous} 20:00", request.get("since", "")), day, last)
        return source
    source["overview"]["today"] = overview(day)
    if slot == "16":
        leaders = shared_file("market-net-leaders", day)
        news = [*news_between(port, day, "12:00", last), *news_between(port, day, "09:00", "11:59")]
        source.update(news=with_moves(news, explained_moves(day, last)), investorPath=investor_samples(day, "16:00"), leaders=leaders["body"]["boards"] if leaders else [])
        return source
    source["news"] = news_between(port, day, "15:30", last)
    return source


def article_bodies(request):
    bodies = []
    for item in request["articles"]:
        query = urllib.parse.urlencode({key: item[key] for key in ("date", "seq", "pressCode", "categoryCode")})
        reply = api(request["port"], "news/article?" + query)
        limit = LONG_ARTICLE_CHARS if item["pressName"] == LONG_PRESS else ARTICLE_CHARS
        bodies.append(plain(reply["bodyHtml"])[:limit] if reply else "")
        time.sleep(PAGE_GAP_SECS)
    return {"bodies": bodies}


def main():
    request = json.loads(sys.stdin.read())
    try:
        answer = article_bodies(request) if "articles" in request else symbol_news(request) if "symbols" in request else collect(request)
    except Unready as reason:
        answer = {"failed": str(reason), "closed": isinstance(reason, Closed)}
    print(json.dumps(answer, ensure_ascii=False))


if __name__ == "__main__":
    main()
