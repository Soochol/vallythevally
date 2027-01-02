import re
from datetime import date

import facts

UNITS = {"조": 1e12, "억": 1e8, "만": 1e4, "천": 1e3, "백": 1e2}
AMOUNT = re.compile(r"(?<![A-Za-z0-9.])(\d[\d,]*(?:\.\d+)?)\s*((?:[천백])?[조억만]|천|백)?")
CALENDAR = re.compile(r"(?:\d{4}|\d{2})\s*[~∼-]\s*\d{2,4}\s*년|\d{4}\s*년(?:\s*대)?|\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?|\d{1,2}\s*일|\d{4}-\d{2}-\d{2}|\d{4}\.\s?\d{1,2}\.\s?\d{1,2}")
ORDINAL = re.compile(r"\d+\s*(?:분기|세대|차(?![가-힣])|나노|상(?![가-힣]))|[1-4]Q")
ADVICE = re.compile(r"매수 ?(?:기회|추천|하세요)|사야|담아야|유망(?:하|한|주)|비중을 (?:늘|줄)|저가 ?매수(?:하|할|를 (?:권|추천))|팔아야|추천(?:합|드)|(?:오를|내릴|상승할|하락할) (?:것입니다|전망입니다)")
PRICE_NOW = re.compile(r"종가|(?:최고가?|최저가?|고점|저점)(?:보다|에서| 대비)[^.]{0,12}\d|주가[^.]{0,8}\d[\d,.]*\s*(?:%|원)")
RELATIVE_YEAR = re.compile(r"내후년|내년|올해|작년|재작년|지난해")
BROKER_VIEW = re.compile(r"목표 ?주가|목표가|적정 ?주가|투자 ?의견|증권사|[가-힣A-Za-z]+증권(?=[은이도])")
SHORT_LAST_SCENE_DAYS = 15
FLAT_PERCENT = 3
QUARTER = re.compile(r"\d{4}Q[1-4]")
THOUSANDS = re.compile(r"(\d+)천\s*(\d{1,3})(?=\s*[조억만])")
FULL_DATE = re.compile(r"(?<!\d)(?:20\d{2}(\d{2})(\d{2})|(?:20)?\d{2}\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2}))(?!\d)")
MONTH_DAY = re.compile(r"(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일")
BARE_DAY = re.compile(r"(?<![\d월.])(?<!월 )(\d{1,2})\s*일(?!\s*간)")
DAY_COUNT = re.compile(r"(\d+)\s*일")
SMALL_COUNT = 10
SCENE_SETS = {"yearScenes": facts.year_window, "fiveYearScenes": facts.five_year_window}
SCENE_WORDS = ("name", "title", "happened", "thought")
SHORTEST_SCENE_DAYS = 5
SCENE_SOURCE_DAYS = 10
PRICE_ROSE = re.compile(r"주가[^.]{0,14}(?:올랐|뛰었|상승했)")
PRICE_FELL = re.compile(r"주가[^.]{0,14}(?:내렸|떨어졌|빠졌|하락했|내려왔|내려갔)")
STATUS_WORDS = {"거래정지": re.compile(r"정지|멈"), "관리종목": re.compile(r"관리종목")}


def amounts(text):
    text = ORDINAL.sub(" ", CALENDAR.sub(" ", text))
    text = THOUSANDS.sub(lambda match: str(int(match.group(1)) * 1000 + int(match.group(2))), text)
    found, previous = [], None
    for match in AMOUNT.finditer(text):
        digits, unit = match.group(1).rstrip(","), match.group(2) or ""
        number = float(digits.replace(",", ""))
        scale = 1.0
        for letter in unit:
            scale *= UNITS[letter]
        decimals = len(digits.split(".")[1]) if "." in digits else 0
        step = scale / 10 ** decimals
        value = number * scale
        if scale > 1 and len(digits) >= 3 and digits.endswith("0") and "," not in digits:
            step = scale * 10 ** (len(digits) - len(digits.rstrip("0")))
        joined = previous and unit != "" and previous["scale"] > scale and text[previous["end"]:match.start()].strip() == ""
        tail = previous and unit == "" and previous["scale"] >= 1e4 and text[previous["end"]:match.start()].strip() == "" and number < previous["scale"]
        if joined or tail:
            previous.update(value=previous["value"] + value, step=step, scale=scale, end=match.end(), text=text[previous["start"]:match.end()])
            continue
        previous = {"value": value, "step": step, "scale": scale, "start": match.start(), "end": match.end(), "text": match.group(0).strip()}
        found.append(previous)
    return found


def missing_numbers(text, source_text):
    known = [entry["value"] for entry in amounts(source_text)] + [float(days) for days in DAY_COUNT.findall(source_text)]
    missing = []
    for entry in amounts(text):
        if entry["scale"] == 1 and entry["step"] == 1 and entry["value"] <= SMALL_COUNT:
            continue
        if not any(abs(entry["value"] - value) <= entry["step"] / 2 * 1.0001 for value in known):
            missing.append(entry["text"])
    return missing


def month_days(text):
    found = [match for pattern in (FULL_DATE, MONTH_DAY) for match in pattern.finditer(text)]
    return {tuple(int(part) for part in match.groups() if part) for match in found}


def missing_dates(text, source_text):
    known = month_days(source_text)
    bare = {int(day) for day in BARE_DAY.findall(source_text)}
    return [f"{month}월 {day}일" for month, day in sorted(month_days(text) - known) if day not in bare]


def source_texts(source, built):
    texts = {fact["id"]: fact["text"] for fact in built}
    for prefix, items in (("N", source["articles"]), ("D", source["filings"]), ("P", source["past"])):
        for index, item in enumerate(items, 1):
            texts[f"{prefix}{index}"] = f"{item['title']} {item['body']}"
    return texts


def text_problems(text, cited, texts):
    problems = [f"출처에 없는 번호 {key}" for key in cited if key not in texts]
    if not cited:
        problems.append("출처 없음")
    joined = " ".join(texts[key] for key in cited if key in texts)
    problems += [f"출처에서 찾지 못한 숫자 {number}" for number in missing_numbers(text, joined)]
    if ADVICE.search(text):
        problems.append(f"권유하거나 단정하는 표현 '{ADVICE.search(text).group(0)}'")
    return problems


def unsaid_status(story, source):
    headline = f"{story['title']} {story['lead']}"
    return [f"거래소 지정 상태 '{mark}'가 설명에 없음" for mark, words in STATUS_WORDS.items() if mark in source["status"] and not words.search(headline)]


def price_problem(headline):
    found = PRICE_NOW.search(headline)
    return [f"날마다 바뀌는 주가 숫자 '{found.group(0)}'"] if found else []


def wording_problems(text, name):
    year = RELATIVE_YEAR.search(text)
    views = [found.group(0) for found in BROKER_VIEW.finditer(text) if found.group(0) != name]
    return [*([f"읽는 때에 따라 뜻이 바뀌는 말 '{year.group(0)}'. 연도로 적음"] if year else []), *([f"증권사의 전망이나 의견 '{views[0]}'"] if views else [])]


def question_problems(item, told_on):
    problems = []
    due, quarter = item.get("due", ""), item.get("quarter", "")
    if due:
        try:
            if date.fromisoformat(due) <= date.fromisoformat(told_on):
                problems.append(f"due {due}이 기준일보다 앞섬")
        except ValueError:
            problems.append(f"due {due}이 날짜가 아님")
    if quarter and not QUARTER.fullmatch(quarter):
        problems.append(f"quarter {quarter}의 모양이 다름")
    return problems


def dashed(day):
    text = str(day)
    return f"{text[:4]}-{text[4:6]}-{text[6:]}"


def with_window_starts(story, source):
    started = dict(story)
    for key, window_of in SCENE_SETS.items():
        window = window_of(source)
        scenes = story[key] if len(window) > 1 else []
        started[key] = [{**scene, "from": dashed(window[0][0])} if index == 0 else scene for index, scene in enumerate(scenes)]
    return started


def without_flat_ending(story, source):
    if len(story["yearScenes"]) < 3:
        return story
    days, closes = zip(*((dashed(bar[0]), bar[1]) for bar in facts.year_window(source)))
    scenes = story["yearScenes"]
    if len(scenes) < 3 or scenes[-1]["from"] not in days:
        return story
    start = days.index(scenes[-1]["from"])
    if len(days) - start > SHORT_LAST_SCENE_DAYS or abs(facts.percent(closes[-1], closes[max(0, start - 1)])) >= FLAT_PERCENT:
        return story
    *earlier, before, last = scenes
    joined = {**before, "happened": f"{before['happened']} {last['happened']}", "thought": last["thought"], "sources": list(dict.fromkeys([*before["sources"], *last["sources"]]))}
    return {**story, "yearScenes": [*earlier, joined]}


def source_dates(source):
    return {f"{prefix}{index}": item["date"] for prefix, items in (("N", source["articles"]), ("D", source["filings"]), ("P", source["past"])) for index, item in enumerate(items, 1)}


def scene_ends(scenes, days):
    positions = [days.index(scene["from"]) for scene in scenes]
    return [*(position - 1 for position in positions[1:]), len(days) - 1]


def direction_problem(scene, change):
    words = f"{scene['title']} {scene['happened']}"
    rose, fell = PRICE_ROSE.search(words), PRICE_FELL.search(words)
    if rose and not fell and change < 0 or fell and not rose and change > 0:
        return f"이 기간 주가는 {change:+.1f}%인데 글의 방향이 다름"
    return None


def near_source(scene, first, last, dates):
    days = [date.fromisoformat(dates[key]) for key in scene["sources"] if key in dates]
    start, end = date.fromisoformat(first), date.fromisoformat(last)
    return any((start - day).days <= SCENE_SOURCE_DAYS and (day - end).days <= SCENE_SOURCE_DAYS for day in days)


def scene_problems(key, scenes, window, texts, dates):
    days = [dashed(bar[0]) for bar in window]
    unknown = [(key, index, f"거래일이 아니거나 기간 밖인 날짜 {scene['from']}") for index, scene in enumerate(scenes) if scene["from"] not in days]
    if unknown:
        return unknown
    problems = []
    for index, (scene, end) in enumerate(zip(scenes, scene_ends(scenes, days))):
        start = days.index(scene["from"])
        found = text_problems(" ".join(scene[word] for word in SCENE_WORDS), scene["sources"], texts)
        if end - start + 1 < SHORTEST_SCENE_DAYS:
            found.append(f"장면이 {SHORTEST_SCENE_DAYS}거래일보다 짧거나 순서가 뒤바뀜")
        else:
            found += [problem for problem in [direction_problem(scene, facts.percent(window[end][1], window[max(0, start - 1)][1]))] if problem]
            if not near_source(scene, days[start], days[end], dates):
                found.append(f"{days[start]}부터 {days[end]}까지의 기사나 공시를 출처로 적지 않음")
        problems += [(key, index, problem) for problem in found]
    return problems


def story_problems(story, source, built):
    texts, dates = source_texts(source, built), source_dates(source)
    headline = f"{story['title']} {story['lead']} {story['why']}"
    problems = [("headline", None, problem) for problem in text_problems(headline, story["headlineSources"], texts) + unsaid_status(story, source) + price_problem(headline) + wording_problems(headline, source["name"])]
    for key, window_of in SCENE_SETS.items():
        problems += scene_problems(key, story[key], window_of(source), texts, dates)
    for index, item in enumerate(story["questions"]):
        written = " ".join(item[word] for word in ("title", "when", "known", "unknown"))
        problems += [("questions", index, problem) for problem in text_problems(written, item["sources"], texts) + question_problems(item, source["date"]) + wording_problems(written, source["name"])]
    return problems


def without_failed(story, problems):
    failed = {(group, index) for group, index, _ in problems if index is not None}
    broken = {group for group, _ in failed if group in SCENE_SETS}
    kept = {**story, **{key: [] for key in broken}}
    kept["questions"] = [item for index, item in enumerate(story["questions"]) if ("questions", index) not in failed]
    return kept


def problem_lines(problems, story):
    places = {"yearScenes": "지난 1년 장면", "fiveYearScenes": "지난 5년 장면", "questions": "아직 정해지지 않은 것"}
    lines = []
    for group, index, problem in problems:
        place = "제목과 설명" if index is None else f"{places[group]} {index + 1}번째({story[group][index]['title']})"
        lines.append(f"- {place}: {problem}")
    return "\n".join(lines)
