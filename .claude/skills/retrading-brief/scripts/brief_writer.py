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
CHECKER_MODEL = "claude-sonnet-5-6"
LAST_NEWS = {"06": "06:50", "16": "15:58", "20": "19:58"}
MOST_PICKS = {"06": 38, "16": 30, "20": 24}
ABROAD_PICKS = 18
ROUND_PICKS = 40
TITLES_AT_ONCE = 2200
MOST_PATCHED = 6
CORE = ("headline", "summary", "story", "issues")
SHORT_FACT = 1500
NUMBERED = re.compile(r"\b[NF]\d+\b")
PATCHING = "고칠 것에 적힌 항목만 다시 씁니다. at은 [지금 시황]의 항목 번호이고 0은 새 항목입니다. 바꾸지 않을 칸은 빈 목록으로 둡니다. 근거가 없는 숫자는 빼거나 근거 번호를 바로잡습니다. 빠진 소식은 맞는 항목을 고쳐 넣거나 새 항목으로 더합니다."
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
    told = "\n".join(f"- {line}" for line in source.get("told", []))
    return f"기준 시각: {source['date']} {LAST_NEWS[source['slot']]}\n\n[우리 자료]\n{listed(facts)}\n\n[기사와 공시]\n{listed(articles)}" + (f"\n\n[정규장 마감 시황에 이미 쓴 소식]\n{told}" if told else "")


def tidy(brief, source):
    return brief_checks.without_unreported(brief_checks.with_known_names(brief, source))


def unsaid(brief, source, articles):
    return brief_checks.unsaid_large_tech(brief, source, articles) + brief_checks.unsaid_gauges(brief, source, articles)


def place_of(entry):
    return entry["field"], json.dumps(entry["item"], ensure_ascii=False, sort_keys=True)


def wrong_core(draft):
    return [(label, problem) for label, problem in draft["wrong"] if label.split()[0] in CORE]


def problem_lines(draft, core_only=False):
    listed = wrong_core(draft) if core_only else draft["wrong"] + draft["style"]
    return [f"- {label}: {problem}" for label, problem in listed] + [f"- {problem}" for problem in draft["missed"]]


def whole_again(draft):
    places = {label for label, _ in draft["wrong"] + draft["style"]}
    return bool({label for label, _ in draft["wrong"]} & set(brief_shape.HEAD)) or len(places) + len(draft["missed"]) > MOST_PATCHED


class Desk:
    def __init__(self, source, model, checker, ask):
        self.source, self.model, self.checker, self.ask = source, model, checker, ask
        self.facts, self.articles = fact_texts(source), article_texts(source["articles"])
        self.texts, self.given, self.spent = {**self.facts, **self.articles}, material(source, self.facts, self.articles), []
        slot = source["slot"]
        self.schema = brief_shape.schema(slot, [theme["name"] for theme in source["themes"]], bool(brief_flow.session(source)[1]), list(us_market.figure_values(source["us"])) if slot == "06" else None)

    def asked(self, role, model, prompt, instructions, schema):
        reply, cost = self.ask(model, prompt, instructions, schema)
        self.spent.append({**cost, "role": role, "model": model})
        return reply

    def part(self, keys):
        facts = {key: text for key, text in self.facts.items() if key in keys or len(text) <= SHORT_FACT}
        return material(self.source, facts, {key: text for key, text in self.articles.items() if key in keys})

    def draft(self, prompt):
        return tidy(self.asked("write", self.model, prompt, guide("writer.md", self.source["slot"]), self.schema), self.source)

    def review(self, brief):
        listed = brief_shape.entries(brief)
        reply = self.asked("check", self.checker, f"{self.given}\n\n[시황]\n{brief_shape.printed(listed)}", guide("checker.md", self.source["slot"]), brief_shape.verdict_schema([entry["label"] for entry in listed]))
        return self.judged(brief, self.doubts(listed, reply), [item for item in reply["missed"] if item["source"] in self.articles])

    def review_changes(self, brief, before):
        listed, old = brief_shape.entries(brief), {place_of(entry) for entry in brief_shape.entries(before["brief"])}
        changed = [entry for entry in listed if place_of(entry) not in old]
        cited = {key for entry in changed for key in entry["sources"]}
        doubts = before["doubts"]
        if changed:
            reply = self.asked("recheck", self.checker, f"{self.part(cited)}\n\n[시황]\n{brief_shape.printed(changed)}", guide("checker.md", self.source["slot"]), brief_shape.verdict_schema([entry["label"] for entry in changed], with_missed=False))
            doubts = doubts + self.doubts(changed, reply)
        return self.judged(brief, doubts, [item for item in before["skipped"] if item["source"] not in cited])

    @staticmethod
    def doubts(listed, reply):
        places = {entry["label"]: place_of(entry) for entry in listed}
        return [(places[item["where"]], f"\"{item['quote']}\": {item['problem']}") for item in reply["problems"] if item["where"] in places]

    def judged(self, brief, doubts, skipped):
        labels = {place_of(entry): entry["label"] for entry in brief_shape.entries(brief)}
        return {
            "brief": brief, "doubts": doubts, "skipped": skipped,
            "wrong": brief_checks.problems(brief, self.texts, self.source) + [(labels[place], problem) for place, problem in doubts if place in labels],
            "missed": [f"빠진 큰 소식 {item['source']}: {item['why']}" for item in skipped] + unsaid(brief, self.source, self.articles),
            "style": brief_checks.style(brief),
        }

    def fix(self, before, core_only=False):
        lines = problem_lines(before, core_only)
        told = [entry for entry in brief_shape.entries(before["brief"]) if any(line.startswith(f"- {entry['label']}:") for line in lines)]
        keys = {key for entry in told for key in entry["sources"]} | set(NUMBERED.findall("\n".join(lines)))
        if any(entry["field"] == "korea" for entry in told):
            keys |= set(self.facts)
        prompt = f"{self.part(keys)}\n\n[지금 시황]\n{brief_shape.printed(brief_shape.entries(before['brief']))}\n\n[고칠 것]\n" + "\n".join(lines) + f"\n\n{PATCHING}"
        patch = self.asked("fix", self.model, prompt, guide("writer.md", self.source["slot"]), brief_shape.patch_schema(self.schema, before["brief"]))
        return self.review_changes(tidy(brief_shape.patched(before["brief"], patch, self.schema), self.source), before)

    def rewrite(self, before):
        answer = json.dumps(before["brief"], ensure_ascii=False)
        return self.review(self.draft(f"{self.given}\n\n[앞서 쓴 답]\n{answer}\n\n[고칠 것]\n" + "\n".join(problem_lines(before)) + "\n\n고칠 것만 고쳐 전체를 다시 냅니다. 근거가 없는 숫자는 빼거나 근거 번호를 바로잡습니다."))


def write_brief(source, model=WRITER_MODEL, checker=CHECKER_MODEL, ask=writer.ask):
    desk = Desk(source, model, checker, ask)
    drafts = [desk.review(desk.draft(desk.given))]
    drafts[0]["missed"] += brief_checks.unexplained_themes(drafts[0]["brief"], source, desk.articles)
    if problem_lines(drafts[0]):
        drafts.append(desk.rewrite(drafts[0]) if whole_again(drafts[0]) else desk.fix(drafts[0]))
        if wrong_core(drafts[-1]):
            drafts.append(desk.fix(drafts[-1], core_only=True))
    last = drafts[-1]
    failed = {label for label, _ in last["wrong"]}
    return {
        "date": source["date"], "slot": source["slot"], "model": model, "checker": checker, "held": brief_shape.must_hold(last["brief"], failed),
        "brief": brief_shape.without(last["brief"], failed), "facts": desk.facts,
        "articles": {f"N{number}": {key: item[key] for key in ("date", "time", "pressName", "title", "seq", "pressCode", "categoryCode", "link") if key in item} for number, item in enumerate(source["articles"], 1)},
        "problems": {"rounds": [[len(draft[kind]) for kind in ("wrong", "missed", "style")] for draft in drafts], "first": [list(problem) for problem in drafts[0]["wrong"]], "final": [list(problem) for problem in last["wrong"]], "missed": last["missed"], "style": [list(problem) for problem in last["style"]]},
        "attempts": desk.spent,
    }
