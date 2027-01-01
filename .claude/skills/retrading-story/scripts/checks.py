import re

UNITS = {"조": 1e12, "억": 1e8, "만": 1e4, "천": 1e3, "백": 1e2}
AMOUNT = re.compile(r"(?<![A-Za-z0-9.])(\d[\d,]*(?:\.\d+)?)\s*((?:[천백])?[조억만]|천|백)?")
CALENDAR = re.compile(r"(?:\d{4}|\d{2})\s*[~∼-]\s*\d{2,4}\s*년|\d{4}\s*년(?:\s*대)?|\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?|\d{1,2}\s*일|\d{4}-\d{2}-\d{2}")
ORDINAL = re.compile(r"\d+\s*(?:분기|세대|차(?![가-힣])|나노|상(?![가-힣]))|[1-4]Q")
ADVICE = re.compile(r"매수 ?(?:기회|추천|하세요)|사야|담아야|유망(?:하|한|주)|비중을 (?:늘|줄)|저가 ?매수(?:하|할|를 (?:권|추천))|팔아야|추천(?:합|드)|(?:오를|내릴|상승할|하락할) (?:것입니다|전망입니다)")
THOUSANDS = re.compile(r"(\d+)천\s*(\d{1,3})(?=\s*[조억만])")
DAY_COUNT = re.compile(r"(\d+)\s*일")
SMALL_COUNT = 10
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


def source_texts(source, facts):
    texts = {fact["id"]: fact["text"] for fact in facts}
    for prefix, items in (("N", source["articles"]), ("D", source["filings"])):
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


def story_problems(story, source, facts):
    texts = source_texts(source, facts)
    days = {str(bar[0]) for bar in source["bars"]}
    problems = [("headline", None, problem) for problem in text_problems(f"{story['title']} {story['lead']}", story["headlineSources"], texts) + unsaid_status(story, source)]
    for group in ("up", "down", "watch"):
        for index, item in enumerate(story[group]):
            written = " ".join(str(item.get(key, "")) for key in ("title", "text"))
            problems += [(group, index, problem) for problem in text_problems(written, item["sources"], texts)]
    for index, item in enumerate(story["events"]):
        found = text_problems(item["text"], item["sources"], texts)
        if item["date"].replace("-", "") not in days:
            found.append(f"거래일이 아닌 날짜 {item['date']}")
        problems += [("events", index, problem) for problem in found]
    return problems


def without_failed(story, problems):
    failed = {(group, index) for group, index, _ in problems if index is not None}
    kept = dict(story)
    for group in ("up", "down", "watch", "events"):
        kept[group] = [item for index, item in enumerate(story[group]) if (group, index) not in failed]
    return kept


def problem_lines(problems, story):
    lines = []
    for group, index, problem in problems:
        place = "제목과 설명" if index is None else f"{group} {index + 1}번째({story[group][index].get('title') or story[group][index].get('text', '')[:30]})"
        lines.append(f"- {place}: {problem}")
    return "\n".join(lines)
