#!/usr/bin/env python3
from collections import Counter
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parent.parent
ALLOWLIST = Path(__file__).with_name("counted-wait-allowlist.txt")
FIXED_ALLOWLIST = Path(__file__).with_name("fixed-wait-allowlist.txt")
LITERALS = re.compile(
    r'//[^\n]*'
    r'|/\*.*?\*/'
    r'|\b(?:br|r)(?P<hashes>#*)".*?"(?P=hashes)'
    r'|"(?:\\.|[^"\\])*"'
    r"|'(?:\\[^\n]|[^'\\\n])'",
    re.DOTALL,
)
COUNTED_LOOP = re.compile(r"\bfor\s+\w+\s+in\s+\(?[\d_]+\.\.=?[\d_]+\)?\s*\{")
FUNCTION = re.compile(r"\bfn\s+(\w+)")
SLEEP = re.compile(r"\bsleep\s*\(")
POLLING_LOOP = re.compile(r"\b(?:while|loop)\b[^;{}]*\{")
ATTRIBUTED_FUNCTION = re.compile(r"(?P<attributes>(?:#\[[^\]]*\]\s*)*)(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?fn\s+(?P<name>\w+)")
PAUSED_ATTRIBUTE = re.compile(r"start_paused\s*=\s*true")
TOKIO_TEST = re.compile(r"#\[tokio::test\b[^\]]*\]")
PAUSE = re.compile(r"\btime::(pause|resume)\s*\(\s*\)")
LENGTH = r"(?:[\w:]*Duration::from_(?:secs|millis|micros|nanos)\s*\(\s*[\d_]+\s*\)|(?:\w+::)*[A-Z][A-Z\d_]+)"
FIXED_SLEEP = re.compile(r"(?<!\w)(?P<thread>thread::)?sleep\s*\(\s*" + LENGTH + r"\s*\)(?!\s*=>)")
TEST_MODULE = re.compile(r"#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{")
TEST_FILE = re.compile(r"(?:^|/)tests/|(?:^|/)(?:tests|testing|\w+_tests?)\.rs$")
WEB_LITERALS = re.compile(
    r"//[^\n]*"
    r"|/\*.*?\*/"
    r'|"(?:\\.|[^"\\\n])*"'
    r"|'(?:\\.|[^'\\\n])*'",
    re.DOTALL,
)
WEB_TEST_FILE = re.compile(r"\.(?:test|spec|testkit)\.tsx?$")
WEB_FIXED_SLEEP = re.compile(r"\bnew\s+Promise\b[^;{}]*?=>\s*\{?\s*(?:void\s+)?(?:window\.)?setTimeout\s*\(\s*\w+\s*,\s*(?:[1-9][\d_]*|[A-Z][A-Z\d_]+)\s*\)")


def without_literals(source):
    return LITERALS.sub(lambda match: re.sub(r"[^\n]", " ", match.group()), source)


def block_from(code, opening):
    depth = 0
    for position in range(opening, len(code)):
        if code[position] == "{":
            depth += 1
        elif code[position] == "}":
            depth -= 1
            if depth == 0:
                return code[opening:position]
    return code[opening:]


def counted_waits(source):
    if not SLEEP.search(source):
        return []
    code = without_literals(source)
    functions = [(match.start(), match.group(1)) for match in FUNCTION.finditer(code)]
    found = []
    for loop in COUNTED_LOOP.finditer(code):
        if SLEEP.search(block_from(code, loop.end() - 1)):
            found.append(next((name for start, name in reversed(functions) if start < loop.start()), "?"))
    return found


def rust_files(root, folders):
    for folder in folders:
        for path in (root / folder).rglob("*.rs"):
            relative = path.relative_to(root)
            if "target" not in relative.parts:
                yield relative.as_posix(), path.read_text(encoding="utf-8")


def scan(root):
    lines = Counter()
    for name, source in rust_files(root, ["crates"]):
        for function in counted_waits(source):
            lines[f"{name} {function}"] += 1
    return sorted(f"{place} {count}" for place, count in lines.items())


def spans(code, openings):
    return [(opening, opening + len(block_from(code, opening))) for opening in openings]


def within(position, blocks):
    return any(start < position < end for start, end in blocks)


def every_test_runs_on_paused_time(code):
    attributes = TOKIO_TEST.findall(code)
    return bool(attributes) and all(PAUSED_ATTRIBUTE.search(attribute) for attribute in attributes)


def is_paused(code, start, at, function):
    switches = PAUSE.findall(code, start, at)
    return switches[-1] == "pause" if switches else bool(PAUSED_ATTRIBUTE.search(function["attributes"]))


def fixed_waits(source, whole_file_is_test):
    if not SLEEP.search(source):
        return []
    code = without_literals(source)
    all_paused = every_test_runs_on_paused_time(code)
    tests = [(0, len(code))] if whole_file_is_test else spans(code, [match.end() - 1 for match in TEST_MODULE.finditer(code)])
    loops = spans(code, [match.end() - 1 for match in (*POLLING_LOOP.finditer(code), *COUNTED_LOOP.finditer(code))])
    functions = []
    for match in ATTRIBUTED_FUNCTION.finditer(code):
        opening = code.find("{", match.end())
        if opening >= 0:
            functions.append((opening, opening + len(block_from(code, opening)), match))
    found = []
    for wait in FIXED_SLEEP.finditer(code):
        if not within(wait.start(), tests) or within(wait.start(), loops):
            continue
        around = [(start, match) for start, end, match in functions if start < wait.start() < end]
        if not wait["thread"] and (all_paused or any(is_paused(code, start, wait.start(), match) for start, match in around)):
            continue
        found.append(around[-1][1]["name"] if around else "?")
    return found


def web_fixed_waits(source):
    return len(WEB_FIXED_SLEEP.findall(WEB_LITERALS.sub(lambda match: re.sub(r"[^\n]", " ", match.group()), source)))


def scan_fixed(root):
    lines = Counter()
    for name, source in rust_files(root, ["crates", "desktop/src-tauri/src"]):
        for function in fixed_waits(source, bool(TEST_FILE.search(name))):
            lines[f"{name} {function}"] += 1
    for path in (root / "web/src").rglob("*.ts*"):
        if WEB_TEST_FILE.search(path.name):
            count = web_fixed_waits(path.read_text(encoding="utf-8"))
            if count:
                lines[path.relative_to(root).as_posix()] += count
    return sorted(f"{place} {count}" for place, count in lines.items())


def read_allowlist(path):
    lines = [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if lines != sorted(set(lines)):
        raise ValueError(f"{path.name}은 중복 없이 정렬돼 있어야 합니다")
    return lines


def compare(found, allowed):
    return sorted(set(found) - set(allowed)), sorted(set(allowed) - set(found))


def main():
    checks = [
        ("횟수로 기다리는 반복", scan(ROOT), ALLOWLIST),
        ("정해진 시간만 기다리는 곳", scan_fixed(ROOT), FIXED_ALLOWLIST),
    ]
    failed = False
    for what, found, allowlist in checks:
        unexpected, stale = compare(found, read_allowlist(allowlist))
        for line in unexpected:
            print(f"{what}: {line} (끝났다는 신호를 기다리세요. docs/development-builds.md#횟수나-정해진-시간으로-기다리는-시험-검사)", file=sys.stderr)
        for line in stale:
            print(f"{allowlist.name}에서 지우거나 줄일 줄: {line}", file=sys.stderr)
        failed = failed or bool(unexpected or stale)
    if failed:
        return 1
    print("횟수나 정해진 시간으로 기다리는 시험 검사 통과")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError) as error:
        print(f"기다리는 시험 검사 실패: {error}", file=sys.stderr)
        sys.exit(1)
