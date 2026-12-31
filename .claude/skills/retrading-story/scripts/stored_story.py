import re

KIND_BY_PREFIX = {"F": "fact", "N": "article", "D": "filing"}
LISTS_WITH_SOURCES = ("up", "down", "events", "watch")


class NotPublishable(ValueError):
    pass


def numbered(prefix, items):
    return {f"{prefix}{number}": item for number, item in enumerate(items, 1)}


def number_order(identifier):
    return "FND".index(identifier[0]), int(identifier[1:])


def fact_source(identifier, fact):
    return {"id": identifier, "kind": "fact", "label": fact["name"], "date": None, "press": None, "article": None}


def news_source(identifier, item):
    return {
        "id": identifier,
        "kind": KIND_BY_PREFIX[identifier[0]],
        "label": item["title"],
        "date": item["date"],
        "press": item["pressName"],
        "article": {"date": item["date"], "seq": item["seq"], "pressCode": item["pressCode"], "categoryCode": item["categoryCode"]},
    }


def cited(story):
    return {identifier for name in LISTS_WITH_SOURCES for item in story[name] for identifier in item["sources"]}


def cited_sources(result, source):
    facts = {fact["id"]: fact for fact in result["facts"]}
    news = {**numbered("N", source["articles"]), **numbered("D", source["filings"])}
    found = []
    for identifier in sorted(cited(result["story"]), key=number_order):
        if identifier in facts:
            found.append(fact_source(identifier, facts[identifier]))
        elif identifier in news:
            found.append(news_source(identifier, news[identifier]))
        else:
            raise NotPublishable(f"출처 {identifier}를 찾지 못했습니다")
    return found


def picked(item, names):
    return {name: item[name] for name in names}


def stored_story(result, source):
    if result["held"]:
        raise NotPublishable("보류된 이야기입니다")
    if source["code"] != result["code"] or not re.fullmatch(r"[0-9A-Z]{6}", result["code"]):
        raise NotPublishable("이야기와 자료의 종목이 다릅니다")
    story = result["story"]
    return {
        "code": result["code"],
        "name": result["name"],
        "date": result["date"],
        "type": result["type"],
        "model": result["model"],
        "title": story["title"],
        "lead": story["lead"],
        "up": [picked(item, ("title", "text", "status", "sources")) for item in story["up"]],
        "down": [picked(item, ("title", "text", "status", "sources")) for item in story["down"]],
        "events": [picked(item, ("date", "text", "direction", "sources")) for item in sorted(story["events"], key=lambda item: item["date"])],
        "watch": [picked(item, ("when", "title", "text", "sources")) for item in story["watch"]],
        "breaks": list(story["breaks"]),
        "sources": cited_sources(result, source),
    }
