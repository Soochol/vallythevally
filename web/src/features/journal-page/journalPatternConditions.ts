export type PatternAxisId = "daily" | "intra" | "flow" | "book" | "size" | "volume" | "market";

export type PatternConditionId = "align" | "maPos" | "vp" | "high" | "pat" | "pos" | "vwap" | "chg" | "prog" | "accel" | "tot" | "near" | "wall" | "cap" | "tv" | "board" | "rvol" | "pvol" | "trank" | "idx" | "itrend";

export interface PatternCondition {
  readonly id: PatternConditionId;
  readonly axis: PatternAxisId;
  readonly name: string;
  readonly bins: readonly string[];
  readonly rule: string;
}

export interface PatternAxis {
  readonly id: PatternAxisId;
  readonly name: string;
  readonly question: string;
}

export const PATTERN_AXES: readonly PatternAxis[] = [
  { id: "daily", name: "일봉 구조", question: "어떤 일봉 자리에서 벌고 잃나" },
  { id: "intra", name: "당일 분차트 위치", question: "당일 어느 위치에서 살 때 벌고 잃나" },
  { id: "flow", name: "당일 수급", question: "수급이 어떨 때 벌고 잃나" },
  { id: "book", name: "진입 순간 호가창", question: "호가창이 어떨 때 벌고 잃나" },
  { id: "size", name: "종목 체급", question: "어떤 체급의 종목에서 벌고 잃나" },
  { id: "volume", name: "거래량 열기", question: "거래량이 얼마나 붙었을 때 벌고 잃나" },
  { id: "market", name: "시장 국면", question: "시장이 어떨 때 벌고 잃나" },
];

export const PATTERN_AXIS_NUMBERS: Record<PatternAxisId, string> = {
  daily: "04",
  intra: "05",
  flow: "06",
  book: "07",
  size: "08",
  volume: "09",
  market: "10",
};

export const PATTERN_CONDITIONS: readonly PatternCondition[] = [
  {
    id: "align",
    axis: "daily",
    name: "이평선 배열",
    bins: ["정배열", "단기 정배열", "수렴·혼조", "역배열"],
    rule: "진입가를 넣어 계산한 5·20·60·120일선. 5>20>60>120이면 정배열, 정반대면 역배열, 5>20이고 5·20·60일선 폭이 진입가의 3% 이상이면 단기 정배열, 나머지는 수렴·혼조.",
  },
  {
    id: "maPos",
    axis: "daily",
    name: "이평선 자리",
    bins: ["5일선 위 추세", "20일선 지지", "20일선 돌파", "60·120일선", "5·20일선 사이", "이격 과열", "20일선 아래"],
    rule: "20일선 이격 15% 이상이면 이격 과열 → 전일 종가가 20일선 아래였고 진입가가 위면 돌파 → 진입 시점까지 당일 저가가 20일선 +1.5% 안이고 진입가가 선의 −1%보다 위면 지지 → 60·120일선에 같은 규칙 → 진입가>5일선>20일선이면 추세 → 진입가가 20일선 아래면 20일선 아래, 위면 5·20일선 사이. 위에서부터 먼저 맞는 것.",
  },
  {
    id: "vp",
    axis: "daily",
    name: "매물대 위치",
    bins: ["매물대 위", "상단 돌파", "매물대 내부", "하단 지지", "매물대 아래"],
    rule: "직전 120관측일 거래량을 가격대 40칸에 나눠 쌓고 거래량 70%가 몰린 구간을 매물대로 봄. 전일 종가는 상단 아래, 진입가는 위면 상단 돌파. 진입 시점까지 당일 저가가 하단 2% 안이면 하단 지지. 분봉이 없는 매매는 그날 시가·진입가 가운데 낮은 값을 당일 저가로 봄.",
  },
  {
    id: "high",
    axis: "daily",
    name: "신고가 거리",
    bins: ["신고가 돌파", "전고점 근접", "박스권", "바닥권"],
    rule: "전일까지 52주 고가 이상이면 신고가 돌파, 7% 안이면 전고점 근접, 52주 고저 폭의 아래 25%면 바닥권, 나머지는 박스권.",
  },
  {
    id: "pat",
    axis: "daily",
    name: "일봉 패턴",
    bins: ["장대양봉 뒤 눌림", "장대양봉 뒤 추격", "갭상승", "연속 양봉", "바닥 반등", "음봉 조정 중", "특징 없음"],
    rule: "전일 +7% 이상 상승이면 장대양봉(진입가가 전일 종가 +1% 이하면 눌림, 넘으면 추격) → 시가가 전일 종가 +3% 이상이면 갭상승 → 3일 연속 상승 종가면 연속 양봉 → 최근 5일 안에 60일 저가를 찍고 진입가가 전일 종가 위면 바닥 반등 → 최근 3일 중 2일 하락이면 음봉 조정 중.",
  },
  {
    id: "pos",
    axis: "intra",
    name: "당일 고저 대비 위치",
    bins: ["저점권 0–20", "20–40", "중단 40–60", "60–80", "고점권 80–100"],
    rule: "(진입가 − 진입 시점까지 저가) ÷ (진입 시점까지 고가 − 저가). 09:00부터 진입 직전 분까지의 분봉과 진입가로 잼. 0%는 당일 저점, 100%는 당일 고점.",
  },
  {
    id: "vwap",
    axis: "intra",
    name: "시가 · VWAP",
    bins: ["시가↑ · VWAP↑", "시가↑ · VWAP↓", "시가↓ · VWAP↑", "시가↓ · VWAP↓"],
    rule: "진입가가 당일 시가 위(↑)인지 아래(↓)인지, 그리고 09:00부터 진입 직전 분까지의 거래량 가중 평균가(VWAP) 위인지 아래인지. 증권사 분봉으로 채운 매매는 분 종가 × 거래량으로 VWAP를 근사.",
  },
  {
    id: "chg",
    axis: "intra",
    name: "진입 시점 등락률",
    bins: ["하락 중", "0~3%", "3~7%", "7~15%", "15% 이상"],
    rule: "진입가 ÷ 전일 종가 − 1.",
  },
  {
    id: "prog",
    axis: "flow",
    name: "프로그램 순매수 강도",
    bins: ["강한 유입", "유입", "중립", "유출"],
    rule: "진입 시점까지 프로그램 누적 순매수대금 ÷ 같은 시점까지 누적 거래대금. +5% 이상 강한 유입, +1~5% 유입, ±1% 중립, −1% 아래 유출. 프로그램 자료를 받기 전 매매는 그날 하루 순매수 ÷ 하루 거래대금으로 대신함(일 단위).",
  },
  {
    id: "accel",
    axis: "flow",
    name: "진입 직전 수급",
    bins: ["유입 가속", "유입 유지", "매도 전환", "유출 지속"],
    rule: "진입 직전 10분의 분당 프로그램 순매수를 그 앞 30분 분당 평균과 견줌. 1.5배 넘게 늘면 가속, 플러스였다가 마이너스로 바뀌면 매도 전환. 프로그램 자료가 있는 매매만 잼.",
  },
  {
    id: "tot",
    axis: "book",
    name: "호가비",
    bins: ["매도잔량 우위", "균형", "매수잔량 우위"],
    rule: "체결 초 직전에 받은 10호가의 총매도잔량 ÷ 총매수잔량. 1.3 이상 매도잔량 우위, 0.77 이하 매수잔량 우위, 그 사이 균형. 가격이 빈 호가 줄은 건너뛰고, 그 호가와 체결 사이에 자료가 끊겼으면 재지 않음.",
  },
  {
    id: "near",
    axis: "book",
    name: "1~3호가 잔량 비",
    bins: ["매도 우위", "균형", "매수 우위"],
    rule: "매도 1~3호가 잔량 합 ÷ 매수 1~3호가 잔량 합. 문턱은 호가비와 같음.",
  },
  {
    id: "wall",
    axis: "book",
    name: "벽 대응",
    bins: ["매도벽 돌파", "매수벽 받치기", "벽 없음"],
    rule: "1~3호가 안에 그쪽 10호가 잔량 중앙값의 3배 넘는 잔량이 있으면 벽(없는 호가는 잔량 0으로 셈). 매도벽이 있고 체결가가 직전 매도 1호가 이상이면(매도호가를 받아 샀으면) 매도벽 돌파, 아니고 매수벽이 있으면 매수벽 받치기, 나머지는 벽 없음.",
  },
  {
    id: "cap",
    axis: "size",
    name: "시가총액",
    bins: ["대형 10조 이상", "중대형 1~10조", "중소형 3천억~1조", "소형 3천억 미만"],
    rule: "전일 종가 × 지금 상장주식수. 증자·감자 앞 매매는 어긋날 수 있음.",
  },
  {
    id: "tv",
    axis: "size",
    name: "평소 거래대금",
    bins: ["1,000억 이상", "300~1,000억", "100~300억", "100억 미만"],
    rule: "전일까지 20관측일의 일 거래대금 평균.",
  },
  {
    id: "board",
    axis: "size",
    name: "시장 구분",
    bins: ["코스피", "코스닥"],
    rule: "종목이 상장된 시장.",
  },
  {
    id: "rvol",
    axis: "volume",
    name: "전일 동시간 대비 거래량",
    bins: ["5배 이상", "2~5배", "1~2배", "전일보다 적음"],
    rule: "09:00부터 진입 직전 분까지 당일 누적 거래량 ÷ 전일 같은 시각까지 누적 거래량.",
  },
  {
    id: "pvol",
    axis: "volume",
    name: "전일 거래량",
    bins: ["폭증 3배 이상", "증가 1.5~3배", "평소 수준", "급감 0.5배 미만"],
    rule: "전일 거래량 ÷ 그 앞 20관측일 평균 거래량. 0.5~1.5배는 평소 수준.",
  },
  {
    id: "trank",
    axis: "volume",
    name: "당일 거래대금 순위",
    bins: ["상위 20위 안", "21~100위", "101~300위", "300위 밖"],
    rule: "09:00부터 진입 직전 분까지 누적 거래대금으로 매긴 전 종목 순위. 그때까지 거래가 없던 종목은 순위에서 뺌. 저장된 1분봉이 있는 날만 잼.",
  },
  {
    id: "idx",
    axis: "market",
    name: "지수 당일 등락",
    bins: ["강세 +1% 이상", "강보합 0~+1%", "약보합 −1~0%", "급락 −1% 이하"],
    rule: "종목이 속한 시장 지수(코스피·코스닥)의 진입 직전 분 종가 ÷ 전일 종가 − 1.",
  },
  {
    id: "itrend",
    axis: "market",
    name: "지수 추세",
    bins: ["20일선 위 · 상승", "20일선 위 · 꺾임", "20일선 아래 · 반등", "20일선 아래 · 하락"],
    rule: "종목이 속한 시장 지수의 전일 종가가 20일선 위인지 아래인지, 그리고 5일선이 그 전날보다 올랐는지 내렸는지.",
  },
];

const CONDITION_BY_ID = new Map(PATTERN_CONDITIONS.map((condition) => [condition.id, condition]));

export function patternCondition(id: string): PatternCondition | undefined {
  return CONDITION_BY_ID.get(id as PatternConditionId);
}

export type PatternBins = ReadonlyMap<PatternConditionId, string>;

export type PatternIndex = ReadonlyMap<string, PatternBins>;

export interface PatternTerm {
  readonly condition: PatternCondition;
  readonly bin: string;
}

const TERM_JOINER = "&";

export function patternFilterKey(condition: PatternConditionId, bin: string): string {
  return `${condition}|${bin}`;
}

export function patternPairKey(first: readonly [PatternConditionId, string], second: readonly [PatternConditionId, string]): string {
  const [a, b] = first[0] <= second[0] ? [first, second] : [second, first];
  return `${patternFilterKey(...a)}${TERM_JOINER}${patternFilterKey(...b)}`;
}

function parseTerm(key: string): PatternTerm | null {
  const at = key.indexOf("|");
  if (at < 0) return null;
  const condition = patternCondition(key.slice(0, at));
  const bin = key.slice(at + 1);
  return condition !== undefined && condition.bins.includes(bin) ? { condition, bin } : null;
}

export function parsePatternFilter(key: string): readonly PatternTerm[] | null {
  const parts = key.split(TERM_JOINER);
  if (parts.length > 2) return null;
  const terms = parts.map(parseTerm);
  if (terms.some((term) => term === null)) return null;
  const valid = terms as PatternTerm[];
  return new Set(valid.map((term) => term.condition.id)).size === valid.length ? valid : null;
}

export function patternFilterLabel(terms: readonly PatternTerm[]): string {
  return terms.map((term) => `${term.condition.name} ${term.bin}`).join(" × ");
}

export function matchesTerms(tradeId: string, terms: readonly PatternTerm[], index: PatternIndex): boolean {
  const bins = index.get(tradeId);
  return bins !== undefined && terms.every((term) => bins.get(term.condition.id) === term.bin);
}

export function knowsPattern(tradeId: string, key: string, index: PatternIndex): boolean {
  const bins = index.get(tradeId);
  return bins !== undefined && (parsePatternFilter(key) ?? []).every((term) => bins.has(term.condition.id));
}

export function matchesPattern(tradeId: string, key: string, index: PatternIndex): boolean {
  const terms = parsePatternFilter(key);
  return terms !== null && matchesTerms(tradeId, terms, index);
}
