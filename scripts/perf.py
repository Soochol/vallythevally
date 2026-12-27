#!/usr/bin/env python3
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import contextlib
from dataclasses import dataclass, replace
from datetime import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
from statistics import median
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import evidence
import web

ROOT = Path(__file__).resolve().parent.parent
MIN_CHANGE = 0.10
MIN_AGREEMENT = 0.8
MIN_HISTORY = 3
UNDECIDED = "차이를 확인하지 못함"
RECENT_RUNS = 10
WOBBLE_FACTOR = 3
BUSY_SHARE = 0.25
BUSY_EXIT = 75
ALTERNATING_ROUNDS = 3
OPTIMIZED_ALTERNATING_ROUNDS = 12
QUIET_NIGHTS = 3
IMPROVEMENT_WEEKDAYS = (1, 4)
PROFILED_ITEMS = 2
COMMITS_SHOWN = 40
SCREEN_SPEC = "e2e/perf-screen.spec.ts"
SWEEP_SPEC = "e2e/perf-sweep.spec.ts"
SWEEP_SCREENS = json.loads((ROOT / "web/e2e/perf-screens.json").read_text())["screens"]
SWEEP_SCROLL_TARGET = 8
DAYS_IN_WEEK = 7
READS = json.loads((ROOT / "crates/server/tests/perf_reads/reads.json").read_text())["reads"]
READ_TARGET = 200
MARKET_READ_TARGET = 1000
READ_PREFIX = "sweep-read-"
READ_PHASES = {"first": "처음", "again": "다시"}
OPTIMIZED_TARGET = "target/perf-optimized"
RELEASE_SETTINGS = {
    "CARGO_PROFILE_DEV_OPT_LEVEL": "3",
    "CARGO_PROFILE_DEV_DEBUG": "false",
    "CARGO_PROFILE_DEV_DEBUG_ASSERTIONS": "false",
    "CARGO_PROFILE_DEV_OVERFLOW_CHECKS": "false",
    "CARGO_PROFILE_DEV_INCREMENTAL": "false",
    "CARGO_PROFILE_DEV_CODEGEN_UNITS": "16",
}


@dataclass(frozen=True)
class Item:
    id: str
    label: str
    unit: str
    target: float | None


@dataclass(frozen=True)
class Probe:
    items: tuple[Item, ...]
    command: tuple[str, ...]
    read: object
    prepare: tuple[str, ...] = ()
    directory: str = "."
    deterministic: bool = False
    needs_web: bool = False
    optimized: bool = False
    repeats: int = 1
    spec: str | None = None
    keeps_partial: bool = False
    selection: str | None = None
    confirms_verdicts: bool = False


SCENE_LABELS = {"bars500": "봉 500개", "bars5000": "봉 5,000개", "windows8": "창 8개"}
ACT_LABELS = {"hover": "차트 마우스 이동", "drag": "차트 끌기", "zoom": "차트 확대"}
SCREEN_ITEMS = (
    *(Item(f"chart-{act}-{scene}", f"{act_label} ({scene_label})", "ms", 8) for scene, scene_label in SCENE_LABELS.items() for act, act_label in ACT_LABELS.items()),
    Item("open-market", "시장 처음 열기", "ms", 458),
    Item("open-chart", "차트 처음 열기", "ms", 263),
    Item("switch-chart", "차트 종목 바꾸기", "ms", 50),
)


def sweep_items(screen, details):
    opened = Item(f"sweep-screen-{screen}-open", f"{details['label']} 열기", "ms", details["openTarget"])
    scrolled = Item(f"sweep-screen-{screen}-scroll", f"{details['label']} 스크롤 한 번", "ms", SWEEP_SCROLL_TARGET)
    return (opened,) if "noScroll" in details else (opened, scrolled)


SWEEP_ITEMS = {screen: sweep_items(screen, details) for screen, details in SWEEP_SCREENS.items()}


def read_items(name, details):
    target = MARKET_READ_TARGET if details.get("scansMarket") else READ_TARGET
    return tuple(Item(f"{READ_PREFIX}{name}-{phase}", f"{details['label']} 조회 ({phase_label})", "ms", target) for phase, phase_label in READ_PHASES.items())


READ_ITEMS = {name: read_items(name, details) for name, details in READS.items()}


def read_of(item):
    return item.removeprefix(READ_PREFIX).rsplit("-", 1)[0]


def json_lines(text, prefix=""):
    return [json.loads(line[len(prefix):]) for line in text.splitlines() if line.startswith(f"{prefix}{{")]


def read_screen_arms(text):
    return {entry["id"]: entry["arms"] for entry in json_lines(text, "PERF_SCREEN ")}


def read_scrub(text):
    return {"indicator-scrub": entry["pointerMoveToPaintedFrameMs"]["median"] for entry in json_lines(text) if "pointerMoveToPaintedFrameMs" in entry}


def read_server_reads(text):
    return {entry["id"]: entry["ms"] for entry in json_lines(text, "PERF_READ ")}


FEED_LABELS = {"한가함 호가 → 호가 창": "feed-book", "한가함 체결 → 진행 중 분봉": "feed-candle"}


def read_feed(text):
    return {FEED_LABELS[entry["label"]]: entry["t1ToT6"]["p50"] for entry in json_lines(text, "MEASURE_SEGMENTS ") if entry["label"] in FEED_LABELS}


def read_numbers(patterns):
    def read(text):
        found = {item: re.search(pattern, text) for item, pattern in patterns.items()}
        return {item: float(match[1]) for item, match in found.items() if match}
    return read


SECONDS_PER_UNIT = {"ns": 1e-9, "µs": 1e-6, "ms": 1e-3, "s": 1.0}


def read_script(text):
    match = re.search(r"전체 계산 ([\d.]+)(ns|µs|ms|s)\(", text)
    return {"script-market": float(match[1]) * SECONDS_PER_UNIT[match[2]] * 1000} if match else {}


def first_load_kb(chunks, entry):
    by_file = {chunk["file"]: chunk for chunk in chunks}
    pending = [chunk["file"] for chunk in chunks if chunk["entry"] and chunk["name"] == entry]
    seen = set()
    while pending:
        file = pending.pop()
        if file in seen or file not in by_file:
            continue
        seen.add(file)
        pending.extend(by_file[file]["imports"])
    if not seen:
        raise ValueError(f"청크 보고에 진입 {entry}이 없습니다")
    return round(sum(by_file[file]["gzipBytes"] for file in seen) / 1024, 1)


def cargo_test(package, target, name, ignored=True):
    return ("python3", "scripts/dev.py", "cargo", "test", "-p", package, *target, "--", *(("--ignored",) if ignored else ()), name, "--nocapture")


def web_measure(grep, spec):
    return ("python3", "scripts/web.py", "e2e", "--workers=1", f"--grep={grep}", spec)


INTEGRATION = ("--test", "integration")


def screen_probe(items, spec, keeps_partial=False):
    return Probe(items, web_measure("@measure", spec), lambda text: {item: median(arms[0]) for item, arms in read_screen_arms(text).items()}, spec=spec, keeps_partial=keeps_partial)


SCREEN = screen_probe(SCREEN_ITEMS, SCREEN_SPEC)
SWEEP = screen_probe(tuple(item for items in SWEEP_ITEMS.values() for item in items), SWEEP_SPEC, keeps_partial=True)
SERVER_READS = Probe(tuple(item for items in READ_ITEMS.values() for item in items), cargo_test("server", ("--test", "perf_reads"), "perf_reads"), read_server_reads, optimized=True, repeats=5, keeps_partial=True, selection="VALLY_PERF_READS", confirms_verdicts=True)
PROBES = (
    SCREEN,
    SWEEP,
    SERVER_READS,
    Probe((Item("indicator-scrub", "지표 숫자 끌기에서 그려질 때까지", "ms", 50),), web_measure("@measure 일봉", "e2e/indicator-scrub-perf.spec.ts"), read_scrub),
    Probe((Item("feed-book", "호가가 호가 창에 그려질 때까지", "ms", 50), Item("feed-candle", "체결이 진행 중 봉에 그려질 때까지", "ms", 50)), web_measure("한 종목 한가함 @measure", "e2e/direct-measure.spec.ts"), read_feed),
    Probe((Item("first-load", "앱을 처음 열 때 받는 JS (gzip)", "KB", 700),), ("pnpm", "chunks"), None, directory="web", deterministic=True, needs_web=True),
    Probe((Item("history-143d", "한 종목 143일 분봉 읽기", "ms", 1.2), Item("history-market-day", "4,330종목 하루 분봉 읽기", "ms", 27)), cargo_test("server", ("--lib",), "perf_500_symbols_245_days_and_4330_symbols_1_day"), read_numbers({"history-143d": r"1sym 143d: v2=([\d.]+)ms", "history-market-day": r"4330sym +1d: v2=([\d.]+)ms"}), optimized=True),
    Probe((Item("journal", "매매 복기 계산 (체결 200건)", "ms", 1),), cargo_test("journal-core", INTEGRATION, "bench", ignored=False), read_numbers({"journal": r"200 fills x 390 bars: ([\d.]+)ms"}), repeats=5, optimized=True),
    Probe((Item("script-market", "지표 코드 전 종목 계산", "ms", 190),), cargo_test("script", INTEGRATION, "ten_years_of_daily_bars_for_the_whole_market"), read_script, repeats=5, optimized=True),
    Probe(
        (Item("hub-connection", "허브 연결 하나의 메모리", "B", 6000), Item("hub-tick", "허브가 시세 하나를 받는 시간", "ns", 500), Item("hub-flush", "허브가 5,000연결에 한 묶음을 보내는 시간", "ms", 18)),
        (f"{OPTIMIZED_TARGET}/debug/examples/measure",),
        read_numbers({"hub-connection": r"연결당 약 (\d+) B", "hub-tick": r"틱당 (\d+) ns", "hub-flush": r"묶음당 ([\d.]+) ms"}),
        prepare=("python3", "scripts/dev.py", "cargo", "build", "-p", "feed-hub", "--example", "measure"),
        repeats=5,
        optimized=True,
    ),
)
ITEMS = {item.id: item for probe in PROBES for item in probe.items}


def choose(names):
    unknown = [name for name in names if not any(item.startswith(name) for item in ITEMS)]
    if unknown:
        raise ValueError(f"모르는 항목입니다: {', '.join(unknown)}. 항목: {', '.join(ITEMS)}")
    exact = {name for name in names if name in ITEMS}
    prefixes = tuple(name for name in names if name not in exact)
    return [item for item in ITEMS if not names or item in exact or (prefixes and item.startswith(prefixes))]


def screen_command(items, spec=SCREEN_SPEC):
    return web_measure(f"(?:{'|'.join(items)}) .*@measure", spec)


def swept_on(weekday):
    return [item.id for groups in (SWEEP_ITEMS, READ_ITEMS) for index, items in enumerate(groups.values()) if index % DAYS_IN_WEEK == weekday for item in items]


def nightly_items(today):
    swept = {item.id for probe in (SWEEP, SERVER_READS) for item in probe.items}
    return [*(item for item in ITEMS if item not in swept), *swept_on(today.weekday())]


def chosen_probes(items):
    return [(probe, [item.id for item in probe.items if item.id in items]) for probe in PROBES if any(item.id in items for item in probe.items)]


def execute(command, directory, environment=None):
    print(f"perf: {' '.join(command)}", flush=True)
    result = subprocess.run(command, cwd=directory, env=environment, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    return result.returncode, result.stdout


def unmeasured(missing, code, output):
    return f"측정값을 받지 못했습니다: {', '.join(missing)} (종료 코드 {code})\n{evidence.clean(output[-2000:])}"


class PartlyMeasured(ValueError):
    def __init__(self, values, missing, code, output):
        super().__init__(unmeasured(missing, code, output))
        self.values, self.code, self.output = values, code, output


def require_values(values, items, code, output, keeps_partial=False):
    missing = [item for item in items if item not in values]
    if missing and keeps_partial:
        raise PartlyMeasured({item: values[item] for item in items if item in values}, missing, code, output)
    if missing or code:
        raise ValueError(unmeasured(missing or items, code, output))
    return {item: values[item] for item in items}


def environment_of(probe, root, items=()):
    if not probe.optimized:
        return None
    selected = {probe.selection: ",".join(dict.fromkeys(map(read_of, items)))} if probe.selection else {}
    return {**os.environ, **RELEASE_SETTINGS, "VALLY_CARGO_TARGET_DIR": str(root / OPTIMIZED_TARGET), **selected}


def prepare(probe, root):
    if probe.needs_web:
        web.prepare_web(root, web.environment_for(root, root / "target/web-tmp"))
    if probe.prepare:
        code, output = execute(probe.prepare, root, environment_of(probe, root))
        if code:
            raise ValueError(f"준비에 실패했습니다 (종료 코드 {code})\n{evidence.clean(output[-2000:])}")


def measure(probe, items, root):
    command = screen_command(items, probe.spec) if probe.spec else probe.command
    code, output = execute(command, root / probe.directory, environment_of(probe, root, items))
    if probe.read is None:
        values = {} if code else {"first-load": first_load_kb(json.loads((root / "target/chunk-report/chunks.json").read_text())["chunks"], "main")}
    else:
        values = probe.read(output)
    return require_values(values, items, code, output, probe.keeps_partial)


def measure_middle(probe, items, root):
    samples = []
    failures = []
    for _ in range(probe.repeats):
        try:
            samples.append(measure(probe, items, root))
        except PartlyMeasured as error:
            samples.append(error.values)
            failures.append(error)
    values = {item: median(sample[item] for sample in samples) for item in items if all(item in sample for sample in samples)}
    if failures:
        raise PartlyMeasured(values, [item for item in items if item not in values], failures[0].code, failures[0].output)
    return values


def state_directory():
    return Path(os.environ.get("VALLY_PERF_STATE_DIR") or Path.home() / ".local/state/vallythevally/perf")


def load_history(directory):
    path = directory / "history.jsonl"
    return [json.loads(line) for line in path.read_text().splitlines() if line] if path.is_file() else []


class MeasuringElsewhere(Exception):
    pass


@contextlib.contextmanager
def alone(directory):
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise MeasuringElsewhere("다른 성능 측정이 돌고 있습니다") from None
        yield


def is_busy():
    return os.getloadavg()[0] > (os.cpu_count() or 1) * BUSY_SHARE


def git(*arguments):
    return subprocess.run(("git", *arguments), cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()


@dataclass(frozen=True)
class Standing:
    item: Item
    latest: float
    best: float
    suspected: bool

    @property
    def over_target(self):
        return self.latest / self.item.target if self.item.target else None


def standing(item, series):
    latest, earlier = series[-1], series[:-1][-RECENT_RUNS:]
    best = min(series)
    suspected = False
    if len(earlier) >= MIN_HISTORY:
        usual = median(earlier)
        wobble = median(abs(value - usual) for value in earlier)
        suspected = latest > min(earlier) * (1 + MIN_CHANGE) and latest > usual + WOBBLE_FACTOR * wobble
    return Standing(item, latest, best, suspected)


def standings(history):
    rows = []
    for item in ITEMS.values():
        series = [record["values"][item.id] for record in history if item.id in record["values"]]
        if series:
            rows.append(standing(item, series))
    return sorted(rows, key=lambda row: row.over_target if row.over_target is not None else 0, reverse=True)


def shown(value):
    return "-" if value is None else f"{value:,.0f}" if value >= 100 else f"{value:.1f}"


def describe(rows):
    lines = ["| 항목 | 지금 | 목표 | 목표 대비 | 가장 빨랐던 값 | |", "|---|---:|---:|---:|---:|---|"]
    for row in rows:
        ratio = f"{row.over_target:.1f}배" if row.over_target is not None else "-"
        lines.append(f"| {row.item.label} `{row.item.id}` | {shown(row.latest)} {row.item.unit} | {shown(row.item.target)} | {ratio} | {shown(row.best)} | {'느려짐 의심' if row.suspected else ''} |")
    return "\n".join(lines)


@dataclass(frozen=True)
class Verdict:
    before: float
    after: float
    saved: float
    noise: float
    agreement: float
    kind: str


def judge(arms):
    first_before, first_after, second_after, second_before = arms
    rounds = min(map(len, arms))
    if rounds == 0:
        raise ValueError("비교할 측정값이 없습니다")
    before = [(first_before[index] + second_before[index]) / 2 for index in range(rounds)]
    after = [(first_after[index] + second_after[index]) / 2 for index in range(rounds)]
    changes = [1 - new / old for old, new in zip(before, after)]
    saved = median(changes)
    noise = max(abs(median(one[index] / other[index] for index in range(rounds)) - 1) for one, other in ((first_before, second_before), (first_after, second_after)))
    agreement = sum(change * saved > 0 for change in changes) / rounds
    certain = abs(saved) >= MIN_CHANGE and abs(saved) > noise and agreement >= MIN_AGREEMENT
    kind = ("빨라짐" if saved > 0 else "느려짐") if certain else UNDECIDED
    return Verdict(median(before), median(after), saved, noise, agreement, kind)


def describe_verdicts(verdicts):
    lines = ["| 항목 | 전 | 후 | 줄어든 비율 | 같은 커밋끼리의 차이 | 방향이 같은 횟수 | 판정 |", "|---|---:|---:|---:|---:|---:|---|"]
    for item_id, verdict in verdicts.items():
        item = ITEMS[item_id]
        lines.append(f"| {item.label} `{item_id}` | {shown(verdict.before)} {item.unit} | {shown(verdict.after)} {item.unit} | {verdict.saved:.1%} | {verdict.noise:.1%} | {verdict.agreement:.0%} | {verdict.kind} |")
    return "\n".join(lines)


@contextlib.contextmanager
def checkout(commit):
    directory = ROOT / "target/perf" / commit[:12]
    if directory.exists():
        discard(directory)
    git("worktree", "add", "--detach", str(directory), commit)
    try:
        yield directory
    finally:
        discard(directory)


def discard(directory):
    subprocess.run(("git", "worktree", "remove", "--force", str(directory)), cwd=ROOT, capture_output=True)
    shutil.rmtree(directory, ignore_errors=True)
    git("worktree", "prune")


def build_screen(root):
    environment = web.environment_for(root, root / "target/web-tmp")
    web.prepare_web(root, environment)
    directory = root / "target/perf-dist"
    web.run([str(root / "web/node_modules/.bin/vite"), "build", "--outDir", str(directory), "--emptyOutDir"], root / "web", environment)
    if not (directory / "index.html").is_file():
        raise ValueError("UI 빌드가 index.html을 만들지 않았습니다")
    return directory


def compare_screen(items, before, after, spec=SCREEN_SPEC):
    with ThreadPoolExecutor(2) as builds:
        old, new = builds.map(build_screen, (before, after))
    environment = {**os.environ, "VALLY_PERF_BEFORE_DIR": str(old), "VALLY_PERF_AFTER_DIR": str(new)}
    code, output = execute(screen_command(items, spec), ROOT, environment)
    return require_values(read_screen_arms(output), items, code, output)


def compare_probe(probe, items, before, after):
    for root in (before, after):
        prepare(probe, root)
    arms = {item: ([], [], [], []) for item in items}
    lost = set()
    rounds = 1 if probe.deterministic else OPTIMIZED_ALTERNATING_ROUNDS if probe.optimized else ALTERNATING_ROUNDS
    for _ in range(rounds):
        for index, root in enumerate((before, after, after, before)):
            try:
                values = measure(probe, items, root)
            except PartlyMeasured as error:
                print(error, flush=True)
                values = error.values
                lost.update(item for item in items if item not in values)
            for item, value in values.items():
                arms[item][index].append(value)
    return {item: values for item, values in arms.items() if item not in lost}


def record(items, nightly=False):
    values = {}
    failures = []
    for probe, chosen in chosen_probes(items):
        try:
            prepare(probe, ROOT)
            values.update(measure_middle(probe, chosen, ROOT))
        except PartlyMeasured as error:
            values.update(error.values)
            failures.append(str(error))
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            failures.append(str(error))
    directory = state_directory()
    if values:
        record = {"commit": git("rev-parse", "HEAD"), "dirty": bool(git("status", "--porcelain")), "at": int(time.time()), "load": round(os.getloadavg()[0], 1), "nightly": nightly, "values": values}
        with (directory / "history.jsonl").open("a") as history:
            history.write(f"{json.dumps(record, ensure_ascii=False)}\n")
    return values, failures


def run(items):
    values, failures = record(items)
    print(describe([row for row in standings(load_history(state_directory())) if row.item.id in values]))
    if failures:
        raise ValueError("\n".join(failures))


def compare(before, after, items):
    verdicts = verdicts_between(before, after, items)
    print(describe_verdicts(verdicts))
    if lost := [item for item in items if item not in verdicts]:
        raise ValueError(f"비교하지 못했습니다: {', '.join(lost)}")


def judged(probe, items, before, after):
    def compared(chosen):
        arms = compare_screen(chosen, before, after, probe.spec) if probe.spec else compare_probe(probe, chosen, before, after)
        return {item: judge(values) for item, values in arms.items()}

    verdicts = compared(items)
    decided = [item for item, verdict in verdicts.items() if verdict.kind != UNDECIDED]
    if probe.confirms_verdicts and decided:
        repeated = compared(decided)
        verdicts.update({item: replace(verdicts[item], kind=UNDECIDED) for item in decided if item not in repeated or repeated[item].kind != verdicts[item].kind})
    return verdicts


def verdicts_between(before, after, items):
    commits = [git("rev-parse", "--verify", f"{name}^{{commit}}") for name in (before, after)]
    if commits[0] == commits[1]:
        raise ValueError("두 커밋이 같습니다")
    with checkout(commits[0]) as old, checkout(commits[1]) as new:
        verdicts = {}
        for probe, chosen in chosen_probes(items):
            verdicts.update(judged(probe, chosen, old, new))
    return verdicts


def last_fast_commit(history, item):
    earlier = [entry for entry in history[:-1] if item in entry["values"]][-RECENT_RUNS:]
    return min(earlier, key=lambda entry: entry["values"][item])["commit"]


def confirmed_slowdowns(history, rows):
    suspects = defaultdict(list)
    current = history[-1]["commit"]
    for row in rows:
        commit = last_fast_commit(history, row.item.id) if row.suspected and row.item.id in history[-1]["values"] else current
        if commit != current:
            suspects[commit].append(row.item.id)
    parts = []
    for commit, items in suspects.items():
        try:
            verdicts = verdicts_between(commit, current, items)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            parts.append(f"## 느려짐을 다시 재지 못함: {commit[:9]} → {current[:9]}\n\n{', '.join(items)}\n\n{error}")
            continue
        if lost := [item for item in items if item not in verdicts]:
            parts.append(f"## 느려짐을 다시 재지 못함: {commit[:9]} → {current[:9]}\n\n{', '.join(lost)}")
        slower = {item: verdict for item, verdict in verdicts.items() if verdict.kind == "느려짐"}
        if slower:
            changes = git("log", "--first-parent", f"-{COMMITS_SHOWN}", "--format=- %h %s", f"{commit}..{current}")
            parts.append(f"## 느려짐 확인: {commit[:9]} → {current[:9]}\n\n번갈아 다시 재서 확인했다.\n\n{describe_verdicts(slower)}\n\n이 사이의 머지:\n{changes}")
    return parts


def improvement(rows):
    behind = [row for row in rows if row.over_target is not None and row.over_target > 1]
    if not behind:
        return ["## 개선할 차례\n\n모든 항목이 목표를 이뤘다. 목표를 낮출지 정한다."]
    charts = [row.item.id for row in behind if row.item.id.startswith("chart-")][:PROFILED_ITEMS]
    return [f"## 개선할 차례\n\n목표에 못 미친 항목:\n\n{describe(behind)}", *(profiled(item) for item in charts)]


def nightly(today):
    _, failures = record(nightly_items(today), nightly=True)
    history = load_history(state_directory())
    parts = [f"## 재지 못한 항목\n\n{failure}" for failure in failures]
    if sum(1 for entry in history if entry.get("nightly")) > QUIET_NIGHTS and history[-1].get("nightly"):
        measured = history[-1]["values"]
        rows = [row if row.item.id in measured else replace(row, suspected=False) for row in standings(history)]
        parts += confirmed_slowdowns(history, rows)
        if today.weekday() in IMPROVEMENT_WEEKDAYS:
            parts += improvement(rows)
    return "\n\n".join(parts)


@contextlib.contextmanager
def output_to_stderr():
    sys.stdout.flush()
    kept = os.dup(1)
    os.dup2(2, 1)
    try:
        yield
    finally:
        sys.stdout.flush()
        os.dup2(kept, 1)
        os.close(kept)


def profiled(item):
    if item not in {screen.id for screen in SCREEN_ITEMS}:
        raise ValueError(f"함수별 시간은 화면 항목만 잽니다: {', '.join(screen.id for screen in SCREEN_ITEMS)}")
    code, output = execute(screen_command([item]), ROOT, {**os.environ, "VALLY_PERF_PROFILE": "1"})
    found = json_lines(output, "PERF_PROFILE ")
    if code or not found:
        raise ValueError(f"함수별 시간을 받지 못했습니다 (종료 코드 {code})\n{evidence.clean(output[-2000:])}")
    parts = found[0]["parts"]
    rest = parts["task"] - parts["script"] - parts["style"] - parts["layout"]
    lines = [f"{ITEMS[item].label}: 동작 한 번에 메인 스레드 {parts['task']:.2f}ms = 스크립트 {parts['script']:.2f} + 스타일 {parts['style']:.2f} + 배치 {parts['layout']:.2f} + 그 밖(그리기 포함) {rest:.2f}", f"함수별 측정을 켰을 때 스크립트 {found[0]['scriptMsPerStep']:.2f}ms", "", "| 함수 | 위치 | 동작 한 번 |", "|---|---|---:|"]
    lines += [f"| {cost['name']} | {cost['file']}:{cost['line']} | {cost['msPerStep']:.2f}ms |" for cost in found[0]["functions"]]
    return "\n".join(lines)


def main(arguments=None):
    parser = argparse.ArgumentParser(description="성능을 재고 기록하고 두 커밋을 비교한다")
    actions = parser.add_subparsers(dest="action", required=True)
    for name, summary in (("run", "항목을 재고 커밋과 함께 기록한다"), ("compare", "두 커밋을 번갈아 재서 판정한다"), ("profile", "차트 동작에서 느린 함수 10개를 본다"), ("nightly", "매일 재는 항목과 그 요일의 훑기 항목을 재고, 살필 것이 있을 때만 출력한다")):
        action = actions.add_parser(name, help=summary)
        if name == "compare":
            action.add_argument("before")
            action.add_argument("after")
        if name == "profile":
            action.add_argument("item")
        elif name != "nightly":
            action.add_argument("items", nargs="*", help="항목 이름이나 앞부분. 비우면 전부")
        action.add_argument("--ignore-load", action="store_true", help="PC가 바빠도 잰다")
    actions.add_parser("report", help="기록한 값을 목표에서 먼 순서로 보인다")
    options = parser.parse_args(arguments)
    if options.action == "report":
        print(describe(standings(load_history(state_directory()))))
        return 0
    if options.action in ("run", "compare"):
        items = choose(options.items)
    with alone(state_directory()):
        if is_busy() and not options.ignore_load:
            print(f"perf: PC가 바빠 재지 않습니다 (1분 부하 {os.getloadavg()[0]:.1f})", file=sys.stderr)
            return BUSY_EXIT
        if options.action == "run":
            run(items)
        elif options.action == "compare":
            compare(options.before, options.after, items)
        elif options.action == "profile":
            print(profiled(options.item))
        else:
            with output_to_stderr():
                found = nightly(datetime.now())
            if found:
                print(found)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except MeasuringElsewhere as error:
        print(f"perf: {error}", file=sys.stderr)
        sys.exit(BUSY_EXIT)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"perf: 실패: {evidence.clean(str(error))}", file=sys.stderr)
        sys.exit(1)
