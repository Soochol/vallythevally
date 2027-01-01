import datetime
import re
import statistics

import brief_facts
import brief_flow
from us_market import FIXED_SECTORS

KST = datetime.timezone(datetime.timedelta(hours=9))
GAUGES = [
    ("S&P500", "S&P500", "index"), ("나스닥", "나스닥", "index"), ("다우", "다우", "index"), ("러셀2000", "러셀2000", "index"), ("필라델피아 반도체지수", "반도체지수", "index"),
    ("미국 10년 금리", "미국 10년 금리", "yield"), ("원/달러", "원/달러", "won"), ("달러 인덱스", "달러 인덱스", "index"), ("WTI", "유가(WTI)", "dollar"), ("금", "금", "dollar"),
]
CLOSURE = re.compile(r"휴장 \((.+)\)")
STREAK_THEMES = 6
TURNED_THEMES = 5
BUYING_STOCKS = 5


class NotPublishable(ValueError):
    pass


def rounded(value):
    return None if value is None else round(value, 2)


def cited(result, identifiers):
    return [identifier for identifier in dict.fromkeys(identifiers) if identifier in result["articles"]]


def sentence(result, item):
    return {"text": item["text"], "sources": cited(result, item["sources"])}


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
    first = today + datetime.timedelta(days=source["slot"] == "20")
    last = today + datetime.timedelta(days=13 - today.weekday())
    found = {}
    for event in sorted(source["calendar"], key=lambda event: (event["day"], event["timing"].get("at", 0))):
        if first.isoformat() <= event["day"] <= last.isoformat() and event["region"] in brief_facts.REGIONS:
            closed = CLOSURE.fullmatch(event["name"]) if event["kind"] == "closure" else None
            time, name = ("휴장", closed[1]) if closed else (time_text(event["timing"]), event["name"])
            row = found.setdefault((event["day"], time, name), {"day": event["day"], "time": time, "name": name, "region": [], "major": event["importance"] == "high"})
            row["region"].append(brief_facts.REGIONS[event["region"]])
    rows = [{**row, "region": " · ".join(sorted(set(row["region"]), reverse=True))} for row in found.values()]
    return sorted(rows, key=lambda row: (row["day"], row["time"] != "휴장", not row["time"][0].isdigit(), row["time"]))


def stocks(prices, names):
    codes, day = {name: code for code, name in prices.names.items()}, prices.days[-1]
    return [{"code": codes[name], "name": name, "percent": rounded(prices.change(codes[name], day))} for name in names if name in codes]


def themes(prices, names):
    found = {entry["name"]: entry["median"] for entry in prices.ranked_themes(prices.days[-1])}
    return [{"name": name, "percent": rounded(found[name])} for name in names if name in found]


def us_moves(us, names):
    found = {name: percent for listed in us["sectors"].values() for name, percent in listed.items()}
    return [{"name": name, "percent": rounded(found[name])} for name in names if name in found]


def titled(result, item):
    return {"title": item["title"], **sentence(result, item)}


def issues(result, prices):
    return [{**titled(result, item), "themes": themes(prices, item.get("themes", [])), "stocks": stocks(prices, item["stocks"])} for item in result["brief"]["issues"]]


def rest(result, prices):
    companies = set(prices.names.values())
    return [{**titled(result, item), "themes": [] if item["title"] in companies else themes(prices, item.get("themes", []))} for item in result["brief"]["rest"]]


def flow(result, source):
    opened, paths = brief_flow.session(source)
    order = {brief_flow.moment(opened, minute): minute for minute in range(brief_flow.DAY_MINUTES)}
    return {
        "opened": opened,
        "lines": [{"name": name, "percent": rounded(points[-1][1]), "path": [[minute, rounded(value)] for minute, value in points]} for name, points in paths.items()],
        "beats": [{"time": item["time"], **sentence(result, item)} for item in sorted(result["brief"]["beats"], key=lambda item: order[item["time"]])],
    }


def us_sector(us, name):
    listed = us["sectors"][name]
    return {"name": name, "percent": rounded(statistics.median(listed.values())), "stocks": [{"name": stock_name, "percent": rounded(percent)} for stock_name, percent in listed.items()]}


def morning(result, source, prices):
    us, brief = source["us"], result["brief"]
    return {
        "session": us["session"], "overnight": us["overnight"], "priced": datetime.datetime.strptime(str(prices.days[-1]), "%Y%m%d").date().isoformat(),
        "gauges": [{"name": shown, "unit": unit, "value": rounded(us["gauges"][name]["value"]), "change": rounded(us["gauges"][name]["difference" if unit == "yield" else "percent"])} for name, shown, unit in GAUGES],
        "why": [{**titled(result, item), "us": us_moves(us, item["us"])} for item in brief["why"]],
        "linked": [{**titled(result, item), "us": us_moves(us, item["us"]), "stocks": stocks(prices, item["stocks"])} for item in brief["korea"]],
        "flow": flow(result, source),
        "sectors": [us_sector(us, name) for name in FIXED_SECTORS if us["sectors"][name]], "standouts": [us_sector(us, sector["name"]) for sector in us["standouts"]],
        "voices": [{"name": item["name"], "firm": item["firm"], **sentence(result, item)} for item in brief["voices"]],
        "rest": rest(result, prices), "schedule": schedule(source),
    }


def market_day(source, market):
    today = source["overview"]["today"][market]
    index, breadth = today["index"], today["index"]["breadth"]
    return {
        "level": index["level"], "percent": rounded(index["changeRate"]), "rising": breadth["rising"], "falling": breadth["falling"], "upperLimit": breadth["upperLimit"],
        **{field: today["investors"][field] for field in ("individualEok", "foreignEok", "institutionEok")},
    }


def surges(result, prices):
    told = {item["name"]: item for item in result["brief"]["surges"]}
    found = []
    for code, percent in brief_facts.surged_stocks(prices, prices.days[-1]):
        name = prices.names[code]
        said = sentence(result, told[name]) if name in told else {"text": None, "sources": []}
        found.append({"code": code, "name": name, "percent": rounded(percent), **said})
    return found


def closing_bell(result, source, prices):
    return {
        "kospi": market_day(source, "kospi"), "kosdaq": market_day(source, "kosdaq"), "flow": flow(result, source),
        "issues": issues(result, prices), "rest": rest(result, prices), "surges": surges(result, prices),
        "cooledStocks": [{"code": code, "name": prices.names[code], "high": rounded(high), "close": rounded(close)} for code, high, close in brief_facts.cooled_stocks(prices, prices.days[-1])],
    }


def buying(today, investor):
    rows = [row for market in brief_facts.MARKETS for row in today[market]["buying"].get(investor, []) if row["netEok"] >= brief_facts.STREAK_MIN_EOK]
    return [{"name": row["name"], "days": row["days"], "netEok": row["netEok"]} for row in sorted(rows, key=lambda row: (-row["days"], -row["netEok"]))[:BUYING_STOCKS]]


def evening(result, source, prices):
    day, today = prices.days[-1], source["overview"]["today"]
    rising, _ = brief_facts.streaks(prices, day)
    return {
        "issues": issues(result, prices), "rest": rest(result, prices),
        "streaks": [{"theme": name, "days": count, "percent": rounded(grown)} for name, count, grown in rising[:STREAK_THEMES]],
        "turned": [{"theme": name, "before": rounded(before), "now": rounded(now)} for name, before, now in brief_facts.turned_themes(prices, day)[:TURNED_THEMES]],
        "foreignBuying": buying(today, "foreign"), "institutionBuying": buying(today, "institution"),
        "eveningStocks": [{"code": code, "name": prices.names[code], "close": rounded(close), "evening": rounded(later)} for code, close, later, _ in brief_facts.evening_moves(prices, day)],
        "schedule": schedule(source),
    }


BOARDS = {"06": morning, "16": closing_bell, "20": evening}


def stored_brief(result, source):
    if result["held"]:
        raise NotPublishable("보류된 시황입니다")
    if (result["date"], result["slot"]) != (source["date"], source["slot"]):
        raise NotPublishable("시황과 자료의 날짜나 시각이 다릅니다")
    slot, brief = result["slot"], result["brief"]
    return {
        "date": result["date"], "headline": brief["headline"]["text"], "summary": sentence(result, brief["summary"]),
        "board": {"slot": slot, **BOARDS[slot](result, source, brief_facts.Prices(source))}, "sources": sources(result),
    }
