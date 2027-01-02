import argparse
import json
import shlex
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE.parents[1] / "retrading-story/scripts"))

import brief_facts
import brief_shape
import brief_writer
import us_market
import world_press
import writer
from retrading_story import KST, PREVIEW_PORT, SERVED_SHARED_DIR, save, ssh
from stored_brief import NotPublishable, stored_brief

KEPT = Path.home() / ".local/state/vallythevally/briefs"
READY_FROM = {"06": "06:51", "16": "16:01", "20": "20:01"}
EMPTY_BODY = 150
SYMBOL_NEWS = 12
SLOT_NAMES = {"06": "장전", "16": "정규장 마감", "20": "하루 마감"}
HEADINGS = {
    "summary": "요약", "story": "간밤의 이야기", "abroad": "이야기에 붙는 해외 언론", "korea": "이어진 국내 종목", "company": "국내 기업 소식", "beats": "장중 흐름",
    "issues": "핵심 셋", "causes": "테마의 까닭", "rest": "그 밖의 소식", "surges": "크게 오른 종목",
}


class NothingToWrite(SystemExit):
    pass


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
        raise (NothingToWrite if answer.get("closed") else SystemExit)(answer["failed"])
    return answer


def too_early(date, slot, now):
    return (date, READY_FROM[slot]) > (now.date().isoformat(), now.strftime("%H:%M"))


def with_bodies(items):
    bodies = from_server({"port": PREVIEW_PORT, "articles": items})["bodies"] if items else []
    return [{**item, "body": body} for item, body in zip(items, bodies)]


def key_of(item):
    return item["date"], item["seq"], item["pressCode"]


def read_articles(news, slot, date, model, moved):
    most, kept_items, spent, left = brief_writer.MOST_PICKS[slot], [], [], news
    for _ in range(2):
        picked, cost = brief_writer.pick(left, slot, date, writer.ask, most - len(kept_items), moved, model)
        spent += cost
        kept_items += [item for item in with_bodies(picked) if len(item["body"]) > EMPTY_BODY]
        seen = {key_of(item) for item in picked}
        left = [item for item in left if key_of(item) not in seen]
        if len(picked) == 0 or len(kept_items) >= most - 4:
            break
    return kept_items, spent


def explain_surges(source, model):
    prices = brief_facts.Prices(source)
    codes = {code: prices.names[code] for code, *_ in brief_facts.surged_stocks(prices, prices.days[-1])}
    told = " ".join(f"{item['title']} {item['body']}" for item in source["articles"])
    unsaid = {code: name for code, name in codes.items() if name not in told}
    if not unsaid:
        return [], []
    found = from_server({"port": PREVIEW_PORT, "date": source["date"], "last": brief_writer.LAST_NEWS[source["slot"]], "symbols": list(unsaid)})["bySymbol"]
    read = {key_of(item) for item in source["articles"]}
    listed = list({key_of(item): {**item, "symbolName": unsaid[code]} for code, items in found.items() for item in items[:SYMBOL_NEWS] if key_of(item) not in read}.values())
    picked, spent = brief_writer.pick_reasons(listed, source["date"], writer.ask, list(unsaid.values()), model)
    return [item for item in with_bodies(picked) if len(item["body"]) > EMPTY_BODY], spent


def read_abroad(source, model, wanted):
    last = f"{source['date']} {brief_writer.LAST_NEWS['06']}"
    first = (datetime.strptime(last, "%Y-%m-%d %H:%M") - timedelta(days=1)).strftime("%Y-%m-%d %H:%M")
    listed, failed = world_press.read(first, last)
    if failed:
        print(f"읽지 못한 해외 언론: {', '.join(failed)}")
    picked, spent = brief_writer.pick_abroad(listed, source["date"], writer.ask, wanted, model)
    print(f"해외 언론 {len(listed)}건에서 {len(picked)}건을 골랐습니다")
    return picked, spent


def told_at_close(date):
    path = KEPT / date / "16" / "brief.json"
    result = json.loads(path.read_text()) if path.exists() else {"held": True}
    if result["held"]:
        return [], set()
    said = [item for field in ("issues", "company") for item in result["brief"].get(field, [])]
    cited = {key for item in said for key in item["sources"] if key in result["articles"]}
    return [f"{item['title']}: {item['text']}" for item in said], {key_of(item) for key in cited if "seq" in (item := result["articles"][key])}


def night_before(date):
    return (datetime.strptime(date, "%Y-%m-%d") - timedelta(days=1)).date().isoformat()


def prepare(args):
    if too_early(args.date, args.slot, datetime.now(KST)):
        raise SystemExit(f"{args.date} {args.slot}:00 시황은 {READY_FROM[args.slot]}부터 쓸 수 있습니다")
    path = kept(args, "sources.json")
    if path.exists() and not args.again:
        return json.loads(path.read_text())
    source = from_server({"port": PREVIEW_PORT, "date": args.date, "slot": args.slot, "last": brief_writer.LAST_NEWS[args.slot]})
    if args.slot == "06":
        try:
            source["us"] = us_market.read(args.date)
        except us_market.UsMarketFailed as failure:
            raise SystemExit(str(failure)) from failure
        if source["closed"] and source["us"]["session"] != night_before(args.date):
            raise NothingToWrite(f"{args.date}은 우리 시장도 간밤의 미국장도 쉬었습니다")
    news = source.pop("news")
    if args.slot != "16":
        source["told"], used = told_at_close(args.date if args.slot == "20" else source["previous"])
        news = [item for item in news if key_of(item) not in used]
    prices = brief_facts.Prices(source)
    surged = [prices.names[code] for code, *_ in brief_facts.surged_stocks(prices, prices.days[-1])] if args.slot == "16" else []
    themes = [f"{theme['name']} {brief_facts.percent_text(theme['median'])}" for theme in brief_facts.moved_themes(prices, prices.days[-1])] if args.slot == "16" else []
    unusual = [brief_facts.unusual_text(entry) for entry in source["us"]["unusual"]] if args.slot == "06" else []
    wanted = {"크게 오른 종목": surged, "크게 움직인 테마": themes, "평소보다 크게 움직인 지표": unusual}
    source["articles"], source["picking"] = read_articles(news, args.slot, args.date, args.model, wanted)
    if args.slot == "06":
        more, spent = read_abroad(source, args.model, wanted)
        source["articles"] += more
        source["picking"] += spent
    if surged:
        more, spent = explain_surges(source, args.model)
        source["articles"] += more
        source["picking"] += spent
    source["articles"].sort(key=lambda item: (item["date"], item["time"]))
    save(path, source)
    print(f"기사와 공시 {len(news)}건에서 본문이 있는 {len(source['articles'])}건을 골랐습니다")
    return source


def result_line(result, picking):
    problems = result["problems"]
    cost = sum(attempt["usd"] for attempt in [*picking, *result["attempts"]])
    return f"{result['date']} {result['slot']} {SLOT_NAMES[result['slot']]} {'보류' if result['held'] else '통과'}, 쓴 횟수 {len(problems['rounds'])}, 남은 사실 문제 {len(problems['final'])}, 빠진 소식 {len(problems['missed'])}, 글 다듬기 {len(problems['style'])}, {cost:.2f}달러"


def propose(args):
    path = kept(args, "brief.json")
    if path.exists() and not (args.again or args.rewrite):
        print("이미 쓴 시황입니다. 다시 쓰려면 --again이나 --rewrite를 붙입니다")
    else:
        source = prepare(args)
        result = brief_writer.write_brief(source, args.model, args.checker)
        save(path, result)
        print(result_line(result, source["picking"]))
    print(f"저장한 곳: {path}")


def shown(result):
    brief = result["brief"]
    lines = [f"## {result['date']} {SLOT_NAMES[result['slot']]}{' · 보류' if result['held'] else ''}", f"**{brief['headline']['text']}**"]
    heading = None
    for entry in brief_shape.entries(brief):
        if entry["field"] == "headline":
            continue
        if entry["field"] != heading:
            heading = entry["field"]
            lines += ["", HEADINGS[heading]]
        item = entry["item"]
        before = item.get("time", "")
        linked = brief_shape.linked_names(item)
        after = f" · {', '.join(linked)}" if linked else ""
        lines.append(f"- {before + ': ' if before else ''}{entry['text']}{after} [{', '.join(entry['sources'])}]")
    left = result["problems"]
    remaining = [f"- {label}: {problem}" for label, problem in left["final"] + left["style"]] + [f"- {problem}" for problem in left["missed"]]
    if remaining:
        lines += ["", "남은 문제"] + remaining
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


def withdraw(args):
    done = on_server("remote_brief_withdrawer.py", {"date": args.date, "slot": args.slot}, SERVED_SHARED_DIR, failure="서버에서 내리지 못했습니다")["withdrawn"]
    print(f"내린 시황: {done}" if done else "올라가 있는 시황이 없습니다")


def parser():
    top = argparse.ArgumentParser(prog="retrading_brief.py")
    commands = top.add_subparsers(dest="command", required=True)
    for name, run in (("prepare", prepare), ("propose", propose), ("show", show), ("publish", publish), ("withdraw", withdraw)):
        command = commands.add_parser(name)
        command.add_argument("slot", choices=brief_writer.SLOTS)
        command.add_argument("--date", default=datetime.now(KST).date().isoformat())
        command.add_argument("--model", default=brief_writer.WRITER_MODEL)
        command.add_argument("--checker", default=brief_writer.CHECKER_MODEL)
        command.add_argument("--again", action="store_true")
        command.add_argument("--rewrite", action="store_true")
        if run is publish:
            command.add_argument("--dry-run", action="store_true")
        command.set_defaults(run=run)
    return top


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    chosen = parser().parse_args()
    chosen.run(chosen)
