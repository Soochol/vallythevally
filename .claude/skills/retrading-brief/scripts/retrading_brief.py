import argparse
import json
import shlex
import subprocess
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE.parents[1] / "retrading-story/scripts"))

import brief_shape
import brief_writer
import us_market
import writer
from retrading_story import KST, PREVIEW_PORT, SERVED_SHARED_DIR, save, ssh
from stored_brief import NotPublishable, stored_brief

KEPT = Path.home() / ".local/state/vallythevally/briefs"
LAST_NEWS = {"06": "06:05", "16": "15:55", "20": "19:58"}
READY_FROM = {"06": "06:06", "16": "16:01", "20": "20:01"}
SLOT_NAMES = {"06": "장전", "16": "정규장 마감", "20": "하루 마감"}
HEADINGS = {
    "lines": "핵심", "us": "간밤의 미국장", "usStocks": "뉴스와 함께 움직인 종목", "news": "새 소식", "linked": "밤사이 소식과 이어진 국내 종목",
    "flow": "하루의 흐름", "events": "시각별", "reasons": "오른 까닭, 내린 까닭", "cooled": "올랐다가 식은 종목",
    "streak": "며칠째 이어지는 것", "evening": "저녁에 더 움직인 종목", "flows": "하루 최종 수급", "filings": "마감 뒤 나온 공시", "next": "다음 장까지",
}


def kept(args, name):
    return KEPT / args.date / args.slot / name


def on_server(program, sent, *words, failure):
    done = subprocess.run(ssh("python3", "-I", "-c", shlex.quote((HERE / program).read_text()), *words), input=json.dumps(sent, ensure_ascii=False), capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(f"{failure}: {done.stderr.strip()[-300:]}")
    return json.loads(done.stdout)


def from_server(request):
    answer = on_server("remote_brief_reader.py", request, failure="서버에서 자료를 읽지 못했습니다")
    if answer.get("failed"):
        raise SystemExit(answer["failed"])
    return answer


def too_early(date, slot, now):
    return (date, READY_FROM[slot]) > (now.date().isoformat(), now.strftime("%H:%M"))


def prepare(args):
    if too_early(args.date, args.slot, datetime.now(KST)):
        raise SystemExit(f"{args.date} {args.slot}:00 시황은 {READY_FROM[args.slot]}부터 쓸 수 있습니다")
    path = kept(args, "sources.json")
    if path.exists() and not args.again:
        return json.loads(path.read_text())
    source = from_server({"port": PREVIEW_PORT, "date": args.date, "slot": args.slot, "last": LAST_NEWS[args.slot]})
    if args.slot == "06":
        try:
            source["us"] = us_market.read(args.date)
        except us_market.UsMarketFailed as failure:
            raise SystemExit(str(failure)) from failure
    news = source.pop("news")
    picked, spent = brief_writer.pick(news, args.slot, args.date, writer.ask)
    bodies = from_server({"port": PREVIEW_PORT, "articles": picked})["bodies"] if picked else []
    source["articles"] = [{**item, "body": body} for item, body in zip(picked, bodies)]
    source["picking"] = spent
    save(path, source)
    print(f"기사와 공시 {len(news)}건에서 {len(picked)}건을 골랐습니다. 본문이 빈 기사 {sum(not body for body in bodies)}건")
    return source


def result_line(result, picking):
    first, final = len(result["problems"]["first"]), len(result["problems"]["final"])
    cost = sum(attempt["usd"] for attempt in [*picking, *result["attempts"]])
    return f"{result['date']} {result['slot']}:00 {'보류' if result['held'] else '통과'}, 처음 걸린 곳 {first}, 고친 뒤 {final}, {cost:.2f}달러"


def propose(args):
    path = kept(args, "brief.json")
    if path.exists() and not args.again:
        print("이미 쓴 시황입니다. 다시 쓰려면 --again을 붙입니다")
    else:
        source = prepare(args)
        result = brief_writer.write_brief(source, args.model, args.checker)
        save(path, result)
        print(result_line(result, source["picking"]))
    print(f"저장한 곳: {path}")


def shown(result):
    brief = result["brief"]
    lines = [f"## {result['date']} {result['slot']}:00 {SLOT_NAMES[result['slot']]}{' · 보류' if result['held'] else ''}", f"**{brief['headline']['text']}**"]
    heading = None
    for entry in brief_shape.entries(brief):
        if entry["field"] == "headline":
            continue
        if entry["field"] != heading:
            heading = entry["field"]
            lines += ["", HEADINGS[heading]]
        item = entry["item"]
        before = " ".join(filter(None, (item.get("time"), item.get("theme"))))
        after = f" · {', '.join(item['stocks'])}" if item.get("stocks") else ""
        lines.append(f"- {before + ': ' if before else ''}{entry['text']}{after} [{', '.join(entry['sources'])}]")
    if result["problems"]["final"]:
        lines += ["", "남은 문제"] + [f"- {label}: {problem}" for label, problem in result["problems"]["final"]]
    return "\n".join(lines)


def show(args):
    path = kept(args, "brief.json")
    print(shown(json.loads(path.read_text())) if path.exists() else "아직 쓴 시황이 없습니다")


def publish(args):
    path = kept(args, "brief.json")
    if not path.exists():
        raise SystemExit("아직 쓴 시황이 없습니다")
    try:
        brief = stored_brief(json.loads(path.read_text()), json.loads(kept(args, "sources.json").read_text()))
    except NotPublishable as reason:
        raise SystemExit(f"올리지 않습니다. {reason}") from reason
    if args.dry_run:
        print(json.dumps(brief, ensure_ascii=False, indent=1))
        return
    written = on_server("remote_brief_writer.py", brief, SERVED_SHARED_DIR, failure="서버에 쓰지 못했습니다")["written"]
    print(f"올린 시황: {written}")


def parser():
    top = argparse.ArgumentParser(prog="retrading_brief.py")
    commands = top.add_subparsers(dest="command", required=True)
    for name, run in (("prepare", prepare), ("propose", propose), ("show", show), ("publish", publish)):
        command = commands.add_parser(name)
        command.add_argument("slot", choices=brief_writer.SLOTS)
        command.add_argument("--date", default=datetime.now(KST).date().isoformat())
        command.add_argument("--model", default=brief_writer.WRITER_MODEL)
        command.add_argument("--checker", default=brief_writer.CHECKER_MODEL)
        command.add_argument("--again", action="store_true")
        if run is publish:
            command.add_argument("--dry-run", action="store_true")
        command.set_defaults(run=run)
    return top


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    chosen = parser().parse_args()
    chosen.run(chosen)
