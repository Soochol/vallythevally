from selection import turning_points

QUARTERS = {"11013": 1, "11012": 2, "11014": 3, "11011": 4}
TREND_PERCENT = 15
TREND_DAYS = 60
MOVE_DAYS = 45
MOVE_PERCENT = 4
STORY_ARTICLES = 3
YEAR_TURNS = (0.1, 9)
FIVE_YEAR_TURNS = (0.2, 9)
FIVE_YEARS_OF_QUARTERS = 20
SHORTEST_LONG_HISTORY = 400
TYPES = {
    ("up", "up"): "숫자가 받쳐 주는 상승", ("up", "down"): "기대가 앞선 상승",
    ("down", "up"): "이익은 느는데 외면받음", ("down", "down"): "주가와 이익이 함께 내려감",
    ("up", "loss"): "적자 속 기대로 오름", ("down", "loss"): "적자 속에 내려감",
}
UNDECIDED = "방향을 찾는 중"
INDEX_NAMES = {"kospi": "코스피", "kosdaq": "코스닥"}


def won(amount):
    size = abs(amount)
    sign = "-" if amount < 0 else ""
    if size >= 1e12:
        return f"{sign}{size / 1e12:.1f}조원"
    return f"{sign}{size / 1e8:,.0f}억원"


def day_text(day):
    text = str(day)
    return f"{int(text[:4])}년 {int(text[4:6])}월 {int(text[6:8])}일"


def percent(now, before):
    return (now / before - 1) * 100


def points(series, metric):
    found = next((entry for entry in (series or {}).get("series", []) if entry["metric"] == metric), None)
    return [point for point in found["points"] if point["status"] == "available"] if found else []


def quarter_name(point):
    return f"{point['businessYear']}년 {QUARTERS[point['reportCode']]}분기"


def year_ago(entries, point):
    before = next((other for other in entries if other["businessYear"] == point["businessYear"] - 1 and other["reportCode"] == point["reportCode"]), None)
    return None if before and point.get("isRestated") and not before.get("isRestated") else before


def compared(now, before):
    if before <= 0 or now <= 0:
        if before <= 0 < now:
            return "흑자 전환"
        if now <= 0 < before:
            return "적자 전환"
        return "적자 축소" if now > before else "적자 확대"
    times = now / before
    change = percent(now, before)
    return f"{times:.1f}배" if times >= 2 else f"{abs(change):.0f}% {'증가' if change >= 0 else '감소'}"


def price_direction(bars):
    window = bars[-TREND_DAYS:]
    high = max(range(len(window)), key=lambda index: window[index][1])
    low = min(range(len(window)), key=lambda index: window[index][1])
    last = window[-1][1]
    if low > high and percent(last, window[low][1]) >= TREND_PERCENT:
        return "up"
    if percent(last, window[high][1]) <= -TREND_PERCENT:
        return "down"
    return "up" if percent(last, window[low][1]) >= TREND_PERCENT else "flat"


def profit_direction(quarters):
    entries = points(quarters, "operating_income")
    before = year_ago(entries, entries[-1]) if entries else None
    if entries and float(entries[-1]["value"]) <= 0:
        return "loss"
    if before is None:
        return "unknown"
    return "up" if float(entries[-1]["value"]) > float(before["value"]) else "down"


def story_type(source):
    if len(source["articles"]) < STORY_ARTICLES:
        return "뚜렷한 이야기 없음"
    return TYPES.get((price_direction(source["bars"]), profit_direction(source["quarters"])), UNDECIDED)


def price_fact(bars):
    last = bars[-1]
    high, low = max(bars, key=lambda bar: bar[1]), min(bars, key=lambda bar: bar[1])
    parts = [f"{day_text(last[0])} 종가 {last[1]:,.0f}원, 전 거래일보다 {percent(last[1], bars[-2][1]):+.1f}%"]
    for days in (20, 60, 240):
        if len(bars) > days:
            parts.append(f"{days}거래일 전보다 {percent(last[1], bars[-1 - days][1]):+.1f}%")
    parts.append(f"최근 1년 종가 최고 {high[1]:,.0f}원({day_text(high[0])})보다 {percent(last[1], high[1]):+.1f}%")
    parts.append(f"최근 1년 종가 최저 {low[1]:,.0f}원({day_text(low[0])})보다 {percent(last[1], low[1]):+.1f}%")
    recent = min(bars[-TREND_DAYS:], key=lambda bar: bar[1])
    parts.append(f"최근 {TREND_DAYS}거래일 종가 최저 {recent[1]:,.0f}원({day_text(recent[0])})보다 {percent(last[1], recent[1]):+.1f}%")
    usual = [bar[2] for bar in bars[-21:-1]]
    parts.append(f"거래대금 {won(last[2])}, 앞선 20거래일 평균 {won(sum(usual) / len(usual))}")
    return ". ".join(parts)


def year_window(source):
    day = source["date"].replace("-", "")
    first = int(day) - 10000
    return [bar for bar in source["longBars"] if bar[0] >= first]


def five_year_window(source):
    return source["longBars"] if len(source["longBars"]) >= SHORTEST_LONG_HISTORY else []


def close_on(bars, day):
    return next((bar[1] for bar in reversed(bars) if bar[0] <= day), None)


def turns_fact(source, window, turns):
    if len(window) < 2:
        return ""
    found = [window[index] for index in turning_points([bar[1] for bar in window], *turns)]
    texts = [f"{day_text(found[0][0])} {found[0][1]:,.0f}원"]
    for before, after in zip(found, found[1:]):
        index = [close_on(source["index"], bar[0]) for bar in (before, after)]
        market = f", 같은 기간 {INDEX_NAMES[source['market']]} {percent(index[1], index[0]):+.1f}%" if all(index) else ""
        texts.append(f"{day_text(after[0])} {after[1]:,.0f}원({percent(after[1], before[1]):+.1f}%{market})")
    return " → ".join(texts)


def long_quarters_fact(series):
    texts = [f"{quarter_name(point)} {won(float(point['value']))}" for point in points(series, "operating_income")[-FIVE_YEARS_OF_QUARTERS:]]
    return ", ".join(texts)


def moves_fact(bars):
    window = bars[-MOVE_DAYS:]
    moves = [(after[0], percent(after[1], before[1])) for before, after in zip(window, window[1:])]
    return ", ".join(f"{day_text(day)} {change:+.1f}%" for day, change in moves if abs(change) >= MOVE_PERCENT)


def flows_fact(flows):
    days = sorted({row[0] for row in flows})
    parts = []
    for count in (20, 60):
        chosen = set(days[-count:])
        if len(chosen) < count:
            continue
        sums = [sum((1 if row[1] == 1 else -1) * (row[column] or 0) for row in flows if row[0] in chosen) for column in (2, 3, 4)]
        named = [f"{name} {won(abs(total))} {'순매수' if total >= 0 else '순매도'}" for name, total in zip(("개인", "외국인", "기관"), sums)]
        parts.append(f"최근 {count}거래일 누적 " + ", ".join(named))
    return ". ".join(parts)


def quarters_fact(series, metric, label):
    entries = points(series, metric)
    texts = []
    for point in entries[-6:]:
        before = year_ago(entries, point)
        note = f"(1년 전 같은 분기보다 {compared(float(point['value']), float(before['value']))})" if before else ""
        texts.append(f"{quarter_name(point)} {won(float(point['value']))}{note}")
    corrected = [quarter_name(point) for point in entries[-10:] if point.get("isRestated")]
    note = f". {', '.join(corrected)} {label}은 회사가 나중 보고서에서 고쳐 적은 값이라 그때 기사에 나온 금액과 다릅니다" if corrected else ""
    return f"분기 {label}: " + ", ".join(texts) + note if texts else ""


def years_fact(series, metric, label):
    entries = points(series, metric)[-4:]
    return f"연간 {label}: " + ", ".join(f"{point['businessYear']}년 {won(float(point['value']))}" for point in entries) if entries else ""


def value_fact(source):
    found = source["fundamentals"] or {}
    parts = []
    if found.get("marketCap"):
        parts.append(f"시가총액 {won(found['marketCap'])}")
    if found.get("per"):
        parts.append(f"PER {found['per']}배(지난해 이익 기준)")
    if found.get("pbr"):
        parts.append(f"PBR {found['pbr']}배")
    debt = points(source["quarters"], "debt_ratio")
    if debt:
        parts.append(f"부채비율 {float(debt[-1]['value']):.0f}%({quarter_name(debt[-1])})")
    if len(source["foreign"]) > 1:
        first, last = source["foreign"][0], source["foreign"][-1]
        parts.append(f"외국인 보유율 {first[1] / 100:.1f}%({day_text(first[0])})에서 {last[1] / 100:.1f}%({day_text(last[0])})")
    return ". ".join(parts)


def peers_fact(peers, name):
    themes = {}
    for peer in peers:
        themes.setdefault(peer["theme"], []).append(peer)
    texts = []
    for theme, members in themes.items():
        ranked = sorted(members, key=lambda peer: -peer["change"])
        place = next((index for index, peer in enumerate(ranked, 1) if peer["name"] == name), None)
        listed = ", ".join(f"{peer['name']} {peer['change']:+.1f}%" for peer in ranked[:14])
        texts.append(f"{theme} 테마 {len(ranked)}종목의 최근 20거래일 등락률(이 종목은 {place}번째): {listed}")
    return ". ".join(texts)


def reasons_fact(reasons):
    texts = []
    for day in reasons[-10:]:
        for move in day["moves"]:
            for reason in move["reasons"]:
                title = reason["detail"].get("article_title") or reason["detail"].get("reason")
                if title:
                    texts.append(f"{day_text(day['date'])} {'오름' if move['direction'] == 'up' else '내림'}: {title}")
    return " / ".join(dict.fromkeys(texts))


def status_fact(source):
    marks = [mark for mark in source["status"] if mark != "정상"]
    return f"{source['date']} 기준 거래소 지정 상태: {', '.join(marks)}" if marks else ""


def build(source):
    named = {
        "지정 상태": status_fact(source),
        "주가": price_fact(source["bars"]), "크게 움직인 날": moves_fact(source["bars"]), "수급": flows_fact(source["flows"]),
        "영업이익": quarters_fact(source["quarters"], "operating_income", "영업이익"), "매출": quarters_fact(source["quarters"], "revenue", "매출"),
        "연간 이익": years_fact(source["years"], "operating_income", "영업이익"), "가치와 재무": value_fact(source),
        "지난 1년 주가의 굴곡": turns_fact(source, year_window(source), YEAR_TURNS),
        "지난 5년 주가의 굴곡": turns_fact(source, five_year_window(source), FIVE_YEAR_TURNS),
        "지난 5년 분기 영업이익": long_quarters_fact(source["quarters"]),
        "같은 테마": peers_fact(source["peers"], source["name"]), "그날의 이유": reasons_fact(source["reasons"]),
    }
    return [{"id": f"F{index}", "name": name, "text": text} for index, (name, text) in enumerate(((name, text) for name, text in named.items() if text), 1)]
