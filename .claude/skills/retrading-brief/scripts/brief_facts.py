import datetime
import statistics

from us_market import EXTRA_GAUGES

MARKETS = {"kospi": "코스피", "kosdaq": "코스닥"}
LEADING_INVESTORS = {"foreign": "외국인", "institution": "기관"}
LARGE_STOCKS = ("005930", "000660", "373220", "207940", "005380", "068270", "035420", "035720", "012450", "329180", "006400", "247540")
EVENING_ALWAYS = ("005930", "000660")
EVENING_FROM = 1170
REGULAR_OPEN = 540
CLOSING_MINUTE = 930
SURGE_PERCENT = 20
MOVED_THEME_PERCENT = 2
RISEN_THEMES = 5
FALLEN_THEMES = 3
SHOWN_RISEN = 8
SHOWN_FALLEN = 6
SHOWN_LEADERS = 3
UNTHEMED = ("신규상장",)
LIMIT_PERCENT = 30.5
STREAK_MIN_EOK = 80
WEEKDAYS = "월화수목금토일"
REGIONS = {"korea": "한국", "us": "미국", "china": "중국", "japan": "일본", "europe": "유럽"}


def percent_text(value):
    return "0.00%" if abs(value) < 0.005 else f"{value:+.2f}%"


def won_text(eok):
    size = round(abs(eok))
    trillions, rest = divmod(size, 10000)
    amount = f"{trillions}조 {rest:,}억" if trillions and rest else f"{trillions}조" if trillions else f"{rest:,}억"
    return f"{'+' if eok > 0 else '-' if eok < 0 else ''}{amount}원"


def time_text(minute):
    return f"{minute // 60:02d}:{minute % 60:02d}"


class Prices:
    def __init__(self, source):
        self.days = source["days"]
        self.names = source["names"]
        self.themes = source["themes"]
        self.rows = {code: {row["day"]: row for row in rows} for code, rows in source["series"].items()}

    def before(self, day):
        place = self.days.index(day)
        return self.days[place - 1] if place else None

    def change(self, code, day, field="close"):
        rows = self.rows.get(code, {})
        now, before = rows.get(day), rows.get(self.before(day))
        if not now or not before:
            return None
        value = (now[field] / before["close"] - 1) * 100
        return value if abs(value) <= LIMIT_PERCENT else None

    def members(self, theme, day):
        known = [(self.names[code], self.change(code, day)) for code in theme["symbols"]]
        return sorted([entry for entry in known if entry[1] is not None], key=lambda entry: -entry[1])

    def theme_day(self, theme, day):
        members = self.members(theme, day)
        if not members:
            return None
        changes = [change for _, change in members]
        return {
            "name": theme["name"], "median": statistics.median(changes), "members": members,
            "rising": sum(change > 0.004 for change in changes), "falling": sum(change < -0.004 for change in changes),
        }

    def ranked_themes(self, day):
        found = [entry for theme in self.themes if (entry := self.theme_day(theme, day))]
        return sorted(found, key=lambda entry: -entry["median"])

    def streak(self, theme, day):
        direction, count, grown = 0, 0, 1.0
        for past in reversed(self.days[1:self.days.index(day) + 1]):
            entry = self.theme_day(theme, past)
            sign = 0 if not entry or abs(entry["median"]) < 0.005 else 1 if entry["median"] > 0 else -1
            if not sign or (direction and sign != direction):
                break
            direction, count, grown = sign, count + 1, grown * (1 + entry["median"] / 100)
        return direction * count, (grown - 1) * 100


def moved(entries):
    return ", ".join(f"{name} {percent_text(change)}" for name, change in entries)


def theme_text(entry):
    return f"{entry['name']} {percent_text(entry['median'])} ({len(entry['members'])}종목 중 {entry['rising']}개 오름, {entry['falling']}개 내림): {moved(entry['members'][:3])} / 가장 약한 종목 {moved(entry['members'][-2:])}"


def closing_facts(overview, word):
    facts = []
    for market, name in MARKETS.items():
        index, investors = overview[market]["index"], overview[market]["investors"]
        breadth = index["breadth"]
        facts.append(
            f"{word} {name} {index['level']:,.2f} {percent_text(index['changeRate'])}, 오른 종목 {breadth['rising']}, 내린 종목 {breadth['falling']}, 상한가 {breadth['upperLimit']}. "
            f"최종 순매수 개인 {won_text(investors['individualEok'])}, 외국인 {won_text(investors['foreignEok'])}, 기관 {won_text(investors['institutionEok'])}"
        )
    return facts


def calendar_fact(source):
    today = datetime.date.fromisoformat(source["date"])
    last = today + datetime.timedelta(days=13 - today.weekday())
    lines = []
    for event in sorted(source["calendar"], key=lambda event: (event["day"], event["timing"].get("at", 0))):
        day = datetime.date.fromisoformat(event["day"])
        if not today <= day <= last or event["region"] not in REGIONS:
            continue
        timing = event["timing"]
        moment = datetime.datetime.fromtimestamp(timing["at"], datetime.timezone(datetime.timedelta(hours=9))).strftime("%H:%M") if timing["kind"] == "at" else "하루" if timing["kind"] == "all_day" else "시각 미정"
        lines.append(f"{day.month}/{day.day} {WEEKDAYS[day.weekday()]} {moment} {REGIONS[event['region']]} {event['name']}")
    return "일정: " + " | ".join(lines)


def unusual_text(entry):
    rare = f", 최근 {entry['days']}거래일 가운데 가장 큰 움직임" if entry["largest"] else ""
    return f"{entry['name']} {percent_text(entry['percent'])}(평소 하루 움직임의 {entry['times']:.1f}배{rare})"


def us_facts(us):
    gauges = us["gauges"]
    session = datetime.date.fromisoformat(us["session"])
    when = "간밤" if us["overnight"] else f"간밤에는 미국장이 열리지 않았고, 마지막으로 열린 {session.month}월 {session.day}일"
    rate = gauges["미국 10년 금리"]
    return [
        f"{when} 미국 마감: " + ", ".join(f"{name} {gauges[name]['value']:,.2f} {percent_text(gauges[name]['percent'])}" for name in ("S&P500", "나스닥", "다우", "필라델피아 반도체지수", "VIX")),
        f"미국 10년 금리 {rate['value']:.2f}% ({rate['difference']:+.2f}%p), 원/달러 {gauges['원/달러']['value']:,.2f}원 {percent_text(gauges['원/달러']['percent'])}, WTI {gauges['WTI']['value']:,.2f}달러 {percent_text(gauges['WTI']['percent'])}",
        ", ".join(f"{name} {gauges[name]['value']:,.2f} {percent_text(gauges[name]['percent'])}" for name in ("러셀2000", "달러 인덱스", "금")),
        "미국 업종별 종목 마감 등락률\n" + "\n".join(f"{name}: {moved(stocks.items())}" for name, stocks in us["sectors"].items() if stocks),
        "평소보다 크게 움직인 미국 업종: " + ", ".join(f"{sector['name']} {percent_text(sector['percent'])}" for sector in us["standouts"]),
        "원자재·환율·해외 지수(그날 열린 곳만): " + ", ".join(f"{name} {gauges[name]['value']:,.2f} {percent_text(gauges[name]['percent'])}" for name in EXTRA_GAUGES if name in gauges),
        "평소보다 크게 움직인 지표: " + (", ".join(unusual_text(entry) for entry in us["unusual"]) or "없음"),
    ]


def morning_facts(source, prices):
    day = prices.days[-1]
    ranked = prices.ranked_themes(day)
    return [
        *us_facts(source["us"]),
        *closing_facts(source["overview"]["previous"], "지난 거래일"),
        "지난 거래일에 크게 오른 테마\n" + "\n".join(map(theme_text, ranked[:6])),
        "지난 거래일에 크게 내린 테마\n" + "\n".join(map(theme_text, ranked[-4:])),
        "우리 테마와 종목의 지난 거래일 등락률\n" + "\n".join(f"{theme['name']}: {moved(prices.members(theme, day))}" for theme in source["themes"]),
        calendar_fact(source),
    ]


def closed_path(path, level):
    return [*(point for point in path if point[0] < CLOSING_MINUTE), (CLOSING_MINUTE, level)]


def index_fact(name, index, path, base):
    def spot(point):
        return f"{time_text(point[0])} {point[1]:,.2f}({percent_text((point[1] / base - 1) * 100)})"

    path = closed_path(path, index["level"])
    low, high = min(path, key=lambda point: point[1]), max(path, key=lambda point: point[1])
    breadth = index["breadth"]
    return (
        f"{name} 마감 {index['level']:,.2f} {percent_text(index['changeRate'])}, 오른 종목 {breadth['rising']}, 내린 종목 {breadth['falling']}, 상한가 {breadth['upperLimit']}, 거래대금 {won_text(index['tradeValueEok']).lstrip('+')}. "
        f"시작 {spot(path[0])}, 최저 {spot(low)}, 최고 {spot(high)}. 30분마다: {', '.join(spot(point) for point in path if point[0] % 30 == 0)}"
    )


def investor_fact(name, samples):
    last = samples[-1]
    parts = [f"{name} 순매수 누적({last[0]}) 외국인 {won_text(last[1])}, 기관 {won_text(last[2])}, 개인 {won_text(last[3])}"]
    for place, who in ((1, "외국인"), (2, "기관")):
        low, high = min(samples, key=lambda sample: sample[place]), max(samples, key=lambda sample: sample[place])
        parts.append(f"{who} 최저 {low[0]} {won_text(low[place])}, 최고 {high[0]} {won_text(high[place])}")
    return ". ".join(parts)


def leader_facts(boards):
    facts = []
    for board in boards:
        if board["investor"] in LEADING_INVESTORS:
            for market, name in MARKETS.items():
                sides = [f"{word} 상위 " + ", ".join(f"{row['name']} {won_text(row['netEok'])}" for row in board[market][side][:4]) for side, word in (("netBuy", "순매수"), ("netSell", "순매도"))]
                facts.append(f"{LEADING_INVESTORS[board['investor']]} {name} {' / '.join(sides)}")
    return facts


def surged_stocks(prices, day):
    found = [(code, high, close) for code in prices.rows if (high := prices.change(code, day, "high")) is not None and high >= SURGE_PERCENT and (close := prices.change(code, day)) is not None]
    return sorted(found, key=lambda entry: -entry[2])


def moved_themes(prices, day):
    ranked = [entry for entry in prices.ranked_themes(day) if entry["name"] not in UNTHEMED]
    risen = [entry for entry in ranked if entry["median"] >= MOVED_THEME_PERCENT][:RISEN_THEMES]
    fallen = [entry for entry in reversed(ranked) if entry["median"] <= -MOVED_THEME_PERCENT][:FALLEN_THEMES]
    return risen + fallen


def shown_themes(prices, day):
    ranked = [entry for entry in prices.ranked_themes(day) if entry["name"] not in UNTHEMED]
    return [entry for entry in ranked if entry["median"] > 0][:SHOWN_RISEN], [entry for entry in reversed(ranked) if entry["median"] < 0][:SHOWN_FALLEN]


def evening_change(prices, code, day):
    row = prices.rows.get(code, {}).get(day)
    return prices.change(code, day, "evening") if row and row["last"] >= EVENING_FROM else None


def moved_themes_fact(prices, day):
    return "크게 움직인 테마: " + (moved((entry["name"], entry["median"]) for entry in moved_themes(prices, day)) or "없음")


def surged_fact(prices, day):
    listed = ", ".join(f"{prices.names[code]} {percent_text(high)} → {percent_text(close)}" for code, high, close in surged_stocks(prices, day))
    return f"크게 오른 종목(장중 {SURGE_PERCENT}% 이상, 장중 최고 → 종가): {listed or '없음'}"


def closing_bell_facts(source, prices):
    day, today = prices.days[-1], source["overview"]["today"]
    facts = []
    for market, name in MARKETS.items():
        if source["indexPath"][market]:
            facts.append(index_fact(name, today[market]["index"], source["indexPath"][market], source["overview"]["previous"][market]["index"]["level"]))
        if source["investorPath"][market]:
            facts.append(investor_fact(name, source["investorPath"][market]))
    ranked = prices.ranked_themes(day)
    large = [(prices.names[code], prices.change(code, day)) for code in LARGE_STOCKS if code in prices.names]
    return [
        *facts, *leader_facts(source["leaders"]),
        "오른 테마\n" + "\n".join(theme_text(entry) for entry in ranked[:12] if entry["median"] > 0),
        "내린 테마\n" + "\n".join(theme_text(entry) for entry in ranked[-10:] if entry["median"] < 0),
        "대형주: " + moved(entry for entry in large if entry[1] is not None), surged_fact(prices, day), moved_themes_fact(prices, day), calendar_fact(source),
    ]


def streaks(prices, day):
    found = [(theme["name"], *prices.streak(theme, day)) for theme in prices.themes]
    rising = sorted([entry for entry in found if entry[1] >= 2], key=lambda entry: (-entry[1], -entry[2]))
    falling = sorted([entry for entry in found if entry[1] <= -2], key=lambda entry: (entry[1], entry[2]))
    return rising, falling


def turned_themes(prices, day):
    turned = []
    for theme in prices.themes:
        now, before = prices.theme_day(theme, day), prices.theme_day(theme, prices.before(day))
        if now and before and now["median"] * before["median"] < 0:
            turned.append((theme["name"], before["median"], now["median"]))
    return sorted(turned, key=lambda entry: -abs(entry[2] - entry[1]))


def streak_facts(prices, day):
    (rising, falling), turned = streaks(prices, day), turned_themes(prices, day)

    def listed(entries):
        return ", ".join(f"{name} {abs(count)}일째 {percent_text(grown)}" for name, count, grown in entries) or "없음"

    return [
        f"며칠째 오른 테마(오늘까지 이어진 날수와 그동안 등락률): {listed(rising[:14])}", f"며칠째 내린 테마: {listed(falling[:14])}",
        "오늘 방향이 바뀐 테마(어제 → 오늘): " + (", ".join(f"{name} {percent_text(before)} → {percent_text(now)}" for name, before, now in turned[:8]) or "없음"),
    ]


def evening_moves(prices, day):
    entries = []
    for code, rows in prices.rows.items():
        row, close, evening = rows.get(day), prices.change(code, day), evening_change(prices, code, day)
        if close is not None and evening is not None:
            entries.append((code, close, evening, abs(row["evening"] / row["close"] - 1)))
    always = [entry for entry in entries if entry[0] in EVENING_ALWAYS]
    others = sorted([entry for entry in entries if entry[0] not in EVENING_ALWAYS], key=lambda entry: -entry[3])
    return always + others[:10]


def evening_facts(source, prices):
    day, today = prices.days[-1], source["overview"]["today"]
    facts = [*closing_facts(today, "오늘"), *streak_facts(prices, day)]
    for market, name in MARKETS.items():
        for investor, word in LEADING_INVESTORS.items():
            rows = sorted([row for row in today[market]["buying"].get(investor, []) if row["netEok"] >= STREAK_MIN_EOK], key=lambda row: -row["days"])[:8]
            if rows:
                facts.append(f"{word}이 계속 산 {name} 종목: " + ", ".join(f"{row['name']} {row['days']}일째 {won_text(row['netEok'])}" for row in rows))
    moves = evening_moves(prices, day)
    if moves:
        facts.append("저녁에 움직인 종목(정규장 종가 등락률 → 저녁 마지막 등락률, 모두 전날 종가 기준): " + ", ".join(f"{prices.names[code]} {percent_text(close)} → {percent_text(evening)}" for code, close, evening, _ in moves))
    return [*facts, calendar_fact(source)]


BUILDERS = {"06": morning_facts, "16": closing_bell_facts, "20": evening_facts}


def build(source):
    return {f"F{number}": text for number, text in enumerate(BUILDERS[source["slot"]](source, Prices(source)), 1)}
