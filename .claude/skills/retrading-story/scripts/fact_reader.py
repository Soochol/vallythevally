import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import checks
import writer

PROMPT_FILE = Path(__file__).resolve().parents[1] / "reader.md"
MODEL = "claude-haiku-5-5"
TASK = "공시 읽기"
BATCH = 10
READERS = 4
FAILURES_TO_SKIP = 3
LONGEST_LINE = 100
WEIGHTS = ("rewrite", "listed", "routine")
ALWAYS_REWRITE = re.compile(r"횡령|배임|감사의견|의견거절|상장폐지|상장적격성|부도발생|회생절차 ?개시|파산선고")
ITEM = {"no": {"type": "integer"}, "line": writer.TEXT, "evidence": writer.TEXT, "weight": {"type": "string", "enum": list(WEIGHTS)}}
SCHEMA = {"type": "object", "properties": {"items": writer.listed(ITEM, BATCH)}, "required": ["items"], "additionalProperties": False}
FAILED = (writer.WriterFailed, subprocess.TimeoutExpired)
LONG_WON = re.compile(r"(\d{1,3}(?:,\d{3}){2,}|\d{9,})\s*원")
TRILLION, HUNDRED_MILLION = 10 ** 12, 10 ** 8


def short_won(match):
    won = int(match.group(1).replace(",", ""))
    if won < HUNDRED_MILLION:
        return match.group(0)
    if won >= TRILLION:
        return f"{won / TRILLION:.1f}조원"
    size = won / HUNDRED_MILLION
    return f"{size:,.0f}억원" if size >= 100 else f"{size:.1f}".removesuffix(".0") + "억원"


def shortened(line):
    amounts = {match.group(0) for match in LONG_WON.finditer(line)}
    short = {LONG_WON.sub(short_won, amount) for amount in amounts}
    return LONG_WON.sub(short_won, line) if len(short) == len(amounts) else line


def squeezed(text):
    return re.sub(r"\s+", "", text)


def problem_of(item, filing):
    line, body = item["line"], f"{filing['title']} {filing['body']}"
    if not line.strip() or len(line) > LONGEST_LINE:
        return f"한 줄의 길이가 {len(line)}자"
    missing = checks.missing_numbers(line, body)
    if missing:
        return f"본문에 없는 숫자 {', '.join(missing)}"
    wrong_days = checks.missing_dates(line, f"{filing['date']} {body}")
    if wrong_days:
        return f"본문에 없는 날짜 {', '.join(wrong_days)}"
    if not item["evidence"].strip() or squeezed(item["evidence"]) not in squeezed(body):
        return "본문에 없는 근거 구절"
    if checks.ADVICE.search(line):
        return "권유하거나 단정하는 표현"
    return None


def prompt_of(filings, problems=None):
    lines = []
    for number, filing in enumerate(filings, 1):
        lines += [f"[{number}] {filing['name']}({filing['code']}) {filing['date']} | {filing['title']}", filing["body"]]
        if problems:
            lines.append(f"(앞서 쓴 답이 걸렸습니다: {problems[filing['receiptNo']]}. 고쳐서 다시 적습니다.)")
        lines.append("")
    return "\n".join(lines)


def is_grave(title):
    return not title.startswith("[") and ALWAYS_REWRITE.search(title) is not None


def fact_of(filing, item, problem):
    told = item if problem is None else None
    return {
        "receiptNo": filing["receiptNo"], "code": filing["code"], "date": filing["date"], "problem": problem,
        "line": shortened(told["line"].strip()) if told else None,
        "evidence": told["evidence"].strip() if told else None,
        "weight": "rewrite" if is_grave(filing["title"]) else told["weight"] if told else None,
    }


def ask_batch(filings, asking, problems=None):
    reply, spent = asking(MODEL, prompt_of(filings, problems), PROMPT_FILE.read_text(), SCHEMA)
    items = {item["no"]: item for item in reply["items"]}
    answered = [(filing, items.get(number)) for number, filing in enumerate(filings, 1)]
    return [(filing, item, problem_of(item, filing) if item else "답이 빠짐") for filing, item in answered], {"task": TASK, "model": MODEL, **{name: spent[name] for name in ("input", "output", "usd")}}


def read_batch(filings, asking=writer.ask):
    first, spent = ask_batch(filings, asking)
    failed = {filing["receiptNo"]: problem for filing, _, problem in first if problem}
    if not failed:
        return [{"call": spent, "facts": [fact_of(*answer) for answer in first]}]
    passed = {"call": spent, "facts": [fact_of(*answer) for answer in first if answer[2] is None]}
    again, spent_again = ask_batch([filing for filing in filings if filing["receiptNo"] in failed], asking, failed)
    return [passed, {"call": spent_again, "facts": [fact_of(*answer) for answer in again]}]


def read_one_by_one(filings, asking):
    found, failures = [], 0
    for filing in filings:
        try:
            found += read_batch([filing], asking)
            failures = 0
        except FAILED:
            failures += 1
            if failures == FAILURES_TO_SKIP:
                break
    return found


def read_group(filings, asking):
    try:
        return read_batch(filings, asking)
    except FAILED:
        return read_one_by_one(filings, asking)


def read(filings, asking=writer.ask):
    groups = [filings[start:start + BATCH] for start in range(0, len(filings), BATCH)]
    with ThreadPoolExecutor(READERS) as pool:
        yield from pool.map(lambda group: read_group(group, asking), groups)
