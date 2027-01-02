import re

import brief_facts
import brief_flow
import checks
from brief_shape import entries
from us_market import SECTORS, figure_values

FORECAST = re.compile(r"전망|관측|예상|가능성|기대(?:된|됩|감에)|주목|수혜|유망|이어질|할 수 있|될 수 있|(?<!사상 )(?<!역대 )최고치")
CLOCK = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")
PERCENT = re.compile(r"\d+\.\d+(?=%)")
LONGEST = {"headline": 38, "summary": 150, "story": 330, "abroad": 90, "moments": 16, "world": 75, "korea": 85, "beats": 75, "issues": 125, "rest": 95, "surges": 40}
LONGEST_TITLE = {"story": 34, "world": 20}
STEP_WORDS = ("장 전", "같은 밤", "마감 뒤")
NO_FULL_SENTENCE = ("headline", "moments")
LARGE_TECH_MOVE = 1.5
LEADERS = 3
PLAIN_ENDING = re.compile(r"(?<!니)다(?:\.|$)")
GAUGE_CALLED = {"WTI": ("WTI", "유가"), "미국 10년 금리": ("10년 금리", "10년물", "국채금리", "국채 금리")}
ALSO_CALLED = {"알파벳": ("알파벳", "구글"), "마이크로소프트": ("마이크로소프트", "MS"), "메타": ("메타",)}


def time_problem(moment, texts, sources, source):
    if not CLOCK.fullmatch(moment) or not any(moment in texts.get(key, "") for key in sources):
        return f"출처에 없는 시각 {moment}"
    return None if brief_flow.inside(source, moment) else f"장이 열려 있지 않던 시각 {moment}"


def known_names(source):
    figures = set(figure_values(source["us"])) if source["slot"] == "06" else set()
    return {"stocks": set(source["names"].values()), "us": figures, "figures": figures}


def step_problem(when, texts, sources):
    if when in STEP_WORDS or (CLOCK.fullmatch(when) and any(when in texts.get(key, "") for key in sources)):
        return None
    return f"when '{when}'은 출처에 있는 HH:MM이나 {', '.join(STEP_WORDS)} 가운데 하나여야 함"


def abroad_numbers(source):
    return {f"N{number}" for number, item in enumerate(source["articles"], 1) if item.get("link")}


def with_known_names(brief, source):
    known = known_names(source)

    def kept(item):
        return {key: [name for name in value if name in known[key]] if key in known else value for key, value in item.items()}

    return {field: [kept(item) for item in value] if isinstance(value, list) else value for field, value in brief.items()}


def without_idle_themes(brief, source):
    if source["slot"] != "16":
        return brief
    prices = brief_facts.Prices(source)
    large = {entry["name"] for entry in brief_facts.moved_themes(prices, prices.days[-1])}

    def worth_telling(item):
        return any(key.startswith("N") for key in item["sources"]) or large & set(item["themes"])

    return {**brief, "rest": [item for item in brief["rest"] if worth_telling(item)]}


def problems(brief, texts, source):
    known = known_names(source)
    prices = brief_facts.Prices(source)
    surged = {prices.names[code] for code, _ in brief_facts.surged_stocks(prices, prices.days[-1])}
    found, abroad = [], abroad_numbers(source)
    for entry in entries(brief):
        item, label = entry["item"], entry["label"]
        if "when" in item and (problem := step_problem(item["when"], texts, entry["sources"])):
            found.append((label, problem))
        if entry["field"] in ("abroad", "world") and not set(entry["sources"]) <= abroad:
            found.append((label, "해외 언론 자료가 아닌 출처"))
        if item.get("step", 1) > len(brief.get("story", [None])):
            found.append((label, f"story에 없는 줄 번호 {item['step']}"))
        found += [(label, problem) for problem in checks.text_problems(entry["text"], entry["sources"], texts)]
        if forecast := FORECAST.search(entry["text"]):
            found.append((label, f"예상으로 읽히는 말 '{forecast.group(0)}'"))
        if item.get("time") and (problem := time_problem(item["time"], texts, entry["sources"], source)):
            found.append((label, problem))
        found += [(label, f"자료에 없는 종목 {name}") for key, names in known.items() for name in item.get(key, []) if name not in names]
        if entry["field"] == "korea" and not item["stocks"]:
            found.append((label, "자료에 있는 국내 종목이 없음"))
        if entry["field"] == "surges" and item["name"] not in surged:
            found.append((label, "크게 오른 종목 자료에 없는 이름"))
    return found


def style(brief):
    found, said = [], {}
    used = {key for field in ("issues",) for item in brief.get(field, []) for key in item["sources"] if key.startswith("N")}
    for entry in entries(brief):
        label, text, longest = entry["label"], entry["item"]["text"], LONGEST[entry["field"]]
        if len(text) > longest:
            found.append((label, f"{len(text)}자로 깁니다. {longest}자 안으로 줄입니다"))
        most = LONGEST_TITLE.get(entry["field"])
        if most and len(entry["item"]["title"]) > most:
            found.append((label, f"title이 {len(entry['item']['title'])}자로 깁니다. {most}자 안으로 줄입니다"))
        if entry["field"] in NO_FULL_SENTENCE:
            continue
        if PLAIN_ENDING.search(text):
            found.append((label, "'-다'로 끝난 문장이 있음. '-습니다'나 명사형으로 고칩니다"))
        for number in sorted(set(PERCENT.findall(text))):
            if number in said:
                found.append((label, f"{said[number]}에 쓴 숫자 {number}%를 되풀이함"))
            said.setdefault(number, label)
        if entry["field"] == "rest" and "issues" in brief and set(entry["sources"]) <= used:
            found.append((label, "이슈에 쓴 기사를 되풀이함"))
    return found


def unsaid_gauges(brief, source, articles):
    told, found = " ".join(entry["text"] for entry in entries(brief) if entry["field"] not in ("headline", "moments")), []
    for entry in source.get("us", {}).get("unusual", []):
        called = GAUGE_CALLED.get(entry["name"], (entry["name"].split("/")[0],))
        if any(word in told for word in called):
            continue
        telling = [key for key, text in articles.items() if any(word in text for word in called)]
        reason = f" 기사 {', '.join(telling[:4])}를 봅니다" if telling else ""
        found.append(f"평소보다 크게 움직였는데 빠진 지표 {entry['name']}: 무슨 일이 있었는지 story나 rest에 넣습니다.{reason}")
    return found


def unsaid_themes(brief, source, articles):
    if source["slot"] != "16":
        return []
    prices = brief_facts.Prices(source)
    said, found = {name for field in ("issues", "rest") for item in brief[field] for name in item["themes"]}, []
    for theme in brief_facts.moved_themes(prices, prices.days[-1]):
        if theme["name"] in said:
            continue
        leaders = theme["members"][:LEADERS] if theme["median"] > 0 else theme["members"][-LEADERS:]
        telling = [key for key, text in articles.items() if theme["name"] in text or any(name in text for name, _ in leaders)]
        reason = f"기사 {', '.join(telling[:5])}에 까닭이 있으면 까닭을, 없으면 움직인 사실만" if telling else "까닭을 전한 기사가 없으니 움직인 사실만"
        found.append(f"{theme['name']} {brief_facts.percent_text(theme['median'])}: 크게 움직인 테마인데 issues와 rest의 themes에 없음. {reason} rest에 씀")
    return found


def unsaid_large_tech(brief, source, articles):
    if source["slot"] != "06":
        return []
    written, found = " ".join(f"{item['title']} {item['text']}" for item in brief["story"]), []
    for name in SECTORS["대형 기술주"]:
        change = source["us"]["sectors"]["대형 기술주"].get(name)
        called = ALSO_CALLED.get(name, (name,))
        telling = [key for key, text in articles.items() if any(word in text for word in called)]
        if change is not None and abs(change) >= LARGE_TECH_MOVE and telling and not any(word in written for word in called):
            found.append(f"{name} {brief_facts.percent_text(change)}: 크게 움직인 대형 기술주인데 story에 없음. 기사 {', '.join(telling[:4])}에 까닭이 있으면 story에 씀")
    return found
