import argparse
import json
import os
import shlex
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import business_reader
import editor
import fact_reader
import facts
import selection
import writer
from stored_story import NotPublishable, stored_question, stored_story

HERE = Path(__file__).resolve().parent
KEPT = Path.home() / ".local/state/vallythevally/stories"
KST = timezone(timedelta(hours=9))
DEPLOY_CONFIG = Path.home() / ".config/vally/deploy.json"
PREVIEW_PORT = 8082
SERVED_SHARED_DIR = "vally-data/hoga/shared"
SERVED_FINANCIALS = "vally-data/server/financials.db"
MOST_FILINGS = 300
REWRITE_TASK = "이야기 다시 쓰기"
NEWS_DAYS = 60
NEAR_DAYS = 365
PAST_YEARS = 5
PAST_FOLDER = "past"
MODEL = "claude-sonnet-5-6"
WRITERS = 4
BATCH = 10
FAILURES_TO_STOP = 6
RANKINGS = {"상위": "top", "시가총액": "largest"}


def folder(day):
    return KEPT / day


def source_path(day, code):
    return folder(day) / code / "sources.json"


def story_path(day, code, model):
    return folder(day) / code / f"story-{model}.json"


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(".partial")
    partial.write_text(json.dumps(value, ensure_ascii=False, indent=1))
    partial.replace(path)


def server_host():
    return json.loads(DEPLOY_CONFIG.read_text())["host"]


def ssh(*words):
    if os.environ.get("RETRADING_ON_SERVER"):
        return ["sh", "-c", " ".join(words)]
    return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=30", server_host(), *words]


def server_command(request, *more):
    *borrowed, last = ((HERE / name).read_text() for name in ("selection.py", "remote_reader.py", *more))
    program = "\n".join([*(text.split('\nif __name__ == "__main__":')[0] for text in borrowed), last])
    quoted = "'" + json.dumps(request, ensure_ascii=False).replace("'", "'\\''") + "'"
    return ssh("python3", "-I", "-c", '"$(cat)"', quoted), program


def server_lines(request, *more):
    command, program = server_command(request, *more)
    running = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    running.stdin.write(program)
    running.stdin.close()
    for line in running.stdout:
        yield json.loads(line)
    if running.wait() != 0:
        raise SystemExit("서버에서 자료를 읽지 못했습니다")


def since(day):
    return (date.fromisoformat(day) - timedelta(days=NEWS_DAYS)).isoformat()


def wanted(args):
    request = {"port": PREVIEW_PORT, "today": args.date, "since": since(args.date)}
    if len(args.stocks) == 2 and args.stocks[0] in RANKINGS:
        request[RANKINGS[args.stocks[0]]] = int(args.stocks[1])
    else:
        request["stocks"] = args.stocks
    found = next(server_lines({**request, "list": True}))
    for stock in found:
        if "missing" in stock:
            print(f"{stock['missing']}: 종목을 찾지 못했습니다. 이름이 바뀌었으면 코드로 적습니다", flush=True)
    return request, [stock for stock in found if "code" in stock]


def past_path(code):
    return KEPT / PAST_FOLDER / f"{code}.json"


def known_past(code):
    path = past_path(code)
    return json.loads(path.read_text()) if path.exists() else {"through": None, "months": {}}


def with_past(source):
    day = date.fromisoformat(source["date"])
    oldest = f"{day.year - PAST_YEARS}-{day.month:02}"
    months = {month: items for month, items in {**known_past(source["code"])["months"], **source["past"]}.items() if month >= oldest}
    through = source["since"][:7]
    save(past_path(source["code"]), {"through": through, "months": months})
    near = (day - timedelta(days=NEAR_DAYS)).isoformat()[:7]
    shown = {month: items for month, items in months.items() if month <= through}
    return {**source, "past": selection.past_for_writer(shown, near)}


def prepare(args):
    request, found = wanted(args)
    return gather(args, request, [stock["code"] for stock in found])


def gather(args, request, codes):
    missing = [code for code in codes if args.again or not has(source_path(args.date, code), "past")]
    if missing:
        known = {code: known_past(code)["through"] for code in missing}
        for source in server_lines({"port": request["port"], "today": request["today"], "since": request["since"], "stocks": missing, "known": known}):
            if source.get("failed"):
                print(f"{source.get('name', source['code'])}: {source['failed']}", flush=True)
                continue
            source = with_past(source)
            save(source_path(args.date, source["code"]), source)
            print(f"{source['name']}: 해설 기사 {source['counts']['explaining']}건에서 {len(source['articles'])}건, 공시 {source['counts']['filings']}건에서 {len(source['filings'])}건, 지난 소식 {len(source['past'])}건, {facts.story_type(source)}", flush=True)
    return [code for code in codes if has(source_path(args.date, code), "past")]


def has(path, key):
    return path.exists() and key in json.loads(path.read_text())


def written(path):
    found = json.loads(path.read_text()) if path.exists() else None
    return found if found and "yearScenes" in found["story"] else None


def previous_scenes(day, code, model):
    paths = sorted(path for path in KEPT.glob(f"????-??-??/{code}/story-{model}.json") if path.parts[-3] < day)
    return next((found["story"] for found in map(written, reversed(paths)) if found), None)


def lacks_material(source):
    return len(source["articles"]) < facts.STORY_ARTICLES and not any(item["weight"] in ("severe", "bad") for item in source["filings"])


def write_one(day, code, model, again):
    path = story_path(day, code, model)
    kept = written(path)
    if kept and not again:
        return kept
    source = json.loads(source_path(day, code).read_text())
    if lacks_material(source):
        return {"name": source["name"], "skipped": "해설 기사와 살펴볼 공시가 적어 규칙으로만 채웁니다"}
    try:
        result = writer.write_story(source, model, previous=previous_scenes(day, code, model))
    except (writer.WriterFailed, subprocess.TimeoutExpired) as failure:
        return {"name": source["name"], "skipped": f"문장을 받지 못했습니다: {failure}", "failed": True}
    save(path, result)
    return result


def result_line(result):
    if "skipped" in result:
        return f"{result['name']}: {result['skipped']}"
    first, final = len(result["problems"]["first"]), len(result["problems"]["final"])
    cost = sum(attempt["usd"] for attempt in result["attempts"])
    state = "보류" if result["held"] else "통과"
    return f"{result['name']}: {state}, 처음 걸린 곳 {first}, 고친 뒤 {final}, {'다시 씀, ' if len(result['attempts']) > 1 else ''}{cost:.3f}달러"


def propose(args):
    request, found = wanted(args)
    codes = [stock["code"] for stock in found]
    failures = 0
    with ThreadPoolExecutor(WRITERS) as pool:
        for start in range(0, len(codes), BATCH):
            ready = gather(args, request, codes[start:start + BATCH])
            for result in pool.map(lambda code: write_one(args.date, code, args.model, args.again), ready):
                print(result_line(result), flush=True)
                failures = failures + 1 if result.get("failed") else 0
            if failures >= FAILURES_TO_STOP:
                raise SystemExit("문장을 잇달아 받지 못해 멈췄습니다. 같은 명령을 다시 실행하면 이어서 합니다")
    print(f"저장한 곳: {folder(args.date)}")


def shown(result):
    story = result["story"]
    lines = [f"## {result['name']} · {result['type']}{' · 보류' if result['held'] else ''}", f"**{story['title']}**", story["lead"], story["why"], ""]
    for key, label in (("yearScenes", "지난 1년"), ("fiveYearScenes", "지난 5년")):
        for scene in story[key]:
            lines += [f"{label} {scene['from']} {scene['name']}: {scene['title']}", f"  생긴 일: {scene['happened']}", f"  시장의 생각: {scene['thought']} [{', '.join(scene['sources'])}]"]
        lines.append("")
    lines.append("아직 정해지지 않은 것")
    for item in story["questions"]:
        lines += [f"- {item['title']} ({item['when']})", f"  확인된 것: {item['known']}", f"  아직 모르는 것: {item['unknown']} [{', '.join(item['sources'])}]"]
    return "\n".join(lines)


def show(args):
    _, found = wanted(args)
    for stock in found:
        kept = written(story_path(args.date, stock["code"], args.model))
        print(shown(kept) if kept else f"{stock['name']}: 아직 쓴 이야기가 없습니다")
        print()


def publishable(day, codes, model):
    ready, left_out = [], []
    for code in codes:
        path = story_path(day, code, model)
        if not path.exists():
            left_out.append((code, "쓴 이야기가 없습니다"))
            continue
        try:
            ready.append(stored_story(json.loads(path.read_text()), json.loads(source_path(day, code).read_text())))
        except NotPublishable as reason:
            left_out.append((code, str(reason)))
    return ready, left_out


def send(stories, shared=SERVED_SHARED_DIR):
    program = shlex.quote((HERE / "remote_writer.py").read_text())
    done = subprocess.run(ssh("python3", "-I", "-c", program, shared), input=json.dumps(stories, ensure_ascii=False), capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(f"서버에 쓰지 못했습니다: {done.stderr.strip()[-300:]}")
    return json.loads(done.stdout)


def publish(args):
    _, found = wanted(args)
    names = {stock["code"]: stock["name"] for stock in found}
    ready, left_out = publishable(args.date, list(names), args.model)
    for code, reason in left_out:
        print(f"{names[code]}: 올리지 않습니다. {reason}")
    if args.dry_run or not ready:
        print(f"올릴 종목 {len(ready)}개")
        if ready:
            print(json.dumps(ready[0], ensure_ascii=False, indent=1))
        return
    print(f"올린 종목 {send(ready)['written']}개")


def server_facts(request, sent=None):
    program = shlex.quote((HERE / "remote_facts.py").read_text())
    done = subprocess.run(ssh("python3", "-I", "-c", program, shlex.quote(json.dumps(request))), input=json.dumps(sent, ensure_ascii=False), capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(f"서버의 사실 기록을 쓰지 못했습니다: {done.stderr.strip()[-300:]}")
    return json.loads(done.stdout)


def read_filings(args):
    filings = server_facts({"do": "pending", "financials": args.financials, "shared": args.shared, "most": args.most})
    return read_each("공시", filings, fact_reader.FILINGS, args)


def read_news(args):
    request = {"shared": args.shared, "port": PREVIEW_PORT, "today": args.date, "most": args.most}
    return read_each("뉴스", list(server_lines(request, "remote_edits.py", "remote_news.py")), fact_reader.NEWS, args)


def read_each(name, filings, reading, args):
    print(f"읽을 {name} {len(filings)}건", flush=True)
    if args.dry_run:
        return
    usd = held = failures = 0
    for batches in fact_reader.read(filings, reading=reading):
        failures = 0 if batches else failures + 1
        if failures == FAILURES_TO_STOP:
            raise SystemExit(f"{name}를 잇달아 읽지 못해 멈췄습니다. 읽은 것은 남겼고, 같은 명령을 다시 실행하면 이어서 합니다")
        if not batches:
            print("한 묶음을 읽지 못해 건너뜁니다", flush=True)
            continue
        server_facts({"do": "put", "shared": args.shared}, batches)
        read = [fact for batch in batches for fact in batch["facts"]]
        usd += sum(batch["call"]["usd"] for batch in batches)
        held += sum(fact["problem"] is not None for fact in read)
        for fact in read:
            print(f"{fact['code']} {fact['date']} {fact['weight']}: {fact['line'] or '보류, ' + fact['problem']}", flush=True)
    print(f"보류 {held}건, {usd:.3f}달러")


def read_businesses(args):
    reports = server_facts({"do": "pending-businesses", "financials": args.financials, "shared": args.shared, "most": args.most})
    print(f"읽을 사업 내용 {len(reports)}건", flush=True)
    if args.dry_run:
        return
    usd = failures = 0
    for report, batch in zip(reports, business_reader.read(reports)):
        failures = 0 if batch else failures + 1
        if failures == FAILURES_TO_STOP:
            raise SystemExit("사업 내용을 잇달아 읽지 못해 멈췄습니다. 읽은 것은 남겼고, 같은 명령을 다시 실행하면 이어서 합니다")
        if not batch:
            print(f"{report['name']}: 읽지 못해 건너뜁니다", flush=True)
            continue
        server_facts({"do": "put", "shared": args.shared}, [batch])
        told = batch["business"]
        usd += batch["call"]["usd"]
        print(f"{report['name']}: {told['line'] or '보류'}, 매출 구성 {len(told['parts'])}줄{', ' + told['problem'] if told['problem'] else ''}", flush=True)
    print(f"{usd:.3f}달러")


def waiting_edits(args):
    request = {"shared": args.shared, "financials": args.financials, "port": PREVIEW_PORT, "today": args.date, "codes": args.stocks}
    cases, old, missing = [], {}, []
    for case in server_lines(request, "remote_edits.py"):
        if case.get("isOld"):
            print(f"{case['name']}: 옛 모양의 글이라 통째로 다시 써야 합니다", flush=True)
            old[case["code"]] = case["seen"]
        elif case.get("failed"):
            print(f"{case['name']}: {case['failed']}", flush=True)
            missing.append(case["name"])
        else:
            cases.append(case)
    return cases, old, missing


def edit_one(case, model):
    try:
        return editor.edit(case, model, stored_question)
    except (writer.WriterFailed, subprocess.TimeoutExpired) as failure:
        print(f"{case['story']['name']}: 문장을 받지 못했습니다: {failure}", flush=True)
        return None


def edit_stories(args):
    cases, unfinished, missing = waiting_edits(args)
    print(f"새 사실이 나온 글 {len(cases)}편", flush=True)
    usd = 0
    with ThreadPoolExecutor(WRITERS) as pool:
        for case, result in zip(cases, pool.map(lambda case: edit_one(case, args.model), cases)):
            if result is None:
                missing.append(case["story"]["name"])
                continue
            usd += result["call"]["usd"]
            outcome = f"보류, {'; '.join(result['problems']['final'])}" if result["problems"]["final"] else ", ".join(result["changed"]) or "고칠 것 없음"
            print(f"{result['name']}: {outcome}", flush=True)
            if result["problems"]["final"]:
                unfinished[result["code"]] = result["seen"]
            if args.dry_run:
                continue
            if result["story"]:
                send([result["story"]], args.shared)
            server_facts({"do": "put", "shared": args.shared}, [{"call": result["call"], "code": result["code"], "seen": [] if result["problems"]["final"] else result["seen"]}])
    print(f"{usd:.3f}달러")
    return unfinished, missing


def rewrite(seen, args):
    asked = ["propose", *seen, "--date", args.date, "--model", args.model, "--again"]
    chosen = parser().parse_args(asked)
    for code in seen:
        story_path(args.date, code, args.model).unlink(missing_ok=True)
        source_path(args.date, code).unlink(missing_ok=True)
    chosen.run(chosen)
    left_out, missing = {}, []
    for code in seen:
        path = story_path(args.date, code, args.model)
        if not path.exists():
            source = source_path(args.date, code)
            if not source.exists() or not lacks_material(json.loads(source.read_text())):
                missing.append(code)
                continue
            left_out[code] = "쓸 기사가 적습니다"
            server_facts({"do": "put", "shared": args.shared}, [{"call": {"task": REWRITE_TASK, "model": args.model, "input": 0, "output": 0, "usd": 0}, "code": code, "seen": seen[code]}])
            continue
        attempts = json.loads(path.read_text())["attempts"]
        spent = {name: sum(attempt[name] for attempt in attempts) for name in ("input", "output", "usd")}
        ready, reasons = publishable(args.date, [code], args.model)
        if ready:
            send(ready, args.shared)
        else:
            left_out[code] = reasons[0][1]
        server_facts({"do": "put", "shared": args.shared}, [{"call": {"task": REWRITE_TASK, "model": args.model, **spent}, "code": code, "seen": seen[code]}])
    return left_out, missing


def parser():
    top = argparse.ArgumentParser(prog="retrading_story.py")
    commands = top.add_subparsers(dest="command", required=True)
    for name, run in (("prepare", prepare), ("propose", propose), ("show", show), ("publish", publish)):
        command = commands.add_parser(name)
        command.add_argument("stocks", nargs="+")
        command.add_argument("--date", default=datetime.now(KST).date().isoformat())
        command.add_argument("--model", default=MODEL)
        command.add_argument("--again", action="store_true")
        if run is publish:
            command.add_argument("--dry-run", action="store_true")
        command.set_defaults(run=run)
    reading = commands.add_parser("read")
    reading.add_argument("--most", type=int, default=MOST_FILINGS)
    reading.add_argument("--financials", default=SERVED_FINANCIALS)
    reading.add_argument("--shared", default=SERVED_SHARED_DIR)
    reading.add_argument("--dry-run", action="store_true")
    reading.set_defaults(run=read_filings)
    business = commands.add_parser("read-business")
    business.add_argument("--most", type=int, default=MOST_FILINGS)
    business.add_argument("--financials", default=SERVED_FINANCIALS)
    business.add_argument("--shared", default=SERVED_SHARED_DIR)
    business.add_argument("--dry-run", action="store_true")
    business.set_defaults(run=read_businesses)
    news = commands.add_parser("read-news")
    news.add_argument("--date", default=datetime.now(KST).date().isoformat())
    news.add_argument("--most", type=int, default=MOST_FILINGS)
    news.add_argument("--shared", default=SERVED_SHARED_DIR)
    news.add_argument("--dry-run", action="store_true")
    news.set_defaults(run=read_news)
    editing = commands.add_parser("edit")
    editing.add_argument("stocks", nargs="*")
    editing.add_argument("--date", default=datetime.now(KST).date().isoformat())
    editing.add_argument("--model", default=MODEL)
    editing.add_argument("--financials", default=SERVED_FINANCIALS)
    editing.add_argument("--shared", default=SERVED_SHARED_DIR)
    editing.add_argument("--dry-run", action="store_true")
    editing.set_defaults(run=edit_stories)
    return top


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    chosen = parser().parse_args()
    chosen.run(chosen)
