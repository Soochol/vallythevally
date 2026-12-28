import type { BarField } from "../../api/generated/BarField";
import type { BollingerBand } from "../../api/generated/BollingerBand";
import type { Bound } from "../../api/generated/Bound";
import type { Condition } from "../../api/generated/Condition";
import type { Direction } from "../../api/generated/Direction";
import type { ExcludeKind } from "../../api/generated/ExcludeKind";
import type { Extreme } from "../../api/generated/Extreme";
import type { IndicatorCompare } from "../../api/generated/IndicatorCompare";
import type { IndicatorOutput } from "../../api/generated/IndicatorOutput";
import type { IndicatorTest } from "../../api/generated/IndicatorTest";
import type { MaMethod } from "../../api/generated/MaMethod";
import type { MaOrder } from "../../api/generated/MaOrder";
import type { MacdTest } from "../../api/generated/MacdTest";
import type { Market } from "../../api/generated/Market";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { PriceCompareBar } from "../../api/generated/PriceCompareBar";
import type { PriceCompareTest } from "../../api/generated/PriceCompareTest";
import type { PriceField } from "../../api/generated/PriceField";
import type { QuoteRatioTest } from "../../api/generated/QuoteRatioTest";
import type { QuoteTotalsMode } from "../../api/generated/QuoteTotalsMode";
import type { QuoteWallBasis } from "../../api/generated/QuoteWallBasis";
import type { QuoteWallSide } from "../../api/generated/QuoteWallSide";
import type { QuoteWallTest } from "../../api/generated/QuoteWallTest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import type { ScreenRankBy } from "../../api/generated/ScreenRankBy";
import type { Side } from "../../api/generated/Side";
import type { SurgeField } from "../../api/generated/SurgeField";
import { customParamKey } from "../../chart/indicators/custom";
import { KINDS } from "../../chart/indicators/kinds";
import { conditionHold, type CustomCondition, type CustomContext, defaultChoice, plainReason } from "../../lib/customCondition";
import type { ScriptChoice, ScriptSpan, ScriptVerdict } from "../../wasm/script/script.js";
import { clausesOf, type DropSpot, droppedLine, duplicatedLine, type Join, joinedAbove, movedLine, orPositions, removedLine, withClauses } from "./clauses";
import { type BarCondition, type ConditionKind, conditionNeededBars, excludedInOrder, hasMinuteConditions, isBarCondition, isBarKind, isMinuteOnlyKind, isMinutePeriod, isPercentTest, MINUTE_REGULAR_BARS_PER_DAY, MINUTE_RETENTION, PERIOD_NAME, UNIT } from "../../lib/screener";

const MAX_SCREENS = 50;
const MAX_SCREEN_NAME = 40;
export const MAX_CONDITIONS = 10;
const MAX_BARS = 4_294_967_295;
const MAX_INDICATOR_LENGTH = 65_535;
const MAX_MICRO_DAYS = 60;
export const MIN_MA_LINES = 2;
export const MAX_MA_LINES = 5;
const EOK_PLACES = 8;

export type CloseOrMa = "close" | "ma";

export type KindFields =
  | { kind: "new_high"; field: BarField; n: string }
  | { kind: "new_low"; field: BarField; n: string }
  | { kind: "value_range"; field: BarField; min: string; max: string }
  | { kind: "change"; back: string; minPct: string; maxPct: string }
  | { kind: "near_extreme"; extreme: Extreme; n: string; withinPct: string }
  | { kind: "price_compare"; left: PriceField; bar: PriceCompareBar["kind"]; ago: string; right: PriceField; test: PriceCompareTest["kind"]; pct: string }
  | { kind: "surge"; field: SurgeField; n: string; times: string }
  | { kind: "volume_percent"; minPct: string }
  | { kind: "volume_pivot_breakout"; n: string; streak?: string; within?: string; closeMinPct?: string; closeMaxPct?: string }
  | { kind: "ma_position"; field: PriceField; method: MaMethod; length: string; side: Side }
  | { kind: "ma_alignment"; method: MaMethod; lengths: readonly string[]; order: MaOrder }
  | { kind: "ma_cross"; method: MaMethod; fastLine: CloseOrMa; fast: string; slow: string; direction: Direction }
  | { kind: "rsi"; length: string; test: "range" | "breakout"; min: string; max: string; value: string; direction: Direction }
  | { kind: "macd"; fast: string; slow: string; signal: string; test: MacdTest["kind"]; direction: Direction; side: Side }
  | { kind: "stochastic"; k: string; d: string; smooth: string; test: "cross" | "range"; direction: Direction; min: string; max: string }
  | { kind: "bollinger"; length: string; k: string; test: "outside" | "cross"; side: Side; band: BollingerBand; direction: Direction }
  | { kind: "ichimoku"; conversion: string; base: string; spanB: string; displacement: string; test: "cloud" | "cross"; side: Side; direction: Direction }
  | { kind: "market_cap"; min: string; max: string }
  | { kind: "program_net_buy"; days: string; minMillionWon: string; maxMillionWon: string }
  | { kind: "whale_net_buy"; days: string; minMillionWon: string; maxMillionWon: string }
  | { kind: "vi_triggered"; days: string; minCount: string }
  | { kind: "rank"; by: ScreenRankBy; within: string }
  | { kind: "quote_wall"; side: QuoteWallSide; basis: QuoteWallBasis; test: QuoteWallTest; minWallEnabled: boolean; minWallEok: string }
  | { kind: "quote_totals"; mode: QuoteTotalsMode; minRatioEnabled: boolean; minRatio: string; minTotalEnabled: boolean; minTotalEok: string }
  | { kind: "quote_ratio"; test: "range" | "breakout"; min: string; max: string; value: string; direction: Direction; streakEnabled: boolean; streak: string; minTotalEnabled: boolean; minTotalEok: string }
  | { kind: "custom_indicator"; indicatorId: string; output: IndicatorOutput; op: "holds" | IndicatorCompare; against: DraftOperand; params: Readonly<Record<string, string>>; copiedFrom?: Condition };

export type DraftOperand = { kind: "value"; value: string } | { kind: "output"; output: IndicatorOutput };

type FieldsOf<K extends ConditionKind> = Extract<KindFields, { kind: K }>;

export type ConditionDraft = { key: number; period: ScreenPeriod; recentBars: string } & KindFields;
export type CustomDraft = Extract<ConditionDraft, { kind: "custom_indicator" }>;

export interface ScreenDraft {
  name: string;
  conditions: readonly ConditionDraft[];
  markets: readonly Market[];
  exclude: readonly ExcludeKind[];
  minuteBars?: MinuteBarMode;
  joined?: readonly number[];
}

function draftHasMinuteConditions(conditions: readonly ConditionDraft[]): boolean {
  return conditions.some((line) => isBarKind(line.kind) && isMinutePeriod(line.period));
}

export function normalizeMinuteBars(draft: ScreenDraft): ScreenDraft {
  if (draft.minuteBars === undefined || draftHasMinuteConditions(draft.conditions)) return draft;
  const { minuteBars: _dropped, ...rest } = draft;
  return rest;
}

export const draftMinuteBars = (draft: ScreenDraft): MinuteBarMode => draft.minuteBars ?? "confirmed";

export function setMinuteBars(draft: ScreenDraft, mode: MinuteBarMode): ScreenDraft {
  if (mode === "confirmed" || !draftHasMinuteConditions(draft.conditions)) {
    const { minuteBars: _dropped, ...rest } = draft;
    return rest;
  }
  return { ...draft, minuteBars: "current" };
}

export type FieldKey =
  | "recentBars"
  | "n"
  | "min"
  | "max"
  | "back"
  | "minPct"
  | "maxPct"
  | "withinPct"
  | "ago"
  | "pct"
  | "compare"
  | "times"
  | "length"
  | `lengths.${number}`
  | "fast"
  | "slow"
  | "signal"
  | "value"
  | "k"
  | "d"
  | "smooth"
  | "conversion"
  | "base"
  | "spanB"
  | "displacement"
  | "days"
  | "minMillionWon"
  | "maxMillionWon"
  | "minCount"
  | "within"
  | "period"
  | "minWallEok"
  | "minRatio"
  | "minTotalEok"
  | "streak"
  | "closeMinPct"
  | "closeMaxPct"
  | "code"
  | "indicator"
  | `param.${string}`;

export type ConditionErrors = Partial<Record<FieldKey, string>>;

export type ConditionCheck = { ok: true; condition: Condition } | { ok: false; errors: ConditionErrors; jump?: ScriptSpan };

export interface DraftErrors {
  name: string | null;
  list: string | null;
}

export type DraftCheck = { ok: true; screen: Screen } | { ok: false; errors: DraftErrors };

export type ExcludeGroup = "kind" | "status";
const EXCLUDE_GROUP: Record<ExcludeKind, ExcludeGroup> = {
  etf: "kind",
  preferred: "kind",
  reit: "kind",
  spac: "kind",
  etn: "kind",
  infrastructure: "kind",
  mutual_fund: "kind",
  managed: "status",
  investment_caution_alert: "status",
  investment_warning: "status",
  investment_danger: "status",
  investment_caution: "status",
  short_term_overheated: "status",
  trading_halted: "status",
};
export const excludesIn = (group: ExcludeGroup): ExcludeKind[] => excludedInOrder(Object.keys(EXCLUDE_GROUP) as ExcludeKind[]).filter((k) => EXCLUDE_GROUP[k] === group);
export const isStatusExclude = (kind: ExcludeKind): boolean => EXCLUDE_GROUP[kind] === "status";

export const MARKETS: readonly Market[] = ["kospi", "kosdaq"];

const TRADE_HIGHS = { volume_high: "volume", traded_value_high: "traded_value" } as const satisfies Record<string, BarField>;
type TradeHigh = keyof typeof TRADE_HIGHS;
const TRADE_RANGES = {
  volume_range: { field: "volume", min: "200000" },
  traded_value_range: { field: "traded_value", min: "1000" },
} as const satisfies Record<string, { readonly field: BarField; readonly min: string }>;
type TradeRange = keyof typeof TRADE_RANGES;
const RANK_CHOICES = { traded_value_rank: "traded_value", volume_rank: "volume", gain_rank: "gain", loss_rank: "loss" } as const satisfies Record<string, ScreenRankBy>;
type RankChoice = keyof typeof RANK_CHOICES;
export type KindChoice = ConditionKind | TradeHigh | TradeRange | RankChoice;
const TRADE_HIGH_START = { period: "D", n: "200" } as const;
const TRADE_RANGE_START = { period: "D", recentBars: "5" } as const;
export const PRICE_COMPARE_START = { period: "D", recentBars: "1" } as const;
export const SAME_VALUE_ERROR = "같은 값끼리는 견줄 수 없습니다. 다른 값이나 앞의 봉을 고르세요.";

export const KIND_GROUPS: readonly { label: string; kinds: readonly KindChoice[] }[] = [
  { label: "순위", kinds: ["traded_value_rank", "volume_rank", "gain_rank", "loss_rank"] },
  { label: "가격", kinds: ["new_high", "new_low", "value_range", "change", "near_extreme", "price_compare"] },
  { label: "거래", kinds: ["volume_range", "traded_value_range", "volume_high", "volume_pivot_breakout", "traded_value_high", "surge", "volume_percent"] },
  { label: "이동평균", kinds: ["ma_position", "ma_alignment", "ma_cross"] },
  { label: "보조지표", kinds: ["rsi", "macd", "stochastic", "bollinger", "ichimoku"] },
  { label: "수급·미시", kinds: ["program_net_buy", "whale_net_buy", "vi_triggered"] },
  { label: "호가 (분봉)", kinds: ["quote_wall", "quote_totals", "quote_ratio"] },
  { label: "종목", kinds: ["market_cap"] },
];

const text = String;
const MA = KINDS.ma.defaults;
const BOLLINGER = KINDS.bollinger.defaults;
const ICHIMOKU = KINDS.ichimoku.defaults;
const RSI = KINDS.rsi.defaults;
const MACD = KINDS.macd.defaults;
const STOCHASTIC = KINDS.stochSlow.defaults;

const DEFAULTS: { [K in ConditionKind]: FieldsOf<K> } = {
  new_high: { kind: "new_high", field: "high", n: "200" },
  new_low: { kind: "new_low", field: "low", n: "200" },
  value_range: { kind: "value_range", field: "close", min: "1000", max: "" },
  change: { kind: "change", back: "1", minPct: "5", maxPct: "" },
  near_extreme: { kind: "near_extreme", extreme: "high", n: "200", withinPct: "5" },
  price_compare: { kind: "price_compare", left: "close", bar: "same", ago: "2", right: "open", test: "above", pct: "3" },
  surge: { kind: "surge", field: "volume", n: "20", times: "3" },
  volume_percent: { kind: "volume_percent", minPct: "200" },
  volume_pivot_breakout: { kind: "volume_pivot_breakout", n: "4" },
  ma_position: { kind: "ma_position", field: "close", method: MA.method, length: text(MA.period), side: "above" },
  ma_alignment: { kind: "ma_alignment", method: MA.method, lengths: ["5", "20", "60", "120"], order: "bullish" },
  ma_cross: { kind: "ma_cross", method: MA.method, fastLine: "ma", fast: "5", slow: text(MA.period), direction: "up" },
  rsi: { kind: "rsi", length: text(RSI.period), test: "range", min: "", max: "30", value: "30", direction: "up" },
  macd: { kind: "macd", fast: text(MACD.fast), slow: text(MACD.slow), signal: text(MACD.signal), test: "signal_cross", direction: "up", side: "above" },
  stochastic: { kind: "stochastic", k: text(STOCHASTIC.k), d: text(STOCHASTIC.d), smooth: text(STOCHASTIC.smooth), test: "cross", direction: "up", min: "", max: "20" },
  bollinger: { kind: "bollinger", length: text(BOLLINGER.period), k: text(BOLLINGER.k), test: "outside", side: "above", band: "upper", direction: "up" },
  ichimoku: {
    kind: "ichimoku",
    conversion: text(ICHIMOKU.conversion),
    base: text(ICHIMOKU.base),
    spanB: text(ICHIMOKU.spanB),
    displacement: text(ICHIMOKU.displacement),
    test: "cloud",
    side: "above",
    direction: "up",
  },
  market_cap: { kind: "market_cap", min: "3000", max: "" },
  program_net_buy: { kind: "program_net_buy", days: "5", minMillionWon: "1000", maxMillionWon: "" },
  whale_net_buy: { kind: "whale_net_buy", days: "5", minMillionWon: "500", maxMillionWon: "" },
  vi_triggered: { kind: "vi_triggered", days: "5", minCount: "1" },
  rank: { kind: "rank", by: "traded_value", within: "50" },
  quote_wall: { kind: "quote_wall", side: "ask", basis: "same", test: "fresh_reach", minWallEnabled: true, minWallEok: "1" },
  quote_totals: { kind: "quote_totals", mode: "buy_dominant", minRatioEnabled: false, minRatio: "1.5", minTotalEnabled: false, minTotalEok: "10" },
  quote_ratio: { kind: "quote_ratio", test: "range", min: "1.5", max: "", value: "1", direction: "down", streakEnabled: false, streak: "3", minTotalEnabled: false, minTotalEok: "10" },
  custom_indicator: { kind: "custom_indicator", indicatorId: "", output: { from: "variable", name: "" }, op: "holds", against: { kind: "value", value: "0" }, params: {} },
};

export type PriceCompareFields = FieldsOf<"price_compare">;
export const priceCompareFields = (chosen: Partial<Omit<PriceCompareFields, "kind">>): PriceCompareFields => ({ ...DEFAULTS.price_compare, ...chosen });

type Decimal = { sign: string; digits: string; point: number };

const SAVED_NUMBER = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/;
const TYPED_NUMBER = /^([+\-−]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/;

function decimalOf(match: RegExpExecArray | null): Decimal | null {
  if (!match) return null;
  const [, sign = "", whole = "", fraction = "", exponent = "0"] = match;
  return { sign: sign === "-" || sign === "−" ? "-" : "", digits: whole.replaceAll(",", "") + fraction, point: whole.replaceAll(",", "").length + Number(exponent) };
}

function plain({ sign, digits, point }: Decimal, places: number): string {
  const at = point + places;
  const padded = at <= 0 ? "0".repeat(1 - at) + digits : digits.padEnd(at, "0");
  const split = Math.max(at, 1);
  const whole = padded.slice(0, split).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(split).replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function numberText(value: number, places = 0): string {
  const saved = decimalOf(SAVED_NUMBER.exec(String(value)));
  return saved ? plain(saved, -places) : String(value);
}

function typedNumber(input: string, places: number): number | null {
  const typed = decimalOf(TYPED_NUMBER.exec(input.trim()));
  const value = typed ? Number(plain(typed, places)) : NaN;
  return Number.isFinite(value) ? value : null;
}

const boundText = (bound: Bound, places = 0) => (bound === null ? "" : numberText(bound, places));
const wonPlaces = (field: BarField) => (field === "traded_value" ? EOK_PLACES : 0);

export function fieldsOf(condition: Condition): KindFields {
  switch (condition.kind) {
    case "new_high":
    case "new_low":
      return { kind: condition.kind, field: condition.field, n: text(condition.n) };
    case "value_range": {
      const places = wonPlaces(condition.field);
      return { kind: "value_range", field: condition.field, min: boundText(condition.min, places), max: boundText(condition.max, places) };
    }
    case "change":
      return { kind: "change", back: text(condition.back), minPct: boundText(condition.minPct), maxPct: boundText(condition.maxPct) };
    case "near_extreme":
      return { kind: "near_extreme", extreme: condition.extreme, n: text(condition.n), withinPct: numberText(condition.withinPct) };
    case "price_compare": {
      const { left, right, bar, test } = condition;
      return priceCompareFields({ left, right, bar: bar.kind, test: test.kind, ...(bar.kind === "ago" ? { ago: text(bar.bars) } : {}), ...("pct" in test ? { pct: numberText(test.pct) } : {}) });
    }
    case "surge":
      return { kind: "surge", field: condition.field, n: text(condition.n), times: numberText(condition.times) };
    case "volume_percent":
      return { kind: "volume_percent", minPct: numberText(condition.minPct) };
    case "volume_pivot_breakout":
      return {
        kind: "volume_pivot_breakout",
        n: text(condition.n),
        ...(condition.streak !== undefined ? { streak: text(condition.streak) } : {}),
        ...(condition.within !== undefined ? { within: text(condition.within) } : {}),
        ...(condition.closeVsPivotMinPct !== undefined || condition.closeVsPivotMaxPct !== undefined
          ? {
              closeMinPct: condition.closeVsPivotMinPct !== undefined ? numberText(condition.closeVsPivotMinPct) : "",
              closeMaxPct: condition.closeVsPivotMaxPct !== undefined ? numberText(condition.closeVsPivotMaxPct) : "",
            }
          : {}),
      };
    case "ma_position":
      return { kind: "ma_position", field: condition.field, method: condition.method, length: text(condition.length), side: condition.side };
    case "ma_alignment":
      return { kind: "ma_alignment", method: condition.method, lengths: condition.lengths.map(text), order: condition.order };
    case "ma_cross": {
      const { fast } = condition;
      return { ...DEFAULTS.ma_cross, method: condition.method, fastLine: fast === null ? "close" : "ma", ...(fast === null ? {} : { fast: text(fast) }), slow: text(condition.slow), direction: condition.direction };
    }
    case "rsi": {
      const { test } = condition;
      const read = test.kind === "range" ? { min: boundText(test.min), max: boundText(test.max) } : { value: numberText(test.value), direction: test.direction };
      return { ...DEFAULTS.rsi, length: text(condition.length), test: test.kind, ...read };
    }
    case "macd": {
      const { test } = condition;
      return { ...DEFAULTS.macd, fast: text(condition.fast), slow: text(condition.slow), signal: text(condition.signal), test: test.kind, ...(test.kind === "vs_signal" ? { side: test.side } : { direction: test.direction }) };
    }
    case "stochastic": {
      const { test } = condition;
      const read = test.kind === "range" ? { min: boundText(test.min), max: boundText(test.max) } : { direction: test.direction };
      return { ...DEFAULTS.stochastic, k: text(condition.k), d: text(condition.d), smooth: text(condition.smooth), test: test.kind, ...read };
    }
    case "bollinger": {
      const { test } = condition;
      return { ...DEFAULTS.bollinger, length: text(condition.length), k: numberText(condition.k), test: test.kind, ...(test.kind === "outside" ? { side: test.side } : { band: test.band, direction: test.direction }) };
    }
    case "ichimoku": {
      const { test } = condition;
      return {
        ...DEFAULTS.ichimoku,
        conversion: text(condition.conversion),
        base: text(condition.base),
        spanB: text(condition.spanB),
        displacement: text(condition.displacement),
        test: test.kind,
        ...(test.kind === "cloud" ? { side: test.side } : { direction: test.direction }),
      };
    }
    case "market_cap":
      return { kind: "market_cap", min: boundText(condition.min, EOK_PLACES), max: boundText(condition.max, EOK_PLACES) };
    case "program_net_buy":
      return { kind: "program_net_buy", days: text(condition.days), minMillionWon: boundText(condition.minMillionWon), maxMillionWon: boundText(condition.maxMillionWon) };
    case "whale_net_buy":
      return { kind: "whale_net_buy", days: text(condition.days), minMillionWon: boundText(condition.minMillionWon), maxMillionWon: boundText(condition.maxMillionWon) };
    case "vi_triggered":
      return { kind: "vi_triggered", days: text(condition.days), minCount: text(condition.minCount) };
    case "rank":
      return { kind: "rank", by: condition.by, within: text(condition.within) };
    case "quote_wall":
      return {
        kind: "quote_wall",
        side: condition.side,
        basis: condition.basis,
        test: condition.test,
        minWallEnabled: condition.minWallWon !== null,
        minWallEok: condition.minWallWon !== null ? numberText(condition.minWallWon, EOK_PLACES) : DEFAULTS.quote_wall.minWallEok,
      };
    case "quote_totals":
      return {
        kind: "quote_totals",
        mode: condition.mode,
        minRatioEnabled: condition.minRatio !== null,
        minRatio: condition.minRatio !== null ? numberText(condition.minRatio) : DEFAULTS.quote_totals.minRatio,
        minTotalEnabled: condition.minTotalWon !== null,
        minTotalEok: condition.minTotalWon !== null ? numberText(condition.minTotalWon, EOK_PLACES) : DEFAULTS.quote_totals.minTotalEok,
      };
    case "quote_ratio": {
      const { test } = condition;
      const read = test.kind === "range"
        ? { min: boundText(test.min), max: boundText(test.max) }
        : { value: numberText(test.value), direction: test.direction };
      return {
        ...DEFAULTS.quote_ratio,
        test: test.kind,
        ...read,
        streakEnabled: condition.streak !== undefined,
        streak: condition.streak !== undefined ? text(condition.streak) : DEFAULTS.quote_ratio.streak,
        minTotalEnabled: condition.minTotalWon !== null,
        minTotalEok: condition.minTotalWon !== null ? numberText(condition.minTotalWon, EOK_PLACES) : DEFAULTS.quote_ratio.minTotalEok,
      };
    }
    case "custom_indicator": {
      const { test, indicatorId, output, params = {}, copiedFrom } = condition;
      return {
        ...DEFAULTS.custom_indicator,
        ...(copiedFrom ? { copiedFrom } : {}),
        indicatorId,
        output,
        ...(test.kind === "compare" ? { op: test.op, against: test.against.kind === "value" ? { kind: "value", value: numberText(test.against.value) } : test.against } : {}),
        params: Object.fromEntries(Object.entries(params).map(([key, value]) => [key, numberText(value!)])),
      };
    }
  }
}

const newCondition = (key: number, period: ScreenPeriod): ConditionDraft => ({
  key,
  period,
  recentBars: "1",
  ...DEFAULTS.new_high,
  ...(isMinutePeriod(period) ? { n: "60" } : {}),
});

function lineOf(condition: Condition, key: number, periodWithoutOne: ScreenPeriod): ConditionDraft {
  const bars = isBarCondition(condition) ? { period: condition.period, recentBars: text(condition.recentBars) } : { period: periodWithoutOne, recentBars: "1" };
  return { key, ...bars, ...fieldsOf(condition) };
}

export function copiedLine(line: ConditionDraft, copiedFrom: Condition, indicatorId: string, output: IndicatorOutput): ConditionDraft {
  const bars = isBarCondition(copiedFrom) ? { period: line.period, recentBars: line.recentBars } : { period: "D" as const, recentBars: "1" };
  return { ...DEFAULTS.custom_indicator, key: line.key, ...bars, indicatorId, output, copiedFrom };
}

export const restoredLine = (line: ConditionDraft, copiedFrom: Condition): ConditionDraft => lineOf(copiedFrom, line.key, line.period);

export function draftOf(screen: Screen | null): ScreenDraft {
  if (!screen) return { name: "", conditions: [], markets: [], exclude: [] };
  const conditions: ConditionDraft[] = [];
  for (const condition of screen.conditions) conditions.push(lineOf(condition, conditions.length, conditions.at(-1)?.period ?? "D"));
  const draft: ScreenDraft = {
    name: screen.name,
    conditions,
    markets: screen.markets,
    exclude: screen.exclude,
    ...(screen.minuteBars === "current" && draftHasMinuteConditions(conditions) ? { minuteBars: "current" } : {}),
  };
  const joined = conditions.filter((line) => screen.orWithPrevious?.includes(line.key)).map((line) => line.key);
  return joined.length > 0 ? withClauses(draft, clausesOf({ conditions, joined })) : draft;
}

export function addCondition(draft: ScreenDraft, period?: ScreenPeriod): ScreenDraft {
  if (draft.conditions.length >= MAX_CONDITIONS) return draft;
  const key = Math.max(-1, ...draft.conditions.map((c) => c.key)) + 1;
  return { ...draft, conditions: [...draft.conditions, newCondition(key, period ?? draft.conditions.at(-1)?.period ?? "D")] };
}

export interface ChosenIndicator {
  readonly id: string;
  readonly definition: { readonly choices: readonly ScriptChoice[] } | null;
}

export function chooseOutput(line: CustomDraft, choice: ScriptChoice): CustomDraft {
  const output = { from: choice.from, name: choice.name };
  const self = line.against.kind === "output" && line.against.output.from === choice.from && line.against.output.name === choice.name;
  return {
    ...line,
    output,
    op: choice.boolean ? "holds" : line.op === "holds" ? "above" : line.op,
    against: self ? DEFAULTS.custom_indicator.against : line.against,
  };
}

export function chooseIndicator(draft: ScreenDraft, key: number, indicator: ChosenIndicator): ScreenDraft {
  const choice = defaultChoice(indicator.definition?.choices ?? []);
  if (!choice) return draft;
  return normalizeMinuteBars({
    ...draft,
    conditions: draft.conditions.map((line) => {
      if (line.key !== key || (line.kind === "custom_indicator" && line.indicatorId === indicator.id)) return line;
      const { period, recentBars } = line;
      return chooseOutput({ ...DEFAULTS.custom_indicator, key, period, recentBars, indicatorId: indicator.id }, choice);
    }),
  });
}

export function removeCondition(draft: ScreenDraft, key: number): ScreenDraft {
  return normalizeMinuteBars(withClauses(draft, removedLine(clausesOf(draft), key)));
}

export function duplicateCondition(draft: ScreenDraft, key: number): ScreenDraft {
  if (draft.conditions.length >= MAX_CONDITIONS || !draft.conditions.some((c) => c.key === key)) return draft;
  const copyKey = Math.max(...draft.conditions.map((c) => c.key)) + 1;
  return withClauses(draft, duplicatedLine(clausesOf(draft), key, copyKey));
}

export function setJoin(draft: ScreenDraft, key: number, join: Join): ScreenDraft {
  return withClauses(draft, joinedAbove(clausesOf(draft), key, join));
}

export function editCondition(draft: ScreenDraft, line: ConditionDraft): ScreenDraft {
  return normalizeMinuteBars({ ...draft, conditions: draft.conditions.map((c) => (c.key === line.key ? line : c)) });
}

export function editNumber(line: ConditionDraft, field: FieldKey, value: string, period: ScreenPeriod): ConditionDraft {
  if (line.kind === "ma_alignment" && field.startsWith("lengths.")) {
    const index = Number(field.slice("lengths.".length));
    return { ...line, period, lengths: line.lengths.map((length, i) => i === index ? value : length) };
  }
  return { ...line, period, [field]: value };
}

const isTradeHigh = (choice: KindChoice): choice is TradeHigh => Object.hasOwn(TRADE_HIGHS, choice);
const isTradeRange = (choice: KindChoice): choice is TradeRange => Object.hasOwn(TRADE_RANGES, choice);
const isRankChoice = (choice: KindChoice): choice is RankChoice => Object.hasOwn(RANK_CHOICES, choice);

export function kindChoiceOf(line: KindFields): KindChoice {
  if (line.kind === "rank") return `${line.by}_rank`;
  if (line.kind === "new_high") return (Object.keys(TRADE_HIGHS) as TradeHigh[]).find((choice) => TRADE_HIGHS[choice] === line.field) ?? "new_high";
  if (line.kind === "value_range") return (Object.keys(TRADE_RANGES) as TradeRange[]).find((choice) => TRADE_RANGES[choice].field === line.field) ?? "value_range";
  return line.kind;
}

function defaultFieldsForPeriod(choice: ConditionKind, period: ScreenPeriod): KindFields {
  const base = DEFAULTS[choice];
  if (!isMinutePeriod(period)) return base;
  if (base.kind === "new_high" || base.kind === "new_low" || base.kind === "near_extreme") return { ...base, n: "60" };
  if (base.kind === "ma_alignment") return { ...base, lengths: ["5", "20", "60"] };
  return base;
}

function chosenLine(line: ConditionDraft, choice: KindChoice): ConditionDraft {
  const { key, period, recentBars } = line;
  if (isRankChoice(choice)) {
    const { within } = line.kind === "rank" ? line : DEFAULTS.rank;
    return { key, period, recentBars, kind: "rank", by: RANK_CHOICES[choice], within };
  }
  if (isTradeRange(choice)) {
    return { key, ...TRADE_RANGE_START, kind: "value_range", field: TRADE_RANGES[choice].field, min: TRADE_RANGES[choice].min, max: "" };
  }
  if (isTradeHigh(choice)) {
    if (isMinutePeriod(period)) return { key, period, recentBars, kind: "new_high", field: TRADE_HIGHS[choice], n: "60" };
    return { key, recentBars, ...TRADE_HIGH_START, kind: "new_high", field: TRADE_HIGHS[choice] };
  }
  if (choice === "price_compare") return { key, ...PRICE_COMPARE_START, ...priceCompareFields({}) };
  const nextPeriod = isMinuteOnlyKind(choice) && !isMinutePeriod(period) ? "5m" : period;
  return { key, period: nextPeriod, recentBars, ...defaultFieldsForPeriod(choice, nextPeriod) };
}

export function setQuoteTotalsMode(
  line: Extract<ConditionDraft, { kind: "quote_totals" }>,
  mode: QuoteTotalsMode,
): Extract<ConditionDraft, { kind: "quote_totals" }> {
  const wasFlip = line.mode === "to_buy" || line.mode === "to_sell";
  const nextFlip = mode === "to_buy" || mode === "to_sell";
  if (wasFlip === nextFlip) return { ...line, mode };
  return {
    ...line,
    mode,
    minRatioEnabled: nextFlip,
    minRatio: line.minRatio.trim() === "" ? DEFAULTS.quote_totals.minRatio : line.minRatio,
  };
}

export function changeKind(draft: ScreenDraft, key: number, choice: KindChoice): ScreenDraft {
  return normalizeMinuteBars({ ...draft, conditions: draft.conditions.map((c) => (c.key === key && kindChoiceOf(c) !== choice ? chosenLine(c, choice) : c)) });
}

export function moveCondition(draft: ScreenDraft, key: number, by: -1 | 1): ScreenDraft {
  const from = draft.conditions.findIndex((c) => c.key === key);
  const to = from + by;
  if (from < 0 || to < 0 || to >= draft.conditions.length) return draft;
  return withClauses(draft, movedLine(clausesOf(draft), key, by));
}

export function placeCondition(draft: ScreenDraft, key: number, spot: DropSpot): ScreenDraft {
  const clauses = clausesOf(draft);
  const dropped = droppedLine(clauses, key, spot);
  return dropped === clauses ? draft : withClauses(draft, dropped);
}

type Lengths = Extract<ConditionDraft, { kind: "ma_alignment" }>;

export type VolumePivotBreakoutDraft = Extract<ConditionDraft, { kind: "volume_pivot_breakout" }>;
export type PivotBreakoutOption = "streak" | "within" | "closeRange";

export function hasPivotBreakoutOption(line: VolumePivotBreakoutDraft, option: PivotBreakoutOption): boolean {
  if (option === "streak") return line.streak !== undefined;
  if (option === "within") return line.within !== undefined;
  return line.closeMinPct !== undefined || line.closeMaxPct !== undefined;
}

export function togglePivotBreakoutOption(
  line: VolumePivotBreakoutDraft,
  option: PivotBreakoutOption,
  enabled?: boolean,
): VolumePivotBreakoutDraft {
  const next = enabled ?? !hasPivotBreakoutOption(line, option);
  if (option === "streak") {
    if (next) return { ...line, streak: line.streak ?? "2" };
    const { streak: _dropped, ...rest } = line;
    return rest;
  }
  if (option === "within") {
    if (next) return { ...line, within: line.within ?? "5" };
    const { within: _dropped, ...rest } = line;
    return rest;
  }
  if (next) {
    return { ...line, closeMinPct: line.closeMinPct ?? "0", closeMaxPct: line.closeMaxPct ?? "8" };
  }
  const { closeMinPct: _dropMin, closeMaxPct: _dropMax, ...rest } = line;
  return rest;
}

export function addMaLine(line: Lengths): Lengths {
  if (line.lengths.length >= MAX_MA_LINES) return line;
  const longest = Number(line.lengths.at(-1));
  return { ...line, lengths: [...line.lengths, Number.isSafeInteger(longest) && longest > 0 ? text(Math.min(2 * longest, MAX_INDICATOR_LENGTH)) : ""] };
}

export function removeMaLine(line: Lengths): Lengths {
  return line.lengths.length <= MIN_MA_LINES ? line : { ...line, lengths: line.lengths.slice(0, -1) };
}

export function toggleMarket(draft: ScreenDraft, market: Market): ScreenDraft {
  const markets = draft.markets.includes(market) ? draft.markets.filter((m) => m !== market) : [...draft.markets, market];
  return { ...draft, markets: MARKETS.filter((m) => markets.includes(m)) };
}

export function toggleExclude(draft: ScreenDraft, kind: ExcludeKind): ScreenDraft {
  const exclude = draft.exclude.includes(kind) ? draft.exclude.filter((k) => k !== kind) : [...draft.exclude, kind];
  return { ...draft, exclude: excludedInOrder(exclude) };
}

const count = (n: number) => n.toLocaleString("ko-KR");
const BAR_COUNT = /^(\d+|\d{1,3}(,\d{3})+)$/;

type Rule = "any" | "non_negative" | "positive" | "percent";
const RULE: Record<Rule, { fits(value: number): boolean; error: string }> = {
  any: { fits: () => true, error: "" },
  non_negative: { fits: (v) => v >= 0, error: "0 이상의 수를 넣으세요" },
  positive: { fits: (v) => v > 0, error: "0보다 큰 수를 넣으세요" },
  percent: { fits: (v) => v >= 0 && v <= 100, error: "0~100 사이의 수를 넣으세요" },
};

class LineReader {
  readonly errors: ConditionErrors = {};

  fail(key: FieldKey, error: string) {
    this.errors[key] ??= error;
  }

  fine(...keys: FieldKey[]): boolean {
    return keys.every((key) => this.errors[key] === undefined);
  }

  count(key: FieldKey, input: string, max = MAX_BARS, min = 1): number {
    const trimmed = input.trim();
    const value = BAR_COUNT.test(trimmed) ? Number(trimmed.replaceAll(",", "")) : NaN;
    if (!Number.isInteger(value) || value < min) this.fail(key, `${min} 이상의 정수를 넣으세요`);
    else if (value > max) this.fail(key, `${count(max)} 이하로 넣으세요`);
    return value;
  }

  length(key: FieldKey, input: string): number {
    return this.count(key, input, MAX_INDICATOR_LENGTH);
  }

  number(key: FieldKey, input: string, rule: Rule, places = 0): number {
    const value = typedNumber(input, places);
    if (value === null) this.fail(key, "숫자를 넣으세요");
    else if (!RULE[rule].fits(value)) this.fail(key, RULE[rule].error);
    return value ?? NaN;
  }

  bounds(minKey: FieldKey, maxKey: FieldKey, minInput: string, maxInput: string, rule: Rule, places = 0): [Bound, Bound] {
    const min = minInput.trim() === "" ? null : this.number(minKey, minInput, rule, places);
    const max = maxInput.trim() === "" ? null : this.number(maxKey, maxInput, rule, places);
    if (min === null && max === null) this.fail(minKey, "최소와 최대 가운데 하나는 넣으세요");
    else if (min !== null && max !== null && this.fine(minKey, maxKey) && min > max) this.fail(maxKey, "최소보다 작을 수 없습니다");
    return [min, max];
  }

  shorter(fastKey: FieldKey, fast: number, slowKey: FieldKey, slow: number, error: string) {
    if (this.fine(fastKey, slowKey) && fast >= slow) this.fail(fastKey, error);
  }

  result(condition: Condition): ConditionCheck {
    return Object.keys(this.errors).length === 0 ? { ok: true, condition } : { ok: false, errors: this.errors };
  }
}

function lookbackFields(condition: BarCondition): readonly (readonly [FieldKey, number])[] {
  switch (condition.kind) {
    case "new_high":
    case "new_low":
    case "near_extreme":
    case "surge":
      return [["n", condition.n]];
    case "volume_pivot_breakout":
      return [["n", condition.n], ["streak", condition.streak ?? 1]];
    case "change":
      return [["back", condition.back]];
    case "price_compare":
      return condition.bar.kind === "ago" ? [["ago", condition.bar.bars]] : [];
    case "ma_position":
    case "rsi":
    case "bollinger":
      return [["length", condition.length]];
    case "ma_alignment":
      return condition.lengths.map((length, i) => [`lengths.${i}`, length]);
    case "ma_cross":
      return [["slow", condition.slow]];
    case "macd":
      return [["slow", condition.slow], ["signal", condition.signal]];
    case "stochastic":
      return [["k", condition.k], ["d", condition.d], ["smooth", condition.smooth]];
    case "ichimoku":
      return [["spanB", condition.spanB], ["base", condition.base], ["conversion", condition.conversion], ["displacement", condition.displacement]];
    case "value_range":
    case "volume_percent":
    case "quote_wall":
    case "quote_totals":
    case "quote_ratio":
    case "custom_indicator":
      return [];
  }
}

function overlongField(condition: BarCondition, retained: number): { key: FieldKey; limit: number } | null {
  const excess = conditionNeededBars(condition) - retained;
  if (excess <= 0) return null;
  const fields = [...lookbackFields(condition), ["recentBars", condition.recentBars] as const];
  const [key, value] = fields.reduce((longest, field) => (field[1] > longest[1] ? field : longest));
  return { key, limit: value > excess ? value - excess : retained };
}

function parseOptionalEokWon(r: LineReader, enabled: boolean, field: FieldKey, raw: string): number | null {
  if (!enabled) return null;
  const won = r.number(field, raw, "positive", EOK_PLACES);
  if (!r.fine(field)) return null;
  const rounded = Math.round(won);
  if (rounded < 1) {
    r.fail(field, "0보다 큰 수를 넣으세요");
    return null;
  }
  return rounded;
}

function parseCondition(line: ConditionDraft, custom?: CustomContext): { reader: LineReader; condition: Condition } {
  const r = new LineReader();
  const { period } = line;
  const bars = (n: number) => `${count(n)}${UNIT[period]}`;
  const recentBars = () => r.count("recentBars", line.recentBars, MAX_BARS + 1);
  switch (line.kind) {
    case "new_high":
    case "new_low": {
      const n = r.count("n", line.n);
      return { reader: r, condition: { kind: line.kind, period, recentBars: recentBars(), field: line.field, n } };
    }
    case "value_range": {
      const [min, max] = r.bounds("min", "max", line.min, line.max, "non_negative", wonPlaces(line.field));
      return { reader: r, condition: { kind: "value_range", period, recentBars: recentBars(), field: line.field, min, max } };
    }
    case "change": {
      const back = r.count("back", line.back);
      const [minPct, maxPct] = r.bounds("minPct", "maxPct", line.minPct, line.maxPct, "any");
      return { reader: r, condition: { kind: "change", period, recentBars: recentBars(), back, minPct, maxPct } };
    }
    case "near_extreme": {
      const n = r.count("n", line.n);
      const withinPct = r.number("withinPct", line.withinPct, "percent");
      return { reader: r, condition: { kind: "near_extreme", period, recentBars: recentBars(), extreme: line.extreme, n, withinPct } };
    }
    case "price_compare": {
      const bar: PriceCompareBar = line.bar === "ago" ? { kind: "ago", bars: r.count("ago", line.ago) } : { kind: line.bar };
      const test: PriceCompareTest = isPercentTest(line.test) ? { kind: line.test, pct: r.number("pct", line.pct, "positive") } : { kind: line.test };
      if (line.bar === "same" && line.left === line.right) r.fail("compare", SAME_VALUE_ERROR);
      return { reader: r, condition: { kind: "price_compare", period, recentBars: recentBars(), left: line.left, bar, right: line.right, test } };
    }
    case "surge": {
      const n = r.count("n", line.n);
      const times = r.number("times", line.times, "positive");
      return { reader: r, condition: { kind: "surge", period, recentBars: recentBars(), field: line.field, n, times } };
    }
    case "volume_percent": {
      const minPct = r.number("minPct", line.minPct, "positive");
      return { reader: r, condition: { kind: "volume_percent", period, recentBars: recentBars(), minPct } };
    }
    case "volume_pivot_breakout": {
      const n = r.count("n", line.n);
      const streak = line.streak !== undefined ? r.count("streak", line.streak) : undefined;
      const within = line.within !== undefined ? r.count("within", line.within) : undefined;
      let closeVsPivotMinPct: number | undefined;
      let closeVsPivotMaxPct: number | undefined;
      if (line.closeMinPct !== undefined || line.closeMaxPct !== undefined) {
        const [min, max] = r.bounds("closeMinPct", "closeMaxPct", line.closeMinPct ?? "", line.closeMaxPct ?? "", "any");
        if (min !== null) closeVsPivotMinPct = min;
        if (max !== null) closeVsPivotMaxPct = max;
      }
      return {
        reader: r,
        condition: {
          kind: "volume_pivot_breakout",
          period,
          recentBars: recentBars(),
          n,
          ...(streak !== undefined ? { streak } : {}),
          ...(within !== undefined ? { within } : {}),
          ...(closeVsPivotMinPct !== undefined ? { closeVsPivotMinPct } : {}),
          ...(closeVsPivotMaxPct !== undefined ? { closeVsPivotMaxPct } : {}),
        },
      };
    }
    case "ma_position": {
      const length = r.length("length", line.length);
      return { reader: r, condition: { kind: "ma_position", period, recentBars: recentBars(), field: line.field, method: line.method, length, side: line.side } };
    }
    case "ma_alignment": {
      const lengths = line.lengths.map((input, i) => r.length(`lengths.${i}`, input));
      lengths.forEach((length, i) => {
        const shorter = lengths[i - 1];
        if (i > 0 && shorter !== undefined && r.fine(`lengths.${i - 1}`, `lengths.${i}`) && length <= shorter) r.fail(`lengths.${i}`, `앞 이평 ${bars(shorter)}보다 길어야 합니다`);
      });
      return { reader: r, condition: { kind: "ma_alignment", period, recentBars: recentBars(), method: line.method, lengths, order: line.order } };
    }
    case "ma_cross": {
      const fast = line.fastLine === "close" ? null : r.length("fast", line.fast);
      const slow = r.length("slow", line.slow);
      if (fast !== null) r.shorter("fast", fast, "slow", slow, `긴 이평 ${bars(slow)}보다 짧아야 합니다`);
      return { reader: r, condition: { kind: "ma_cross", period, recentBars: recentBars(), method: line.method, fast, slow, direction: line.direction } };
    }
    case "rsi": {
      const length = r.length("length", line.length);
      if (line.test === "range") {
        const [min, max] = r.bounds("min", "max", line.min, line.max, "percent");
        return { reader: r, condition: { kind: "rsi", period, recentBars: recentBars(), length, test: { kind: "range", min, max } } };
      }
      const value = r.number("value", line.value, "percent");
      return { reader: r, condition: { kind: "rsi", period, recentBars: recentBars(), length, test: { kind: "breakout", value, direction: line.direction } } };
    }
    case "macd": {
      const fast = r.length("fast", line.fast);
      const slow = r.length("slow", line.slow);
      const signal = r.length("signal", line.signal);
      r.shorter("fast", fast, "slow", slow, `느린 기간 ${bars(slow)}보다 짧아야 합니다`);
      const test: MacdTest = line.test === "vs_signal" ? { kind: "vs_signal", side: line.side } : { kind: line.test, direction: line.direction };
      return { reader: r, condition: { kind: "macd", period, recentBars: recentBars(), fast, slow, signal, test } };
    }
    case "stochastic": {
      const k = r.length("k", line.k);
      const d = r.length("d", line.d);
      const smooth = r.length("smooth", line.smooth);
      if (line.test === "cross") return { reader: r, condition: { kind: "stochastic", period, recentBars: recentBars(), k, d, smooth, test: { kind: "cross", direction: line.direction } } };
      const [min, max] = r.bounds("min", "max", line.min, line.max, "percent");
      return { reader: r, condition: { kind: "stochastic", period, recentBars: recentBars(), k, d, smooth, test: { kind: "range", min, max } } };
    }
    case "bollinger": {
      const length = r.length("length", line.length);
      const k = r.number("k", line.k, "positive");
      const test = line.test === "outside" ? ({ kind: "outside", side: line.side } as const) : ({ kind: "cross", band: line.band, direction: line.direction } as const);
      return { reader: r, condition: { kind: "bollinger", period, recentBars: recentBars(), length, k, test } };
    }
    case "ichimoku": {
      const conversion = r.length("conversion", line.conversion);
      const base = r.length("base", line.base);
      const spanB = r.length("spanB", line.spanB);
      const displacement = r.length("displacement", line.displacement);
      const test = line.test === "cloud" ? ({ kind: "cloud", side: line.side } as const) : ({ kind: "cross", direction: line.direction } as const);
      return { reader: r, condition: { kind: "ichimoku", period, recentBars: recentBars(), conversion, base, spanB, displacement, test } };
    }
    case "market_cap": {
      const [min, max] = r.bounds("min", "max", line.min, line.max, "non_negative", EOK_PLACES);
      return { reader: r, condition: { kind: "market_cap", min, max } };
    }
    case "program_net_buy": {
      const days = r.count("days", line.days, MAX_MICRO_DAYS);
      const [minMillionWon, maxMillionWon] = r.bounds("minMillionWon", "maxMillionWon", line.minMillionWon, line.maxMillionWon, "any");
      return { reader: r, condition: { kind: "program_net_buy", days, minMillionWon, maxMillionWon } };
    }
    case "whale_net_buy": {
      const days = r.count("days", line.days, MAX_MICRO_DAYS);
      const [minMillionWon, maxMillionWon] = r.bounds("minMillionWon", "maxMillionWon", line.minMillionWon, line.maxMillionWon, "any");
      return { reader: r, condition: { kind: "whale_net_buy", days, minMillionWon, maxMillionWon } };
    }
    case "vi_triggered": {
      const days = r.count("days", line.days, MAX_MICRO_DAYS);
      const minCount = r.count("minCount", line.minCount);
      return { reader: r, condition: { kind: "vi_triggered", days, minCount } };
    }
    case "rank": {
      const within = r.count("within", line.within);
      return { reader: r, condition: { kind: "rank", by: line.by, within } };
    }
    case "quote_wall": {
      if (!isMinutePeriod(period)) r.fail("period", "분봉 주기에서만 쓸 수 있습니다");
      const minWallWon = parseOptionalEokWon(r, line.minWallEnabled, "minWallEok", line.minWallEok);
      return {
        reader: r,
        condition: { kind: "quote_wall", period, recentBars: recentBars(), side: line.side, basis: line.basis, test: line.test, minWallWon },
      };
    }
    case "quote_totals": {
      if (!isMinutePeriod(period)) r.fail("period", "분봉 주기에서만 쓸 수 있습니다");
      let minRatio: number | null = null;
      if (line.minRatioEnabled) {
        const ratio = r.number("minRatio", line.minRatio, "positive");
        if (r.fine("minRatio")) {
          if (ratio < 1) r.fail("minRatio", "1 이상의 수를 넣으세요");
          else minRatio = ratio;
        }
      }
      const minTotalWon = parseOptionalEokWon(r, line.minTotalEnabled, "minTotalEok", line.minTotalEok);
      return {
        reader: r,
        condition: { kind: "quote_totals", period, recentBars: recentBars(), mode: line.mode, minRatio, minTotalWon },
      };
    }
    case "quote_ratio": {
      if (!isMinutePeriod(period)) r.fail("period", "분봉 주기에서만 쓸 수 있습니다");
      let test: QuoteRatioTest;
      if (line.test === "range") {
        const [min, max] = r.bounds("min", "max", line.min, line.max, "positive");
        test = { kind: "range", min, max };
      } else {
        test = { kind: "breakout", value: r.number("value", line.value, "positive"), direction: line.direction };
      }
      let streak: number | undefined;
      if (line.streakEnabled) {
        streak = isMinutePeriod(period)
          ? r.count("streak", line.streak, MINUTE_REGULAR_BARS_PER_DAY[period])
          : r.count("streak", line.streak);
      }
      const minTotalWon = parseOptionalEokWon(r, line.minTotalEnabled, "minTotalEok", line.minTotalEok);
      return {
        reader: r,
        condition: {
          kind: "quote_ratio",
          period,
          recentBars: recentBars(),
          test,
          minTotalWon,
          ...(streak !== undefined ? { streak } : {}),
        },
      };
    }
    case "custom_indicator": {
      const specs = custom?.shelf.entries.find((entry) => entry.id === line.indicatorId)?.definition?.params ?? [];
      const params: Record<string, number> = {};
      for (const [key, text] of Object.entries(line.params)) {
        if (text.trim() === "") continue;
        const field = `param.${key}` as const;
        const value = r.number(field, text, "any");
        if (!r.fine(field)) continue;
        const spec = specs.find((held) => customParamKey(held) === key);
        if (spec && (value < spec.low || value > spec.high)) r.fail(field, `${spec.low}부터 ${spec.high}까지 넣으세요`);
        if (spec?.value !== value) params[key] = value;
      }
      let test: IndicatorTest = { kind: "holds" };
      if (line.op !== "holds") {
        const against = line.against.kind === "value" ? { kind: "value" as const, value: r.number("value", line.against.value, "any") } : line.against;
        test = { kind: "compare", op: line.op, against };
      }
      return {
        reader: r,
        condition: { kind: "custom_indicator", period, recentBars: recentBars(), indicatorId: line.indicatorId, output: line.output, test, ...(Object.keys(params).length > 0 ? { params } : {}), ...(line.copiedFrom ? { copiedFrom: line.copiedFrom } : {}) },
      };
    }
  }
}

const tooLong = (period: ScreenPeriod, limit: number) => `${PERIOD_NAME[period]}에서는 ${count(limit)}보다 크게 할 수 없습니다`;

const neverFits = (period: ScreenPeriod, retained: number) => `${PERIOD_NAME[period]}은 봉을 ${count(retained)}개까지만 보관해 이 지표로는 찾을 수 없습니다. 더 큰 분봉 주기를 고르세요`;

function customVerdict(condition: CustomCondition, custom: CustomContext, retained: number | null): { key: FieldKey; error: string; jump?: ScriptSpan } | null {
  const entry = custom.shelf.entries.find((held) => held.id === condition.indicatorId);
  if (!entry || conditionHold(condition, custom.shelf)) return null;
  let verdict: ScriptVerdict | null;
  try {
    verdict = custom.judge(entry.source, { output: condition.output, test: condition.test }, (condition.params ?? {}) as Record<string, number>, condition.recentBars, retained);
  } catch {
    return { key: "indicator", error: "지표를 계산해 볼 수 없습니다. 지표 코드를 확인해 주세요" };
  }
  if (!verdict) return null;
  if (verdict.kind === "refused") return { key: verdict.key === null ? "indicator" : `param.${verdict.key}`, error: plainReason(verdict.message) };
  if (retained === null) return null;
  const { at, max } = verdict;
  const error = max === 0 ? neverFits(condition.period, retained) : tooLong(condition.period, max);
  if (at.kind === "recent") return { key: "recentBars", error };
  return at.kind === "param" ? { key: `param.${at.key}`, error } : { key: "code", error, jump: at.span };
}

export function checkCondition(line: ConditionDraft, custom?: CustomContext): ConditionCheck {
  const { reader, condition } = parseCondition(line, custom);
  let jump: ScriptSpan | undefined;
  if (Object.keys(reader.errors).length === 0 && isBarCondition(condition)) {
    const retained = isMinutePeriod(condition.period) ? MINUTE_RETENTION[condition.period].bars : null;
    const engine = condition.kind === "custom_indicator" && custom ? customVerdict(condition, custom, retained) : null;
    const overlong = engine === null && retained !== null ? overlongField(condition, retained) : null;
    if (engine) reader.fail(engine.key, engine.error);
    else if (overlong) reader.fail(overlong.key, tooLong(condition.period, overlong.limit));
    jump = engine?.jump;
  }
  const checked = reader.result(condition);
  return !checked.ok && jump ? { ...checked, jump } : checked;
}

function checkName(name: string): string | null {
  const length = [...name.trim()].length;
  if (length === 0) return "이름을 넣으세요";
  if (length > MAX_SCREEN_NAME) return `이름은 ${MAX_SCREEN_NAME}자까지입니다 (지금 ${length}자)`;
  return null;
}

function listProblem(id: string, saved: readonly Screen[]): string | null {
  if (saved.some((s) => s.id === id)) return null;
  return saved.length >= MAX_SCREENS ? `조건식은 ${MAX_SCREENS}개까지 저장할 수 있습니다. 하나를 지운 뒤 만드세요.` : null;
}

export function checkDraft(draft: ScreenDraft, id: string, saved: readonly Screen[], custom?: CustomContext): DraftCheck {
  const name = checkName(draft.name);
  const list = listProblem(id, saved);
  const conditions = draft.conditions.flatMap((c) => {
    const row = checkCondition(c, custom);
    return row.ok ? [row.condition] : [];
  });
  if (name === null && list === null && conditions.length === draft.conditions.length) {
    const orWithPrevious = orPositions(draft);
    return {
      ok: true,
      screen: {
        id,
        name: draft.name.trim(),
        markets: [...draft.markets],
        exclude: [...draft.exclude],
        ...(draft.minuteBars === "current" && hasMinuteConditions({ conditions }) ? { minuteBars: "current" } : {}),
        conditions,
        ...(orWithPrevious.length > 0 ? { orWithPrevious } : {}),
      },
    };
  }
  return { ok: false, errors: { name, list } };
}

export function withScreen(saved: readonly Screen[], screen: Screen): Screen[] {
  return saved.some((s) => s.id === screen.id) ? saved.map((s) => (s.id === screen.id ? screen : s)) : [...saved, screen];
}
