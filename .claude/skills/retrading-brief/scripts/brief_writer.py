import json
import re
from pathlib import Path

import brief_checks
import brief_facts
import brief_flow
import brief_shape
import us_market
import writer

GUIDES = Path(__file__).resolve().parents[1]
WRITER_MODEL = "claude-sonnet-5-6"
CHECKER_MODEL = "claude-opus-5-6"
LAST_NEWS = {"06": "06:50", "16": "15:58", "20": "19:58"}
MOST_PICKS = {"06": 30, "16": 26, "20": 18}
ABROAD_PICKS = 18
ROUND_PICKS = 40
TITLES_AT_ONCE = 2200
MOST_REWRITES = 3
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


def pick(news, slot, date, ask, most=None, moved=None, model=WRITER_MODEL):
    listed, spent = [item for item in news if not NOT_NEWS.search(item["title"])], []
    most = most or MOST_PICKS[slot]
    wanted = "".join(f"\n{name}: {', '.join(listed_names)}" for name, listed_names in (moved or {}).items() if listed_names)

    def chosen(items, count):
        titles = "\n".join(title_line(number, item) for number, item in enumerate(items, 1))
        reply, cost = ask(model, f"날짜: {date}{wanted}\n고를 개수: {max(1, count - 4)}~{count}건\n\n[기사 제목]\n{titles}", guide("picker.md", slot), brief_shape.picks_schema(count))
        spent.append(cost)
        return [items[number - 1] for number in dict.fromkeys(reply["picks"]) if 1 <= number <= len(items)]

    while len(listed) > TITLES_AT_ONCE:
        listed = [item for start in range(0, len(listed), TITLES_AT_ONCE) for item in chosen(listed[start:start + TITLES_AT_ONCE], ROUND_PICKS)]
    return (chosen(listed, most) if listed else []), spent


def pick_reasons(news, date, ask, stocks, model=WRITER_MODEL):
    if not news:
        return [], []
    titles = "\n".join(title_line(number, item) for number, item in enumerate(news, 1))
    reply, cost = ask(model, f"날짜: {date}\n크게 오른 종목: {', '.join(stocks)}\n\n[기사 제목]\n{titles}", guide("surge-picker.md", "16"), brief_shape.picks_schema(len(stocks)))
    return [news[number - 1] for number in dict.fromkeys(reply["picks"]) if 1 <= number <= len(news)], [cost]


def pick_abroad(news, date, ask, wanted, model=WRITER_MODEL):
    if not news:
        return [], []
    asked = "".join(f"\n{name}: {', '.join(listed)}" for name, listed in wanted.items() if listed)
    titles = "\n".join(f"{title_line(number, item)} | {item['body'][:200]}" for number, item in enumerate(news, 1))
    reply, cost = ask(model, f"날짜: {date}{asked}\n고를 개수: 많아야 {ABROAD_PICKS}건\n\n[기사 제목과 요약]\n{titles}", (GUIDES / "abroad-picker.md").read_text(), brief_shape.picks_schema(ABROAD_PICKS))
    return [news[number - 1] for number in dict.fromkeys(reply["picks"]) if 1 <= number <= len(news)], [cost]


def article_texts(articles):
    return {f"N{number}": f"{item['date']} {item['time'][:5]} {item['pressName']} | {item['title']}\n{item['body']}" for number, item in enumerate(articles, 1)}


def fact_texts(source):
    texts = [*brief_flow.facts(source), *brief_facts.build(source).values()]
    return {f"F{number}": text for number, text in enumerate(texts, 1)}


def material(source, facts, articles):
    listed = lambda texts: "\n\n".join(f"{key} {text}" for key, text in texts.items())
    return f"기준 시각: {source['date']} {LAST_NEWS[source['slot']]}\n\n[우리 자료]\n{listed(facts)}\n\n[기사와 공시]\n{listed(articles)}"


def write_brief(source, model=WRITER_MODEL, checker=CHECKER_MODEL, ask=writer.ask):
    slot, facts, articles = source["slot"], fact_texts(source), article_texts(source["articles"])
    texts, given = {**facts, **articles}, material(source, facts, articles)
    schema = brief_shape.schema(slot, [theme["name"] for theme in source["themes"]], bool(brief_flow.session(source)[1]), list(us_market.figure_values(source["us"])) if slot == "06" else None)
    spent = []

    def written(prompt):
        brief, cost = ask(model, prompt, guide("writer.md", slot), schema)
        spent.append({**cost, "role": "writer"})
        return brief

    def reviewed(answer):
        brief = brief_checks.without_idle_themes(brief_checks.with_known_names(answer, source), source)
        labels = [entry["label"] for entry in brief_shape.entries(brief)]
        reply, cost = ask(checker, f"{given}\n\n[시황]\n{brief_shape.printed(brief)}", (GUIDES / "checker.md").read_text(), brief_shape.verdict_schema(labels))
        spent.append({**cost, "role": "checker"})
        wrong = brief_checks.problems(brief, texts, source) + [(item["where"], f"\"{item['quote']}\": {item['problem']}") for item in reply["problems"]]
        missed = [f"빠진 큰 소식 {item['source']}: {item['why']}" for item in reply["missed"] if item["source"] in articles]
        return {"brief": brief, "wrong": wrong, "missed": missed + brief_checks.unsaid_large_tech(brief, source, articles) + brief_checks.unsaid_themes(brief, source, articles) + brief_checks.unsaid_gauges(brief, source), "style": brief_checks.style(brief)}

    def left(attempt):
        return len(attempt["wrong"]), len(attempt["missed"]), len(attempt["style"])

    attempts = [reviewed(written(given))]
    while any(left(attempts[-1])) and len(attempts) <= MOST_REWRITES:
        last = attempts[-1]
        listed = "\n".join([f"- {label}: {problem}" for label, problem in last["wrong"] + last["style"]] + [f"- {problem}" for problem in last["missed"]])
        attempts.append(reviewed(written(f"{given}\n\n[앞서 쓴 답]\n{json.dumps(last['brief'], ensure_ascii=False)}\n\n[고칠 것]\n{listed}\n\n고칠 것만 고쳐 전체를 다시 냅니다. 근거가 없는 숫자는 빼거나 근거 번호를 바로잡습니다.")))
    best = min(attempts, key=left)
    failed = {label for label, _ in best["wrong"]}
    return {
        "date": source["date"], "slot": slot, "model": model, "checker": checker, "held": brief_shape.must_hold(best["brief"], failed),
        "brief": brief_shape.without(best["brief"], failed), "facts": facts,
        "articles": {f"N{number}": {key: item[key] for key in ("date", "time", "pressName", "title", "seq", "pressCode", "categoryCode", "link") if key in item} for number, item in enumerate(source["articles"], 1)},
        "problems": {"rounds": [left(attempt) for attempt in attempts], "first": [list(problem) for problem in attempts[0]["wrong"]], "final": [list(problem) for problem in best["wrong"]], "missed": best["missed"], "style": [list(problem) for problem in best["style"]]},
        "attempts": spent,
    }
