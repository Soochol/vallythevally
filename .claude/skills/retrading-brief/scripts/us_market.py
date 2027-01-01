import datetime
import json
import statistics
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from zoneinfo import ZoneInfo

CHART = "https://query1.finance.yahoo.com/v8/finance/chart/"
USUAL_DAYS = 60
STANDOUTS = 4
FIXED_SECTORS = ("반도체", "대형 기술주")
GAUGES = {"S&P500": "^GSPC", "나스닥": "^IXIC", "다우": "^DJI", "필라델피아 반도체지수": "^SOX", "VIX": "^VIX", "미국 10년 금리": "^TNX", "원/달러": "KRW=X", "WTI": "CL=F", "러셀2000": "^RUT", "달러 인덱스": "DX-Y.NYB", "금": "GC=F", "은": "SI=F", "구리": "HG=F", "천연가스": "NG=F", "엔/달러": "JPY=X", "비트코인": "BTC-USD", "닛케이225": "^N225", "상하이종합": "000001.SS", "항셍": "^HSI", "유로스톡스50": "^STOXX50E"}
EXTRA_GAUGES = ("은", "구리", "천연가스", "엔/달러", "비트코인", "닛케이225", "상하이종합", "항셍", "유로스톡스50")
UNUSUAL_TIMES = 2.5
RATE = "미국 10년 금리"
INDEX = "S&P500"
LOW = "S&P500 저점"
INTRADAY = ("S&P500", "나스닥", "필라델피아 반도체지수")
SESSION_SECS = 390 * 60
FIVE_MINUTES = 5
HOUR = 60
FUTURES_OPENING = datetime.time(18)
ASKED_BEFORE = 14 * 24 * 3600
NEVER_SETTLED = ("원/달러", "엔/달러", "달러 인덱스", "비트코인")
SECTORS = {
    "반도체": {"마이크론": "MU", "엔비디아": "NVDA", "브로드컴": "AVGO", "램리서치": "LRCX", "AMD": "AMD", "샌디스크": "SNDK"},
    "대형 기술주": {"애플": "AAPL", "마이크로소프트": "MSFT", "알파벳": "GOOGL", "아마존": "AMZN", "메타": "META", "테슬라": "TSLA"},
    "AI 소프트웨어": {"오라클": "ORCL", "팔란티어": "PLTR", "세일즈포스": "CRM", "스노우플레이크": "SNOW"},
    "보안": {"팔로알토": "PANW", "크라우드스트라이크": "CRWD", "포티넷": "FTNT", "루브릭": "RBRK"},
    "양자": {"아이온큐": "IONQ", "리게티": "RGTI", "디웨이브": "QBTS"},
    "전력·원전": {"GE버노바": "GEV", "컨스텔레이션": "CEG", "비스트라": "VST", "카메코": "CCJ", "오클로": "OKLO"},
    "제약·바이오": {"일라이릴리": "LLY", "존슨앤드존슨": "JNJ", "암젠": "AMGN", "모더나": "MRNA"},
    "에너지": {"엑슨모빌": "XOM", "셰브론": "CVX", "셰니어에너지": "LNG", "슐럼버거": "SLB"},
    "방산": {"록히드마틴": "LMT", "RTX": "RTX", "노스럽그러먼": "NOC", "제너럴다이내믹스": "GD"},
    "우주": {"로켓랩": "RKLB", "AST스페이스모바일": "ASTS", "인튜이티브머신스": "LUNR"},
    "금융": {"JP모건": "JPM", "골드만삭스": "GS", "뱅크오브아메리카": "BAC", "비자": "V"},
    "가상자산": {"코인베이스": "COIN", "스트래티지": "MSTR", "로빈후드": "HOOD"},
    "주택건설": {"D.R.호턴": "DHI", "레나": "LEN", "풀티그룹": "PHM", "톨브러더스": "TOL"},
    "소비": {"월마트": "WMT", "코스트코": "COST", "나이키": "NKE", "스타벅스": "SBUX"},
    "구리": {"프리포트": "FCX", "서던코퍼": "SCCO", "텍리소스": "TECK"},
    "광물·소재": {"뉴몬트": "NEM", "앨버말": "ALB", "MP머티리얼즈": "MP"},
    "태양광": {"퍼스트솔라": "FSLR", "엔페이즈": "ENPH", "넥스트래커": "NXT"},
    "항공·운송": {"델타항공": "DAL", "유나이티드항공": "UAL", "페덱스": "FDX", "우버": "UBER"},
}


class UsMarketFailed(Exception):
    pass


def chart_of(ticker, query):
    url = f"{CHART}{urllib.parse.quote(ticker)}?{query}"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=20) as reply:
            return json.loads(reply.read())["chart"]["result"][0]
    except (OSError, KeyError, TypeError, ValueError):
        return None


def daily_closes(ticker):
    chart = chart_of(ticker, "range=6mo&interval=1d")
    if chart is None:
        return ticker, []
    offset = chart["meta"]["gmtoffset"]
    closes = {}
    for moment, close in zip(chart.get("timestamp", []), chart["indicators"]["quote"][0].get("close", [])):
        if close:
            closes[datetime.datetime.fromtimestamp(moment + offset, datetime.timezone.utc).date().isoformat()] = close
    return ticker, sorted(closes.items())


def moves(closes, session):
    kept = [entry for entry in closes if entry[0] <= session]
    return {after[0]: (after[1] / before[1] - 1) * 100 for before, after in zip(kept, kept[1:])}


def gauge(closes, session):
    kept = [entry for entry in closes if entry[0] <= session]
    if len(kept) < 2:
        raise UsMarketFailed("미국 지수 값을 받지 못했습니다")
    (_, before), (_, last) = kept[-2:]
    return {"value": last, "percent": (last / before - 1) * 100, "difference": last - before}


def unusual_gauges(closes, session):
    found = []
    for name, ticker in GAUGES.items():
        history = moves(closes.get(ticker, []), session)
        if name == "VIX" or session not in history or len(history) < USUAL_DAYS:
            continue
        now, past = history[session], [value for day, value in history.items() if day != session]
        times = abs(now) / statistics.mean(map(abs, past[-USUAL_DAYS:]))
        if times >= UNUSUAL_TIMES:
            found.append({"name": name, "percent": now, "times": times, "days": len(past), "largest": abs(now) > max(map(abs, past))})
    return sorted(found, key=lambda entry: -entry["times"])


def sector_day(members, day):
    known = [member[day] for member in members if day in member]
    return statistics.median(known) if known else None


def standout_sectors(sector_moves, days):
    ranked = []
    for name, members in sector_moves.items():
        history = [sector_day(list(members.values()), day) for day in days]
        usual = [abs(value) for value in history[:-1] if value is not None]
        if name in FIXED_SECTORS or history[-1] is None or not usual or not sum(usual):
            continue
        ranked.append({"name": name, "percent": history[-1], "ratio": history[-1] / statistics.mean(usual)})
    return sorted(ranked, key=lambda sector: -abs(sector["ratio"]))[:STANDOUTS]


def summarized(closes, brief_date):
    sessions = [day for day, _ in closes.get("^GSPC", []) if day < brief_date]
    if len(sessions) <= USUAL_DAYS:
        raise UsMarketFailed("미국 지수 값을 받지 못했습니다")
    session = sessions[-1]
    sector_moves = {name: {stock: moves(closes.get(ticker, []), session) for stock, ticker in stocks.items()} for name, stocks in SECTORS.items()}
    return {
        "session": session,
        "overnight": datetime.date.fromisoformat(brief_date) - datetime.date.fromisoformat(session) == datetime.timedelta(days=1),
        "gauges": {name: gauge(closes.get(ticker, []), session) for name, ticker in GAUGES.items() if name not in EXTRA_GAUGES or any(day == session for day, _ in closes.get(ticker, []))},
        "unusual": unusual_gauges(closes, session),
        "sectors": {name: {stock: found[session] for stock, found in stocks.items() if session in found} for name, stocks in sector_moves.items()},
        "standouts": standout_sectors(sector_moves, sessions[-USUAL_DAYS - 1:]),
    }


def session_path(chart, opened, measured):
    base = measured["value"] - measured["difference"]
    bars = zip(chart.get("timestamp", []), chart["indicators"]["quote"][0].get("close", []))
    points = [[(moment - opened) // 60, (close / base - 1) * 100] for moment, close in bars if close and opened <= moment < opened + SESSION_SECS]
    return [*points, [points[-1][0] + FIVE_MINUTES, measured["percent"]]] if points else []


def intraday(session, gauges):
    opening = datetime.datetime.combine(datetime.date.fromisoformat(session), datetime.time(9, 30), ZoneInfo("America/New_York"))
    opened, korean = int(opening.timestamp()), opening.astimezone(ZoneInfo("Asia/Seoul"))
    paths = {}
    for name in INTRADAY:
        chart = chart_of(GAUGES[name], f"interval=5m&period1={opened}&period2={opened + SESSION_SECS}")
        if chart and (path := session_path(chart, opened, gauges[name])):
            paths[name] = path
    return {"opened": korean.hour * 60 + korean.minute, "paths": paths, "rate": rate_path(chart_of(GAUGES[RATE], f"interval=5m&period1={opened}&period2={opened + SESSION_SECS}"), opened)}


def rate_path(chart, opened):
    bars = zip(chart.get("timestamp", []), chart["indicators"]["quote"][0].get("close", [])) if chart else []
    return [[(moment - opened) // 60, close] for moment, close in bars if close and opened <= moment < opened + SESSION_SECS]


def hourly_path(chart, start, end, base):
    if not chart:
        return None
    quote = chart["indicators"]["quote"][0]
    bars = [bar for bar in zip(chart.get("timestamp", []), quote.get("open", []), quote.get("close", [])) if bar[1] and bar[2] and start <= bar[0] < end]
    if not bars:
        return None
    first = bars[0][0]
    points = [[0, bars[0][1]], *([(min(moment + HOUR * 60, end) - first) // 60, close] for moment, _, close in bars)]
    korean = datetime.datetime.fromtimestamp(first, ZoneInfo("Asia/Seoul"))
    return {"opened": korean.hour * 60 + korean.minute, "path": [[minute, (value / base - 1) * 100] for minute, value in points]}


def around_the_clock(session, gauges):
    day, zone = datetime.date.fromisoformat(session), ZoneInfo("America/New_York")
    start = int(datetime.datetime.combine(day - datetime.timedelta(days=1), FUTURES_OPENING, zone).timestamp())
    end = int(datetime.datetime.combine(day, datetime.time(16), zone).timestamp())
    names = [name for name in gauges if name not in (*INTRADAY, RATE, "VIX")]
    with ThreadPoolExecutor(4) as pool:
        charts = pool.map(lambda name: chart_of(GAUGES[name], f"interval=60m&period1={start - ASKED_BEFORE}&period2={end}"), names)
        found = {name: hourly_path(chart, start, end, gauges[name]["value"] - gauges[name]["difference"]) for name, chart in zip(names, charts)}
    return {name: path for name, path in found.items() if path}


def at_the_close(gauges, hourly):
    found = dict(gauges)
    for name in NEVER_SETTLED:
        if name in gauges and name in hourly:
            base, percent = gauges[name]["value"] - gauges[name]["difference"], hourly[name]["path"][-1][1]
            found[name] = {"value": base * (1 + percent / 100), "percent": percent, "difference": base * percent / 100}
    return found


def gauge_chart(us, name):
    within = us["intraday"]
    path = within["rate"] if name == RATE else within["paths"].get(name)
    if path:
        return {"opened": within["opened"], "path": path, "settled": False}
    hourly = us.get("hourly", {}).get(name)
    return hourly and {**hourly, "settled": GAUGES[name].endswith("=F")}


def low_point(us):
    path = us["intraday"]["paths"].get(INDEX)
    return min(path, key=lambda point: point[1]) if path else None


def figure_values(us):
    found = {name: ("level", gauge["value"]) if name == RATE else ("change", gauge["percent"]) for name, gauge in us["gauges"].items()}
    if low := low_point(us):
        found[LOW] = ("change", low[1])
    return {**found, **{name: ("change", percent) for listed in us["sectors"].values() for name, percent in listed.items()}}


def read(brief_date):
    tickers = [*GAUGES.values(), *(ticker for stocks in SECTORS.values() for ticker in stocks.values())]
    with ThreadPoolExecutor(4) as pool:
        found = summarized(dict(pool.map(daily_closes, tickers)), brief_date)
    hourly = around_the_clock(found["session"], found["gauges"])
    return {**found, "gauges": at_the_close(found["gauges"], hourly), "intraday": intraday(found["session"], found["gauges"]), "hourly": hourly}
