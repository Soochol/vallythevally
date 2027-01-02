import json
import pathlib
import sys

HISTORY = "move-reason-history"
NEWS_KINDS = {"featured_article", "infostock_featured"}
DAYS_BACK = 7
STORY_WORDS = ("title", "lead", "why")
SCENE_WORDS = ("title", "happened")


def recent_days(path, first, today):
    days = []
    for line in reversed(path.read_text().splitlines()):
        day = json.loads(line)
        if day["date"] < first:
            break
        if day["date"] <= today:
            days.append(day)
    return reversed(days)


def news_of(path, first, today):
    found = {}
    for day in recent_days(path, first, today):
        for detail in (reason["detail"] for move in day["moves"] for reason in move["reasons"]):
            if detail["detail_type"] == "news" and detail["source_kind"] in NEWS_KINDS:
                found.setdefault(detail["reason"], detail)
    return found.values()


def known_receipts(shared):
    path = shared / "stock-stories" / "facts.db"
    if not path.exists():
        return set()
    database = opened(path)
    try:
        return {receipt for (receipt,) in database.execute("SELECT receipt_no FROM facts")}
    finally:
        database.close()


def told(story, lines):
    scene = " ".join(story["yearScenes"][-1][word] for word in SCENE_WORDS) if story.get("yearScenes") else ""
    questions = " ".join(f"{item['title']}: {item['unknown']}" for item in story.get("questions", []))
    return "\n".join(part for part in (" ".join(story.get(word) or "" for word in STORY_WORDS), scene, questions, *lines) if part)


def unread_news(request, home):
    shared, today = home / request["shared"], request["today"]
    stories, known = latest_stories(shared, today), known_receipts(shared)
    facts, _ = read_facts(shared)
    earliest = (datetime.date.fromisoformat(today) - datetime.timedelta(days=DAYS_BACK)).isoformat()
    sent = 0
    for code, story in stories.items():
        path = shared / HISTORY / f"{code}.jsonl"
        if not path.exists():
            continue
        lines = [fact["line"] for fact in facts if fact["code"] == code and fact["line"] and fact["date"] > story["date"]]
        for detail in news_of(path, compact(max(story["date"], earliest)), compact(today)):
            receipt = f"{detail['article_id']}:{code}"
            if receipt in known:
                continue
            text = body(request["port"], article_of(receipt), WHOLE_ARTICLE_CHARS)
            if not text:
                print(f"{story['name']} {detail['article_id']} 기사를 받지 못했습니다", file=sys.stderr)
                continue
            yield {"receiptNo": receipt, "code": code, "name": story["name"], "date": detail["article_id"][:8], "title": detail["article_title"], "body": f"{detail['reason']}\n{about(text, story['name'])}", "told": told(story, lines)}
            sent += 1
            if sent == request["most"]:
                return


if __name__ == "__main__":
    for found in unread_news(json.loads(sys.argv[1]), pathlib.Path.home()):
        print(json.dumps(found, ensure_ascii=False), flush=True)
