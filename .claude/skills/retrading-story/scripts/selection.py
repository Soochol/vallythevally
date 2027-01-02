import re

AUTOMATIC = re.compile(
    r"AI시그널|수급포착|거래소에서 .*순매[수도]|코스닥에서 .*순매[수도]|모닝 브리핑|풍향계|급등락주|상승주|하락주|고래사냥|"
    r"소폭 (?:상승|하락)세|52주 신[고저]가|거래량 상위|주요공시|주요 공시|증시일정|증시 일정|오늘의 증시|마감시황|마감 시황|\[표\]|"
    r"[+-]\d+\.\d+%.*[+-]\d+\.\d+%"
)
HOLDING_NOTICE = re.compile(r"소유주식수|지분율|특정증권등|주식 [\d,]+주 +[↑↓]")
STRONG = re.compile(r"특징주|급등|급락|목표가|목표주가|리포트")
USEFUL = re.compile(r"인적분할|물적분할|실적|영업이익|영업익|수주|계약|임상|승인|허가|증자|전망|인수|합병|소송|규제|공급|양산|배당|자사주|흑자|적자|가격|점유율|투자|상장|외국인|기관")
ALIASES = {"005930": ["삼전"], "000660": ["하이닉스", "삼전닉스"], "373220": ["LG엔솔"], "005380": ["현대차"], "012450": ["한화에어로"]}
FILING_KINDS = (
    ("횡령·배임", "severe", r"횡령|배임"),
    ("회생·파산", "severe", r"회생절차|파산"),
    ("감사의견", "severe", r"감사의견|의견거절|감사범위 ?제한|한정의견"),
    ("거래정지·상장폐지", "severe", r"거래정지|상장폐지|상장적격성|관리종목|불성실공시"),
    ("부도·채무", "severe", r"부도|채무불이행|기한의 ?이익 ?상실"),
    ("영업정지·생산중단", "severe", r"영업정지|생산중단|생산재개"),
    ("주식 수 증가", "bad", r"유상증자|전환사채|신주인수권부사채|교환사채|전환청구권|신주인수권행사|교환청구권|추가상장"),
    ("감자", "bad", r"감자"),
    ("소송", "bad", r"소송|가처분|경영권 분쟁"),
    ("제재·사고", "bad", r"중대재해|과징금|벌금|제재"),
    ("계약 해지", "bad", r"공급계약ㆍ?해지|공급계약 ?해지|계약해지"),
    ("최대주주 변경", "neutral", r"최대주주 ?변경"),
    ("대표 변경", "neutral", r"대표이사"),
    ("합병·분할", "neutral", r"합병|분할(?!납)"),
    ("공급계약", "good", r"공급계약"),
    ("자사주·환원", "good", r"자기주식|자사주|주식소각|현금ㆍ현물배당 ?결정|현금ㆍ현물배당결정|기업가치 제고"),
    ("실적", "neutral", r"영업\(잠정\)실적|매출액또는손익구조|영업실적"),
    ("임상·허가", "neutral", r"임상|품목허가"),
    ("투자·인수·양도", "neutral", r"타법인주식|유형자산|신규시설투자|영업양[수도]"),
    ("시장 조치", "neutral", r"투자경고|투자위험|단기과열"),
    ("그 밖의 경영사항", "neutral", r"투자판단 관련|기타 경영사항|채무보증|단기차입금"),
)
ROUTINE = re.compile(r"주주명부|기준일|주주총회|기업설명회|공매도 과열|투자주의|가격제한폭|본점소재지|가족친화")
WEIGHT_ORDER = {"severe": 0, "bad": 1, "good": 2, "neutral": 3}
MAX_ARTICLES = 14
MAX_ARTICLES_PER_DAY = 3
MAX_FILINGS = 10


def is_filing(item):
    return "공시" in item["pressName"]


def names_stock(title, name, aliases, longer_names):
    for longer in longer_names:
        title = title.replace(longer, " ")
    if re.search(r"(?<![가-힣A-Za-z0-9])" + re.escape(name), title):
        return True
    return any(alias in title for alias in aliases)


def explains(item, name, aliases, longer_names):
    title = item["title"]
    if is_filing(item) or AUTOMATIC.search(title) or HOLDING_NOTICE.search(title):
        return False
    return names_stock(title, name, aliases, longer_names)


def filing_kind(title):
    for kind, weight, pattern in FILING_KINDS:
        if re.search(pattern, title):
            return kind, weight
    return None


def title_words(title):
    return set(re.findall(r"[가-힣A-Za-z0-9]{2,}", re.sub(r"\[[^\]]*\]", " ", title)))


def same_story(left, right):
    a, b = title_words(left), title_words(right)
    return bool(a and b) and len(a & b) / min(len(a), len(b)) >= 0.6


def article_score(item, name, move_days):
    title = item["title"]
    score = 3 if STRONG.search(title) else 0
    score += 2 if USEFUL.search(title) else 0
    score += 2 if name in title else 0
    score += 3 if item["date"] in move_days else 0
    return score


def pick_articles(items, name, move_days):
    ranked = sorted(items, key=lambda item: (article_score(item, name, move_days), item["date"], item["time"]), reverse=True)
    picked, per_day = [], {}
    for item in ranked:
        if len(picked) == MAX_ARTICLES:
            break
        if per_day.get(item["date"], 0) == MAX_ARTICLES_PER_DAY or any(same_story(item["title"], other["title"]) for other in picked):
            continue
        picked.append(item)
        per_day[item["date"]] = per_day.get(item["date"], 0) + 1
    return sorted(picked, key=lambda item: (item["date"], item["time"]))


def pick_filings(items):
    newest = {}
    for item in sorted(items, key=lambda item: (item["date"], item["time"])):
        kind = filing_kind(item["title"])
        if kind is None or (ROUTINE.search(item["title"]) and kind[1] not in ("severe", "bad")):
            continue
        base = re.sub(r"\(정정\)|\s", "", item["title"])
        newest[base] = {**item, "kind": kind[0], "weight": kind[1]}
    ranked = sorted(newest.values(), key=lambda item: item["date"], reverse=True)
    ranked.sort(key=lambda item: WEIGHT_ORDER[item["weight"]])
    return sorted(ranked[:MAX_FILINGS], key=lambda item: (item["date"], item["time"]))


MARKET_WRAP = re.compile(r"마감체크|마켓뷰|마감시황|개장시황|코스피(?! 이전)|코스닥 (?:상승|하락)|ETF")
MARKET_WRAP_COST = 4
PAST_PER_NEAR_MONTH = 2
PAST_PER_FAR_MONTH = 1
PAST_FILING_SCORE = {"severe": 8, "bad": 5}
PAST_TURN_SCORE = {"합병·분할": 6, "최대주주 변경": 5}


def turning_points(closes, smallest, most):
    threshold = smallest
    while True:
        found = zigzag(closes, threshold)
        if len(found) <= most:
            return found
        threshold *= 1.15


def zigzag(closes, threshold):
    found, high, low, rising = [], 0, 0, None
    for index, close in enumerate(closes):
        high = index if close > closes[high] else high
        low = index if close < closes[low] else low
        if rising is not False and close <= closes[high] / (1 + threshold):
            found.append(high)
            rising, low = False, index
            high = index
        elif rising is not True and close >= closes[low] * (1 + threshold):
            found.append(low)
            rising, high = True, index
            low = index
    return sorted({0, *found, len(closes) - 1})


def past_score(item, name, move_days):
    kind = filing_kind(item["title"]) if is_filing(item) else None
    if kind:
        return PAST_TURN_SCORE.get(kind[0], PAST_FILING_SCORE.get(kind[1], 0))
    return article_score(item, name, move_days) - (MARKET_WRAP_COST if MARKET_WRAP.search(item["title"]) else 0)


def pick_past(items, name, aliases, longer_names, move_days, most):
    useful = [item for item in items if explains(item, name, aliases, longer_names) or (is_filing(item) and not ROUTINE.search(item["title"]))]
    ranked = sorted(useful, key=lambda item: (past_score(item, name, move_days), item["date"], item["time"]), reverse=True)
    picked = []
    for item in ranked:
        if len(picked) == most or past_score(item, name, move_days) <= 0:
            break
        if not any(same_story(item["title"], other["title"]) for other in picked):
            picked.append({**item, "score": past_score(item, name, move_days)})
    return sorted(picked, key=lambda item: (item["date"], item["time"]))


def quarter_of(item):
    return item["date"][:4], (int(item["date"][5:7]) - 1) // 3


def past_for_writer(months, near_month):
    items = [item for month in sorted(months) for item in months[month]]
    near = [item for item in items if item["date"][:7] >= near_month]
    far = {}
    for item in items:
        if item["date"][:7] < near_month and item["score"] > far.get(quarter_of(item), {"score": 0})["score"]:
            far[quarter_of(item)] = item
    return sorted([*far.values(), *near], key=lambda item: (item["date"], item["time"]))
