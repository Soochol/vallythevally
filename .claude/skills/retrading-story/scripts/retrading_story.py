import argparse
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import facts
import writer

HERE = Path(__file__).resolve().parent
KEPT = Path.home() / ".local/state/vallythevally/stories"
KST = timezone(timedelta(hours=9))
DEPLOY_CONFIG = Path.home() / ".config/vally/deploy.json"
PREVIEW_PORT = 8082
NEWS_DAYS = 60
MODEL = "claude-sonnet-5-6"
WRITERS = 4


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


def server_command(request):
    program = (HERE / "selection.py").read_text() + (HERE / "remote_reader.py").read_text()
    quoted = "'" + json.dumps(request, ensure_ascii=False).replace("'", "'\\''") + "'"
    return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", server_host(), "python3", "-I", "-c", '"$(cat)"', quoted], program


def server_lines(request):
    command, program = server_command(request)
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
    if len(args.stocks) == 2 and args.stocks[0] == "상위":
        request["top"] = int(args.stocks[1])
    else:
        request["stocks"] = args.stocks
    found = next(server_lines({**request, "list": True}))
    for stock in found:
        if "missing" in stock:
            print(f"{stock['missing']}: 종목을 찾지 못했습니다. 이름이 바뀌었으면 코드로 적습니다", flush=True)
    return request, [stock for stock in found if "code" in stock]


def prepare(args):
    request, found = wanted(args)
    missing = [stock["code"] for stock in found if args.again or not source_path(args.date, stock["code"]).exists()]
    if missing:
        for source in server_lines({"port": request["port"], "today": request["today"], "since": request["since"], "stocks": missing}):
            if source.get("failed"):
                print(f"{source.get('name', source['code'])}: {source['failed']}", flush=True)
                continue
            save(source_path(args.date, source["code"]), source)
            print(f"{source['name']}: 해설 기사 {source['counts']['explaining']}건에서 {len(source['articles'])}건, 공시 {source['counts']['filings']}건에서 {len(source['filings'])}건, {facts.story_type(source)}", flush=True)
    return [stock["code"] for stock in found if source_path(args.date, stock["code"]).exists()]


def write_one(day, code, model, again):
    path = story_path(day, code, model)
    if path.exists() and not again:
        return json.loads(path.read_text())
    source = json.loads(source_path(day, code).read_text())
    if len(source["articles"]) < facts.STORY_ARTICLES and not any(item["weight"] in ("severe", "bad") for item in source["filings"]):
        return {"name": source["name"], "skipped": "해설 기사와 살펴볼 공시가 적어 규칙으로만 채웁니다"}
    try:
        result = writer.write_story(source, model)
    except (writer.WriterFailed, subprocess.TimeoutExpired) as failure:
        return {"name": source["name"], "skipped": f"문장을 받지 못했습니다: {failure}"}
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
    codes = prepare(args)
    with ThreadPoolExecutor(WRITERS) as pool:
        for result in pool.map(lambda code: write_one(args.date, code, args.model, args.again), codes):
            print(result_line(result), flush=True)
    print(f"저장한 곳: {folder(args.date)}")


def shown(result):
    story = result["story"]
    lines = [f"## {result['name']} · {result['type']}{' · 보류' if result['held'] else ''}", f"**{story['title']}**", story["lead"], ""]
    for group, label in (("up", "받쳐 주는 점"), ("down", "걸리는 점")):
        lines += [f"{label}"] + [f"- {item['title']} ({item['status']}) {item['text']} [{', '.join(item['sources'])}]" for item in story[group]] + [""]
    lines += ["그날의 일"] + [f"- {item['date']} {item['text']} [{', '.join(item['sources'])}]" for item in story["events"]] + [""]
    lines += ["다음에 확인할 것"] + [f"- {item['when']} {item['title']}. {item['text']}" for item in story["watch"]] + [""]
    lines += ["이 이야기가 깨지는 때"] + [f"- {text}" for text in story["breaks"]]
    return "\n".join(lines)


def show(args):
    _, found = wanted(args)
    for stock in found:
        path = story_path(args.date, stock["code"], args.model)
        print(shown(json.loads(path.read_text())) if path.exists() else f"{stock['name']}: 아직 쓴 이야기가 없습니다")
        print()


def parser():
    top = argparse.ArgumentParser(prog="retrading_story.py")
    commands = top.add_subparsers(dest="command", required=True)
    for name, run in (("prepare", prepare), ("propose", propose), ("show", show)):
        command = commands.add_parser(name)
        command.add_argument("stocks", nargs="+")
        command.add_argument("--date", default=datetime.now(KST).date().isoformat())
        command.add_argument("--model", default=MODEL)
        command.add_argument("--again", action="store_true")
        command.set_defaults(run=run)
    return top


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    chosen = parser().parse_args()
    chosen.run(chosen)
