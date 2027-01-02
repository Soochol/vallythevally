import re

from selection import is_filing

LISTS_WITH_SOURCES = ("yearScenes", "fiveYearScenes", "questions")
SCENE = ("from", "name", "title", "happened", "thought", "sources")


class NotPublishable(ValueError):
    pass


def numbered(prefix, items):
    return {f"{prefix}{number}": item for number, item in enumerate(items, 1)}


def number_order(identifier):
    return "FNDP".index(identifier[0]), int(identifier[1:])


def fact_source(identifier, fact):
    return {"id": identifier, "kind": "fact", "label": fact["name"], "date": None, "press": None, "article": None}


def news_source(identifier, item):
    return {
        "id": identifier,
        "kind": "filing" if is_filing(item) else "article",
        "label": item["title"],
        "date": item["date"],
        "press": item["pressName"],
        "article": {"date": item["date"], "seq": item["seq"], "pressCode": item["pressCode"], "categoryCode": item["categoryCode"]},
    }


def cited(story):
    return {identifier for name in LISTS_WITH_SOURCES for item in story[name] for identifier in item["sources"]}


def cited_sources(result, source):
    facts = {fact["id"]: fact for fact in result["facts"]}
    news = {**numbered("N", source["articles"]), **numbered("D", source["filings"]), **numbered("P", source["past"])}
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


def stored_question(item):
    quarter = item.get("quarter")
    return {
        **picked(item, ("title", "when", "known", "unknown", "sources")),
        "due": item.get("due") or None,
        "answeredBy": {"year": int(quarter[:4]), "quarter": int(quarter[5])} if quarter else None,
    }


def stored_story(result, source):
    if result["held"]:
        raise NotPublishable("보류된 이야기입니다")
    if source["code"] != result["code"] or not re.fullmatch(r"[0-9A-Z]{6}", result["code"]):
        raise NotPublishable("이야기와 자료의 종목이 다릅니다")
    story = result["story"]
    if "yearScenes" not in story or "past" not in source:
        raise NotPublishable("옛 형식으로 쓴 이야기입니다. --again으로 다시 씁니다")
    return {
        "code": result["code"],
        "name": result["name"],
        "date": result["date"],
        "type": result["type"],
        "model": result["model"],
        "title": story["title"],
        "lead": story["lead"],
        "why": story["why"],
        "yearScenes": [picked(scene, SCENE) for scene in story["yearScenes"]],
        "fiveYearScenes": [picked(scene, SCENE) for scene in story["fiveYearScenes"]],
        "questions": [stored_question(item) for item in story["questions"]],
        "sources": cited_sources(result, source),
    }
