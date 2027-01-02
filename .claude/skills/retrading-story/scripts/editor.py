import json
from datetime import date
from pathlib import Path

import checks
import facts
import writer

PROMPT_FILE = Path(__file__).resolve().parents[1] / "editor.md"
TASK = "이야기 고치기"
MOST_SCENES = 6
MOST_FILING_BODIES = 5
FILING_CHARS = 4000
HEADLINE = ("title", "lead", "why")
QUESTION_WORDS = ("title", "when", "known", "unknown")
REPORT_CODES = {quarter: code for code, quarter in facts.QUARTERS.items()}
NO_STORY = "뚜렷한 이야기 없음"
PARTS = ["headline", "lastScene", "newScene", "questions"]
ONE_SCENE = {"type": "object", "properties": writer.SCENE, "required": list(writer.SCENE), "additionalProperties": False}
SCHEMA = {
    "type": "object", "required": ["changed"], "additionalProperties": False,
    "properties": {"changed": {"type": "array", "items": {"type": "string", "enum": PARTS}}, **{name: writer.TEXT for name in HEADLINE}, "lastScene": ONE_SCENE, "newScene": ONE_SCENE, "questions": writer.STORY["questions"]},
}


def with_earnings(series, earnings):
    given = [point for entry in series["series"] for point in entry["points"]]
    known = [point for point in given if point["status"] == "available"]
    told = {(point["businessYear"], point["reportCode"]) for point in given if point["status"] == "available" or point.get("isRestated")}
    added = {(item["year"], REPORT_CODES[item["quarter"]]): item["operatingProfit"] for item in earnings}
    points = known + [{"businessYear": year, "reportCode": code, "status": "available", "value": value} for (year, code), value in added.items() if (year, code) not in told]
    return {"series": [{"metric": "operating_income", "points": sorted(points, key=lambda point: (point["businessYear"], facts.QUARTERS[point["reportCode"]]))}]}


def earnings_line(item):
    return f"{item['year']}년 {item['quarter']}분기 영업이익{'(잠정)' if item['isPreliminary'] else ''} {facts.won(item['operatingProfit'])} 발표"


def next_number(story):
    return max((int(source["id"][1:]) for source in story["sources"] if source["id"].startswith("E")), default=0) + 1


def new_facts(case):
    ranked = sorted(case["facts"], key=lambda item: (item["weight"] == "rewrite", item["date"]), reverse=True)
    opened = {item["receiptNo"] for item in ranked[:MOST_FILING_BODIES]}
    told = [{"date": item["date"], "kind": "filing", "text": earnings_line(item), "press": "공시", "article": None, "body": ""} for item in case["earnings"]]
    told += [{"date": item["date"], "kind": "filing", "text": item["line"], "press": "공시", "article": None, "body": item["body"][:FILING_CHARS] if item["receiptNo"] in opened else ""} for item in case["facts"]]
    told += [{"date": item["date"], "kind": "article", "text": item["title"], "press": item["press"], "article": item["article"], "body": item["body"]} for item in case["articles"]]
    first = next_number(case["story"])
    return [{**item, "id": f"E{number}"} for number, item in enumerate(sorted(told, key=lambda item: item["date"]), first)]


def trading_days(case):
    return [checks.dashed(bar[0]) for bar in case["longBars"]]


def may_add_scene(case):
    scenes, days = case["story"]["yearScenes"], trading_days(case)
    return 0 < len(scenes) < MOST_SCENES and sum(day >= scenes[-1]["from"] for day in days) >= checks.SHORTEST_SCENE_DAYS * 2


def type_of(case):
    told = case["story"]["type"]
    if told == NO_STORY:
        return told
    quarters = with_earnings(case["quarters"], case["announced"])
    return facts.TYPES.get((facts.price_direction(case["longBars"]), facts.profit_direction(quarters)), facts.UNDECIDED)


def price_since(case):
    day = int(case["story"]["date"].replace("-", ""))
    first = next((index for index, bar in enumerate(case["longBars"]) if bar[0] > day), None)
    if not first:
        return ""
    window = case["longBars"][first - 1:]
    low, high = min(window, key=lambda bar: bar[1]), max(window, key=lambda bar: bar[1])
    moves = facts.moves_fact(window)
    return f"지난 글 뒤 주가: {facts.day_text(window[0][0])} {window[0][1]:,.0f}원에서 {facts.day_text(window[-1][0])} {window[-1][1]:,.0f}원({facts.percent(window[-1][1], window[0][1]):+.1f}%), 그 사이 최고 {high[1]:,.0f}원({facts.day_text(high[0])}), 최저 {low[1]:,.0f}원({facts.day_text(low[0])}){'. 크게 움직인 날: ' + moves if moves else ''}"


def own_facts(case):
    quarters = with_earnings(case["quarters"], case["announced"])
    return "\n".join(line for line in (facts.quarters_fact(quarters, "operating_income", "영업이익"), price_since(case)) if line)


def written_question(item):
    quarter = item.get("answeredBy")
    return {**{name: item[name] for name in (*QUESTION_WORDS, "sources")}, "due": item.get("due") or "", "quarter": f"{quarter['year']}Q{quarter['quarter']}" if quarter else ""}


def brief(case, added):
    story, scenes = case["story"], case["story"]["yearScenes"]
    shown = {**{name: story[name] for name in HEADLINE}, "questions": [written_question(item) for item in story["questions"]]}
    if scenes:
        shown["lastScene"] = scenes[-1]
    lines = [f"종목: {story['name']}({story['code']}), 기준일 {case['date']}, 지난 글 {story['date']}", f"유형: {type_of(case)}", "", "[우리 자료]", own_facts(case), "", "[앞선 장면]"]
    lines += [f"{scene['from']} {scene['name']}: {scene['title']}" for scene in scenes[:-1]]
    lines += ["", "[지금 글]", json.dumps(shown, ensure_ascii=False), "새 장면을 더할 수 있음" if may_add_scene(case) else "새 장면을 더할 수 없음", "", "[새 사실]"]
    lines += [f"{item['id']} {item['date']} {'공시' if item['kind'] == 'filing' else '기사 ' + item['press']}: {item['text']}{chr(10) + item['body'] if item['body'] else ''}" for item in added]
    return "\n".join(lines)


def words_problems(text, known):
    problems = [f"자료에 없는 숫자 {number}" for number in checks.missing_numbers(text, known)]
    problems += [f"자료에 없는 날짜 {day}" for day in checks.missing_dates(text, known)]
    advice = checks.ADVICE.search(text)
    return problems + ([f"권유하거나 단정하는 표현 '{advice.group(0)}'"] if advice else [])


def scene_problems(part, scene, case, known, ids):
    days, last = trading_days(case), case["story"]["yearScenes"][-1]
    problems = words_problems(" ".join(scene[word] for word in checks.SCENE_WORDS), known)
    problems += [f"출처에 없는 번호 {key}" for key in scene["sources"] if key not in ids]
    if not scene["sources"]:
        problems.append("출처 없음")
    if part == "newScene":
        if not may_add_scene(case):
            return [*problems, "새 장면을 더할 수 없음"]
        if scene["from"] not in days:
            return [*problems, f"거래일이 아닌 날짜 {scene['from']}"]
        if days.index(scene["from"]) - next(index for index, day in enumerate(days) if day >= last["from"]) < checks.SHORTEST_SCENE_DAYS or len(days) - days.index(scene["from"]) < checks.SHORTEST_SCENE_DAYS:
            return [*problems, f"장면이 {checks.SHORTEST_SCENE_DAYS}거래일보다 짧음"]
    start = next(index for index, day in enumerate(days) if day >= (scene["from"] if part == "newScene" else last["from"]))
    wrong = checks.direction_problem(scene, facts.percent(case["longBars"][-1][1], case["longBars"][max(0, start - 1)][1]))
    return [*problems, *([wrong] if wrong else [])]


def question_problems(item, case, known, ids):
    answered = {f"{found['year']}Q{found['quarter']}" for found in case["earnings"]}
    written = " ".join(item[word] for word in QUESTION_WORDS)
    problems = words_problems(written, known) + checks.question_problems(item, case["date"]) + checks.wording_problems(written, case["story"]["name"])
    problems += [f"출처에 없는 번호 {key}" for key in item["sources"] if key not in ids]
    return problems + (["이미 나온 실적을 묻는 질문"] if item["quarter"] in answered else [])


def edit_problems(reply, case, added):
    story, changed = case["story"], reply["changed"]
    missing = [name for part in changed for name in (HEADLINE if part == "headline" else (part,)) if name not in reply]
    if missing:
        return [f"{name}이 빠짐" for name in missing]
    if {"lastScene", "newScene"} <= set(changed):
        return ["lastScene과 newScene을 함께 냄"]
    if "lastScene" in changed and not story["yearScenes"]:
        return ["고칠 장면이 없음"]
    told = [f"{item['date']} {item['text']} {item['body']}" for item in added] + [case["date"], own_facts(case), json.dumps([story[name] for name in (*HEADLINE, "date", "yearScenes", "fiveYearScenes", "questions")], ensure_ascii=False)]
    known, ids = " ".join(told), {item["id"] for item in [*story["sources"], *added]}
    problems = []
    if "headline" in changed:
        headline = " ".join(reply[name] for name in HEADLINE)
        problems += [f"제목과 설명: {problem}" for problem in words_problems(headline, known) + checks.price_problem(headline) + checks.wording_problems(headline, story["name"])]
    elif case["earnings"]:
        problems.append("제목과 설명: 새 실적이 나왔는데 고치지 않음")
    for part in ("lastScene", "newScene"):
        if part in changed:
            problems += [f"{part}: {problem}" for problem in scene_problems(part, reply[part], case, known, ids)]
    questions = reply["questions"] if "questions" in changed else [written_question(item) for item in story["questions"]]
    for number, item in enumerate(questions, 1):
        found = question_problems(item, case, known, ids)
        problems += [f"questions {number}번째({item['title']}): {problem}" for problem in found if "questions" in changed or problem == "이미 나온 실적을 묻는 질문"]
    return problems


def inside_window(scenes, days, first):
    kept = [scene for index, scene in enumerate(scenes) if index + 1 == len(scenes) or scenes[index + 1]["from"] > first]
    opening = next(day for day in days if day >= first)
    return [{**scene, "from": max(scene["from"], opening)} if index == 0 else scene for index, scene in enumerate(kept)]


def joined_scenes(reply, story, days, today):
    scenes = list(story["yearScenes"])
    if "lastScene" in reply["changed"]:
        scenes[-1] = {**reply["lastScene"], "from": scenes[-1]["from"]}
    if "newScene" in reply["changed"]:
        scenes.append(reply["newScene"])
    day = date.fromisoformat(today)
    return inside_window(scenes, days, f"{day.year - 1}{today[4:]}") if scenes else []


def joined(reply, case, added, model, stored_question):
    story, changed = case["story"], reply["changed"]
    edited = {**story, "date": case["date"], "type": type_of(case), "model": model, "yearScenes": joined_scenes(reply, story, trading_days(case), case["date"])}
    if "headline" in changed:
        edited |= {name: reply[name] for name in HEADLINE}
    if "questions" in changed:
        edited["questions"] = [stored_question(item) for item in reply["questions"]]
    used = {key for name in ("yearScenes", "fiveYearScenes", "questions") for item in edited[name] for key in item["sources"]}
    fresh = [{"id": item["id"], "kind": item["kind"], "label": item["text"], "date": item["date"], "press": item["press"], "article": item["article"]} for item in added]
    edited["sources"] = [source for source in [*story["sources"], *fresh] if source["id"] in used]
    return edited


def edit(case, model, stored_question, asking=writer.ask):
    added = new_facts(case)
    prompt, instructions = brief(case, added), PROMPT_FILE.read_text()
    reply, spent = asking(model, prompt, instructions, SCHEMA)
    first = edit_problems(reply, case, added)
    calls, final = [spent], first
    if first:
        listed = "\n".join(f"- {problem}" for problem in first)
        reply, spent = asking(model, f"{prompt}\n\n[앞서 쓴 답]\n{json.dumps(reply, ensure_ascii=False)}\n\n[고칠 것]\n{listed}\n\n고칠 것만 고쳐 답 전체를 다시 냅니다.", instructions, SCHEMA)
        calls.append(spent)
        final = edit_problems(reply, case, added)
    return {
        "code": case["story"]["code"], "name": case["story"]["name"], "changed": [] if final else reply["changed"], "problems": {"first": first, "final": final},
        "story": None if final or not reply["changed"] else joined(reply, case, added, model, stored_question),
        "seen": case["seen"],
        "call": {"task": TASK, "model": model, **{name: sum(call[name] for call in calls) for name in ("input", "output", "usd")}},
    }
