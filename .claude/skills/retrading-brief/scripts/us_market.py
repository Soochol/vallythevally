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
GAUGES = {"S&P500": "^GSPC", "나스닥": "^IXIC", "다우": "^DJI", "필라델피아 반도체지수": "^SOX", "VIX": "^VIX", "미국 10년 금리": "^TNX", "원/달러": "KRW=X", "WTI": "CL=F", "러셀2000": "^RUT", "달러 인덱스": "DX-Y.NYB", "금": "GC=F"}
INTRADAY = ("S&P500", "나스닥", "필라델피아 반도체지수")
SESSION_SECS = 390 * 60
FIVE_MINUTES = 5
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
    "광물·소재": {"프리포트": "FCX", "뉴몬트": "NEM", "앨버말": "ALB", "MP머티리얼즈": "MP"},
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
        "gauges": {name: gauge(closes.get(ticker, []), session) for name, ticker in GAUGES.items()},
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
    return {"opened": korean.hour * 60 + korean.minute, "paths": paths}


def read(brief_date):
    tickers = [*GAUGES.values(), *(ticker for stocks in SECTORS.values() for ticker in stocks.values())]
    with ThreadPoolExecutor(4) as pool:
        found = summarized(dict(pool.map(daily_closes, tickers)), brief_date)
    return {**found, "intraday": intraday(found["session"], found["gauges"])}
