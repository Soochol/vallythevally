import datetime
import re
import statistics

import brief_facts
from us_market import FIXED_SECTORS

KST = datetime.timezone(datetime.timedelta(hours=9))
GAUGES = [
    ("S&P500", "S&P500", "index"), ("나스닥", "나스닥", "index"), ("다우", "다우", "index"), ("필라델피아 반도체지수", "반도체지수", "index"),
    ("미국 10년 금리", "미국 10년 금리", "yield"), ("원/달러", "원/달러", "won"), ("WTI", "유가(WTI)", "dollar"),
]
CLOSURE = re.compile(r"휴장 \((.+)\)")
STREAK_THEMES = 6
TURNED_THEMES = 4
STREAK_DAYS = 10
BUYING_STOCKS = 5


class NotPublishable(ValueError):
    pass


def rounded(value):
    return None if value is None else round(value, 2)


def cited(result, identifiers):
    return [identifier for identifier in dict.fromkeys(identifiers) if identifier in result["articles"]]


def sentence(result, item):
    return {"text": item["text"], "sources": cited(result, item["sources"])}


def news(result, items):
    return [{"text": item["text"], "theme": item.get("theme"), "source": item["source"]} for item in items]


def sources(result):
    return [
        {
            "id": identifier, "label": item["title"], "date": item["date"], "time": item["time"][:5], "press": item["pressName"],
            "article": {"date": item["date"], "seq": item["seq"], "pressCode": item["pressCode"], "categoryCode": item["categoryCode"]},
        }
        for identifier, item in result["articles"].items()
    ]


def time_text(timing):
    if timing["kind"] == "at":
        return datetime.datetime.fromtimestamp(timing["at"], KST).strftime("%H:%M")
    return {"all_day": "종일", "undecided": "미정"}[timing["kind"]]


def schedule(source):
    today = datetime.date.fromisoformat(source["date"])
    first = today - datetime.timedelta(days=today.weekday())
    last = first + datetime.timedelta(days=13)
    found = {}
    for event in sorted(source["calendar"], key=lambda event: (event["day"], event["timing"].get("at", 0))):
        if first.isoformat() <= event["day"] <= last.isoformat() and event["region"] in brief_facts.REGIONS:
            closed = CLOSURE.fullmatch(event["name"]) if event["kind"] == "closure" else None
            time, name = ("휴장", closed[1]) if closed else (time_text(event["timing"]), event["name"])
            row = found.setdefault((event["day"], time, name), {"day": event["day"], "time": time, "name": name, "region": [], "major": event["importance"] == "high"})
            row["region"].append(brief_facts.REGIONS[event["region"]])
    rows = [{**row, "region": " · ".join(sorted(set(row["region"]), reverse=True))} for row in found.values()]
    return sorted(rows, key=lambda row: (row["day"], row["time"] != "휴장", not row["time"][0].isdigit(), row["time"]))


def stock(prices, code, percent):
    return {"code": code, "name": prices.names[code], "percent": rounded(percent)}


def us_sector(us, name):
    stocks = us["sectors"][name]
    return {"name": name, "percent": rounded(statistics.median(stocks.values())), "stocks": [{"name": stock_name, "percent": rounded(percent)} for stock_name, percent in stocks.items()]}


def morning(result, source, prices):
    us, brief, day = source["us"], result["brief"], prices.days[-1]
    codes = {name: code for code, name in prices.names.items()}
    us_percents = {name: percent for stocks in us["sectors"].values() for name, percent in stocks.items()}
    return {
        "session": us["session"], "overnight": us["overnight"], "us": sentence(result, brief["us"]),
        "gauges": [{"name": shown, "unit": unit, "value": rounded(us["gauges"][name]["value"]), "change": rounded(us["gauges"][name]["difference" if unit == "yield" else "percent"])} for name, shown, unit in GAUGES],
        "sectors": [us_sector(us, name) for name in FIXED_SECTORS if us["sectors"][name]], "standouts": [us_sector(us, sector["name"]) for sector in us["standouts"]],
        "movers": [{"name": item["name"], "percent": rounded(us_percents.get(item["name"])), **sentence(result, item)} for item in brief["usStocks"]],
        "news": news(result, brief["news"]),
        "linked": [
            {"title": item["title"], "news": item["news"], "also": item["also"], "stocks": [stock(prices, codes[name], prices.change(codes[name], day)) for name in item["stocks"]], "sources": cited(result, item["sources"])}
            for item in brief["linked"]
        ],
        "schedule": schedule(source),
    }


def market_day(source, market):
    index = source["overview"]["today"][market]["index"]
    base = source["overview"]["previous"][market]["index"]["level"]
    path = brief_facts.closed_path(source["indexPath"][market], index["level"]) if source["indexPath"][market] else []
    breadth = index["breadth"]
    return {
        "level": index["level"], "percent": rounded(index["changeRate"]), "rising": breadth["rising"], "falling": breadth["falling"], "upperLimit": breadth["upperLimit"],
        "path": [[minute, rounded((level / base - 1) * 100)] for minute, level in path],
    }


def investor_points(samples):
    points = [{"minute": minute_of(clock), "foreignEok": foreign, "institutionEok": institution} for clock, foreign, institution, _ in samples]
    return [*(point for point in points if point["minute"] < brief_facts.CLOSING_MINUTE), *({**point, "minute": brief_facts.CLOSING_MINUTE} for point in points[-1:])]


def minute_of(clock):
    hours, minutes = clock.split(":")
    return int(hours) * 60 + int(minutes)


def closing_bell(result, source, prices):
    brief, day = result["brief"], prices.days[-1]
    themes = {theme["name"]: theme for theme in source["themes"]}
    reasons = []
    for item in brief["reasons"]:
        entry = prices.theme_day(themes[item["theme"]], day)
        if entry is None:
            raise NotPublishable(f"테마 {item['theme']}의 등락률이 없습니다")
        reasons.append({"theme": item["theme"], "percent": rounded(entry["median"]), "rising": entry["rising"], "falling": entry["falling"], "total": len(entry["members"]), **sentence(result, item)})
    return {
        "kospi": market_day(source, "kospi"), "kosdaq": market_day(source, "kosdaq"), "flow": sentence(result, brief["flow"]),
        "investors": investor_points(source["investorPath"]["kospi"]),
        "events": [{"time": item["time"], **sentence(result, item)} for item in sorted(brief["events"], key=lambda item: item["time"])],
        "reasons": reasons, "cooled": sentence(result, brief["cooled"]),
        "cooledStocks": [{"code": code, "name": prices.names[code], "high": rounded(high), "close": rounded(close)} for code, high, close in brief_facts.cooled_stocks(prices, day)],
    }


def theme_days(prices, name, day):
    theme = next(theme for theme in prices.themes if theme["name"] == name)
    entries = [prices.theme_day(theme, past) for past in prices.days[1:prices.days.index(day) + 1][-STREAK_DAYS:]]
    return [rounded(entry["median"]) if entry else None for entry in entries]


def buying(today, investor):
    rows = [row for market in brief_facts.MARKETS for row in today[market]["buying"].get(investor, []) if row["netEok"] >= brief_facts.STREAK_MIN_EOK]
    return [{"name": row["name"], "days": row["days"], "netEok": row["netEok"]} for row in sorted(rows, key=lambda row: (-row["days"], -row["netEok"]))[:BUYING_STOCKS]]


def evening(result, source, prices):
    brief, day, today = result["brief"], prices.days[-1], source["overview"]["today"]
    rising, falling = brief_facts.streaks(prices, day)
    longest = sorted([*rising, *falling], key=lambda entry: (-abs(entry[1]), -abs(entry[2])))[:STREAK_THEMES]
    return {
        "streak": sentence(result, brief["streak"]), "evening": sentence(result, brief["evening"]), "flows": sentence(result, brief["flows"]), "next": sentence(result, brief["next"]),
        "streaks": [{"theme": name, "days": count, "percent": rounded(grown), "daily": theme_days(prices, name, day)} for name, count, grown in longest],
        "turned": [{"theme": name, "before": rounded(before), "now": rounded(now), "daily": theme_days(prices, name, day)} for name, before, now in brief_facts.turned_themes(prices, day)[:TURNED_THEMES]],
        "eveningStocks": [{"code": code, "name": prices.names[code], "close": rounded(close), "evening": rounded(later)} for code, close, later, _ in brief_facts.evening_moves(prices, day)],
        "totals": [{"market": market, **{field: today[market]["investors"][field] for field in ("individualEok", "foreignEok", "institutionEok")}} for market in brief_facts.MARKETS],
        "foreignBuying": buying(today, "foreign"), "institutionBuying": buying(today, "institution"),
        "filings": news(result, brief["filings"]), "news": news(result, brief["news"]), "schedule": schedule(source),
    }


BOARDS = {"06": morning, "16": closing_bell, "20": evening}


def stored_brief(result, source):
    if result["held"]:
        raise NotPublishable("보류된 시황입니다")
    if (result["date"], result["slot"]) != (source["date"], source["slot"]):
        raise NotPublishable("시황과 자료의 날짜나 시각이 다릅니다")
    slot, brief = result["slot"], result["brief"]
    return {
        "date": result["date"], "headline": brief["headline"]["text"], "lines": [sentence(result, line) for line in brief["lines"]],
        "board": {"slot": slot, **BOARDS[slot](result, source, brief_facts.Prices(source))}, "sources": sources(result),
    }
