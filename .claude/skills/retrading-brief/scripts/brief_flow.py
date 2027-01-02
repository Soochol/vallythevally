from brief_facts import CLOSING_MINUTE, MARKETS, REGULAR_OPEN, closed_path, percent_text, time_text

DAY_MINUTES = 1440
TURN_SHARE = 0.34
LEAST_TURN = 0.12
LEAST_REVERSAL = 0.3


def moment(opened, minute):
    return time_text((opened + minute) % DAY_MINUTES)


def session(source):
    if source["slot"] == "06":
        intraday = source["us"].get("intraday") or {"opened": 0, "paths": {}}
        return intraday["opened"], intraday["paths"]
    if source["slot"] == "20":
        return REGULAR_OPEN, {}
    paths = {}
    for market, name in MARKETS.items():
        if source["indexPath"][market]:
            base = source["overview"]["previous"][market]["index"]["level"]
            path = closed_path(source["indexPath"][market], source["overview"]["today"][market]["index"]["level"])
            paths[name] = [[minute - REGULAR_OPEN, (level / base - 1) * 100] for minute, level in path]
    return REGULAR_OPEN, paths


def inside(source, clock):
    opened, paths = session(source)
    hours, minutes = clock.split(":")
    last = max((points[-1][0] for points in paths.values()), default=-1)
    return (int(hours) * 60 + int(minutes) - opened) % DAY_MINUTES <= last


def turns(points):
    values = [value for _, value in points]
    least = max(LEAST_TURN, (max(values) - min(values)) * TURN_SHARE)
    found, best, way = [points[0]], points[0], 0
    for point in points[1:]:
        if not way:
            if abs(point[1] - points[0][1]) >= least:
                way, best = (1 if point[1] > points[0][1] else -1), point
        elif (point[1] - best[1]) * way > 0:
            best = point
        elif (best[1] - point[1]) * way >= least:
            found.append(best)
            way, best = -way, point
    if way and best is not found[-1]:
        found.append(best)
    return found if found[-1][0] == points[-1][0] else [*found, points[-1]]


def reversal(points):
    close = points[-1][1]
    minute, percent = max(points, key=lambda point: abs(point[1] - close))
    return (minute, percent) if minute != points[0][0] and abs(percent - close) >= LEAST_REVERSAL else None


def fall_word(value, lowest, turned):
    if value >= lowest:
        return "다시 밀렸지만 앞선 저점보다는 높음"
    return "앞선 저점 아래로 더 내려감" if turned else "그때까지 가장 낮은 값으로 밀림"


def rise_word(value, gained, fallen):
    if not fallen:
        return "오름"
    share = gained / fallen
    if share >= 1:
        return "직전에 밀린 만큼 되찾음" + (", 아직 전일 종가보다 낮음" if value < 0 else "")
    return "직전에 밀린 폭의 절반 넘게 되찾음" if share >= 0.5 else "직전에 밀린 폭의 일부를 되찾음" if share >= 0.25 else "조금 되돌리는 데 그침"


def told(name, points, opened):
    def spot(point):
        return f"{moment(opened, point[0])} {percent_text(point[1])}"

    found = turns(points)
    lowest, fallen, said = found[0][1], 0, [f"{spot(found[0])}로 출발"]
    for before, now in zip(found, found[1:]):
        change = now[1] - before[1]
        if change < 0:
            said.append(f"{spot(now)}: {fall_word(now[1], lowest, len(said) > 2)}")
            fallen = -change
        else:
            said.append(f"{spot(now)}: {rise_word(now[1], change, fallen)}")
        lowest = min(lowest, now[1])
    low, high = min(points, key=lambda point: point[1]), max(points, key=lambda point: point[1])
    halves = ", ".join(spot(point) for point in points if point[0] % 30 == 0)
    return f"{name} 흐름(계산한 값): {' → '.join(said)}. 그날 가장 낮은 값 {spot(low)}, 가장 높은 값 {spot(high)}, 마감 {percent_text(points[-1][1])}. 30분마다: {halves}"


def facts(source):
    opened, paths = session(source)
    return [told(name, points, opened) for name, points in paths.items()]
