import re
from concurrent.futures import ThreadPoolExecutor

import checks
import fact_reader
import writer

PROMPT_FILE = fact_reader.SKILL / "business-reader.md"
TASK = "사업 내용 읽기"
LINE_CHARS = (10, 60)
NAME_CHARS = 24
MOST_PARTS = 6
FULL = 0.97
MOST_OVERLAP = 1.35
CLEAR_OVERLAP = 1.03
MOST_DRIFT = 0.05
MOST_OF_ONE = 0.9
MORE_SPLIT = "한 줄이 매출의 90%를 넘음. 제품이나 지역으로 더 나눈 회사 전체 매출 표가 있으면 그 표로 바꾸고, 없으면 그대로 둠"
UNITS = (1, 1e3, 1e6, 1e8, 1e12)
NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")
PART = {"name": writer.TEXT, "about": writer.TEXT, "amount": writer.TEXT, "before": writer.TEXT}
ANSWER = {"line": writer.TEXT, "basis": {"type": "string", "enum": ["segment", "product", "region", "none"]}, "parts": writer.listed(PART, MOST_PARTS)}
SCHEMA = {"type": "object", "properties": ANSWER, "required": list(ANSWER), "additionalProperties": False}


def numbers(text):
    return {found.replace(",", "") for found in NUMBER.findall(text)}


def told_number(text, known):
    found = NUMBER.fullmatch(text.strip().removesuffix("%").strip())
    digits = found.group(0).replace(",", "") if found else None
    return float(digits) if digits in known else None


def line_problem(line, body):
    if not LINE_CHARS[0] <= len(line) <= LINE_CHARS[1]:
        return f"한 줄의 길이가 {len(line)}자"
    if not line.endswith("회사입니다"):
        return "한 줄이 '회사입니다'로 끝나지 않음"
    missing = checks.missing_numbers(line, body)
    if missing:
        return f"본문에 없는 숫자 {', '.join(missing)}"
    return "권유하거나 단정하는 표현" if checks.ADVICE.search(line) else None


def scale_of(values, whole):
    return next((unit for unit in UNITS if whole and FULL <= sum(values) * unit / whole <= MOST_OVERLAP), None)


def has_same_period(values, past, unit, report):
    if unit is None or None in past or not report["revenueBefore"]:
        return False
    return abs(sum(past) * unit / report["revenueBefore"] - sum(values) * unit / report["revenue"]) <= MOST_DRIFT


def parts_of(answer, report):
    known = numbers(report["body"])
    parts = answer["parts"]
    if answer["basis"] == "none" or not parts:
        return [], None
    values = [told_number(part["amount"], known) for part in parts]
    wrong = [part["amount"] for part, value in zip(parts, values) if not value]
    if wrong:
        return [], f"본문에 없는 금액 {', '.join(wrong)}"
    if any(len(part["name"]) > NAME_CHARS or not part["name"].strip() for part in parts):
        return [], "매출 구성의 이름이 비었거나 너무 김"
    total, unit = sum(values), scale_of(values, report["revenue"])
    if unit is None and not FULL <= total / 100 <= MOST_OVERLAP:
        return [], f"나눈 금액의 합 {total:,.0f}이 회사 매출과 맞지 않음. 회사 전체 매출을 빠짐없이 나눈 표의 가장 최근 누적 금액이어야 함"
    past = [told_number(part["before"], known) for part in parts]
    has_past = has_same_period(values, past, unit, report)
    told = [
        {"name": part["name"].strip(), "about": part["about"].strip(), "share": value / total, "amount": value * unit if unit else None, "before": before * unit if has_past else None}
        for part, value, before in zip(parts, values, past)
    ]
    return sorted(told, key=lambda part: -part["share"]), None


def overlaps(answer, report):
    values = [told_number(part["amount"], numbers(report["body"])) or 0 for part in answer["parts"]]
    unit = scale_of(values, report["revenue"])
    return sum(values) * unit / report["revenue"] > CLEAR_OVERLAP if unit else sum(values) / 100 > CLEAR_OVERLAP


def prompt_of(report, problem=None):
    again = f"\n\n(앞서 쓴 답이 걸렸습니다: {problem}. 고쳐서 다시 적습니다.)" if problem else ""
    return f"{report['name']} {report['year']}년 {report['quarter']}분기까지의 보고서\n\n{report['body']}{again}"


def read_one(report, asking=writer.ask):
    hint, calls, answers = None, [], []
    for _ in range(2):
        answer, spent = asking(fact_reader.MODEL, prompt_of(report, hint), PROMPT_FILE.read_text(), SCHEMA)
        calls.append(spent)
        bad_line, (parts, bad_parts) = line_problem(answer["line"].strip(), report["body"]), parts_of(answer, report)
        answers.append((answer, bad_line, parts, bad_parts))
        hint = bad_line or bad_parts or (MORE_SPLIT if parts and parts[0]["share"] > MOST_OF_ONE else None)
        if hint is None:
            break
    answer, bad_line, parts, bad_parts = min(reversed(answers), key=lambda one: (one[1] is not None, len(one[2]) < 2))
    problem = bad_line or bad_parts
    parts = parts if len(parts) > 1 else []
    told = {
        **{name: report[name] for name in ("code", "receiptNo", "year", "quarter")}, "problem": problem,
        "line": None if bad_line else answer["line"].strip(), "basis": answer["basis"] if parts else None,
        "parts": parts, "overlaps": bool(parts) and overlaps(answer, report),
    }
    return {"call": {"task": TASK, "model": fact_reader.MODEL, **{name: sum(call[name] for call in calls) for name in ("input", "output", "usd")}}, "business": told}


def read(reports, asking=writer.ask):
    def attempt(report):
        try:
            return read_one(report, asking)
        except fact_reader.FAILED:
            return None

    with ThreadPoolExecutor(fact_reader.READERS) as pool:
        yield from pool.map(attempt, reports)
