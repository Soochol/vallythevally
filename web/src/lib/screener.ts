import type { ApiErrorBody } from "../api/generated/ApiErrorBody";
import type { BarField } from "../api/generated/BarField";
import type { BollingerBand } from "../api/generated/BollingerBand";
import type { Bound } from "../api/generated/Bound";
import type { Condition } from "../api/generated/Condition";
import type { Direction } from "../api/generated/Direction";
import type { ExcludeKind } from "../api/generated/ExcludeKind";
import type { Extreme } from "../api/generated/Extreme";
import type { KstDate } from "../api/generated/KstDate";
import type { MaMethod } from "../api/generated/MaMethod";
import type { MaOrder } from "../api/generated/MaOrder";
import type { Market } from "../api/generated/Market";
import type { MinuteBarMode } from "../api/generated/MinuteBarMode";
import type { MinutePeriodBasis } from "../api/generated/MinutePeriodBasis";
import type { MinuteSession } from "../api/generated/MinuteSession";
import type { PriceCompareBar } from "../api/generated/PriceCompareBar";
import type { PriceCompareTest } from "../api/generated/PriceCompareTest";
import type { PriceField } from "../api/generated/PriceField";
import type { QuoteTotalsMode } from "../api/generated/QuoteTotalsMode";
import type { QuoteWallBasis } from "../api/generated/QuoteWallBasis";
import type { QuoteWallSide } from "../api/generated/QuoteWallSide";
import type { QuoteWallTest } from "../api/generated/QuoteWallTest";
import type { RefetchMismatch } from "../api/generated/RefetchMismatch";
import type { RefetchStatus } from "../api/generated/RefetchStatus";
import type { Screen } from "../api/generated/Screen";
import type { ScreenRankBy } from "../api/generated/ScreenRankBy";
import type { ScreenerMinuteBasis } from "../api/generated/ScreenerMinuteBasis";
import type { ScreenerRow } from "../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../api/generated/ScreenerStatus";
import type { ScreenerUpdate } from "../api/generated/ScreenerUpdate";
import type { ScreenPeriod } from "../api/generated/ScreenPeriod";
import type { Side } from "../api/generated/Side";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { UpdatePhase } from "../api/generated/UpdatePhase";
import { KINDS } from "../chart/indicators/kinds";
import { customClaim, type CustomCondition } from "./customCondition";
import { DEFAULT_TRADING_HOURS, sessionSchedule, type TradingHours } from "./marketSession";
import { formatKstClockSeconds } from "./time";
import { MINUS } from "./format";
import { object, particle, subject } from "./josa";

export type MinuteScreenPeriod = "1m" | "3m" | "5m" | "10m" | "15m" | "30m" | "60m";
export type CalendarScreenPeriod = "D" | "W" | "M";

export type PastRangePreset = "6m" | "1y" | "2y";

export interface PastDateRange {
  readonly from: KstDate;
  readonly to: KstDate;
  readonly preset: PastRangePreset | null;
}

export const MINUTE_PERIODS: readonly MinuteScreenPeriod[] = ["1m", "3m", "5m", "10m", "15m", "30m", "60m"];
export const CALENDAR_PERIODS: readonly CalendarScreenPeriod[] = ["D", "W", "M"];

export const MINUTE_STEP: Record<MinuteScreenPeriod, number> = {
  "1m": 1,
  "3m": 3,
  "5m": 5,
  "10m": 10,
  "15m": 15,
  "30m": 30,
  "60m": 60,
};

export const MINUTE_REGULAR_BARS_PER_DAY: Record<MinuteScreenPeriod, number> = {
  "1m": 381,
  "3m": 128,
  "5m": 77,
  "10m": 39,
  "15m": 27,
  "30m": 14,
  "60m": 7,
};

const minuteRetentionOf = (period: MinuteScreenPeriod, days: number) => ({
  bars: days * MINUTE_REGULAR_BARS_PER_DAY[period],
  days,
});

export const MINUTE_RETENTION: Record<MinuteScreenPeriod, { readonly bars: number; readonly days: number }> = {
  "1m": minuteRetentionOf("1m", 2),
  "3m": minuteRetentionOf("3m", 6),
  "5m": minuteRetentionOf("5m", 10),
  "10m": minuteRetentionOf("10m", 20),
  "15m": minuteRetentionOf("15m", 29),
  "30m": minuteRetentionOf("30m", 56),
  "60m": minuteRetentionOf("60m", 111),
};

export const isMinutePeriod = (period: ScreenPeriod): period is MinuteScreenPeriod =>
  period !== "D" && period !== "W" && period !== "M";

export const MINUTE_UNCOVERED_EXCLUDES: readonly ExcludeKind[] = ["etf", "etn", "reit", "infrastructure", "mutual_fund"];

export const MINUTE_SESSION_LABEL: Record<MinuteSession, string> = {
  pre_open: "장 전",
  open: "장중",
  closing_auction: "종가 단일가 중",
  closed: "장 마감",
  holiday: "휴장",
};

export const PERIOD_NAME: Record<ScreenPeriod, string> = { "1m": "1분봉", "3m": "3분봉", "5m": "5분봉", "10m": "10분봉", "15m": "15분봉", "30m": "30분봉", "60m": "60분봉", D: "일봉", W: "주봉", M: "월봉" };
export const UNIT: Record<ScreenPeriod, string> = { "1m": "봉", "3m": "봉", "5m": "봉", "10m": "봉", "15m": "봉", "30m": "봉", "60m": "봉", D: "일", W: "주", M: "개월" };
const CURRENT_BAR: Record<ScreenPeriod, string> = { "1m": "현재 봉", "3m": "현재 봉", "5m": "현재 봉", "10m": "현재 봉", "15m": "현재 봉", "30m": "현재 봉", "60m": "현재 봉", D: "당일", W: "이번 주", M: "이번 달" };
export const PREV_BAR_COMPARE: Record<ScreenPeriod, string> = { "1m": "직전 봉 대비", "3m": "직전 봉 대비", "5m": "직전 봉 대비", "10m": "직전 봉 대비", "15m": "직전 봉 대비", "30m": "직전 봉 대비", "60m": "직전 봉 대비", D: "전일대비", W: "전주대비", M: "전월대비" };
export const FIELD_LABEL: Record<BarField, string> = { open: "시가", high: "고가", low: "저가", close: "종가", volume: "거래량", traded_value: "거래대금" };
export const NEW_HIGH_NAME: Record<BarField, string> = { open: "신고가", high: "신고가", low: "신고가", close: "신고가", volume: "신고거래량", traded_value: "신고거래대금" };
export const NEW_LOW_NAME: Record<BarField, string> = { open: "신저가", high: "신저가", low: "신저가", close: "신저가", volume: "신저거래량", traded_value: "신저거래대금" };
export const VALUE_RANGE_NAME: Record<"volume" | "traded_value", string> = { volume: "기간 내 거래량", traded_value: "기간 내 거래대금" };
export const VALUE_UNIT: Record<BarField, string> = { open: "원", high: "원", low: "원", close: "원", volume: "주", traded_value: "억 원" };

export type ConditionKind = Condition["kind"];

export const NO_CONDITIONS_SENTENCE = "조건 없음 · 대상 종목 전체";

export const KIND_LABEL: Record<ConditionKind, string> = {
  new_high: "신고가",
  new_low: "신저가",
  value_range: "값 범위",
  change: "등락률",
  price_compare: "주가 비교",
  near_extreme: "고점·저점 거리",
  surge: "거래 급증",
  volume_percent: "거래량 %",
  volume_pivot_breakout: "거래량 기준봉 고가 돌파",
  ma_position: "이평 위치",
  ma_alignment: "이평 배열",
  ma_cross: "이평 교차",
  rsi: "RSI",
  macd: "MACD",
  stochastic: "스토캐스틱",
  bollinger: "볼린저 밴드",
  ichimoku: "일목균형표",
  market_cap: "시가총액",
  program_net_buy: "프로그램 순매수",
  whale_net_buy: "고래 순매수",
  vi_triggered: "VI 발동 이력",
  rank: "순위",
  quote_wall: "호가벽 도달",
  quote_totals: "호가 총잔량 우위",
  quote_ratio: "호가비",
  custom_indicator: "내 지표",
};
export const RANK_LABEL: Record<ScreenRankBy, string> = { traded_value: "거래대금 순위", volume: "거래량 순위", gain: "상승률 순위", loss: "하락률 순위" };
export const RANK_TOOLTIP = "오늘 순위 · 대상 시장과 제외를 적용한 종목끼리 매깁니다";
export const QUOTE_WALL_SIDE_LABEL: Record<QuoteWallSide, string> = { ask: "매도벽", bid: "매수벽" };
export const QUOTE_WALL_BASIS_LABEL: Record<QuoteWallBasis, string> = { same: "같은 봉", previous: "직전 봉" };
export const QUOTE_WALL_TEST_LABEL: Record<QuoteWallTest, string> = { fresh_reach: "다가와 도달", reach: "도달", break: "돌파" };
export const QUOTE_TOTALS_MODE_LABEL: Record<QuoteTotalsMode, string> = {
  buy_dominant: "매수 우위",
  sell_dominant: "매도 우위",
  to_buy: "매도→매수 전환",
  to_sell: "매수→매도 전환",
};
export const MARKET_LABEL: Record<Market, string> = { kospi: "코스피", kosdaq: "코스닥" };
export const MA_METHOD_LABEL: Record<MaMethod, string> = { sma: "단순", ema: "지수" };
export const MA_ORDER_LABEL: Record<MaOrder, string> = { bullish: "정배열", bearish: "역배열" };
export const SIDE_LABEL: Record<Side, string> = { above: "위", below: "아래" };
export const DIRECTION_LABEL: Record<Direction, string> = { up: "위로", down: "아래로" };
export const EXTREME_LABEL: Record<Extreme, string> = { high: "최고가", low: "최저가" };
export const BAND_LABEL: Record<BollingerBand, string> = { upper: "상단", lower: "하단" };
export const PRICE_COMPARE_BAR_LABEL: Record<PriceCompareBar["kind"], string> = { same: "같은 봉", previous: "직전 봉", ago: "봉 전" };
export const PRICE_COMPARE_TEST_LABEL: Record<PriceCompareTest["kind"], string> = {
  above: "높은",
  at_least: "높거나 같은",
  below: "낮은",
  at_most: "낮거나 같은",
  equal: "같은",
  above_by: "이상 높은",
  below_by: "이상 낮은",
};
export type PercentTestKind = Extract<PriceCompareTest, { pct: number }>["kind"];
export const isPercentTest = (test: PriceCompareTest["kind"]): test is PercentTestKind => test === "above_by" || test === "below_by";
export const comparedParticle = (right: PriceField, test: PriceCompareTest["kind"]): string => (test === "equal" ? particle(FIELD_LABEL[right], "과", "와") : "보다");

export interface PriceComparePhrase {
  readonly left: PriceField;
  readonly right: PriceField;
  readonly bar: PriceCompareBar["kind"];
  readonly ago: string;
  readonly test: PriceCompareTest["kind"];
  readonly pct: string;
}

export function priceCompareClaim({ left, right, bar, ago, test, pct }: PriceComparePhrase): string {
  const against = bar === "ago" ? `${ago}${PRICE_COMPARE_BAR_LABEL.ago}` : PRICE_COMPARE_BAR_LABEL[bar];
  const difference = isPercentTest(test) ? `${pct}% ` : "";
  return `${subject(FIELD_LABEL[left])} ${against} ${FIELD_LABEL[right]}${comparedParticle(right, test)} ${difference}${PRICE_COMPARE_TEST_LABEL[test]}`;
}

export const EOK = 100_000_000;

type NonBarKind = "market_cap" | "program_net_buy" | "whale_net_buy" | "vi_triggered" | "rank";
const NON_BAR_KINDS: ReadonlySet<ConditionKind> = new Set<NonBarKind>(["market_cap", "program_net_buy", "whale_net_buy", "vi_triggered", "rank"]);
export type BarCondition = Exclude<Condition, { kind: NonBarKind }>;

export const isBarKind = (kind: ConditionKind): boolean => !NON_BAR_KINDS.has(kind);
export const isBarCondition = (condition: Condition): condition is BarCondition => !NON_BAR_KINDS.has(condition.kind);

const MINUTE_ONLY_KINDS: ReadonlySet<string> = new Set<ConditionKind>(["quote_wall", "quote_totals", "quote_ratio"]);
export const isMinuteOnlyKind = (kind: string): boolean => MINUTE_ONLY_KINDS.has(kind);

export const hasQuoteWallConditions = (screen: Pick<Screen, "conditions">): boolean =>
  screen.conditions.some((condition) => condition.kind === "quote_wall");

export const hasQuoteTotalsConditions = (screen: Pick<Screen, "conditions">): boolean =>
  screen.conditions.some((condition) => condition.kind === "quote_totals");

export const hasQuoteRatioConditions = (screen: Pick<Screen, "conditions">): boolean =>
  screen.conditions.some((condition) => condition.kind === "quote_ratio");

const holds = (matched: readonly number[] | undefined, index: number): boolean => matched === undefined || matched.includes(index);

export const screenPeriod = (screen: Screen, matched?: readonly number[]): ScreenPeriod =>
  screen.conditions.find((condition, index): condition is BarCondition => isBarCondition(condition) && holds(matched, index))?.period ?? "D";

export const firstMinutePeriod = (screen: Pick<Screen, "conditions">, matched?: readonly number[]): MinuteScreenPeriod | null => {
  for (const [index, condition] of screen.conditions.entries()) {
    if (isBarCondition(condition) && isMinutePeriod(condition.period) && holds(matched, index)) return condition.period;
  }
  return null;
};

export const hasMinuteConditions = (screen: Pick<Screen, "conditions">): boolean => firstMinutePeriod(screen) !== null;

export const hasCalendarConditions = (screen: Pick<Screen, "conditions">): boolean =>
  screen.conditions.some((condition) => isBarCondition(condition) && !isMinutePeriod(condition.period));

export function conditionNeededBars(condition: BarCondition): number {
  const base = (() => {
    switch (condition.kind) {
      case "new_high":
      case "new_low":
      case "near_extreme":
        return condition.n;
      case "value_range":
        return 1;
      case "change":
        return condition.back + 1;
      case "surge":
        return condition.n + 1;
      case "volume_percent":
        return 2;
      case "price_compare":
        return condition.bar.kind === "ago" ? condition.bar.bars + 1 : condition.bar.kind === "previous" ? 2 : 1;
      case "volume_pivot_breakout":
        return condition.n + (condition.streak ?? 1);
      case "ma_position":
        return condition.length;
      case "ma_alignment":
        return Math.max(1, ...condition.lengths);
      case "ma_cross":
        return condition.slow + 1;
      case "rsi":
        return condition.length + 1 + (condition.test.kind === "breakout" ? 1 : 0);
      case "macd":
        return Math.max(condition.fast, condition.slow) + condition.signal - 1 + (condition.test.kind === "vs_signal" ? 0 : 1);
      case "stochastic":
        return condition.k + condition.smooth + condition.d - 2 + (condition.test.kind === "cross" ? 1 : 0);
      case "bollinger":
        return condition.length + (condition.test.kind === "cross" ? 1 : 0);
      case "ichimoku": {
        const warmup = Math.max(condition.conversion, condition.base, condition.spanB);
        return warmup + Math.max(0, condition.displacement - 1) + (condition.test.kind === "cross" ? 1 : 0);
      }
      case "custom_indicator":
        return 1;
      case "quote_wall":
        return condition.basis === "previous" ? 2 : 1;
      case "quote_totals":
        return condition.mode === "to_buy" || condition.mode === "to_sell" ? 2 : 1;
      case "quote_ratio":
        return condition.test.kind === "breakout" ? (condition.streak ?? 1) + 1 : (condition.streak ?? 1);
    }
  })();
  return Math.max(1, base) + Math.max(0, condition.recentBars - 1);
}

export const EXCLUDE_LABEL: Record<ExcludeKind, string> = {
  etf: "ETF",
  preferred: "우선주",
  reit: "리츠",
  spac: "스팩",
  etn: "ETN",
  infrastructure: "인프라",
  mutual_fund: "뮤추얼펀드",
  managed: "관리종목",
  investment_caution_alert: "투자주의환기종목",
  investment_warning: "투자경고",
  investment_danger: "투자위험",
  investment_caution: "투자주의",
  short_term_overheated: "단기과열",
  trading_halted: "거래정지",
};
const EXCLUDE_ORDER = Object.keys(EXCLUDE_LABEL) as ExcludeKind[];
export const excludedInOrder = (exclude: readonly ExcludeKind[]): ExcludeKind[] => EXCLUDE_ORDER.filter((k) => exclude.includes(k));

const MARKET_ORDER = Object.keys(MARKET_LABEL) as Market[];
export const marketsInOrder = (markets: readonly Market[]): Market[] => MARKET_ORDER.filter((m) => markets.includes(m));

export const PHASE_LABEL: Record<UpdatePhase, string> = {
  symbols: "종목 목록 받기",
  recent: "최근 관측일 채우기",
  refetch: "수정 이력 다시 받기",
  backfill: "과거 이력 이어 받기",
};

export const PHASE_NOTE: Record<UpdatePhase, string> = {
  symbols: "종목 목록과 종목 상태를 새로 받습니다.",
  recent: "받는 동안에도 차트는 그대로 쓸 수 있습니다.",
  refetch: "기준가 차이가 큰 종목의 확정 이력을 다시 받습니다. 끝나면 바로 실행할 수 있습니다.",
  backfill: "지금도 실행할 수 있고, 아직 덜 찬 과거는 이력 부족으로 빠집니다.",
};

export const PUBLIC_UPDATE_TOOLTIP = "공용 서버에서는 운영자가 업데이트합니다";

export const progressPercent = ({ done, total }: ScreenerUpdate): number => (total > 0 ? Math.floor((done * 100) / total) : 0);

export const progressText = (update: ScreenerUpdate): string =>
  update.phase === "symbols" ? `${progressPercent(update)}%` : `${count(update.done)}/${count(update.total)}종목`;

export const progressLabel = (update: ScreenerUpdate): string =>
  update.phase === "symbols" ? progressText(update) : `${progressPercent(update)}% · ${progressText(update)}`;

export function formatMismatchSample(mismatches: readonly RefetchMismatch[], total: number): string {
  const shown = mismatches.slice(0, 3).map((item) => `${item.symbol} ${item.name}`);
  const rest = total - shown.length;
  if (shown.length === 0) return `${count(total)}종목`;
  return rest > 0 ? `${shown.join(", ")} 외 ${count(rest)}종목` : shown.join(", ");
}

export function formatPendingSample(sample: readonly SymbolCode[], total: number): string {
  if (sample.length === 0) return `${count(total)}종목`;
  const joined = sample.join(", ");
  return total > sample.length ? `${joined} 등` : joined;
}

export const EMPTY_REFETCH_STATUS: RefetchStatus = {
  pendingCount: 0,
  pendingSample: [],
  fullRefetchPending: false,
  autoRetryAt: null,
  persistentMismatches: [],
  persistentMismatchCount: 0,
};

const count = (n: number) => n.toLocaleString("ko-KR");
const decimal = (n: number) => n.toLocaleString("ko-KR", { maximumFractionDigits: 8 });
const signedPercent = (n: number) => `${n > 0 ? "+" : n < 0 ? MINUS : ""}${decimal(Math.abs(n))}%`;
const won = (n: number) => `${decimal(n)}원`;
const millionWon = (n: number) => `${n < 0 ? MINUS : ""}${decimal(Math.abs(n))}백만 원`;
const eokWon = (n: number) => `${decimal(n / EOK)}억 원`;
const VALUE_TEXT: Record<BarField, (n: number) => string> = {
  open: won,
  high: won,
  low: won,
  close: won,
  volume: (n) => `${decimal(n)}주`,
  traded_value: eokWon,
};

const copula = (word: string) => `${word}${particle(word, "이다", "다")}`;

function range(min: Bound, max: Bound, text: (n: number) => string): string {
  const ends = [min === null ? null : `${text(min)} 이상`, max === null ? null : `${text(max)} 이하`];
  return ends.filter((end) => end !== null).join(" ");
}

type Claim = { state: string } | { event: string };
type PriceCompareCondition = Extract<Condition, { kind: "price_compare" }>;

const storedPriceClaim = ({ left, right, bar, test }: PriceCompareCondition): string =>
  priceCompareClaim({ left, right, bar: bar.kind, ago: bar.kind === "ago" ? count(bar.bars) : "", test: test.kind, pct: "pct" in test ? decimal(test.pct) : "" });

const maName = (method: MaMethod) => (method === "sma" ? "이동평균" : "지수 이동평균");
const settings = (...values: number[]) => `(${values.map(decimal).join("·")})`;
const ICHIMOKU_DEFAULT = KINDS.ichimoku.defaults;

function claimOf(condition: Exclude<BarCondition, CustomCondition | PriceCompareCondition>): Claim {
  const bars = (n: number) => `${count(n)}${UNIT[condition.period]}`;
  switch (condition.kind) {
    case "new_high":
      return { state: `${subject(FIELD_LABEL[condition.field])} ${bars(condition.n)} ${NEW_HIGH_NAME[condition.field]}` };
    case "new_low":
      return { state: `${subject(FIELD_LABEL[condition.field])} ${bars(condition.n)} ${NEW_LOW_NAME[condition.field]}` };
    case "value_range":
      return { state: `${subject(FIELD_LABEL[condition.field])} ${range(condition.min, condition.max, VALUE_TEXT[condition.field])}` };
    case "change":
      return { state: `${subject("종가")} ${bars(condition.back)} 전보다 ${range(condition.minPct, condition.maxPct, signedPercent)}` };
    case "near_extreme":
      return { state: `${subject("종가")} ${bars(condition.n)} ${EXTREME_LABEL[condition.extreme]}에서 ${decimal(condition.withinPct)}% 안` };
    case "surge":
      return { state: `${subject(FIELD_LABEL[condition.field])} 직전 ${bars(condition.n)} 평균의 ${decimal(condition.times)}배 이상` };
    case "volume_percent":
      return { state: `${PREV_BAR_COMPARE[condition.period]} 거래량 ${decimal(condition.minPct)}% 이상` };
    case "volume_pivot_breakout": {
      const breakout = condition.streak !== undefined ? `${count(condition.streak)}봉 연속 돌파` : "돌파";
      const extras: string[] = [];
      if (condition.within !== undefined) extras.push(`첫 돌파는 기준봉 뒤 ${count(condition.within)}봉 안`);
      if (condition.closeVsPivotMinPct !== undefined || condition.closeVsPivotMaxPct !== undefined) {
        const min = condition.closeVsPivotMinPct;
        const max = condition.closeVsPivotMaxPct;
        if (min !== undefined && max !== undefined) extras.push(`종가가 기준봉 고가의 ${decimal(min)}~${decimal(max)}% 위`);
        else if (min !== undefined) extras.push(`종가가 기준봉 고가의 ${decimal(min)}% 이상 위`);
        else if (max !== undefined) extras.push(`종가가 기준봉 고가의 ${decimal(max)}% 이하 위`);
      }
      const head = `${subject("고가")} 직전 ${bars(condition.n)} 중 거래량이 가장 많은 봉의 고가를 ${breakout}`;
      if (extras.length === 0) return { event: head };
      return { state: `${head}하고, ${extras.join(", ")}` };
    }
    case "ma_position":
      return { state: `${subject(FIELD_LABEL[condition.field])} ${bars(condition.length)} ${maName(condition.method)} ${SIDE_LABEL[condition.side]}` };
    case "ma_alignment": {
      const lines = `${condition.lengths.map(count).join("·")}${UNIT[condition.period]} ${maName(condition.method)}`;
      return { state: `${subject(lines)} ${MA_ORDER_LABEL[condition.order]}` };
    }
    case "ma_cross": {
      const line = (length: number) => (condition.method === "sma" ? `${bars(length)}선` : `${bars(length)} ${maName(condition.method)}`);
      const fast = condition.fast === null ? "종가" : line(condition.fast);
      return { event: `${subject(fast)} ${object(line(condition.slow))} ${DIRECTION_LABEL[condition.direction]} 교차` };
    }
    case "rsi": {
      const rsi = `RSI${settings(condition.length)}`;
      const { test } = condition;
      if (test.kind === "range") return { state: `${subject(rsi)} ${range(test.min, test.max, decimal)}` };
      return { event: `${subject(rsi)} ${object(decimal(test.value))} ${DIRECTION_LABEL[test.direction]} 돌파` };
    }
    case "macd": {
      const macd = subject(`MACD${settings(condition.fast, condition.slow, condition.signal)}`);
      const { test } = condition;
      if (test.kind === "signal_cross") return { event: `${macd} 시그널을 ${DIRECTION_LABEL[test.direction]} 교차` };
      if (test.kind === "zero_breakout") return { event: `${macd} 0선을 ${DIRECTION_LABEL[test.direction]} 돌파` };
      return { state: `${macd} 시그널 ${SIDE_LABEL[test.side]}` };
    }
    case "stochastic": {
      const k = subject(`스토캐스틱${settings(condition.k, condition.d, condition.smooth)} %K`);
      const { test } = condition;
      if (test.kind === "cross") return { event: `${k} %D를 ${DIRECTION_LABEL[test.direction]} 교차` };
      return { state: `${k} ${range(test.min, test.max, decimal)}` };
    }
    case "bollinger": {
      const band = `볼린저 밴드${settings(condition.length, condition.k)}`;
      const { test } = condition;
      if (test.kind === "outside") return { state: `${subject("종가")} ${band} ${test.side === "above" ? "상단 위" : "하단 아래"}` };
      return { event: `${subject("종가")} ${object(`${band} ${BAND_LABEL[test.band]}`)} ${DIRECTION_LABEL[test.direction]} 교차` };
    }
    case "ichimoku": {
      const { conversion, base, spanB, displacement, test } = condition;
      const chartDefault =
        conversion === ICHIMOKU_DEFAULT.conversion && base === ICHIMOKU_DEFAULT.base && spanB === ICHIMOKU_DEFAULT.spanB && displacement === ICHIMOKU_DEFAULT.displacement;
      const ichimoku = chartDefault ? "일목" : `일목${settings(conversion, base, spanB, displacement)}`;
      if (test.kind === "cloud") return { state: `${subject("종가")} ${ichimoku} 구름 ${SIDE_LABEL[test.side]}` };
      return { event: `${ichimoku} ${subject("전환선")} 기준선을 ${DIRECTION_LABEL[test.direction]} 교차` };
    }
    case "quote_wall": {
      const price = condition.side === "ask" ? "고가" : "저가";
      const wallLabel = condition.side === "ask" ? "매도 최대 잔량 가격" : "매수 최대 잔량 가격";
      const minFilter = condition.minWallWon !== null ? `(${eokWon(condition.minWallWon)} 이상)` : "";
      const target = `${condition.basis === "previous" ? "직전 봉 " : ""}${wallLabel}${minFilter}`;
      if (condition.test === "break") return { event: `${subject(price)} ${object(target)} 돌파` };
      if (condition.test === "reach") return { event: `${subject(price)} ${target}에 도달` };
      return { event: `${subject(price)} ${target}에 다가와 도달` };
    }
    case "quote_totals": {
      const qualifiers = [
        condition.minRatio !== null ? `${decimal(condition.minRatio)}배 이상` : null,
        condition.minTotalWon !== null ? `총잔량 ${eokWon(condition.minTotalWon)} 이상` : null,
      ].filter((part): part is string => part !== null);
      const detail = qualifiers.length > 0 ? `(${qualifiers.join(" · ")})` : "";
      switch (condition.mode) {
        case "buy_dominant":
          return { state: `호가 총잔량이 매수 우위${detail}` };
        case "sell_dominant":
          return { state: `호가 총잔량이 매도 우위${detail}` };
        case "to_buy":
          return { event: `호가 총잔량이 매도 우위에서 매수 우위${detail}로 전환` };
        case "to_sell":
          return { event: `호가 총잔량이 매수 우위에서 매도 우위${detail}로 전환` };
      }
    }
    case "quote_ratio": {
      const total = condition.minTotalWon !== null ? `(총잔량 ${eokWon(condition.minTotalWon)} 이상)` : "";
      const { test, streak } = condition;
      if (test.kind === "range") {
        const base = `호가비가 ${range(test.min, test.max, (n) => `${decimal(n)}배`)}`;
        if (streak !== undefined) {
          return { event: `${base}인 상태를 ${count(streak)}봉 이상 연속 유지${total}` };
        }
        return { state: `${base}${total}` };
      }
      const base = `호가비가 ${decimal(test.value)}배를 ${DIRECTION_LABEL[test.direction]} 돌파`;
      if (streak !== undefined) {
        return { event: `${base}한 뒤 ${count(streak)}봉 이상 연속 유지${total}` };
      }
      return { event: `${base}${total}` };
    }
  }
}

export function conditionSentence(condition: Condition): string {
  if (condition.kind === "market_cap") return `시가총액이 ${copula(range(condition.min, condition.max, eokWon))}`;
  if (condition.kind === "program_net_buy") return `최근 ${count(condition.days)}일 프로그램 순매수가 ${copula(range(condition.minMillionWon, condition.maxMillionWon, millionWon))}`;
  if (condition.kind === "whale_net_buy") return `최근 ${count(condition.days)}일 고래 순매수가 ${copula(range(condition.minMillionWon, condition.maxMillionWon, millionWon))}`;
  if (condition.kind === "rank") return `${RANK_LABEL[condition.by]} ${count(condition.within)}위 안이다`;
  if (condition.kind === "vi_triggered") return `최근 ${count(condition.days)}일 VI 발동이 ${count(condition.minCount)}회 이상이다`;
  if (condition.kind === "custom_indicator") return `${PERIOD_NAME[condition.period]} 최근 ${count(condition.recentBars)}봉 이내에 ${customClaim(condition)} 봉이 있다`;
  if (condition.kind === "price_compare") return `${PERIOD_NAME[condition.period]} 최근 ${count(condition.recentBars)}봉 이내에 ${storedPriceClaim(condition)} 봉이 있다`;
  const claim = claimOf(condition);
  const { period, recentBars } = condition;
  return `${PERIOD_NAME[period]} 최근 ${count(recentBars)}${UNIT[period]} 이내 ${"state" in claim ? `${claim.state}인` : `${claim.event}한`} 봉이 있다`;
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"] as const;
const DAY_MS = 86_400_000;
const utcOf = (day: KstDate) => new Date(`${day}T00:00:00Z`);
const isoOf = (date: Date): KstDate => date.toISOString().slice(0, 10);
const sameYear = (a: KstDate, b: KstDate) => a.slice(0, 4) === b.slice(0, 4);

const KST_OFFSET_MS = 9 * 3_600_000;

export function kstDateFromUnix(unixSeconds: UnixSeconds): KstDate {
  return new Date(unixSeconds * 1000 + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatKstHm(unixSeconds: UnixSeconds): string {
  return new Date(unixSeconds * 1000 + KST_OFFSET_MS).toISOString().slice(11, 16);
}

export function formatMinuteStamp(unixSeconds: UnixSeconds, asOf: KstDate): { text: string; sameDay: boolean } {
  const day = kstDateFromUnix(unixSeconds);
  const hm = formatKstHm(unixSeconds);
  if (day === asOf) return { text: hm, sameDay: true };
  const datePart = sameYear(day, asOf) ? day.slice(5).replace("-", "/") : day.replaceAll("-", "/");
  return { text: `${datePart} ${hm}`, sameDay: false };
}

export function minutePeriodBadge(item: MinutePeriodBasis, session: MinuteSession, asOf: KstDate): string {
  const { text } = formatMinuteStamp(item.barStart, asOf);
  const name = PERIOD_NAME[item.period];
  if (session === "pre_open" || session === "closed" || session === "holiday") return `${name} ${text} 기준`;
  return item.confirmed ? `${name} ${text} 확정` : `${name} ${text} 진행 중`;
}

export function quoteWatermarkBadge(watermark: UnixSeconds, asOf: KstDate): string {
  return `호가 기준 ${formatMinuteStamp(watermark, asOf).text}까지`;
}

export interface NextMinuteConfirm {
  readonly period: MinuteScreenPeriod;
  readonly barStart: UnixSeconds;
  readonly confirmAtMs: number;
}

const CONFIRM_MARGIN_SEC = 10;

function nextRegularMinuteStart(startMin: number, step: number, hours: TradingHours): number | null {
  const nextMin = startMin + step;
  if (nextMin * 60 < sessionSchedule(hours).closingAuctionStart) return nextMin;
  const closingBucket = hours.closeMinute - (hours.closeMinute % step);
  return startMin < closingBucket ? closingBucket : null;
}

export function nextMinuteConfirm(
  basis: ScreenerMinuteBasis,
  asOf: KstDate,
  mode: MinuteBarMode,
  collectedAtSec?: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): NextMinuteConfirm | null {
  if (mode !== "confirmed") return null;
  const allowClosedPending = basis.session === "closed" && collectedAtSec !== undefined;
  if (basis.session !== "open" && basis.session !== "closing_auction" && !allowClosedPending) return null;
  const todayMidnightSec = Math.floor(Date.parse(`${asOf}T00:00:00+09:00`) / 1000);
  let earliest: NextMinuteConfirm | null = null;
  for (const item of basis.periods) {
    if (!item.confirmed || !isMinutePeriod(item.period)) continue;
    const step = MINUTE_STEP[item.period];
    const nextMin =
      item.barStart < todayMidnightSec
        ? hours.openMinute
        : nextRegularMinuteStart(Math.floor((item.barStart - todayMidnightSec) / 60), step, hours);
    if (nextMin === null) continue;
    const endMin = Math.min(nextMin + step, sessionSchedule(hours).closeMinuteEnd / 60);
    const confirmSec = todayMidnightSec + endMin * 60 + CONFIRM_MARGIN_SEC;
    if (allowClosedPending && collectedAtSec >= confirmSec) continue;
    const candidate: NextMinuteConfirm = {
      period: item.period,
      barStart: todayMidnightSec + nextMin * 60,
      confirmAtMs: confirmSec * 1000,
    };
    if (earliest === null || candidate.confirmAtMs < earliest.confirmAtMs) earliest = candidate;
  }
  return earliest;
}

export function dayLabel(day: KstDate, reference: KstDate): string {
  return `${sameYear(day, reference) ? day.slice(5) : day}(${WEEKDAY[utcOf(day).getUTCDay()]})`;
}

function bucketStart(period: ScreenPeriod, day: KstDate): KstDate {
  if (period === "W") {
    const date = utcOf(day);
    return isoOf(new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY_MS));
  }
  if (period === "M") return `${day.slice(0, 7)}-01`;
  return day;
}

export interface MatchedDateText {
  text: string;
  current: boolean;
}

export type MatchedBar = Pick<ScreenerRow, "matchedDate" | "matchedAt" | "matchedConditions">;

export function matchedDateText(screen: Screen, { matchedDate, matchedAt, matchedConditions }: MatchedBar, asOf: KstDate): MatchedDateText {
  if (matchedAt !== undefined && matchedAt !== null) {
    const { text, sameDay } = formatMinuteStamp(matchedAt, asOf);
    return { text, current: sameDay };
  }
  const period = screenPeriod(screen, matchedConditions);
  if (bucketStart(period, matchedDate) === bucketStart(period, asOf)) return { text: CURRENT_BAR[period], current: true };
  const shown = sameYear(matchedDate, asOf) ? matchedDate.slice(5) : matchedDate;
  if (period === "W") return { text: `${shown} 주`, current: false };
  if (period === "M") {
    const month = `${Number(matchedDate.slice(5, 7))}월`;
    return { text: sameYear(matchedDate, asOf) ? month : `${matchedDate.slice(0, 4)}년 ${month}`, current: false };
  }
  return { text: shown, current: false };
}

export type RankColumn = "rankTradedValue" | "rankVolume" | "rankGain" | "rankLoss";

export const RANK_COLUMN: Record<ScreenRankBy, RankColumn> = { traded_value: "rankTradedValue", volume: "rankVolume", gain: "rankGain", loss: "rankLoss" };
const RANK_COLUMN_BY: Record<RankColumn, ScreenRankBy> = { rankTradedValue: "traded_value", rankVolume: "volume", rankGain: "gain", rankLoss: "loss" };
export const isRankColumn = (column: string): column is RankColumn => Object.hasOwn(RANK_COLUMN_BY, column);
export const rankOf = (row: ScreenerRow, column: RankColumn): number | undefined => row.ranks?.[RANK_COLUMN_BY[column]];

export type ResultSortKey = "name" | "close" | "changeRate" | "tradedMillionWon" | "matchedDate" | "programNetMillionWon" | "whaleNetMillionWon" | "viCount" | RankColumn;

export type ScreenerExtraColumn = "tradedMillionWon" | "programNetMillionWon" | "whaleNetMillionWon" | "viCount" | "matchedDate" | RankColumn;

export const SCREENER_EXTRA_COLUMNS: readonly ScreenerExtraColumn[] = [
  "rankTradedValue",
  "rankVolume",
  "rankGain",
  "rankLoss",
  "tradedMillionWon",
  "programNetMillionWon",
  "whaleNetMillionWon",
  "viCount",
  "matchedDate",
];

export const SCREENER_COLUMN_LABEL: Record<ScreenerExtraColumn, string> = {
  tradedMillionWon: "거래대금",
  programNetMillionWon: "프로그램",
  whaleNetMillionWon: "고래",
  viCount: "VI",
  matchedDate: "매칭일",
  rankTradedValue: RANK_LABEL.traded_value,
  rankVolume: RANK_LABEL.volume,
  rankGain: RANK_LABEL.gain,
  rankLoss: RANK_LABEL.loss,
};

export interface ScreenerQuickPreset {
  readonly id: string;
  readonly label: string;
  readonly screen: Omit<Screen, "id">;
}

export const SCREENER_QUICK_PRESETS: readonly ScreenerQuickPreset[] = [
  {
    id: "new-high-60",
    label: "60일 신고가",
    screen: {
      name: "고가 60일 신고가",
      markets: [],
      exclude: ["etf", "spac", "managed", "trading_halted"],
      conditions: [{ kind: "new_high", period: "D", recentBars: 5, field: "high", n: 60 }],
    },
  },
  {
    id: "volume-surge",
    label: "거래 급증",
    screen: {
      name: "거래량 급증 + 100억",
      markets: [],
      exclude: ["etf", "spac", "managed", "trading_halted"],
      conditions: [
        { kind: "surge", period: "D", recentBars: 3, field: "volume", n: 20, times: 3 },
        { kind: "value_range", period: "D", recentBars: 1, field: "traded_value", min: 10_000_000_000, max: null },
      ],
    },
  },
  {
    id: "program-buy",
    label: "프로그램 순매수",
    screen: {
      name: "프로그램 순매수 10억+",
      markets: [],
      exclude: ["etf", "spac", "managed", "trading_halted"],
      conditions: [
        { kind: "program_net_buy", days: 5, minMillionWon: 1000, maxMillionWon: null },
        { kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 },
      ],
    },
  },
  {
    id: "ma-bullish",
    label: "이평 정배열",
    screen: {
      name: "정배열 + 시총 3000억",
      markets: [],
      exclude: ["etf", "spac", "managed", "trading_halted"],
      conditions: [
        { kind: "ma_alignment", period: "D", recentBars: 1, method: "sma", lengths: [5, 20, 60], order: "bullish" },
        { kind: "market_cap", min: 300_000_000_000, max: null },
      ],
    },
  },
];

export interface ResultSort {
  key: ResultSortKey;
  descending: boolean;
}

export const DEFAULT_SORT: ResultSort = { key: "matchedDate", descending: true };

const FIRST_DESCENDING: Record<ResultSortKey, boolean> = {
  name: false,
  close: true,
  changeRate: true,
  tradedMillionWon: true,
  matchedDate: true,
  programNetMillionWon: true,
  whaleNetMillionWon: true,
  viCount: true,
  rankTradedValue: false,
  rankVolume: false,
  rankGain: false,
  rankLoss: false,
};

export const nextSort = (sort: ResultSort, key: ResultSortKey): ResultSort =>
  sort.key === key ? { key, descending: !sort.descending } : { key, descending: FIRST_DESCENDING[key] };

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const matchedDay = ({ matchedAt, matchedDate }: ScreenerRow): KstDate => (matchedAt === undefined ? matchedDate : kstDateFromUnix(matchedAt));

const COMPARE: Record<ResultSortKey, (a: ScreenerRow, b: ScreenerRow) => number> = {
  name: (a, b) => a.name.localeCompare(b.name, "ko"),
  close: (a, b) => a.close - b.close,
  changeRate: (a, b) => (a.changeRate ?? 0) - (b.changeRate ?? 0),
  tradedMillionWon: (a, b) => (a.tradedMillionWon ?? 0) - (b.tradedMillionWon ?? 0),
  matchedDate: (a, b) => byText(matchedDay(a), matchedDay(b)) || (a.matchedAt ?? 0) - (b.matchedAt ?? 0) || byText(a.matchedDate, b.matchedDate),
  programNetMillionWon: (a, b) => (a.programNetMillionWon ?? 0) - (b.programNetMillionWon ?? 0),
  whaleNetMillionWon: (a, b) => (a.whaleNetMillionWon ?? 0) - (b.whaleNetMillionWon ?? 0),
  viCount: (a, b) => (a.viCount ?? 0) - (b.viCount ?? 0),
  rankTradedValue: (a, b) => (rankOf(a, "rankTradedValue") ?? 0) - (rankOf(b, "rankTradedValue") ?? 0),
  rankVolume: (a, b) => (rankOf(a, "rankVolume") ?? 0) - (rankOf(b, "rankVolume") ?? 0),
  rankGain: (a, b) => (rankOf(a, "rankGain") ?? 0) - (rankOf(b, "rankGain") ?? 0),
  rankLoss: (a, b) => (rankOf(a, "rankLoss") ?? 0) - (rankOf(b, "rankLoss") ?? 0),
};

const isMissing = (row: ScreenerRow, key: ResultSortKey): boolean => {
  if (key === "changeRate") return row.changeRate === null;
  if (key === "tradedMillionWon") return row.tradedMillionWon === undefined;
  if (key === "programNetMillionWon") return row.programNetMillionWon === undefined;
  if (key === "whaleNetMillionWon") return row.whaleNetMillionWon === undefined;
  if (key === "viCount") return row.viCount === undefined;
  if (isRankColumn(key)) return rankOf(row, key) === undefined;
  return false;
};

export function sortRows(rows: readonly ScreenerRow[], { key, descending }: ResultSort): ScreenerRow[] {
  const sign = descending ? -1 : 1;
  const unknownLast = (a: ScreenerRow, b: ScreenerRow) => Number(isMissing(a, key)) - Number(isMissing(b, key));
  return [...rows].sort((a, b) => unknownLast(a, b) || sign * COMPARE[key](a, b) || byText(a.symbol, b.symbol));
}

export type RunBlock = "empty" | "missing_day" | "updating" | "refetching" | "refetch_pending";

export const isUpdating = (status: ScreenerStatus | undefined): boolean => !!status?.update && status.update.error === null;

export const hasPendingRefetch = (status: ScreenerStatus): boolean =>
  status.refetch.fullRefetchPending || status.refetch.pendingCount > 0;

export function runBlock(status: ScreenerStatus): RunBlock | null {
  if (isUpdating(status)) {
    const update = status.update;
    if (update?.phase === "recent") return "updating";
    if (update?.phase === "refetch" || update?.full || hasPendingRefetch(status)) return "refetching";
  }
  if (hasPendingRefetch(status)) return "refetch_pending";
  if (status.lastDay === null) return "empty";
  if (status.needDay !== null && status.lastDay < status.needDay) return "missing_day";
  return null;
}

export type UpdateBandKind = "running" | "stopped" | "empty" | "missing_day" | "refetch_pending";

export function updateBandKind(status: ScreenerStatus): UpdateBandKind | null {
  if (status.update) return status.update.error === null ? "running" : "stopped";
  const block = runBlock(status);
  return block === "empty" || block === "missing_day" || block === "refetch_pending" ? block : null;
}

export const showsUpdateBand = (status: ScreenerStatus): boolean => updateBandKind(status) !== null;

const CLOSE_MS = 20 * 3_600_000;
const SETTLE_MS = 5_000;

export function msUntilStatusTurns(now: number): number {
  const sinceMidnight = (now + KST_OFFSET_MS) % DAY_MS;
  return (sinceMidnight < CLOSE_MS ? CLOSE_MS : DAY_MS) - sinceMidnight + SETTLE_MS;
}

export const todayConfirmed = ({ todayAvailable, lastDay, needDay }: ScreenerStatus): boolean =>
  todayAvailable || (lastDay !== null && needDay !== null && lastDay > needDay);

export type UpdateRetry = { kind: "operator" } | { kind: "ready"; note: string } | { kind: "waiting"; opensAt: UnixSeconds; from: string; note: string };

const endOfSecond = (retryAt: UnixSeconds): UnixSeconds => retryAt + 1;

export function updateRetry({ retryAt, manualActionRequired }: ApiErrorBody, serverNow: number): UpdateRetry {
  if (manualActionRequired) return { kind: "operator" };
  const opensAt = retryAt === null ? null : endOfSecond(retryAt);
  if (opensAt !== null && opensAt * 1000 > serverNow) {
    const from = `${formatKstClockSeconds(opensAt)}부터`;
    return { kind: "waiting", opensAt, from, note: `${from} 다시 시도할 수 있습니다.` };
  }
  return { kind: "ready", note: "다시 시도하면 남은 것만 받습니다." };
}
