#!/usr/bin/env python3
from collections import Counter
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parent.parent
ALLOWLIST = Path(__file__).with_name("counted-wait-allowlist.txt")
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
    code = without_literals(source)
    functions = [(match.start(), match.group(1)) for match in FUNCTION.finditer(code)]
    found = []
    for loop in COUNTED_LOOP.finditer(code):
        if SLEEP.search(block_from(code, loop.end() - 1)):
            found.append(next((name for start, name in reversed(functions) if start < loop.start()), "?"))
    return found


def scan(root):
    lines = Counter()
    for path in (root / "crates").rglob("*.rs"):
        relative = path.relative_to(root)
        if "target" in relative.parts:
            continue
        for function in counted_waits(path.read_text(encoding="utf-8")):
            lines[f"{relative.as_posix()} {function}"] += 1
    return sorted(f"{place} {count}" for place, count in lines.items())


def read_allowlist(path):
    lines = [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if lines != sorted(set(lines)):
        raise ValueError(f"{path.name}은 중복 없이 정렬돼 있어야 합니다")
    return lines


def compare(found, allowed):
    return sorted(set(found) - set(allowed)), sorted(set(allowed) - set(found))


def main():
    unexpected, stale = compare(scan(ROOT), read_allowlist(ALLOWLIST))
    for line in unexpected:
        print(f"횟수로 기다리는 반복: {line} (끝났다는 신호를 기다리세요. docs/development-builds.md#횟수로-기다리는-시험-검사)", file=sys.stderr)
    for line in stale:
        print(f"허용 목록에서 지우거나 줄일 줄: {line}", file=sys.stderr)
    if unexpected or stale:
        return 1
    print("횟수로 기다리는 시험 검사 통과")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError) as error:
        print(f"횟수로 기다리는 시험 검사 실패: {error}", file=sys.stderr)
        sys.exit(1)
