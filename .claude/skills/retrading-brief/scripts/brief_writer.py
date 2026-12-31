import json
import re
from pathlib import Path

import brief_checks
import brief_facts
import brief_shape
import writer

GUIDES = Path(__file__).resolve().parents[1]
WRITER_MODEL = "claude-sonnet-5-6"
CHECKER_MODEL = "claude-opus-5-6"
MOST_PICKS = 14
TITLES_AT_ONCE = 2200
NOT_NEWS = re.compile(r"\[AI시그널\]|오늘 날씨|운세|부고|인사\]|포토|\[표\]|로또")
SLOTS = ("06", "16", "20")


def guide(name, slot):
    text = (GUIDES / name).read_text()
    for other in SLOTS:
        if other != slot:
            text = re.sub(rf"(?ms)^## {other}\n.*?(?=^## |\Z)", "", text)
    return text


def title_line(number, item):
    moves = ", ".join(f"{name} {change:+.2f}%" for name, change in list(item.get("moves", {}).items())[:6])
    named = moves or item.get("symbolName")
    return f"{number} {item['date'][5:]} {item['time'][:5]} {item['pressName']} | {item['title']}{f' [{named}]' if named else ''}"


def pick(news, slot, date, ask):
    listed, spent = [item for item in news if not NOT_NEWS.search(item["title"])], []

    def chosen(items):
        titles = "\n".join(title_line(number, item) for number, item in enumerate(items, 1))
        reply, cost = ask(WRITER_MODEL, f"날짜: {date}\n고를 개수: 12~{MOST_PICKS}건\n\n[기사 제목]\n{titles}", guide("picker.md", slot), brief_shape.picks_schema(MOST_PICKS))
        spent.append(cost)
        return [items[number - 1] for number in dict.fromkeys(reply["picks"]) if 1 <= number <= len(items)]

    while len(listed) > TITLES_AT_ONCE:
        listed = [item for start in range(0, len(listed), TITLES_AT_ONCE) for item in chosen(listed[start:start + TITLES_AT_ONCE])]
    return (chosen(listed) if listed else []), spent


def article_texts(articles):
    return {f"N{number}": f"{item['date']} {item['time'][:5]} {item['pressName']} | {item['title']}\n{item['body']}" for number, item in enumerate(articles, 1)}


def material(source, facts, articles):
    listed = lambda texts: "\n\n".join(f"{key} {text}" for key, text in texts.items())
    return f"기준 시각: {source['date']} {source['slot']}:00\n\n[우리 자료]\n{listed(facts)}\n\n[기사와 공시]\n{listed(articles)}"


def write_brief(source, model=WRITER_MODEL, checker=CHECKER_MODEL, ask=writer.ask):
    slot, facts, articles = source["slot"], brief_facts.build(source), article_texts(source["articles"])
    texts, given = {**facts, **articles}, material(source, facts, articles)
    schema = brief_shape.schema(slot, [theme["name"] for theme in source["themes"]])
    names, spent = set(source["names"].values()), []

    def written(prompt):
        brief, cost = ask(model, prompt, guide("writer.md", slot), schema)
        spent.append(cost)
        return brief

    def checked(brief):
        found = brief_checks.problems(brief, texts, names)
        labels = [entry["label"] for entry in brief_shape.entries(brief)]
        reply, cost = ask(checker, f"{given}\n\n[시황]\n{brief_shape.printed(brief)}", (GUIDES / "checker.md").read_text(), brief_shape.problems_schema(labels))
        spent.append(cost)
        return found + [(item["where"], f"\"{item['quote']}\": {item['problem']}") for item in reply["problems"]]

    brief = written(given)
    first = final = checked(brief)
    if first:
        listed = "\n".join(f"- {label}: {problem}" for label, problem in first)
        brief = written(f"{given}\n\n[앞서 쓴 답]\n{json.dumps(brief, ensure_ascii=False)}\n\n[고칠 것]\n{listed}\n\n고칠 것만 고쳐 전체를 다시 냅니다. 근거가 없는 숫자는 빼거나 근거 번호를 바로잡습니다.")
        final = checked(brief)
    failed = {label for label, _ in final}
    return {
        "date": source["date"], "slot": slot, "model": model, "checker": checker, "held": brief_shape.must_hold(brief, failed),
        "brief": brief_shape.without(brief, failed), "facts": facts,
        "articles": {f"N{number}": {key: item[key] for key in ("date", "time", "pressName", "title", "seq", "pressCode", "categoryCode")} for number, item in enumerate(source["articles"], 1)},
        "problems": {"first": [list(problem) for problem in first], "final": [list(problem) for problem in final]}, "attempts": spent,
    }
