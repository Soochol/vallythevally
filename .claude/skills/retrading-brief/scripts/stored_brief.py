import datetime
import re

import brief_facts
import brief_flow
from brief_shape import GROUPS
from us_market import RATE, figure_values, gauge_chart

KST = datetime.timezone(datetime.timedelta(hours=9))
LEADING_GAUGES = ("S&P500", "나스닥", "필라델피아 반도체지수", RATE)
CLOSING_GAUGES = ("WTI", "원/달러")
SPARE_GAUGES = ("금", "달러 인덱스", "다우")
GAUGES_SHOWN = 8
SHORT_NAMES = {"필라델피아 반도체지수": "반도체지수", RATE: "10년 금리"}
UNITS = {RATE: "yield", "원/달러": "won", **dict.fromkeys(("WTI", "금", "은", "구리", "천연가스", "비트코인"), "dollar")}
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
            "article": {"link": item["link"]} if item.get("link") else {"date": item["date"], "seq": item["seq"], "pressCode": item["pressCode"], "categoryCode": item["categoryCode"]},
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


def stocks(prices, names, evening=False):
    codes, day = {name: code for code, name in prices.names.items()}, prices.days[-1]
    return [{"code": codes[name], "name": name, "percent": rounded(prices.change(codes[name], day)), "evening": rounded(brief_facts.evening_change(prices, codes[name], day)) if evening else None} for name in names if name in codes]


def themes(prices, names):
    found = {entry["name"]: entry["median"] for entry in prices.ranked_themes(prices.days[-1])}
    return [{"name": name, "percent": rounded(found[name])} for name in names if name in found]


def figures(us, names):
    found = figure_values(us)
    return [{"name": SHORT_NAMES.get(name, name), "kind": found[name][0], "value": rounded(found[name][1])} for name in names if name in found]


def shown_gauge(us, name):
    unit, found, chart = UNITS.get(name, "index"), us["gauges"][name], gauge_chart(us, name)
    return {
        "name": SHORT_NAMES.get(name, name), "unit": unit, "value": rounded(found["value"]), "change": rounded(found["difference" if unit == "yield" else "percent"]),
        "chart": chart and {**chart, "path": [[minute, round(value, 3 if unit == "yield" else 2)] for minute, value in chart["path"]]},
    }


def gauges(us):
    fixed = (*LEADING_GAUGES, *CLOSING_GAUGES)
    unusual = [entry["name"] for entry in us["unusual"] if entry["name"] not in fixed]
    added = list(dict.fromkeys([*unusual, *SPARE_GAUGES]))[:GAUGES_SHOWN - len(fixed)]
    return [shown_gauge(us, name) for name in (*LEADING_GAUGES, *added, *CLOSING_GAUGES)]


def story(result, source):
    brief = result["brief"]
    return [
        {"when": step["when"], **titled(result, step), "figures": figures(source["us"], step["figures"]), "abroad": [sentence(result, item) for item in brief["abroad"] if item["step"] == number]}
        for number, step in enumerate(brief["story"], 1)
    ]


def titled(result, item):
    return {"title": item["title"], **sentence(result, item)}


def issues(result, prices, evening=False):
    return [{**titled(result, item), "themes": themes(prices, item.get("themes", [])), "stocks": stocks(prices, item["stocks"], evening)} for item in result["brief"]["issues"]]


def notes(result, prices, items, evening=False):
    return [{**titled(result, item), "stocks": stocks(prices, item.get("stocks", []), evening)} for item in items]


def reversals(source, paths):
    samples = {name: {sample[0]: sample for sample in source["investorPath"][market]} for market, name in brief_facts.MARKETS.items()}
    found = []
    for name, points in paths.items():
        if turn := brief_flow.reversal(points):
            time = brief_flow.moment(brief_facts.REGULAR_OPEN, turn[0])
            sample = samples[name].get(time)
            found.append({"time": time, "name": name, "percent": rounded(turn[1]), "low": turn[1] < points[-1][1], "foreignEok": sample and sample[1], "institutionEok": sample and sample[2]})
    return sorted(found, key=lambda turn: turn["time"])


def supply(source):
    def minute(clock):
        return int(clock[:2]) * 60 + int(clock[3:]) - brief_facts.REGULAR_OPEN

    samples = [(minute(sample[0]), *sample[1:3]) for sample in source["investorPath"]["kospi"]]
    inside = [sample for sample in samples if sample[0] <= brief_facts.CLOSING_MINUTE - brief_facts.REGULAR_OPEN]
    return [{"name": name, "path": [[sample[0], sample[place]] for sample in inside]} for place, name in ((1, "외국인"), (2, "기관"))] if inside else []


def theme_day(result, prices):
    told = {item["name"]: item for item in result["brief"]["causes"]}

    def row(entry):
        said = sentence(result, told[entry["name"]]) if entry["name"] in told else {"text": None, "sources": []}
        return {"name": entry["name"], "percent": rounded(entry["median"]), "rising": entry["rising"], "total": len(entry["members"]), **said}

    risen, fallen = brief_facts.shown_themes(prices, prices.days[-1])
    return {"risen": [row(entry) for entry in risen], "fallen": [row(entry) for entry in fallen]}


def traded_most(source):
    def rows(listed):
        return [{"code": row["code"], "name": row["name"], "netEok": row["netEok"]} for row in listed[:brief_facts.SHOWN_LEADERS]]

    boards = {board["investor"]: board for board in source["leaders"]}
    return [
        {"market": name, "investor": word, "bought": rows(boards[investor][market]["netBuy"]), "sold": rows(boards[investor][market]["netSell"])}
        for market, name in brief_facts.MARKETS.items() for investor, word in brief_facts.LEADING_INVESTORS.items() if investor in boards
    ]


def flow(result, source):
    opened, paths = brief_flow.session(source)
    order = {brief_flow.moment(opened, minute): minute for minute in range(brief_flow.DAY_MINUTES)}
    return {
        "opened": opened,
        "lines": [{"name": name, "percent": rounded(points[-1][1]), "path": [[minute, rounded(value)] for minute, value in points]} for name, points in paths.items()],
        "beats": [{"time": item["time"], **sentence(result, item)} for item in sorted(result["brief"]["beats"], key=lambda item: order[item["time"]])],
        "turns": reversals(source, paths), "supply": supply(source),
    }


def morning(result, source, prices):
    us, brief = source["us"], result["brief"]
    return {
        "session": us["session"], "overnight": us["overnight"], "priced": datetime.datetime.strptime(str(prices.days[-1]), "%Y%m%d").date().isoformat(),
        "gauges": gauges(us), "story": story(result, source),
        "linked": [{**titled(result, item), "us": figures(us, item["us"]), "stocks": stocks(prices, item["stocks"])} for item in brief["korea"]],
        "company": notes(result, prices, brief["company"]), "rest": notes(result, prices, brief["rest"]), "schedule": schedule(source),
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
    for code, high, close in brief_facts.surged_stocks(prices, prices.days[-1]):
        name = prices.names[code]
        said = sentence(result, told[name]) if name in told else {"text": None, "sources": []}
        found.append({"code": code, "name": name, "high": rounded(high), "percent": rounded(close), **said})
    return found


def closing_bell(result, source, prices):
    return {
        "kospi": market_day(source, "kospi"), "kosdaq": market_day(source, "kosdaq"), "flow": flow(result, source),
        "issues": issues(result, prices), "themes": theme_day(result, prices), "leaders": traded_most(source), "company": notes(result, prices, result["brief"]["company"]), "surges": surges(result, prices),
    }


def buying(today, investor):
    rows = [row for market in brief_facts.MARKETS for row in today[market]["buying"].get(investor, []) if row["netEok"] >= brief_facts.STREAK_MIN_EOK]
    return [{"name": row["name"], "days": row["days"], "netEok": row["netEok"]} for row in sorted(rows, key=lambda row: (-row["days"], -row["netEok"]))[:BUYING_STOCKS]]


def evening(result, source, prices):
    day, today = prices.days[-1], source["overview"]["today"]
    rising, _ = brief_facts.streaks(prices, day)
    grouped = {group: [item for item in result["brief"]["rest"] if item["group"] == group] for group in GROUPS}
    return {
        "lead": stocks(prices, result["brief"]["headline"]["stocks"], evening=True), "issues": issues(result, prices, evening=True),
        "rest": [{"name": group, "notes": notes(result, prices, items, evening=True)} for group, items in grouped.items() if items],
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
