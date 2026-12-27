import json
import os
from pathlib import Path
import re
import subprocess
import sys
from typing import NamedTuple

import dev
import evidence


ROOT = Path(__file__).resolve().parent.parent
FULL_RUN = ("--workers=12",)
RERUN_WORKERS = "--workers=4"
MAX_RERUN = 40
MAX_DETAILS = 12
DETAIL_LINES = 18
TEST = r"\[[^\]]+\] › (?P<file>e2e/[^:\s]+\.spec\.ts):(?P<line>\d+):\d+ › (?P<title>.+?)[ ─]*$"
FAILED_COUNT = re.compile(r"^  \d+ failed$")
FAILED_TEST = re.compile(rf"^    {TEST}")
DETAIL_HEAD = re.compile(rf"^  \d+\) {TEST}")
SECTION_END = re.compile(r"^(?:  \d+ \S|\S)")


class Failure(NamedTuple):
    file: str
    line: int
    title: str

    @property
    def spec(self):
        return f"{self.file}:{self.line}"

    def __str__(self):
        return f"`{self.spec}` {self.title}"


def failure_from(match):
    return Failure(match["file"], int(match["line"]), match["title"])


def failures_in(output):
    lines = iter(output.splitlines())
    if not any(FAILED_COUNT.match(line) for line in lines):
        return []
    found = []
    for line in lines:
        match = FAILED_TEST.match(line)
        if not match:
            break
        found.append(failure_from(match))
    return list(dict.fromkeys(found))


def details_in(output):
    details, lines = {}, None
    for line in output.splitlines():
        if match := DETAIL_HEAD.match(line):
            lines = details.setdefault(failure_from(match), [])
        elif SECTION_END.match(line):
            lines = None
        elif lines is not None and line.strip():
            lines.append(line.removeprefix("    "))
    return {failure: "\n".join(lines[:DETAIL_LINES]) for failure, lines in details.items()}


def run_e2e(arguments):
    child = subprocess.Popen([sys.executable, str(ROOT / "scripts/web.py"), "e2e", *arguments], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    lines = []
    for line in child.stdout:
        lines.append(line)
        print(line, end="", file=sys.stderr, flush=True)
    return child.wait(), evidence.clean("".join(lines))


def failures_of(arguments):
    code, output = run_e2e(arguments)
    failures = failures_in(output)
    if code and not failures:
        raise ValueError(f"e2e가 시험 결과를 남기지 못하고 끝났습니다 (종료 코드 {code})\n{output[-2000:]}")
    return failures, details_in(output)


def listed(title, failures, details):
    parts = [f"## {title} ({len(failures)}개)"]
    parts += [f"- {failure}" for failure in failures]
    parts += [f"### {failure}\n\n```\n{details[failure]}\n```" for failure in failures[:MAX_DETAILS] if failure in details]
    return "\n".join(parts)


def report(commit, failures, details, again):
    head = f"{commit[:9]}에서 전체 e2e를 돌려 {len(failures)}개가 실패했다."
    if again is None:
        return f"{head} {MAX_RERUN}개를 넘어 다시 돌리지 않았다. 한 원인이나 환경 문제일 수 있다.\n\n{listed('실패', failures, details)}"
    lasting = [failure for failure in failures if failure in again]
    passing = [failure for failure in failures if failure not in again]
    groups = (("다시 돌려도 실패", lasting), ("다시 돌리면 통과(가끔 실패)", passing))
    return "\n\n".join([f"{head} 실패한 것만 한 번 더 돌렸다.", *(listed(title, group, details) for title, group in groups if group)])


def state_path():
    directory = os.environ.get("VALLY_E2E_NIGHTLY_STATE_DIR") or Path.home() / ".local/state/vallythevally/e2e-nightly"
    return Path(directory) / "passed.json"


def passed_commit():
    try:
        return json.loads(state_path().read_text())["commit"]
    except FileNotFoundError:
        return None


def remember_passed(commit):
    state_path().parent.mkdir(parents=True, exist_ok=True)
    state_path().write_text(json.dumps({"commit": commit}) + "\n")


def nightly():
    commit = dev.output(["git", "rev-parse", "HEAD"], ROOT)
    if commit == passed_commit():
        return ""
    failures, details = failures_of(FULL_RUN)
    if not failures:
        remember_passed(commit)
        return ""
    if len(failures) > MAX_RERUN:
        return report(commit, failures, details, None)
    again, _ = failures_of([*dict.fromkeys(failure.spec for failure in failures), RERUN_WORKERS])
    return report(commit, failures, details, set(again))


def main():
    try:
        found = nightly()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"e2e-nightly: {error}", file=sys.stderr)
        return 1
    if found:
        print(found)
    return 0


if __name__ == "__main__":
    sys.exit(main())
