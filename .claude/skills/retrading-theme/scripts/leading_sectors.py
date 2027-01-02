import argparse
import base64
from datetime import date as calendar_date, datetime
import json
from pathlib import Path
import sys

from retrading_theme import (
    KST,
    REPO,
    REMOTE_BARS,
    Refused,
    clean_text,
    forwarded_env,
    read_server,
    read_server_day,
    review_folder,
    safe_https_url,
    SOURCE_NAME_CHARS,
    themes_by_stock,
    themes_json,
    write_json,
)

CRITERIA = json.loads((REPO / "crates/collector/src/leading_sectors/criteria.json").read_text())
CLUSTER_HIGH_RATE = CRITERIA["surgedHighRate"]
CLUSTER_STOCKS = CRITERIA["surgedStocks"]
FIRM_RATE = CRITERIA["firmRate"]
AVERAGE_RATE = CRITERIA["averageRate"]
NEWS_WITHIN_DAYS = CRITERIA["noteWithinDays"]
RECENT_WITHIN_DAYS = 7
FEWEST_STARS = 2
SENTENCE_CHARS = 90
STAR_REASON_CHARS = 60
STARS = ("recent", "settled", "direct", "money", "newMarket")
CLUSTERS = "leading-clusters.json"
SERVED_SHARED_DIR = "vally-data/hoga/shared"

REMOTE_DAYTIME = '''
import json, pathlib, sys
path = pathlib.Path.home() / sys.argv[1] / "leading-sectors-intraday" / (sys.argv[2] + ".json")
sectors = json.loads(path.read_text())["sectors"] if path.exists() else []
print(json.dumps({sector["name"]: sector["reason"]["summary"] for sector in sectors if sector["reason"]}, ensure_ascii=False))
'''

REMOTE_WRITER = '''
import base64, json, os, pathlib, sys
folder = pathlib.Path.home() / sys.argv[1] / "leading-sectors"
folder.mkdir(exist_ok=True)
path = folder / (sys.argv[2] + ".json")
draft = folder / (sys.argv[2] + ".json.next")
draft.write_bytes(base64.b64decode(sys.argv[3]))
os.replace(draft, path)
print(json.dumps({"path": str(path)}))
'''


def member_of(code, name, bars, traded, gained, date):
    if len(bars) < 2 or bars[-1]["day"] != int(date):
        return None
    before, today = bars[-2], bars[-1]
    price, base, amount = today["close"] / 100, before["close"] / 100, today["tradeAmount"]
    if code in gained:
        price = gained[code]["price"]
        base = price - gained[code]["figures"]["priceChange"]
    elif code in traded:
        price = traded[code]["price"]
        base = price / (1 + traded[code]["changeRate"] / 100)
    if code in traded:
        amount = traded[code]["figures"]["tradeAmount"]
    return {
        "symbol": code,
        "name": name,
        "price": round(price),
        "changeRate": round((price / base - 1) * 100, 2),
        "highRate": round((today["high"] / 100 / base - 1) * 100, 2),
        "tradedMillionWon": round(amount / 1_000_000),
    }


def in_cluster(member):
    return member["highRate"] >= CLUSTER_HIGH_RATE


def leads(members):
    return (
        sum(map(in_cluster, members)) >= CLUSTER_STOCKS
        and sum(member["changeRate"] >= FIRM_RATE for member in members) * 2 >= len(members)
        and sum(member["changeRate"] for member in members) / len(members) >= AVERAGE_RATE
    )


def clusters_of(day, themes, bars, date, daytime):
    if not any(found and found[-1]["day"] == int(date) for found in bars.values()):
        raise Refused(f"{date} 일봉이 아직 없어 고가를 알 수 없습니다. 장이 끝나고 일봉이 들어온 뒤 다시 실행합니다")
    names = {row["code"]: row["name"] for row in day["symbols"]}
    traded, gained = ({row["code"]: row for row in day["rankings"][kind]["rows"]} for kind in ("tradeAmount", "gainers"))
    found = []
    for theme in themes:
        members = [member_of(code, names.get(code, code), bars.get(code, []), traded, gained, date) for code in theme["symbols"]]
        members = sorted(filter(None, members), key=lambda member: -member["changeRate"])
        if members and (theme["name"] in daytime or leads(members)):
            found.append({"name": theme["name"], "members": members, "daytime": daytime.get(theme["name"])})
    return sorted(found, key=lambda cluster: -sum(map(in_cluster, cluster["members"])))


def cluster_table(clusters):
    lines = ["| 테마 | 평균 | 고가 8% 이상 (고가 / 지금) | 거래대금 | 장중에 찾은 이유 |", "|---|---|---|---|---|"]
    for cluster in clusters:
        rising = sorted(filter(in_cluster, cluster["members"]), key=lambda member: -member["highRate"])
        stocks = ", ".join(f"{member['name']} {member['highRate']:+.1f}/{member['changeRate']:+.1f}" for member in rising)
        amount = sum(member["tradedMillionWon"] for member in cluster["members"]) / 100
        average = sum(member["changeRate"] for member in cluster["members"]) / len(cluster["members"])
        lines.append(f"| {cluster['name']} | {average:+.1f} | {len(rising)}종목: {stocks} | {amount:,.0f}억 | {cluster['daytime'] or '-'} |")
    return "\n".join(lines)


def run_clusters(args):
    date = args.date or datetime.now(KST).strftime("%Y%m%d")
    day = read_server_day(date)
    if set(day["rankings"]) != {"tradeAmount", "gainers"} or not day["symbols"]:
        raise Refused(f"{date} 순위나 종목 목록이 서버에 없습니다. 휴장일인지 확인합니다")
    with forwarded_env() as env:
        themes = themes_json(env, "list")["themes"]
    bars = read_server(REMOTE_BARS, date, "2", ",".join(themes_by_stock(themes)))
    daytime = read_server(REMOTE_DAYTIME, args.shared_dir, date)
    clusters = clusters_of(day, themes, bars, date, daytime)
    path = review_folder(date) / CLUSTERS
    write_json(path, {"date": date, "asOf": min(ranking["receivedAt"] for ranking in day["rankings"].values()), "clusters": clusters})
    print(path, cluster_table(clusters) if clusters else "주도섹터 조건에 맞는 테마가 없습니다", sep="\n")


def sentence(value, limit, label):
    text = clean_text(value)
    if not 1 <= len(text) <= limit:
        raise Refused(f"{label}: 1~{limit}자로 적습니다")
    return text


def days_old(article_date, day, name):
    try:
        return (day - calendar_date.fromisoformat(article_date)).days
    except (TypeError, ValueError) as failure:
        raise Refused(f"{name}: 기사 날짜는 YYYY-MM-DD입니다") from failure


def checked_sector(note, members, day):
    name = note["name"]
    article, stars = note.get("article") or {}, note.get("stars") or {}
    age = days_old(article.get("date"), day, name)
    if not 0 <= age <= NEWS_WITHIN_DAYS:
        raise Refused(f"{name}: 기사는 그날까지 3주 안에 나온 것이어야 합니다")
    url = safe_https_url(article.get("url"))
    if url is None:
        raise Refused(f"{name}: 기사 주소는 https여야 합니다")
    if set(stars) != set(STARS) or not all(isinstance(stars[key].get("met"), bool) for key in STARS):
        raise Refused(f"{name}: 별 다섯 질문({', '.join(STARS)})에 met을 true나 false로 적습니다")
    if stars["recent"]["met"] and age > RECENT_WITHIN_DAYS:
        raise Refused(f"{name}: 1주가 지난 소식에는 '새 소식' 별을 주지 않습니다")
    return {
        "name": name,
        "summary": sentence(note.get("summary"), SENTENCE_CHARS, f"{name} summary"),
        "article": {"press": sentence(article.get("press"), SOURCE_NAME_CHARS, f"{name} press"), "url": url, "date": article["date"]},
        "stars": {key: {"met": stars[key]["met"], "reason": sentence(stars[key].get("reason"), STAR_REASON_CHARS, f"{name} {key}")} for key in STARS},
        "members": members,
    }


def star_count(sector):
    return sum(star["met"] for star in sector["stars"].values())


def leading_day(held, notes):
    members = {cluster["name"]: cluster["members"] for cluster in held["clusters"]}
    names = [note.get("name") for note in notes]
    unknown = [name for name in names if name not in members]
    if unknown or len(set(names)) != len(names):
        raise Refused(f"군집 표에 있는 테마를 한 번씩만 적습니다: {', '.join(map(str, unknown or names))}")
    day = datetime.strptime(held["date"], "%Y%m%d").date()
    sectors = [checked_sector(note, members[note["name"]], day) for note in notes]
    return {"date": day.isoformat(), "asOf": held["asOf"], "sectors": [sector for sector in sectors if star_count(sector) >= FEWEST_STARS]}


def run_save(args):
    try:
        notes = json.loads(Path(args.notes).read_text())
    except (OSError, ValueError) as failure:
        raise Refused(f"판단 파일을 읽을 수 없습니다: {failure}") from failure
    date = args.date or datetime.now(KST).strftime("%Y%m%d")
    path = review_folder(date) / CLUSTERS
    if not path.exists():
        raise Refused("이 날짜의 군집 표가 없습니다. clusters를 먼저 실행합니다")
    day = leading_day(json.loads(path.read_text()), notes)
    for sector in sorted(day["sectors"], key=star_count, reverse=True):
        print(f"{'★' * star_count(sector):<5} {sector['name']}: {sector['summary']}")
    weak = [note["name"] for note in notes if note["name"] not in {sector["name"] for sector in day["sectors"]}]
    if weak:
        print(f"별이 1개 이하라 뺀 섹터: {', '.join(weak)}")
    if args.dry_run:
        return
    text = json.dumps(day, ensure_ascii=False).encode()
    print("저장:", read_server(REMOTE_WRITER, args.shared_dir, date, base64.b64encode(text).decode())["path"])


def parser():
    root = argparse.ArgumentParser(description="주도섹터: 군집 찾기와 저장")
    commands = root.add_subparsers(dest="command", required=True)
    clusters = commands.add_parser("clusters")
    clusters.add_argument("--date")
    clusters.add_argument("--shared-dir", default=SERVED_SHARED_DIR)
    clusters.set_defaults(run=run_clusters)
    save = commands.add_parser("save")
    save.add_argument("notes")
    save.add_argument("--date")
    save.add_argument("--dry-run", action="store_true")
    save.add_argument("--shared-dir", default=SERVED_SHARED_DIR)
    save.set_defaults(run=run_save)
    return root


def main():
    args = parser().parse_args()
    try:
        args.run(args)
    except Refused as refused:
        print(f"leading-sectors: {refused}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
