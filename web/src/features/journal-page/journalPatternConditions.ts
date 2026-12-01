export type PatternAxisId = "daily" | "size" | "market";

export type PatternConditionId = "align" | "maPos" | "vp" | "high" | "pat" | "cap" | "tv" | "board" | "itrend";

export interface PatternCondition {
  readonly id: PatternConditionId;
  readonly axis: PatternAxisId;
  readonly name: string;
  readonly bins: readonly string[];
  readonly rule: string;
}

export interface PatternAxis {
  readonly id: PatternAxisId;
  readonly no: string;
  readonly name: string;
  readonly question: string;
}

export const PATTERN_AXES: readonly PatternAxis[] = [
  { id: "daily", no: "04", name: "일봉 구조", question: "어떤 일봉 자리에서 벌고 잃나" },
  { id: "size", no: "08", name: "종목 체급", question: "어떤 체급의 종목에서 벌고 잃나" },
  { id: "market", no: "10", name: "시장 국면", question: "시장이 어떨 때 벌고 잃나" },
];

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
    rule: "20일선 이격 15% 이상이면 이격 과열 → 전일 종가가 20일선 아래였고 진입가가 위면 돌파 → 그날 시가·진입가 가운데 낮은 값이 20일선 +1.5% 안이고 진입가가 선의 −1%보다 위면 지지 → 60·120일선에 같은 규칙 → 진입가>5일선>20일선이면 추세 → 진입가가 20일선 아래면 20일선 아래, 위면 5·20일선 사이. 위에서부터 먼저 맞는 것.",
  },
  {
    id: "vp",
    axis: "daily",
    name: "매물대 위치",
    bins: ["매물대 위", "상단 돌파", "매물대 내부", "하단 지지", "매물대 아래"],
    rule: "직전 120관측일 거래량을 가격대 40칸에 나눠 쌓고 거래량 70%가 몰린 구간을 매물대로 봄. 전일 종가는 상단 아래, 진입가는 위면 상단 돌파. 그날 시가·진입가 가운데 낮은 값이 하단 2% 안이면 하단 지지.",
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

export interface PatternFilter {
  readonly condition: PatternCondition;
  readonly bin: string;
}

export function patternFilterKey(condition: PatternConditionId, bin: string): string {
  return `${condition}|${bin}`;
}

export function parsePatternFilter(key: string): PatternFilter | null {
  const at = key.indexOf("|");
  if (at < 0) return null;
  const condition = patternCondition(key.slice(0, at));
  const bin = key.slice(at + 1);
  return condition !== undefined && condition.bins.includes(bin) ? { condition, bin } : null;
}

export function matchesPattern(tradeId: string, key: string, index: PatternIndex): boolean {
  const filter = parsePatternFilter(key);
  return filter !== null && index.get(tradeId)?.get(filter.condition.id) === filter.bin;
}
