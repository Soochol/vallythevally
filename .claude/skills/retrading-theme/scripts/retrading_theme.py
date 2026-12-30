import argparse
import base64
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import hashlib
from http.client import HTTPException
import ipaddress
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unicodedata
from urllib import error, parse, request
from xml.etree import ElementTree

REPO = Path(__file__).resolve().parents[4]
THEMES_CLI = REPO / "scripts" / "themes.py"
DEPLOY_CONFIG = Path.home() / ".config/vally/deploy.json"
TOKEN_FILE = Path.home() / ".config/vally/catalog-token"
REVIEWS = Path.home() / ".local/state/handoffs/vallythevally"
FOLDER_SUFFIX = "-tikk-theme"
KST = timezone(timedelta(hours=9))
PORT = 8790
RANK_LIMIT = 150
MIN_TRADE_AMOUNT = 10_000_000_000
QUIET_DAYS = 60
QUIET_RISE_PERCENT = 8
QUIET_PROPOSAL = "quiet-proposal.json"
STOCK_MARKETS = ("0", "10")
CHANGES = ("add", "new", "remove", "delete")
ACTIONS = CHANGES + ("keep", "hold", "skip")
NEWS_URL = "https://news.google.com/rss/search"
NEWS_WORDS = "(특징주 OR 관련주)"
NEWS_GAP_SECS = 0.7
NEWS_BACKOFF_SECS = (20, 40, 60)
NEWS_RESUME_SECS = 3600
NEWS_DAYS = 28
WIDE_NEWS_DAYS = 90
ENOUGH_ARTICLES = 2
MOVE_ARTICLE_DAYS = 3
MOVE_QUIET_DAYS = 14
MOVE_SETTLED_DAYS = 28
SHOWN_ARTICLES = 4
TITLE_KEY_CHARS = 16
REASON_CHARS = 200
SOURCE_NAME_CHARS = 40
SOURCE_URL_CHARS = 512
FORBIDDEN_HOST_CHARS = set("%#/:<>?@[\\]^|")
ASCII_HOST = re.compile(r"^[a-zA-Z0-9.-]+$")
LISTED_THEME = "신규상장"
WORDS_SNAPSHOT = "theme-words.json"
WORD_KINDS = ("themes", "watch")
NOISE = re.compile(r"시황|풍향계|상승주|급등락주|공모주|고래사냥|수급포착|마감분석|공시|개장|\[표\]|증시 오늘|뚜렷한 공시 없이|장중 [0-9]+%대 (?:상승|하락|강세|약세|급등)세?(?: 기록|$)")


REMOTE_READER = '''
import json, pathlib, sys
shared = pathlib.Path.home() / "vally-data/hoga/shared"
date = sys.argv[1]
def body(path):
    return json.loads(path.read_text())["body"]
found = {}
for path in (shared / "rankings" / date).glob("*.json"):
    for entry in body(path)["conditions"]:
        key, last = json.loads(entry["key"]), entry["last"]
        kind = key.get("kind")
        if kind not in ("tradeAmount", "gainers") or key.get("market") != "all" or not last:
            continue
        if kind not in found or last["receivedAt"] > found[kind]["receivedAt"]:
            found[kind] = last
symbols = shared / "symbols" / (date + ".json")
rows = body(symbols)["rows"] if symbols.exists() else []
print(json.dumps({"rankings": found, "symbols": [{k: r[k] for k in ("code", "name", "marketCode", "regDay")} for r in rows]}))
'''

REMOTE_HISTORY = '''
import json, pathlib, sys
shared = pathlib.Path.home() / "vally-data/hoga/shared"
since, until = sys.argv[1:3]
def body(path):
    return json.loads(path.read_text())["body"]
days = {}
for folder in sorted((shared / "rankings").iterdir()):
    if not since <= folder.name <= until:
        continue
    found = {}
    for path in folder.glob("*.json"):
        for entry in body(path)["conditions"]:
            key, last = json.loads(entry["key"]), entry["last"]
            kind = key.get("kind")
            if kind in ("tradeAmount", "gainers") and key.get("market") == "all" and last and (kind not in found or last["receivedAt"] > found[kind]["receivedAt"]):
                found[kind] = last
    if len(found) == 2:
        days[folder.name] = {kind: [{"code": r["code"], "changeRate": r["changeRate"], "figures": r["figures"]} for r in last["rows"]] for kind, last in found.items()}
newest = max((shared / "symbols").glob("*.json"))
print(json.dumps({"days": days, "symbols": [{k: r[k] for k in ("code", "name", "marketCode")} for r in body(newest)["rows"]]}))
'''

REMOTE_BARS = '''
import json, pathlib, sqlite3, sys
shared = pathlib.Path.home() / "vally-data/hoga/shared"
until, limit, codes = sys.argv[1], int(sys.argv[2]), sys.argv[3].split(",")
bars = sqlite3.connect(f"file:{shared / 'history/history.db'}?mode=ro", uri=True, timeout=10)
def newest(code, venue):
    return bars.execute("select day, high, close, traded_won from daily_bars where symbol = ? and venue = ? and day <= ? order by day desc limit ?", (code, venue, until, limit)).fetchall()
found = {}
for code in codes:
    combined = {day: won or 0 for day, _, _, won in newest(code, 2)}
    found[code] = [{"day": day, "high": high, "close": close, "tradeAmount": max(won or 0, combined.get(day, 0))} for day, high, close, won in reversed(newest(code, 0))]
print(json.dumps(found))
'''

REMOTE_WORDS_READER = '''
import json, pathlib
folder = pathlib.Path.home() / "vally-data/tikk-theme"
path = folder / "theme-words.json"
backups = sorted((folder / "backups").glob("theme-words-*.json"))
print(json.dumps({"text": path.read_text() if path.exists() else None, "backup": backups[-1].read_text() if backups else None}))
'''

REMOTE_WORDS_WRITER = '''
import base64, fcntl, hashlib, json, os, pathlib, sys
folder = pathlib.Path.home() / "vally-data/tikk-theme"
path, draft, backups = folder / "theme-words.json", folder / "theme-words.json.next", folder / "backups"
text, expected, stamp = base64.b64decode(sys.argv[1]), sys.argv[2], sys.argv[3]
backups.mkdir(parents=True, exist_ok=True)
with open(folder / ".lock", "w") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    held = path.read_bytes() if path.exists() else b""
    same = hashlib.sha256(held).hexdigest() == expected
    if same:
        if held:
            (backups / ("theme-words-" + stamp + ".json")).write_bytes(held)
        draft.write_bytes(text)
        os.replace(draft, path)
print(json.dumps({"saved": same}))
'''


class Refused(Exception):
    pass


def server_host():
    return json.loads(DEPLOY_CONFIG.read_text())["host"]


def ssh(*options):
    return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", *options]


def read_server(script, *args):
    done = subprocess.run(ssh(server_host(), "python3", "-I", "-", *args), input=script, capture_output=True, text=True)
    if done.returncode:
        raise Refused(f"서버 자료를 읽거나 쓰지 못했습니다: {done.stderr.strip()[-300:]}")
    return json.loads(done.stdout)


def read_server_day(date):
    return read_server(REMOTE_READER, date)


def parse_words(text):
    try:
        words = json.loads(text)
        whole = set(words) == set(WORD_KINDS) and all(
            theme and held and all(isinstance(word, str) and word.strip() for word in held) for kind in WORD_KINDS for theme, held in words[kind].items()
        )
    except (ValueError, TypeError, AttributeError) as failure:
        raise Refused(f"단어 목록을 읽을 수 없습니다: {failure}") from failure
    if not whole:
        raise Refused("단어 목록의 모양이 다릅니다")
    return words


def words_text(words):
    kinds = []
    for kind in WORD_KINDS:
        rows = [f"  {json.dumps(theme, ensure_ascii=False)}: {json.dumps(held, ensure_ascii=False)}" for theme, held in words[kind].items()]
        kinds.append(f' "{kind}": {{\n' + ",\n".join(rows) + "\n }")
    return "{\n" + ",\n".join(kinds) + "\n}\n"


def read_words():
    held = read_server(REMOTE_WORDS_READER)
    if held["text"] is None:
        raise Refused("서버에 단어 목록이 없습니다: ~/vally-data/tikk-theme/theme-words.json")
    return held


def save_words(before, text):
    parse_words(text)
    expected = hashlib.sha256(before.encode()).hexdigest()
    stamp = datetime.now(KST).strftime("%Y%m%d-%H%M%S-%f")
    if not read_server(REMOTE_WORDS_WRITER, base64.b64encode(text.encode()).decode(), expected, stamp)["saved"]:
        raise Refused("그사이 서버의 단어 목록이 바뀌었습니다. 다시 실행합니다")


@contextmanager
def forwarded_env():
    token = TOKEN_FILE.read_text().strip() if TOKEN_FILE.exists() else ""
    if not token:
        raise Refused(f"토큰 파일이 없습니다: {TOKEN_FILE}")
    with tempfile.TemporaryDirectory() as folder:
        control = f"{folder}/ctl"
        opened = subprocess.run(
            ssh("-f", "-N", "-M", "-S", control, "-o", "ExitOnForwardFailure=yes", "-L", f"{PORT}:127.0.0.1:{PORT}", server_host()),
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        if opened.returncode:
            raise Refused(f"SSH 포워드를 열지 못했습니다. {PORT} 포트를 이미 쓰는지 확인합니다")
        try:
            yield {**os.environ, "TIKK_API_CATALOG_TOKEN": token}
        finally:
            subprocess.run(["ssh", "-S", control, "-O", "exit", server_host()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def themes_json(env, *args):
    done = subprocess.run([sys.executable, str(THEMES_CLI), "--json", *args], env=env, capture_output=True, text=True)
    if done.returncode:
        raise Refused(done.stderr.strip() or f"themes.py가 {done.returncode}로 끝났습니다")
    return json.loads(done.stdout)


def is_common_stock(symbol):
    return symbol["marketCode"] in STOCK_MARKETS and symbol["code"].endswith("0") and "스팩" not in symbol["name"]


def ranked(rows, symbols):
    kept = [row for row in rows if row["code"] in symbols and is_common_stock(symbols[row["code"]])]
    return {row["code"]: (rank, row) for rank, row in enumerate(kept, 1)}


def within_limit(found):
    return {code: held for code, held in found.items() if held[0] <= RANK_LIMIT}


def saved_proposals():
    paths = [path for pattern in ("proposal*.json", "dedupe-proposal.json") for path in REVIEWS.glob(f"*{FOLDER_SUFFIX}/{pattern}")]
    return [json.loads(path.read_text()) for path in sorted(paths)]


def past_decisions(date):
    found = {}
    for proposal in saved_proposals():
        if proposal["date"] >= date:
            continue
        for item in proposal["items"]:
            if item["action"] not in ("keep", "delete"):
                found.setdefault(item["code"], []).append({k: item.get(k) for k in ("action", "theme", "reason", "approved")} | {"date": proposal["date"]})
    return found


def review_folder(date):
    return REVIEWS / f"{date[:4]}-{date[4:6]}-{date[6:]}{FOLDER_SUFFIX}"


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n")


def ranked_pair(amount_rows, gainer_rows, symbols):
    return ranked(amount_rows, symbols), ranked([row for row in gainer_rows if (row["changeRate"] or 0) > 0], symbols)


def trade_amount(ranked_row):
    return ranked_row[1]["figures"]["tradeAmount"]


def in_either_ranking(amounts, gainers):
    traded = {code for code, held in amounts.items() if trade_amount(held) >= MIN_TRADE_AMOUNT}
    return traded & (within_limit(amounts).keys() | within_limit(gainers).keys())


def candidates(day, themes, past):
    symbols = {row["code"]: row for row in day["symbols"]}
    all_amounts, all_gainers = ranked_pair(day["rankings"]["tradeAmount"]["rows"], day["rankings"]["gainers"]["rows"], symbols)
    for label, found in (("거래대금", all_amounts), ("상승률", all_gainers)):
        if len(found) < RANK_LIMIT:
            print(f"주의: {label} 주식이 {len(found)}개뿐입니다", file=sys.stderr)
    if all_amounts and min(map(trade_amount, all_amounts.values())) >= MIN_TRADE_AMOUNT:
        print("주의: 거래대금 순위가 100억 위에서 끝나 빠진 종목이 있을 수 있습니다", file=sys.stderr)
    picked = [
        {
            "code": code,
            "name": symbols[code]["name"],
            "listed": symbols[code]["regDay"],
            "amountRank": all_amounts[code][0],
            "gainRank": all_gainers.get(code, (None,))[0],
            "changeRate": all_amounts[code][1]["changeRate"],
            "themes": [theme["name"] for theme in themes if code in theme["symbols"]],
            "past": past.get(code, []),
        }
        for code in sorted(in_either_ranking(all_amounts, all_gainers), key=lambda code: all_amounts[code][0])
    ]
    market = {
        symbol["name"]: {"code": code, "amountRank": all_amounts.get(code, (None,))[0], "gainRank": all_gainers.get(code, (None,))[0]}
        for code, symbol in symbols.items()
        if is_common_stock(symbol)
    }
    return picked, market


def collect(date):
    day = read_server_day(date)
    if set(day["rankings"]) != {"tradeAmount", "gainers"} or not day["symbols"]:
        raise Refused(f"{date} 순위나 종목 목록이 서버에 없습니다. 휴장일인지 확인합니다")
    with forwarded_env() as env:
        themes = themes_json(env, "list")["themes"]
    picked, market = candidates(day, themes, past_decisions(date))
    received = min(ranking["receivedAt"] for ranking in day["rankings"].values())
    return {
        "date": date,
        "receivedAt": datetime.fromtimestamp(received, KST).strftime("%Y-%m-%d %H:%M:%S"),
        "candidates": picked,
        "themes": [theme["name"] for theme in themes],
        "held": themes_by_stock(themes),
        "market": market,
    }


def news_feed(name, days):
    query = parse.urlencode({"q": f'"{name}" {NEWS_WORDS} when:{days}d', "hl": "ko", "gl": "KR", "ceid": "KR:ko"})
    for wait in (*NEWS_BACKOFF_SECS, None):
        try:
            with request.urlopen(f"{NEWS_URL}?{query}", timeout=15) as reply:
                return ElementTree.fromstring(reply.read())
        except (OSError, HTTPException) as failure:
            refused = isinstance(failure, error.HTTPError) and failure.code != 429 and failure.code < 500
            if refused or wait is None:
                raise
            time.sleep(wait)


def headlines(name, days):
    found = {}
    for item in news_feed(name, days).iter("item"):
        title = (item.findtext("title") or "").rsplit(" - ", 1)[0]
        if name in title and not NOISE.search(title):
            at = parsedate_to_datetime(item.findtext("pubDate")).astimezone(KST).strftime("%Y-%m-%d")
            found.setdefault(title.replace("[특징주]", "").strip()[:TITLE_KEY_CHARS], {"at": at, "title": title, "press": item.findtext("source") or "", "link": item.findtext("link")})
    return sorted(found.values(), key=lambda item: item["at"], reverse=True)


def partial_news(path):
    if not path.exists() or time.time() - path.stat().st_mtime > NEWS_RESUME_SECS:
        return {}
    return json.loads(path.read_text())


def fetch_news(names, days, partial):
    found = partial_news(partial)
    try:
        for name in names:
            if name not in found:
                found[name] = headlines(name, days)
                time.sleep(NEWS_GAP_SECS)
    except (OSError, HTTPException, ElementTree.ParseError) as failure:
        received = sum(name in found for name in names)
        raise Refused(f"뉴스를 받지 못했습니다({received}/{len(names)}종목까지 받음). 한 시간 안에 다시 실행하면 이어서 받습니다: {failure}") from failure
    finally:
        write_json(partial, found)
    return {name: found[name] for name in names}


def word_index(theme_words):
    index = {}
    for label, words in {**theme_words["themes"], **theme_words["watch"]}.items():
        for word in words:
            index.setdefault(word, []).append(label)
    return dict(sorted(index.items(), key=lambda entry: -len(entry[0])))


def names_stock(title, name, longer_names):
    for longer in longer_names:
        title = title.replace(longer, " ")
    return name in title


def labels_in(title, name, index):
    rest, found = title.replace(name, " "), {}
    for word, labels in index.items():
        if word in rest:
            rest = rest.replace(word, " ")
            for label in labels:
                found[label] = labels
    return found


def articles_naming(name, news, market):
    longer = [other for other in market if name in other and other != name]
    return [article for article in news["articles"].get(name, []) if names_stock(article["title"], name, longer)]


def evidence_by_label(name, articles, index):
    evidence, siblings = {}, {}
    for article in articles:
        for label, shared in labels_in(article["title"], name, index).items():
            evidence.setdefault(label, []).append(article)
            siblings.setdefault(label, set()).update(shared)
    return evidence, siblings


def latest_day(articles):
    return max((article["at"] for article in articles), default="")


def held_theme_day(stock, evidence, siblings):
    return latest_day([article for label, articles in evidence.items() if siblings[label] & set(stock["themes"]) for article in articles])


def settled_themes(stock):
    return [theme for theme in stock["themes"] if theme != LISTED_THEME]


def may_move(stock, fresh, held_day, date, theme_words):
    if any(theme not in theme_words["themes"] for theme in settled_themes(stock)):
        return False
    quiet_since = datetime.strptime(days_before(date, MOVE_QUIET_DAYS), "%Y%m%d").strftime("%Y-%m-%d")
    last_change = max((past["date"] for past in stock["past"] if past["action"] in CHANGES and past["approved"] is True), default="")
    return len({article["at"] for article in fresh}) >= MOVE_ARTICLE_DAYS and held_day < quiet_since and last_change <= days_before(date, MOVE_SETTLED_DAYS)


def judge(review, news, theme_words):
    index, oldest = word_index(theme_words), news["freshFrom"]
    adds, choices, unclear, watched = [], [], [], {}
    for stock in review["candidates"]:
        articles = articles_naming(stock["name"], news, review["market"])
        evidence, siblings = evidence_by_label(stock["name"], articles, index)
        held_day = held_theme_day(stock, evidence, siblings)
        if stock["listed"] == review["date"] and not stock["themes"]:
            evidence.setdefault(LISTED_THEME, articles[:1])
            siblings.setdefault(LISTED_THEME, {LISTED_THEME})
        strong = []
        for label, held in evidence.items():
            fresh = [article for article in held if article["at"] >= oldest]
            if label in theme_words["watch"]:
                if fresh:
                    watched.setdefault(label, []).append((stock, fresh))
            elif not siblings[label] & set(stock["themes"]) and (label == LISTED_THEME or len(fresh) >= ENOUGH_ARTICLES):
                if not settled_themes(stock) or may_move(stock, fresh, held_day, review["date"], theme_words):
                    strong.append((label, fresh))
        newest = max((latest_day(fresh) for _, fresh in strong), default="")
        strong = [(label, fresh) for label, fresh in strong if latest_day(fresh) == newest]
        for label, fresh in strong:
            rivals = sorted(siblings[label])
            if len(rivals) > 1:
                if label == rivals[0]:
                    choices.append((stock, rivals, fresh))
            else:
                adds.append((stock, label, fresh))
        if not strong and not stock["themes"]:
            unclear.append((stock, articles))
    return adds, choices, unclear, watched


def peers(name_list, held, market):
    known = {stock["name"] for stock, _ in held}
    titles = {article["title"] for _, articles in held for article in articles}
    return sorted({name for name in name_list if name not in known and any(name in title for title in titles)}, key=lambda name: market[name]["gainRank"] or 9999)


def short(article):
    return f"{article['at'][5:]} {article['title'].replace('[특징주]', '').strip()[:60]}"


def brief(review, news, theme_words):
    adds, choices, unclear, watched = judge(review, news, theme_words)
    lines = [f"{review['date']} 순위 {review['receivedAt'][11:16]} 후보 {len(review['candidates'])}개, 테마 {len(review['themes'])}개"]
    index = word_index(theme_words)

    def held_text(stock):
        if not stock["themes"]:
            return "-"
        evidence, siblings = evidence_by_label(stock["name"], articles_naming(stock["name"], news, review["market"]), index)
        return f"{', '.join(stock['themes'])} 마지막 기사 {held_theme_day(stock, evidence, siblings)[5:] or '없음'}"

    unknown = sorted(set(theme_words["themes"]) - set(review["themes"]))
    if unknown:
        lines.append(f"단어 목록에만 있는 테마: {', '.join(unknown)}")
    lines.append("[추가안] 이미 테마가 있는 종목은 옮긴다")
    lines += [
        f"{number}. {stock['name']} [{held_text(stock)}] -> {label} ({len(fresh)}건) {' / '.join(map(short, fresh[:2]))}"
        for number, (stock, label, fresh) in enumerate(adds, 1)
    ]
    lines.append("[테마 고르기]")
    lines += [f"{stock['code']} {stock['name']} -> {' | '.join(rivals)} ({len(fresh)}건) {short(fresh[0])}" for stock, rivals, fresh in choices]
    lines.append("[새 테마 후보]")
    long_names = [name for name in review["market"] if len(name) >= 3]
    for label, held in sorted(watched.items(), key=lambda entry: -len(entry[1])):
        days = sorted({article["at"][5:] for _, fresh in held for article in fresh})
        others = [f"{name}({review['market'][name]['code']} 대금 {review['market'][name]['amountRank'] or '-'} 상승 {review['market'][name]['gainRank'] or '-'})" for name in peers(long_names, held, review["market"])[:4]]
        lines.append(f"{label}: 후보 {', '.join(stock['name'] + '(' + stock['code'] + ')' for stock, _ in held)} / 보도일 {', '.join(days)} / 함께 나온 종목 {', '.join(others) or '없음'}")
    lines.append("[판단 필요]")
    in_watch = {stock["code"] for held in watched.values() for stock, _ in held}
    for stock, articles in unclear:
        if stock["code"] in in_watch:
            continue
        past = f" 지난 결정 {stock['past'][-1]['action']}" if stock["past"] else ""
        lines.append(f"{stock['code']} {stock['name']}{past}: {' / '.join(map(short, articles[:SHOWN_ARTICLES])) or '기사 없음'}")
    return "\n".join(lines)


def run_prepare(args):
    date = args.date or datetime.now(KST).strftime("%Y%m%d")
    folder = review_folder(date)
    theme_words = parse_words(read_words()["text"])
    write_json(folder / WORDS_SNAPSHOT, theme_words)
    if args.saved:
        review, news = (json.loads((folder / name).read_text()) for name in ("candidates.json", "news.json"))
    else:
        review = collect(date)
        write_json(folder / "candidates.json", review)
        partial, wide_partial = folder / "news-partial.json", folder / "news-wide-partial.json"
        articles = fetch_news([stock["name"] for stock in review["candidates"]], NEWS_DAYS, partial)
        thin = [stock["name"] for stock in review["candidates"] if not stock["themes"] and len(articles[stock["name"]]) < ENOUGH_ARTICLES]
        articles |= fetch_news(thin, WIDE_NEWS_DAYS, wide_partial)
        news = {"freshFrom": (datetime.strptime(date, "%Y%m%d") - timedelta(days=NEWS_DAYS)).strftime("%Y-%m-%d"), "articles": articles}
        write_json(folder / "news.json", news)
        partial.unlink()
        wide_partial.unlink()
    print(brief(review, news, theme_words))
    print_quiet_stocks(date)
    if stale_is_due(date):
        print("정리 후보를 본 지 4주가 넘었습니다. stale을 실행합니다")


def proposal_item(stock, action, theme, articles, about=()):
    shown = [*about, *(article for article in articles if article not in about)][:3]
    return {"code": stock["code"], "name": stock["name"], "action": action, "theme": theme, "after": None, "reason": "", "source": link_source(about), "articles": shown, "approved": False}


def clean_text(value):
    if not isinstance(value, str):
        return ""
    return " ".join("".join(" " if unicodedata.category(ch) == "Cc" else ch for ch in value).split())


def clean_reason(value):
    text = clean_text(value)
    if len(text) > REASON_CHARS:
        return text[:REASON_CHARS - 1].rstrip() + "…"
    return text


def valid_https_host(netloc, host):
    if not host or "\\" in netloc or "@" in netloc:
        return False
    if netloc.startswith("["):
        if "%" in host:
            return False
        try:
            ipaddress.IPv6Address(host)
            return True
        except ValueError:
            return False
    if any(ch in FORBIDDEN_HOST_CHARS or unicodedata.category(ch) == "Cc" or ch.isspace() for ch in host):
        return False
    trimmed = host[:-1] if host.endswith(".") else host
    labels = trimmed.split(".")
    if not trimmed or any(not label for label in labels):
        return False
    last = labels[-1]
    if last.isdigit() or last.lower().startswith("0x"):
        try:
            ipaddress.IPv4Address(host)
            return True
        except ValueError:
            return False
    try:
        encoded = host.encode("idna")
        encoded.decode("idna")
        ascii_host = encoded.decode("ascii")
    except UnicodeError:
        return False
    return bool(ascii_host and ASCII_HOST.fullmatch(ascii_host))


def safe_https_url(value):
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw or len(raw) > SOURCE_URL_CHARS or not raw.startswith("https://"):
        return None
    if any(unicodedata.category(ch) == "Cc" or ch.isspace() for ch in raw):
        return None
    try:
        parsed = parse.urlsplit(raw)
        _ = parsed.port
    except ValueError:
        return None
    return raw if valid_https_host(parsed.netloc, parsed.hostname) else None


def clean_source(name, url):
    cleaned_name = clean_text(name)
    cleaned_url = safe_https_url(url)
    if not cleaned_name or len(cleaned_name) > SOURCE_NAME_CHARS or not cleaned_url:
        return None
    return {"name": cleaned_name, "url": cleaned_url}


def link_source(articles):
    for article in articles:
        if not isinstance(article, dict):
            continue
        source = clean_source(article.get("press"), article.get("link"))
        if source is not None:
            return source
    return None


def articles_about(name, labels, articles, market, theme_words):
    index = word_index(theme_words)
    longer = [other for other in market if name in other and other != name]
    return [article for article in articles if names_stock(article["title"], name, longer) and labels & labels_in(article["title"], name, index).keys()]


def reasons_by_name(texts):
    found = {}
    for name, text in map(split_pair, texts):
        reason = clean_text(text)
        if not reason or len(reason) > REASON_CHARS:
            raise Refused(f"사유는 1~{REASON_CHARS}자입니다: {name}")
        found[name] = reason
    return found


def shared_source(items):
    names = {item["name"] for item in items}
    linked = [article for item in items if item["source"] for article in item["articles"] if article["link"] == item["source"]["url"]]
    return link_source(sorted(linked, key=lambda article: -sum(name in article["title"] for name in names)))


def attach_reasons(items, texts):
    reasons = reasons_by_name(texts)
    changes = [item for item in items if item["action"] in CHANGES]
    unknown = sorted(set(reasons) - {item[key] for item in changes for key in ("code", "name", "theme")})
    if unknown:
        raise Refused(f"등록할 종목이나 테마에 없는 이름의 사유입니다: {', '.join(unknown)}")
    by_theme = {}
    for item in changes:
        own = reasons.get(item["code"]) or reasons.get(item["name"])
        item["reason"] = own or reasons.get(item["theme"], "")
        if not own:
            by_theme.setdefault(item["theme"], []).append(item)
    missing = [item["name"] for item in changes if not item["reason"]]
    if missing:
        raise Refused(f"--why로 사유를 적습니다: {', '.join(missing)}")
    for group in by_theme.values():
        source = shared_source(group)
        for item in group:
            item["source"] = source


def themes_by_stock(themes):
    held = {}
    for theme in themes:
        for code in theme["symbols"]:
            held.setdefault(code, []).append(theme["name"])
    return held


def check_moves(leaving, movable):
    stuck = [item for item in leaving if item["theme"] != LISTED_THEME and item["code"] not in movable]
    if stuck:
        raise Refused(f"이미 테마가 있어 옮기지 않습니다. 사용자가 옮기라고 한 종목만 --move에 적습니다: {', '.join(f'{item["name"]}({item["theme"]})' for item in stuck)}")


def leaving_items(items, held):
    chosen, leaving = {}, []
    for item in items:
        if item["action"] not in ("add", "new"):
            continue
        if chosen.setdefault(item["code"], item["theme"]) != item["theme"]:
            raise Refused(f"한 종목은 한 테마에만 넣습니다: {item['name']} {chosen[item['code']]}, {item['theme']}")
        leaving += [proposal_item(item, "remove", theme, []) for theme in held.get(item["code"], []) if theme != item["theme"]]
    return leaving


def split_pair(text):
    left, found, right = text.partition("=")
    if not found or not left or not right:
        raise Refused(f"'왼쪽=오른쪽' 모양이어야 합니다: {text}")
    return left, right


def build_proposal(args):
    folder = review_folder(args.date or datetime.now(KST).strftime("%Y%m%d"))
    review, news = (json.loads((folder / name).read_text()) for name in ("candidates.json", "news.json"))
    snapshot = folder / WORDS_SNAPSHOT
    if not snapshot.exists():
        raise Refused("이 날짜에 쓴 단어 목록이 없습니다. prepare --saved를 먼저 실행합니다")
    theme_words = parse_words(snapshot.read_text())
    adds, _, unclear, _ = judge(review, news, theme_words)
    stocks = {held["code"]: {"code": held["code"], "name": name} for name, held in review["market"].items()}
    themes = set(review["themes"])
    taken = picked_numbers(args.take, len(adds))

    def item_for(code, action, theme, labels):
        name = stocks[code]["name"]
        articles = news["articles"].get(name, [])
        return proposal_item(stocks[code], action, theme, articles, articles_about(name, labels, articles, review["market"], theme_words))

    items = [proposal_item(stock, "add", label, fresh, fresh) for number, (stock, label, fresh) in enumerate(adds, 1) if number in taken]
    movable = {item["code"] for item in items} | set(args.move)
    for text in args.add:
        code, theme = split_pair(text)
        if code not in stocks or theme not in themes:
            raise Refused(f"모르는 종목이나 테마입니다: {text}")
        items.append(item_for(code, "add", theme, {theme}))
    for text in args.new:
        theme, codes = split_pair(text)
        members = codes.split(",")
        listed = {stock["code"] for stock in review["candidates"]}
        if len(set(members)) < 3 or len(listed & set(members)) < 2:
            raise Refused(f"새 테마는 3종목 이상이고 그중 후보가 2종목 이상이어야 합니다: {theme}")
        for code in members:
            if code not in stocks or theme in themes:
                raise Refused(f"모르는 종목이거나 이미 있는 테마입니다: {theme} {code}")
            items.append(item_for(code, "new", theme, set(theme_words["watch"])))
    attach_reasons(items, args.why)
    changed = {item["code"] for item in items}
    items += [proposal_item(stock, "hold", None, articles) for stock, articles in unclear if stock["code"] not in changed]
    path = folder / f"proposal-{datetime.now(KST).strftime('%H%M%S')}.json"
    return path, {"date": review["date"], "items": items}, review, movable


def run_propose(args):
    path, proposal, review, movable = build_proposal(args)
    if "held" not in review:
        raise Refused("저장된 후보에 종목별 테마가 없습니다. prepare를 다시 실행합니다")
    proposal["items"] = with_leaving(proposal["items"], review["held"], movable)
    write_json(path, proposal)
    print(path)
    print(table(load_proposal(path), review))


def with_leaving(items, held, movable):
    leaving = leaving_items(items, held)
    check_moves(leaving, movable)
    moved = {item["code"] for item in leaving}
    ordered = []
    for group in numbered({"items": items}):
        ordered += group + [item for item in leaving if item["code"] in {member["code"] for member in group} & moved]
    return ordered + [item for item in items if item["action"] not in CHANGES]


def only_new(items, themes):
    held = pairs(themes)
    return [item for item in items if item["action"] not in ("add", "new") or (item["theme"], item["code"]) not in held]


def run_register(args):
    path, proposal, review, movable = build_proposal(args)
    with forwarded_env() as env:
        workspace = themes_json(env, "list")["themes"]
        refusal = publish_refusal(workspace, themes_json(env, "catalog", "show")["themes"], [])
    if refusal:
        raise Refused(refusal)
    proposal["items"] = only_new(with_leaving(proposal["items"], themes_by_stock(workspace), movable), workspace)
    for item in proposal["items"]:
        item["approved"] = item["action"] in CHANGES
    write_json(path, proposal)
    print(path)
    print(table(proposal, review))
    save_and_publish(path, proposal, args.dry_run)


def save_and_publish(path, proposal, dry_run):
    if not approved_changes(proposal):
        print("등록할 것이 없습니다")
        return
    run_apply(argparse.Namespace(proposal=path, dry_run=dry_run))
    if not dry_run:
        day = datetime.now(KST)
        run_publish(argparse.Namespace(proposal=[path], note=f"{day.month}월 {day.day}일 테마", dry_run=False))


def undo_items(changes):
    created = dict.fromkeys(item["theme"] for item in changes if item["action"] == "new")
    items = [{"code": None, "name": theme, "action": "delete", "theme": theme, "stocks": [item["code"] for item in changes if item["theme"] == theme], "approved": True} for theme in created]
    opposite = {"add": "remove", "remove": "add"}
    return items + [
        {"code": item["code"], "name": item["name"], "action": opposite[item["action"]], "theme": item["theme"], "approved": True}
        for item in changes
        if item["action"] in opposite and item["theme"] not in created
    ]


def run_undo(args):
    changes = approved_changes(load_proposal(args.proposal))
    groups = numbered({"items": changes})
    if any(group[0]["action"] not in ("add", "new") for group in groups):
        raise Refused("추가, 옮기기, 새 테마만 되돌릴 수 있습니다")
    chosen = picked_numbers(args.numbers, len(groups)) if args.numbers else set(range(1, len(groups) + 1))
    picked = [item for number, group in enumerate(groups, 1) if number in chosen for item in group]
    path = review_folder(datetime.now(KST).strftime("%Y%m%d")) / f"undo-{datetime.now(KST).strftime('%H%M%S')}.json"
    proposal = {"date": datetime.now(KST).strftime("%Y%m%d"), "items": undo_items(picked)}
    write_json(path, proposal)
    save_and_publish(path, proposal, args.dry_run)


def numbered(proposal):
    groups = []
    for item in proposal["items"]:
        if item["action"] not in CHANGES:
            continue
        if item["action"] == "remove" and groups and item["code"] in {member["code"] for member in groups[-1]}:
            groups[-1].append(item)
        elif item["action"] == "new" and groups and groups[-1][0]["action"] == "new" and groups[-1][0]["theme"] == item["theme"]:
            groups[-1].append(item)
        else:
            groups.append([item])
    return groups


def theme_cell(item, left):
    leaving = f"뺄 테마 {', '.join(left)}" if left else ""
    if item["action"] == "remove":
        return leaving
    return f"{'새 테마 ' if item['action'] == 'new' else ''}{item['theme']}{f' ({leaving})' if leaving else ''}"


def change_text(item):
    if item["action"] == "delete":
        return f"{item['theme']} 삭제"
    return f"{item['name']}: {item['theme']}에서 뺌" if item["action"] == "remove" else f"{item['name']}->{item['theme']}"


def table(proposal, review):
    ranks = {held["code"]: held for held in review["market"].values()}
    lines = ["| # | 종목 (대금/상승 순위) | 테마 | 사유 | 뉴스 |", "|---|---|---|---|---|"]
    for number, whole in enumerate(numbered(proposal), 1):
        group = [item for item in whole if item["action"] != "remove"] or whole
        left = [f"{item['name']}: {item['theme']}" for item in whole if item["action"] == "remove"]
        names = ", ".join(f"{item['name']} ({ranks[item['code']]['amountRank'] or '-'}/{ranks[item['code']]['gainRank'] or '-'})" for item in group)
        articles = [article for item in group for article in item["articles"][:1]][:2]
        news = ", ".join(f"{article['at'][5:]} {article['press']}" for article in articles)
        lines.append(f"| {number} | {names} | {theme_cell(group[0], left)} | {' / '.join(dict.fromkeys(item['reason'] for item in group))} | {news or '-'} |")
    held = [item["name"] for item in proposal["items"] if item["action"] == "hold"]
    lines.append(f"\n보류: {', '.join(held) or '없음'}")
    return "\n".join(lines)


def picked_numbers(text, count):
    chosen = set()
    for part in filter(None, text.split(",")):
        first, _, last = part.partition("-")
        if not first.isdigit() or (last and not last.isdigit()):
            raise Refused(f"번호 모양이 아닙니다: {part}")
        chosen |= set(range(int(first), int(last or first) + 1))
    if not chosen <= set(range(1, count + 1)):
        raise Refused(f"번호는 1~{count}입니다")
    return chosen


def run_approve(args):
    proposal = load_proposal(args.proposal)
    groups = numbered(proposal)
    chosen = picked_numbers(args.numbers, len(groups))
    for number, group in enumerate(groups, 1):
        for item in group:
            item["approved"] = number in chosen
    write_json(Path(args.proposal), proposal)
    print("승인: " + ", ".join(map(change_text, approved_changes(proposal))))


def load_proposal(path):
    proposal = json.loads(Path(path).read_text())
    for item in proposal["items"]:
        if item["action"] not in ACTIONS:
            raise Refused(f"모르는 action: {item['action']} ({item['name']})")
        if item["action"] in CHANGES and not item.get("theme"):
            raise Refused(f"테마가 비어 있습니다: {item['name']}")
        if item["action"] == "delete" and "stocks" not in item:
            raise Refused(f"지울 때의 종목 목록이 없습니다: {item['theme']}")
    return proposal


def approved_changes(proposal):
    return [item for item in proposal["items"] if item["action"] in CHANGES and item.get("approved") is True]


def pairs(themes):
    return {(theme["name"], code) for theme in themes for code in theme["symbols"]}


def days_before(date, days):
    return (datetime.strptime(date, "%Y%m%d") - timedelta(days=days)).strftime("%Y%m%d")


def stale_is_due(date):
    seen = [folder.name[:10].replace("-", "") for folder in REVIEWS.glob(f"*{FOLDER_SUFFIX}") if (folder / "stale.json").exists()]
    return max(seen, default="") <= days_before(date, NEWS_DAYS)


def recently_created(since):
    names = set()
    for proposal in saved_proposals():
        if proposal["date"] >= since:
            names |= {item["theme"] for item in proposal["items"] if item["action"] == "new" and item.get("approved") is True}
    return names


def candidate_days(history):
    symbols = {row["code"]: row for row in history["symbols"]}
    found = {}
    for date, rows in history["days"].items():
        for code in in_either_ranking(*ranked_pair(rows["tradeAmount"], rows["gainers"], symbols)):
            found.setdefault(code, set()).add(date)
    return found


def stale_themes(themes, history, created):
    seen = candidate_days(history)
    return [theme for theme in themes if theme["name"] not in created and not any(code in seen for code in theme["symbols"])]


def run_stale(args):
    date = args.date or datetime.now(KST).strftime("%Y%m%d")
    since = days_before(date, NEWS_DAYS)
    history = read_server(REMOTE_HISTORY, since, date)
    if not history["days"]:
        raise Refused("서버에 지난 순위가 없습니다")
    with forwarded_env() as env:
        themes = themes_json(env, "list")["themes"]
    names = {row["code"]: row["name"] for row in history["symbols"]}
    found = stale_themes(themes, history, recently_created(since))
    days = sorted(history["days"])
    write_json(review_folder(date) / "stale.json", {"date": date, "days": days, "themes": [theme["name"] for theme in found]})
    print(f"{days[0]}~{days[-1]} {len(days)}거래일 동안 후보가 없던 테마 {len(found)}개 / 전체 {len(themes)}개")
    if days[0] > days_before(date, NEWS_DAYS - 7):
        print("주의: 서버 순위가 4주에 못 미쳐 참고용입니다")
    for theme in found:
        print(f"{theme['name']} ({len(theme['symbols'])}종목): {', '.join(names.get(code, code) for code in theme['symbols'])}")


def quiet_peaks(bars):
    if len(bars) <= QUIET_DAYS:
        return None
    window = bars[-QUIET_DAYS - 1:]
    amount = max(bar["tradeAmount"] for bar in window[1:])
    rise = max((bar["high"] / before["close"] - 1) * 100 for before, bar in zip(window, window[1:]))
    return None if amount >= MIN_TRADE_AMOUNT or rise >= QUIET_RISE_PERCENT else (amount, rise)


def asked_recently(date):
    since = days_before(date, NEWS_DAYS)
    asked = [json.loads(path.read_text()) for path in REVIEWS.glob(f"*{FOLDER_SUFFIX}/{QUIET_PROPOSAL}")]
    return {item["code"] for proposal in asked if since < proposal["date"] < date for item in proposal["items"]}


def print_quiet_stocks(date):
    with forwarded_env() as env:
        held = themes_by_stock(themes_json(env, "list")["themes"])
    names = {row["code"]: row["name"] for row in read_server_day(date)["symbols"]}
    bars = read_server(REMOTE_BARS, date, str(QUIET_DAYS + 1), ",".join(held))
    if not any(found and found[-1]["day"] == int(date) for found in bars.values()):
        print(f"주의: {date} 일봉이 아직 없어 그 전날까지로 제거 후보를 봅니다", file=sys.stderr)
    asked, items = asked_recently(date), []
    lines = ["| # | 종목 | 테마 | 60일 최대 거래대금 | 60일 최고 상승(고가) |", "|---|---|---|---|---|"]
    for code, themes in held.items():
        peaks = quiet_peaks(bars[code])
        if peaks is None or code in asked:
            continue
        name = names.get(code, code)
        items += [proposal_item({"code": code, "name": name}, "remove", theme, []) for theme in themes]
        lines.append(f"| {len(numbered({'items': items}))} | {name} | {', '.join(themes)} | {peaks[0] / 100_000_000:.1f}억 | {peaks[1]:+.1f}% |")
    path = review_folder(date) / QUIET_PROPOSAL
    write_json(path, {"date": date, "items": items})
    print("[제거 후보]", *([path, *lines] if items else ["없음"]), sep="\n")


def run_quiet(args):
    print_quiet_stocks(args.date or datetime.now(KST).strftime("%Y%m%d"))


def theme_to_keep(name, held, articles, index, oldest):
    named = [theme for theme in held if theme != LISTED_THEME]
    if len(named) == 1:
        return named[0], []
    evidence, _ = evidence_by_label(name, [article for article in articles if article["at"] >= oldest], index)
    ranked_themes = sorted(((latest_day(evidence.get(theme, [])), len(evidence.get(theme, [])), theme) for theme in named), reverse=True)
    if not ranked_themes[0][0] or ranked_themes[0][:2] == ranked_themes[1][:2]:
        return None, []
    return ranked_themes[0][2], evidence[ranked_themes[0][2]]


def run_dedupe(args):
    date = args.date or datetime.now(KST).strftime("%Y%m%d")
    folder = review_folder(date)
    names = {row["code"]: row["name"] for row in read_server_day(date)["symbols"]}
    with forwarded_env() as env:
        held = {code: themes for code, themes in themes_by_stock(themes_json(env, "list")["themes"]).items() if len(themes) > 1}
    unnamed = sorted(set(held) - set(names))
    if unnamed:
        raise Refused(f"{date} 종목 목록에 없는 종목입니다: {', '.join(unnamed)}")
    kept = dict(map(split_pair, args.keep))
    for code, theme in kept.items():
        if theme not in held.get(code, []):
            raise Refused(f"여러 테마에 든 종목과 그 종목의 테마를 줍니다: {code}={theme}")
    news_path = folder / "dedupe-news.json"
    if not args.saved:
        since = (datetime.strptime(date, "%Y%m%d") - timedelta(days=NEWS_DAYS)).strftime("%Y-%m-%d")
        partial = folder / "dedupe-news-partial.json"
        write_json(news_path, {"freshFrom": since, "articles": fetch_news([names[code] for code in held], NEWS_DAYS, partial)})
        partial.unlink()
    news, index = json.loads(news_path.read_text()), word_index(parse_words(read_words()["text"]))
    items, unclear = [], []
    lines = ["| # | 종목 | 남길 테마 | 뺄 테마 | 근거 |", "|---|---|---|---|---|"]
    for code, themes in held.items():
        articles = articles_naming(names[code], news, names.values())
        theme, about = (kept[code], []) if code in kept else theme_to_keep(names[code], themes, articles, index, news["freshFrom"])
        if theme is None:
            unclear.append(f"{code} {names[code]} [{' | '.join(themes)}]: {' / '.join(map(short, articles[:SHOWN_ARTICLES])) or '기사 없음'}")
            continue
        leaving = [other for other in themes if other != theme]
        items += [proposal_item({"code": code, "name": names[code]}, "remove", other, []) for other in leaving]
        basis = short(max(about, key=lambda article: article["at"])) if about else "주된 사업" if code in kept else f"{LISTED_THEME}보다 업종"
        lines.append(f"| {len(numbered({'items': items}))} | {names[code]} | {theme} | {', '.join(leaving)} | {basis.replace('|', '/')} |")
    path = folder / "dedupe-proposal.json"
    write_json(path, {"date": date, "items": items})
    print(path, *lines, "", "[판단 필요] --keep 코드=테마로 고른다", *unclear, sep="\n")


def run_propose_delete(args):
    date = datetime.now(KST).strftime("%Y%m%d")
    items = []
    lines = ["| # | 없앨 테마 | 종목 | 우리 테마에서 아예 빠지는 종목 |", "|---|---|---|---|"]
    with forwarded_env() as env:
        themes = themes_json(env, "list")["themes"]
        kept = {code for theme in themes if theme["name"] not in args.themes for code in theme["symbols"]}
        for number, name in enumerate(dict.fromkeys(args.themes), 1):
            stocks = themes_json(env, "show", name)["symbols"]
            items.append({"code": None, "name": name, "action": "delete", "theme": name, "stocks": [stock["code"] for stock in stocks], "approved": False})
            gone = [stock["name"] for stock in stocks if stock["code"] not in kept]
            lines.append(f"| {number} | {name} | {', '.join(stock['name'] for stock in stocks) or '없음'} | {', '.join(gone) or '없음'} |")
    path = review_folder(date) / "delete-proposal.json"
    write_json(path, {"date": date, "items": items})
    print(path, *lines, sep="\n")


def apply_refusal(themes, changes):
    held = {theme["name"]: theme["symbols"] for theme in themes}
    created = {item["theme"] for item in changes if item["action"] == "new"}
    deleted = {item["theme"] for item in changes if item["action"] == "delete"}
    for item in changes:
        if item["action"] == "delete":
            if item["theme"] in held and set(held[item["theme"]]) != set(item["stocks"]):
                return f"승인한 뒤 종목이 바뀐 테마라 지우지 않습니다: {item['theme']}"
        elif item["theme"] in deleted:
            return f"지울 테마에 종목 변경이 함께 있습니다: {item['theme']}"
        elif item["theme"] not in held and item["theme"] not in created:
            return f"없는 테마입니다: {item['theme']}"
    left = {(item["theme"], item["code"]) for item in changes if item["action"] == "remove"}
    for item in changes:
        if item["action"] in ("add", "new"):
            others = {theme for theme, code in pairs(themes) | {(other["theme"], other["code"]) for other in changes if other["action"] in ("add", "new")} if code == item["code"] and (theme, code) not in left and theme not in deleted} - {item["theme"]}
            if others:
                return f"다른 테마에 이미 있는 종목입니다: {item.get('name', item['code'])} {', '.join(sorted(others))}"
    return None


def run_apply(args):
    changes = approved_changes(load_proposal(args.proposal))
    if not changes:
        raise Refused("승인된 변경이 없습니다")
    preview = ["--dry-run"] if args.dry_run else []
    with forwarded_env() as env:
        themes = themes_json(env, "list")["themes"]
        refusal = apply_refusal(themes, changes)
        if refusal:
            raise Refused(refusal)
        existing = {theme["name"] for theme in themes}
        for theme in dict.fromkeys(item["theme"] for item in changes):
            group = [item for item in changes if item["theme"] == theme]
            if group[0]["action"] == "delete":
                print(themes_json(env, "delete", theme, *preview) if theme in existing else f"이미 없는 테마입니다: {theme}")
                continue
            created = theme not in existing
            if created:
                after = next((item["after"] for item in group if item.get("after")), None)
                print(themes_json(env, "create", theme, *(["--after", after] if after else []), *preview))
            added = [item["code"] for item in group if item["action"] != "remove"]
            removed = [item["code"] for item in group if item["action"] == "remove"]
            if created and args.dry_run:
                print(f"새 테마 {theme}에 넣을 종목: {', '.join(added)}")
                continue
            if added:
                print(themes_json(env, "add", theme, *added, *preview))
            if removed:
                print(themes_json(env, "remove", theme, *removed, *preview))


def publish_refusal(workspace, catalog, changes):
    deleted = {item["theme"] for item in changes if item["action"] == "delete"}
    undeleted = sorted(deleted & {theme["name"] for theme in workspace})
    if undeleted:
        return f"승인한 삭제가 아직 작업 공간에 저장되지 않았습니다: {undeleted}"
    catalog = [theme for theme in catalog if theme["name"] not in deleted]
    plus = {(item["theme"], item["code"]) for item in changes if item["action"] in ("add", "new")}
    minus = {(item["theme"], item["code"]) for item in changes if item["action"] == "remove"}
    now, before = pairs(workspace), pairs(catalog)
    stray = sorted(((now - before) - plus) | ((before - now) - minus))
    if stray:
        return f"승인하지 않은 변경이 작업 공간에 있어 공개하지 않습니다: {stray}"
    new_names = {item["theme"] for item in changes if item["action"] == "new"}
    orders = [[theme["name"] for theme in themes if theme["name"] not in new_names] for themes in (workspace, catalog)]
    if orders[0] != orders[1]:
        return "승인하지 않은 테마 이름·순서 변경이 작업 공간에 있어 공개하지 않습니다"
    missing = sorted((plus - now) | (minus & now))
    if missing:
        return f"승인한 변경이 아직 작업 공간에 저장되지 않았습니다: {missing}"
    return None


def catalog_reasons(changes):
    found = {}
    for item in changes:
        if item["action"] not in ("add", "new"):
            continue
        reason = clean_reason(item.get("reason"))
        if not reason:
            continue
        raw_source = item.get("source")
        source = clean_source(raw_source.get("name"), raw_source.get("url")) if isinstance(raw_source, dict) else None
        entry = {"theme": item["theme"], "symbol": item["code"], "reason": reason}
        if source is not None:
            entry["source"] = source
        found[(item["theme"], item["code"])] = entry
    return list(found.values())


def server_takes_reasons():
    try:
        with request.urlopen(f"http://127.0.0.1:{PORT}/v1/heatmap/catalog/changes?since=0", timeout=10):
            return True
    except error.HTTPError as failure:
        return failure.code != 404
    except (error.URLError, TimeoutError) as failure:
        raise Refused(f"서버에 닿지 못했습니다: {failure}") from failure


def publish_catalog(env, note, reasons, preview):
    if reasons and not server_takes_reasons():
        print("서버가 아직 사유를 받지 않아 사유 없이 공개합니다")
        reasons = []
    if not reasons:
        return themes_json(env, "catalog", "publish", "--note", note, *preview)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "reasons.json"
        path.write_text(json.dumps(reasons, ensure_ascii=False) + "\n", encoding="utf-8")
        return themes_json(env, "catalog", "publish", "--note", note, "--reasons", str(path), *preview)


def run_publish(args):
    changes = [item for path in args.proposal for item in approved_changes(load_proposal(path))]
    if not changes:
        raise Refused("승인된 변경이 없습니다")
    with forwarded_env() as env:
        refusal = publish_refusal(themes_json(env, "list")["themes"], themes_json(env, "catalog", "show")["themes"], changes)
        if refusal:
            raise Refused(refusal)
        preview = ["--dry-run"] if args.dry_run else []
        saved = publish_catalog(env, args.note, catalog_reasons(changes), preview)
        print(f"{saved['result']} v{saved['version']} 사유 {saved.get('reasons', 0)}건", *saved["changes"], sep="\n")


def words_added(words, theme, added, watch):
    kind, other = ("watch", "themes") if watch else ("themes", "watch")
    merged = list(dict.fromkeys([*words[other].get(theme, []), *words[kind].get(theme, []), *added]))
    if not merged:
        raise Refused(f"단어가 없는 테마입니다: {theme}")
    return {kind: {**words[kind], theme: merged}, other: {name: held for name, held in words[other].items() if name != theme}}


def words_removed(words, theme, removed):
    kind = next((kind for kind in WORD_KINDS if theme in words[kind]), None)
    if kind is None:
        raise Refused(f"단어 목록에 없는 테마입니다: {theme}")
    unknown = sorted(set(removed) - set(words[kind][theme]))
    if unknown:
        raise Refused(f"{theme}에 없는 단어입니다: {', '.join(unknown)}")
    left = [word for word in words[kind][theme] if word not in removed] if removed else []
    return {**words, kind: {name: left if name == theme else held for name, held in words[kind].items() if name != theme or left}}


def words_lines(words, themes):
    index = word_index(words)
    lines = [f"[{kind}] {theme}: {', '.join(words[kind][theme])}" for kind in WORD_KINDS for theme in words[kind] if not themes or theme in themes]
    shared = [f"여러 테마가 쓰는 단어 {word}: {' | '.join(held)}" for word, held in index.items() if len(held) > 1 and (not themes or set(held) & set(themes))]
    return lines + shared


def run_words_show(args):
    print("\n".join(words_lines(parse_words(read_words()["text"]), args.themes)) or "단어가 없습니다")


def change_words(theme, changed):
    before = read_words()["text"]
    words = parse_words(before)
    after = changed(words)
    if after == words:
        print("바뀐 것이 없습니다")
        return
    save_words(before, words_text(after))
    print("\n".join(["서버에 저장했습니다", *(words_lines(after, [theme]) or [f"{theme}: 뺐습니다"])]))


def run_words_add(args):
    change_words(args.theme, lambda words: words_added(words, args.theme, args.words, args.watch))


def run_words_remove(args):
    change_words(args.theme, lambda words: words_removed(words, args.theme, args.words))


def run_words_undo(args):
    held = read_words()
    if held["backup"] is None:
        raise Refused("되돌릴 단어 목록이 없습니다")
    save_words(held["text"], held["backup"])
    print("바로 앞의 단어 목록으로 되돌렸습니다")


def parser():
    root = argparse.ArgumentParser(description="매일 테마 검토: 준비, 제안, 승인, 저장, 공개")
    commands = root.add_subparsers(dest="command", required=True)
    prepare = commands.add_parser("prepare")
    prepare.add_argument("--date")
    prepare.add_argument("--saved", action="store_true")
    prepare.set_defaults(run=run_prepare)
    for name, run in (("register", run_register), ("propose", run_propose)):
        choose = commands.add_parser(name)
        choose.add_argument("--date")
        choose.add_argument("--take", default="")
        choose.add_argument("--add", nargs="*", default=[])
        choose.add_argument("--new", nargs="*", default=[])
        choose.add_argument("--move", nargs="*", default=[])
        choose.add_argument("--why", nargs="*", default=[])
        choose.set_defaults(run=run)
        if name == "register":
            choose.add_argument("--dry-run", action="store_true")
    undo = commands.add_parser("undo")
    undo.add_argument("proposal")
    undo.add_argument("numbers", nargs="?")
    undo.add_argument("--dry-run", action="store_true")
    undo.set_defaults(run=run_undo)
    stale = commands.add_parser("stale")
    stale.add_argument("--date")
    stale.set_defaults(run=run_stale)
    quiet = commands.add_parser("quiet")
    quiet.add_argument("--date")
    quiet.set_defaults(run=run_quiet)
    dedupe = commands.add_parser("dedupe")
    dedupe.add_argument("--date")
    dedupe.add_argument("--saved", action="store_true")
    dedupe.add_argument("--keep", nargs="*", default=[])
    dedupe.set_defaults(run=run_dedupe)
    propose_delete = commands.add_parser("propose-delete")
    propose_delete.add_argument("themes", nargs="+")
    propose_delete.set_defaults(run=run_propose_delete)
    approve = commands.add_parser("approve")
    approve.add_argument("proposal")
    approve.add_argument("numbers")
    approve.set_defaults(run=run_approve)
    for name, run in (("apply", run_apply), ("publish", run_publish)):
        command = commands.add_parser(name)
        command.add_argument("proposal", **({"nargs": "+"} if name == "publish" else {}))
        command.add_argument("--dry-run", action="store_true")
        command.set_defaults(run=run)
        if name == "publish":
            command.add_argument("--note", required=True)
    words = commands.add_parser("words").add_subparsers(dest="words_command", required=True)
    show = words.add_parser("show")
    show.add_argument("themes", nargs="*")
    show.set_defaults(run=run_words_show)
    for name, run in (("add", run_words_add), ("remove", run_words_remove)):
        change = words.add_parser(name)
        change.add_argument("theme")
        change.add_argument("words", nargs="*")
        change.set_defaults(run=run)
        if name == "add":
            change.add_argument("--watch", action="store_true")
    words.add_parser("undo").set_defaults(run=run_words_undo)
    return root


def main():
    args = parser().parse_args()
    try:
        args.run(args)
    except Refused as refused:
        print(f"retrading-theme: {refused}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
