import { type ReactNode } from "react";
import { Select } from "../menu/Select";
import { CloseIcon, PlusIcon } from "../../ui/icons";
import { MINUTE_PERIOD_SELECT_OPTIONS, NumberToken, PERIOD_SELECT_OPTIONS } from "../screener/NumberToken";
import type { BarField } from "../../api/generated/BarField";
import type { BollingerBand } from "../../api/generated/BollingerBand";
import type { Direction } from "../../api/generated/Direction";
import type { Extreme } from "../../api/generated/Extreme";
import type { MaMethod } from "../../api/generated/MaMethod";
import type { MaOrder } from "../../api/generated/MaOrder";
import type { MacdTest } from "../../api/generated/MacdTest";
import type { PriceCompareBar } from "../../api/generated/PriceCompareBar";
import type { PriceCompareTest } from "../../api/generated/PriceCompareTest";
import type { PriceField } from "../../api/generated/PriceField";
import type { QuoteTotalsMode } from "../../api/generated/QuoteTotalsMode";
import type { QuoteWallBasis } from "../../api/generated/QuoteWallBasis";
import type { QuoteWallSide } from "../../api/generated/QuoteWallSide";
import type { QuoteWallTest } from "../../api/generated/QuoteWallTest";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import type { Side } from "../../api/generated/Side";
import type { SurgeField } from "../../api/generated/SurgeField";
import { BAND_LABEL, comparedParticle, DIRECTION_LABEL, EXTREME_LABEL, FIELD_LABEL, isMinuteOnlyKind, isMinutePeriod, isPercentTest, KIND_LABEL, MA_METHOD_LABEL, MA_ORDER_LABEL, MINUTE_REGULAR_BARS_PER_DAY, NEW_HIGH_NAME, PREV_BAR_COMPARE, PRICE_COMPARE_BAR_LABEL, PRICE_COMPARE_TEST_LABEL, RANK_LABEL, QUOTE_TOTALS_MODE_LABEL, QUOTE_WALL_BASIS_LABEL, QUOTE_WALL_SIDE_LABEL, QUOTE_WALL_TEST_LABEL, SIDE_LABEL, UNIT, VALUE_RANGE_NAME, VALUE_UNIT } from "../../lib/screener";
import { addMaLine, chooseOutput, hasPivotBreakoutOption, numberText, removeMaLine, setQuoteTotalsMode, togglePivotBreakoutOption, MAX_MA_LINES, MIN_MA_LINES, type CloseOrMa, type ConditionDraft, type CustomDraft, type ConditionErrors, type FieldKey, type KindChoice } from "./screenForm";
import "../screener/screenerPast.css";
import { customParamKey } from "../../chart/indicators/custom";
import { CHOICE_GROUP, choiceLabel, COMPARE_LABEL, type CustomContext, findChoice, outputKey, pickerChoices } from "../../lib/customCondition";
import type { ScriptParamSpec } from "../../wasm/script/script.js";
import { particle, towardParticle } from "../../lib/josa";

export interface LineUi {
  label: string;
  base: string;
  kind: KindChoice;
  errors: ConditionErrors;
  numberPeriod: { value: ScreenPeriod; apply(field: FieldKey, value: string, period: ScreenPeriod): void };
  custom?: CustomContext;
}
type Options<T extends string> = readonly (readonly [T, string])[];
const optionsOf = <T extends string>(labels: Record<T, string>, values: readonly T[]): Options<T> => values.map((v) => [v, labels[v]] as const);

const BAR_FIELDS = optionsOf<BarField>(FIELD_LABEL, ["open", "high", "low", "close", "volume", "traded_value"]);
const PRICE_FIELDS = optionsOf<PriceField>(FIELD_LABEL, ["open", "high", "low", "close"]);
const SURGE_FIELDS = optionsOf<SurgeField>(FIELD_LABEL, ["volume", "traded_value"]);
const METHODS = optionsOf<MaMethod>(MA_METHOD_LABEL, ["sma", "ema"]);
const SIDES = optionsOf<Side>(SIDE_LABEL, ["above", "below"]);
const DIRECTIONS = optionsOf<Direction>(DIRECTION_LABEL, ["up", "down"]);
const EXTREMES = optionsOf<Extreme>(EXTREME_LABEL, ["high", "low"]);
const ORDERS = optionsOf<MaOrder>(MA_ORDER_LABEL, ["bullish", "bearish"]);
const BANDS = optionsOf<BollingerBand>(BAND_LABEL, ["upper", "lower"]);
const PRICE_COMPARE_BARS: readonly { value: PriceCompareBar["kind"]; label: string; menuLabel?: string }[] = (["same", "previous", "ago"] as const).map((value) => ({ value, label: PRICE_COMPARE_BAR_LABEL[value], ...(value === "ago" ? { menuLabel: `N${PRICE_COMPARE_BAR_LABEL.ago}` } : {}) }));
const PRICE_COMPARE_TESTS: readonly { value: PriceCompareTest["kind"]; label: string; menuLabel?: string }[] = (["above", "at_least", "below", "at_most", "equal", "above_by", "below_by"] as const).map((value) => ({ value, label: PRICE_COMPARE_TEST_LABEL[value], ...(isPercentTest(value) ? { menuLabel: `N% ${PRICE_COMPARE_TEST_LABEL[value]}` } : {}) }));
const FAST_LINES: Options<CloseOrMa> = [
  ["ma", "짧은 이평"],
  ["close", "종가"],
];
const RANGE_OR_BREAKOUT_TESTS: Options<"range" | "breakout"> = [
  ["range", "범위"],
  ["breakout", "기준값"],
];
const MACD_TESTS: Options<MacdTest["kind"]> = [
  ["signal_cross", "시그널선"],
  ["zero_breakout", "0선"],
  ["vs_signal", "시그널 대비"],
];
const STOCHASTIC_TESTS: Options<"cross" | "range"> = [
  ["cross", "%D"],
  ["range", "범위"],
];
const BOLLINGER_TESTS: Options<"outside" | "cross"> = [
  ["outside", "벗어난"],
  ["cross", "교차한"],
];
const BOLLINGER_SIDES: Options<Side> = [
  ["above", "상단 위"],
  ["below", "하단 아래"],
];
const ICHIMOKU_TESTS: Options<"cloud" | "cross"> = [
  ["cloud", "구름"],
  ["cross", "전환선"],
];
const QUOTE_WALL_SIDES = optionsOf<QuoteWallSide>(QUOTE_WALL_SIDE_LABEL, ["ask", "bid"]);
const QUOTE_WALL_BASES = optionsOf<QuoteWallBasis>(QUOTE_WALL_BASIS_LABEL, ["same", "previous"]);
const QUOTE_WALL_TESTS = optionsOf<QuoteWallTest>(QUOTE_WALL_TEST_LABEL, ["fresh_reach", "reach", "break"]);
const QUOTE_TOTALS_MODES = optionsOf<QuoteTotalsMode>(QUOTE_TOTALS_MODE_LABEL, ["buy_dominant", "sell_dominant", "to_buy", "to_sell"]);

export const CHOICE_LABEL: Record<KindChoice, string> = { ...KIND_LABEL, volume_high: NEW_HIGH_NAME.volume, traded_value_high: NEW_HIGH_NAME.traded_value, volume_range: VALUE_RANGE_NAME.volume, traded_value_range: VALUE_RANGE_NAME.traded_value, traded_value_rank: RANK_LABEL.traded_value, volume_rank: RANK_LABEL.volume, gain_rank: RANK_LABEL.gain, loss_rank: RANK_LABEL.loss };
export const CHOICE_HINT: Record<KindChoice, string> = {
  traded_value_rank: "오늘 거래대금 상위",
  volume_rank: "오늘 거래량 상위",
  gain_rank: "오늘 많이 오른 종목",
  loss_rank: "오늘 많이 내린 종목",
  rank: "오늘 순위",
  new_high: "기간 안에서 가장 높음",
  new_low: "기간 안에서 가장 낮음",
  value_range: "가격의 범위",
  change: "며칠 전보다 오르내린 폭",
  price_compare: "시가·고가·저가·종가끼리 견줌",
  near_extreme: "최고가·최저가에 가까움",
  volume_range: "최근 며칠 안에 기준을 넘긴 적 있음",
  traded_value_range: "최근 며칠 안에 기준을 넘긴 적 있음",
  volume_high: "기간 안에서 가장 많은 거래량",
  volume_pivot_breakout: "거래량 터진 봉의 고가를 넘음",
  traded_value_high: "기간 안에서 가장 큰 거래대금",
  surge: "평소 평균의 몇 배로 늘어남",
  volume_percent: "직전 봉과 견준 거래량",
  ma_position: "이동평균선 위 또는 아래",
  ma_alignment: "정배열 또는 역배열",
  ma_cross: "골든크로스 또는 데드크로스",
  rsi: "30 아래 침체, 70 위 과열",
  macd: "추세가 바뀌는 자리",
  stochastic: "최근 고저 사이에서 지금 위치",
  bollinger: "밴드를 벗어나거나 돌파",
  ichimoku: "구름 위·아래, 전환선 교차",
  program_net_buy: "프로그램이 사고판 금액의 차이",
  whale_net_buy: "큰손이 사고판 금액의 차이",
  vi_triggered: "급등락으로 거래가 멈춘 횟수",
  quote_wall: "큰 호가에 닿거나 돌파",
  quote_totals: "매수·매도 잔량 가운데 많은 쪽",
  quote_ratio: "매도 총잔량 ÷ 매수 총잔량",
  market_cap: "회사 크기",
  custom_indicator: "내 지표 코드의 변수",
};
const VALUE_FIELDS: Partial<Record<KindChoice, Options<BarField>>> = { new_high: PRICE_FIELDS, new_low: BAR_FIELDS, value_range: PRICE_FIELDS };

const FIELD_NAME: Record<Exclude<FieldKey, `lengths.${number}` | `param.${string}`>, string> = {
  recentBars: "최근 기간",
  n: "기간",
  min: "최소",
  max: "최대",
  back: "비교 봉 수",
  minPct: "최소 등락률",
  maxPct: "최대 등락률",
  withinPct: "거리",
  ago: "몇 봉 전",
  pct: "차이",
  compare: "견주는 값",
  times: "배수",
  length: "기간",
  fast: "빠른 기간",
  slow: "느린 기간",
  signal: "시그널 기간",
  value: "돌파 값",
  k: "%K 기간",
  d: "%D 기간",
  smooth: "평활 기간",
  conversion: "전환선 기간",
  base: "기준선 기간",
  spanB: "선행스팬 B 기간",
  displacement: "이동 봉 수",
  days: "기간",
  minMillionWon: "최소",
  maxMillionWon: "최대",
  minCount: "횟수",
  within: "순위",
  period: "봉 주기",
  minWallEok: "최소 벽 금액",
  minRatio: "우위 배수",
  minTotalEok: "최소 총잔량",
  streak: "연속 돌파",
  closeMinPct: "종가 최소",
  closeMaxPct: "종가 최대",
  code: "코드의 숫자",
  indicator: "지표",
};
const KIND_FIELD_NAME: { [K in KindChoice]?: Partial<Record<FieldKey, string>> } = {
  new_high: { n: "신고가 기간" },
  new_low: { n: "신저가 기간" },
  volume_high: { n: `${NEW_HIGH_NAME.volume} 기간` },
  traded_value_high: { n: `${NEW_HIGH_NAME.traded_value} 기간` },
  surge: { n: "평균 기간" },
  volume_percent: { minPct: "거래량 %" },
  volume_pivot_breakout: { n: "기준봉 기간", streak: "연속 돌파", within: "첫 돌파 거리", closeMinPct: "종가 최소", closeMaxPct: "종가 최대" },
  ma_position: { length: "이평 기간" },
  ma_cross: { fast: "짧은 이평", slow: "긴 이평" },
  rsi: { length: "RSI 기간" },
  bollinger: { k: "표준편차 배수" },
  quote_ratio: { streak: "연속 유지" },
  custom_indicator: { value: "기준값" },
};

const LENGTHS = "lengths.";
const isLengthKey = (key: FieldKey): key is `lengths.${number}` => key.startsWith(LENGTHS);

const PARAM = "param.";
const isParamKey = (key: FieldKey): key is `param.${string}` => key.startsWith(PARAM);
const paramName = (spec: ScriptParamSpec) => spec.label ?? spec.name ?? "값";

const paramSpecs = (line: CustomDraft, custom: CustomContext | undefined): readonly ScriptParamSpec[] => {
  const specs = custom?.shelf.entries.find((entry) => entry.id === line.indicatorId)?.definition?.params ?? [];
  return specs.filter((spec, at) => specs.findIndex((other) => customParamKey(other) === customParamKey(spec)) === at);
};

export function fieldName(kind: KindChoice, key: FieldKey, specs: readonly ScriptParamSpec[] = []): string {
  if (isLengthKey(key)) return `이평 ${Number(key.slice(LENGTHS.length)) + 1}`;
  if (isParamKey(key)) {
    const spec = specs.find((held) => customParamKey(held) === key.slice(PARAM.length));
    return spec ? paramName(spec) : key.slice(PARAM.length);
  }
  return KIND_FIELD_NAME[kind]?.[key] ?? FIELD_NAME[key];
}

export function errorText(kind: KindChoice, key: FieldKey, message: string, specs: readonly ScriptParamSpec[] = []): string {
  return key === "compare" ? message : `${fieldName(kind, key, specs)}: ${message}`;
}

const MINUTE_BAR_COUNTS = ["5", "10", "20", "60", "120"] as const;
const MINUTE_RECENT_BARS = ["1", "2", "3", "6", "12"] as const;
const BAR_COUNTS: Record<ScreenPeriod, readonly string[]> = { "1m": MINUTE_BAR_COUNTS, "3m": MINUTE_BAR_COUNTS, "5m": MINUTE_BAR_COUNTS, "10m": MINUTE_BAR_COUNTS, "15m": MINUTE_BAR_COUNTS, "30m": MINUTE_BAR_COUNTS, "60m": MINUTE_BAR_COUNTS, D: ["5", "20", "60", "120", "250"], W: ["4", "13", "26", "52"], M: ["3", "6", "12", "24"] };
const RECENT_BARS: Record<ScreenPeriod, readonly string[]> = { "1m": MINUTE_RECENT_BARS, "3m": MINUTE_RECENT_BARS, "5m": MINUTE_RECENT_BARS, "10m": MINUTE_RECENT_BARS, "15m": MINUTE_RECENT_BARS, "30m": MINUTE_RECENT_BARS, "60m": MINUTE_RECENT_BARS, D: ["1", "3", "5", "10", "20"], W: ["1", "2", "4", "8"], M: ["1", "2", "3", "6"] };
const RANK_PRESETS = { within: ["10", "20", "30", "50", "100", "200"] } as const;
const VOLUME_RANGE_PRESETS = ["100000", "200000", "500000", "1000000", "5000000"] as const;
const TRADED_VALUE_RANGE_PRESETS = ["100", "300", "500", "1000", "3000"] as const;
const INDICATOR_PRESETS: { [K in KindChoice]?: Partial<Record<FieldKey, readonly string[]>> } = {
  volume_range: { min: VOLUME_RANGE_PRESETS, max: VOLUME_RANGE_PRESETS },
  traded_value_range: { min: TRADED_VALUE_RANGE_PRESETS, max: TRADED_VALUE_RANGE_PRESETS },
  rsi: { length: ["9", "14", "21"], min: ["20", "30", "50"], max: ["50", "70", "80"], value: ["30", "50", "70"] },
  macd: { fast: ["5", "12"], slow: ["26", "35"], signal: ["5", "9"] },
  stochastic: { k: ["5", "9", "14"], d: ["3", "5"], smooth: ["1", "3"], min: ["20", "50"], max: ["50", "80"] },
  bollinger: { length: ["10", "20", "40"], k: ["1.5", "2", "2.5", "3"] },
  ichimoku: { conversion: ["9"], base: ["26"], spanB: ["52"], displacement: ["26"] },
  surge: { times: ["2", "3", "5", "10"] },
  volume_percent: { minPct: ["150", "200", "300", "500", "1000"] },
  near_extreme: { withinPct: ["1", "3", "5", "10"] },
  price_compare: { ago: ["2", "3", "5", "10"], pct: ["1", "3", "5", "10"] },
  change: { minPct: ["-5", "0", "3", "5", "10"], maxPct: ["-5", "0", "3", "5", "10"] },
  program_net_buy: { days: ["1", "3", "5", "10", "20"], minMillionWon: ["100", "500", "1000", "5000"], maxMillionWon: ["-1000", "-100", "0", "1000"] },
  whale_net_buy: { days: ["1", "3", "5", "10", "20"], minMillionWon: ["100", "500", "1000", "5000"], maxMillionWon: ["-1000", "-100", "0", "1000"] },
  vi_triggered: { days: ["1", "3", "5", "10", "20"], minCount: ["1", "2", "3", "5"] },
  traded_value_rank: RANK_PRESETS,
  volume_rank: RANK_PRESETS,
  gain_rank: RANK_PRESETS,
  loss_rank: RANK_PRESETS,
  quote_wall: { minWallEok: ["0.5", "1", "3", "5", "10"] },
  quote_totals: { minRatio: ["1.2", "1.5", "2", "3"], minTotalEok: ["5", "10", "30", "50", "100"] },
  quote_ratio: { min: ["0.5", "1", "1.5", "2", "3"], max: ["0.3", "0.5", "0.8", "1", "2"], value: ["0.5", "1", "1.5", "2"], streak: ["2", "3", "5", "10"], minTotalEok: ["5", "10", "30", "50", "100"] },
  volume_pivot_breakout: { streak: ["2", "3", "5"], within: ["3", "5", "10", "20"], closeMinPct: ["-2", "0", "2", "5"], closeMaxPct: ["5", "8", "10", "15"] },
};
const BAR_COUNT_FIELDS: ReadonlySet<FieldKey> = new Set(["n", "back"]);
const MA_FIELDS: ReadonlySet<KindChoice> = new Set(["ma_position", "ma_alignment", "ma_cross"]);

export function presetsOf(kind: KindChoice, field: FieldKey): { values: (period: ScreenPeriod) => readonly string[]; periodic: boolean } {
  if (field === "recentBars") return { values: (period) => RECENT_BARS[period], periodic: true };
  if (BAR_COUNT_FIELDS.has(field) || (MA_FIELDS.has(kind) && (isLengthKey(field) || field === "length" || field === "fast" || field === "slow"))) return { values: (period) => BAR_COUNTS[period], periodic: true };
  const values = INDICATOR_PRESETS[kind]?.[field] ?? [];
  if (kind === "quote_ratio" && field === "streak") {
    return { values: (period) => (isMinutePeriod(period) ? values.filter((v) => Number(v) <= MINUTE_REGULAR_BARS_PER_DAY[period]) : values), periodic: false };
  }
  return { values: () => values, periodic: false };
}

const labelOf = <T extends string>(options: Options<T>, value: T) => options.find(([v]) => v === value)?.[1] ?? "";

export const Word = ({ children, spaced = false }: { children: ReactNode; spaced?: boolean }) => <span className={spaced ? "sentence-word gap-1" : "sentence-word"}>{children}</span>;

interface NumberProps {
  ui: LineUi;
  field: FieldKey;
  value: string;
  unit?: string;
  name?: string;
  onChange(value: string): void;
}

export function NumberBox({ ui, field, value, unit: givenUnit, name: givenName, onChange }: NumberProps) {
  const error = ui.errors[field];
  const name = givenName ?? fieldName(ui.kind, field);
  const { values, periodic } = presetsOf(ui.kind, field);
  const period = ui.numberPeriod.value;
  const periodOptions = isMinuteOnlyKind(ui.kind)
    ? MINUTE_PERIOD_SELECT_OPTIONS
    : PERIOD_SELECT_OPTIONS;
  const recent = field === "recentBars";
  const unit = recent ? "봉" : periodic ? UNIT[period] : (givenUnit ?? "");
  return <NumberToken label={`${ui.label} ${name}`} meaning={recent ? "최근 봉 수. 1봉은 최신 봉입니다" : periodic ? `${name} (${unit} 단위 봉 개수)` : name} unit={unit} value={value} error={error} describedBy={error ? `${ui.base}-${field}-error` : undefined} presets={values(period)} period={periodic ? period : undefined} periodOptions={periodOptions}
    onChange={(next, nextPeriod) => { if (periodic && nextPeriod) ui.numberPeriod.apply(field, next, nextPeriod); else onChange(next); }} />;
}

const CHOICE_FIELD = "ui-field px-1.5";

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  options: Options<T>;
  onChange(value: T): void;
}

export function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  return <Select label={label} value={value} options={options.map(([value, label]) => ({ value, label }))} onChange={onChange} className={CHOICE_FIELD} />;
}

interface RangeProps {
  ui: LineUi;
  keys: readonly ["min", "max"] | readonly ["minPct", "maxPct"] | readonly ["minMillionWon", "maxMillionWon"];
  unit: string;
  min: string;
  max: string;
  end: string;
  onChange(min: string, max: string): void;
}

const RANGE_MODES: Options<"min" | "max" | "range"> = [["min", "이상"], ["max", "이하"], ["range", "이상 ~"]];

function RangeTokens({ ui, keys: [minKey, maxKey], unit, min, max, end, onChange }: RangeProps) {
  const mode = min !== "" && max !== "" ? "range" : max !== "" ? "max" : "min";
  const modeChoice = <Select label={`${ui.label} 비교`} value={mode} options={RANGE_MODES.map(([value, label]) => ({ value, label, hint: value === "range" ? "범위" : undefined }))} onChange={(next) => onChange(next === "max" ? "" : min || max, next === "min" ? "" : max || min)} className={CHOICE_FIELD} />;
  return <>
    {mode !== "max" && <Word><NumberBox ui={ui} field={minKey} value={min} unit={unit} onChange={(v) => onChange(v, max)} />{unit}</Word>}
    {mode === "max" ? <Word><NumberBox ui={ui} field={maxKey} value={max} unit={unit} onChange={(v) => onChange(min, v)} />{unit}</Word> : <Word>{modeChoice}{mode === "min" && end}</Word>}
    {mode === "range" && <Word><NumberBox ui={ui} field={maxKey} value={max} unit={unit} onChange={(v) => onChange(min, v)} />{unit}</Word>}
    {mode === "max" ? <Word>{modeChoice}{end}</Word> : mode === "range" && <span>이하{end}</span>}
  </>;
}

const BOUNDS = ["min", "max"] as const;

const COMPARES = optionsOf(COMPARE_LABEL, ["cross_up", "cross_down", "above", "below"]);
const AGAINST_VALUE = "value";

function CustomFields({ ui, line, onChange }: { ui: LineUi; line: CustomDraft; onChange(line: ConditionDraft): void }) {
  const choices = ui.custom?.shelf.entries.find((entry) => entry.id === line.indicatorId)?.definition?.choices ?? [];
  const optionOf = (choice: (typeof choices)[number]) => ({ value: outputKey(choice), label: choiceLabel(choice, choices), group: choice.boolean ? CHOICE_GROUP.holds : CHOICE_GROUP.number });
  const kept = (output: CustomDraft["output"]) => (findChoice(choices, output) ? [] : [{ value: outputKey(output), label: output.name, disabled: true }]);
  const outputs = [...kept(line.output), ...pickerChoices(choices).map(optionOf)];
  const output = <Select label={`${ui.label} 값`} value={outputKey(line.output)} options={outputs} onChange={(key) => {
    const choice = choices.find((held) => outputKey(held) === key);
    if (choice) onChange(chooseOutput(line, choice));
  }} className="ui-field px-2" />;
  if (line.op === "holds") return <Word spaced>{output}맞은</Word>;
  const against = line.against.kind === "output" ? line.against.output : null;
  const others = [
    { value: AGAINST_VALUE, label: "기준값" },
    ...(against ? kept(against) : []),
    ...choices.filter((choice) => !choice.boolean && outputKey(choice) !== outputKey(line.output)).map((choice) => ({ value: outputKey(choice), label: choiceLabel(choice, choices) })),
  ];
  return <>
    <Word spaced>{output}값이</Word>
    <Word spaced>
      <Select label={`${ui.label} 견줄 것`} value={against ? outputKey(against) : AGAINST_VALUE} options={others} onChange={(key) => {
        const choice = choices.find((held) => outputKey(held) === key);
        if (choice) onChange({ ...line, against: { kind: "output", output: { from: choice.from, name: choice.name } } });
        else if (key === AGAINST_VALUE) onChange({ ...line, against: { kind: "value", value: "0" } });
      }} className="ui-field px-2" />
      {line.against.kind === "value" && <NumberBox ui={ui} field="value" value={line.against.value} onChange={(value) => onChange({ ...line, against: { kind: "value", value } })} />}
    </Word>
    <Choice label={`${ui.label} 비교`} value={line.op} options={COMPARES} onChange={(op) => onChange({ ...line, op })} />
  </>;
}

export function CustomParams({ ui, line, onChange }: { ui: LineUi; line: CustomDraft; onChange(line: ConditionDraft): void }) {
  const specs = paramSpecs(line, ui.custom);
  const unknown = ui.custom?.shelf.entries.some((entry) => entry.id === line.indicatorId && entry.definition !== null)
    ? Object.keys(line.params).filter((key) => !specs.some((spec) => customParamKey(spec) === key))
    : [];
  const without = (key: string) => Object.fromEntries(Object.entries(line.params).filter(([held]) => held !== key));
  if (specs.length === 0 && unknown.length === 0) return null;
  return <>
    {specs.map((spec) => {
      const key = customParamKey(spec);
      return <Word key={key} spaced>
        <span className="text-text-3">{paramName(spec)}</span>
        <NumberBox ui={ui} field={`param.${key}`} name={paramName(spec)} value={line.params[key] ?? numberText(spec.value)} onChange={(text) => onChange({ ...line, params: Number(text.replaceAll(",", "")) === spec.value ? without(key) : { ...line.params, [key]: text } })} />
      </Word>;
    })}
    {unknown.map((key) => <button key={key} type="button" className="ui-chip" aria-label={`${ui.label} ${key} 값 지우기`} onClick={() => onChange({ ...line, params: without(key) })}>{key} {line.params[key]}<CloseIcon size={10} /></button>)}
  </>;
}

function MinTotalToggle({
  ui,
  enabled,
  value,
  onToggle,
  onValue,
}: {
  ui: LineUi;
  enabled: boolean;
  value: string;
  onToggle(): void;
  onValue(value: string): void;
}) {
  return (
    <>
      <button type="button" aria-label={`${ui.label} 최소 총잔량 사용`} aria-pressed={enabled} className="ui-chip" onClick={onToggle}>
        최소 총잔량
      </button>
      {enabled && (
        <Word>
          <NumberBox ui={ui} field="minTotalEok" value={value} onChange={onValue} />억 원 이상
        </Word>
      )}
    </>
  );
}

interface KindProps {
  ui: LineUi;
  line: ConditionDraft;
  onChange(line: ConditionDraft): void;
}

export function KindFields({ ui, line, onChange }: KindProps) {
  const unit = UNIT[line.period];
  const choice = (name: string) => `${ui.label} ${name}`;
  const number = (field: FieldKey, value: string, apply: (value: string) => void) => <NumberBox ui={ui} field={field} value={value} onChange={apply} />;
  const direction = <L extends Extract<ConditionDraft, { direction: Direction }>>(directed: L, after = "") => (
    <Word><Choice label={choice("방향")} value={directed.direction} options={DIRECTIONS} onChange={(direction) => onChange({ ...directed, direction })} />{after}</Word>
  );
  switch (line.kind) {
    case "custom_indicator":
      return <CustomFields ui={ui} line={line} onChange={onChange} />;
    case "new_high":
    case "new_low": {
      const fields = VALUE_FIELDS[ui.kind];
      return (
        <>
          {fields
            ? <Word><Choice label={choice("값")} value={line.field} options={fields} onChange={(field) => onChange({ ...line, field })} />{particle(FIELD_LABEL[line.field], "이", "가")}</Word>
            : <span>{FIELD_LABEL[line.field]}{particle(FIELD_LABEL[line.field], "이", "가")}</span>}
          <Word>{number("n", line.n, (n) => onChange({ ...line, n }))}{unit}</Word>
          <span>{line.kind === "new_high" ? "최고" : "최저"}인</span>
        </>
      );
    }
    case "value_range": {
      const fields = VALUE_FIELDS[ui.kind];
      return (
        <>
          {fields
            ? <Word><Choice label={choice("값")} value={line.field} options={fields} onChange={(field) => onChange({ ...line, field })} />{particle(FIELD_LABEL[line.field], "이", "가")}</Word>
            : <span>{FIELD_LABEL[line.field]}{particle(FIELD_LABEL[line.field], "이", "가")}</span>}
          <RangeTokens ui={ui} keys={BOUNDS} unit={VALUE_UNIT[line.field]} min={line.min} max={line.max} end="인" onChange={(min, max) => onChange({ ...line, min, max })} />
        </>
      );
    }
    case "change":
      return (
        <>
          <span>종가가</span>
          <Word>{number("back", line.back, (back) => onChange({ ...line, back }))}{unit}</Word>
          <span>전보다</span>
          <RangeTokens ui={ui} keys={["minPct", "maxPct"]} unit="%" min={line.minPct} max={line.maxPct} end="인" onChange={(minPct, maxPct) => onChange({ ...line, minPct, maxPct })} />
        </>
      );
    case "near_extreme":
      return (
        <>
          <span>종가가</span>
          <Word>{number("n", line.n, (n) => onChange({ ...line, n }))}{unit}</Word>
          <Word><Choice label={choice("고점·저점")} value={line.extreme} options={EXTREMES} onChange={(extreme) => onChange({ ...line, extreme })} />에서</Word>
          <Word>{number("withinPct", line.withinPct, (withinPct) => onChange({ ...line, withinPct }))}%</Word>
          <span>이내인</span>
        </>
      );
    case "price_compare": {
      const sameValue = ui.errors.compare !== undefined;
      return (
        <>
          <Word><Choice label={choice("견주는 값")} value={line.left} options={PRICE_FIELDS} onChange={(left) => onChange({ ...line, left })} />{particle(FIELD_LABEL[line.left], "이", "가")}</Word>
          <Word>
            {line.bar === "ago" && <NumberBox ui={ui} field="ago" value={line.ago} unit="봉" onChange={(ago) => onChange({ ...line, ago })} />}
            <Select label={choice("견줄 봉")} value={line.bar} options={PRICE_COMPARE_BARS} onChange={(bar) => onChange({ ...line, bar })} className={CHOICE_FIELD} />
          </Word>
          <Word><Select label={choice("견줄 값")} value={line.right} options={PRICE_FIELDS.map(([value, label]) => ({ value, label }))} invalid={sameValue} describedBy={sameValue ? `${ui.base}-compare-error` : undefined} onChange={(right) => onChange({ ...line, right })} className={CHOICE_FIELD} />{comparedParticle(line.right, line.test)}</Word>
          {isPercentTest(line.test) && <Word><NumberBox ui={ui} field="pct" value={line.pct} unit="%" onChange={(pct) => onChange({ ...line, pct })} />%</Word>}
          <Select label={choice("견주는 방법")} value={line.test} options={PRICE_COMPARE_TESTS} onChange={(test) => onChange({ ...line, test })} className={CHOICE_FIELD} />
        </>
      );
    }
    case "surge":
      return (
        <>
          <Word><Choice label={choice("값")} value={line.field} options={SURGE_FIELDS} onChange={(field) => onChange({ ...line, field })} />{particle(FIELD_LABEL[line.field], "이", "가")}</Word>
          <span>직전</span>
          <Word>{number("n", line.n, (n) => onChange({ ...line, n }))}{unit}</Word>
          <span>평균의</span>
          <Word>{number("times", line.times, (times) => onChange({ ...line, times }))}배</Word>
          <span>이상인</span>
        </>
      );
    case "volume_percent":
      return (
        <>
          <span>{PREV_BAR_COMPARE[line.period]} 거래량</span>
          <Word>{number("minPct", line.minPct, (minPct) => onChange({ ...line, minPct }))}%</Word>
          <span>이상인</span>
        </>
      );
    case "volume_pivot_breakout": {
      const hasStreak = hasPivotBreakoutOption(line, "streak");
      const hasWithin = hasPivotBreakoutOption(line, "within");
      const hasCloseRange = hasPivotBreakoutOption(line, "closeRange");
      const verb = hasWithin || hasCloseRange ? "돌파했고," : "돌파한";
      return (
        <>
          <span>고가가 직전</span>
          <Word>{number("n", line.n, (n) => onChange({ ...line, n }))}{unit}</Word>
          {hasStreak ? (
            <>
              <span>중 거래량이 가장 많은 봉의 고가를</span>
              <span className="sentence-word scr-opt">
                {number("streak", line.streak!, (streak) => onChange({ ...line, streak }))}봉 연속
                <button
                  type="button"
                  className="scr-opt-x"
                  aria-label="연속 돌파 빼기"
                  title="연속 돌파 빼기"
                  onClick={() => onChange(togglePivotBreakoutOption(line, "streak", false))}
                >
                  <CloseIcon size={10} />
                </button>
              </span>
              <span>{verb}</span>
            </>
          ) : (
            <span>중 거래량이 가장 많은 봉의 고가를 {verb}</span>
          )}
          {hasWithin && (
            <span className="sentence-word scr-opt">
              첫 돌파는 기준봉 뒤
              {number("within", line.within!, (within) => onChange({ ...line, within }))}봉 안{hasCloseRange ? "" : "인"}
              <button
                type="button"
                className="scr-opt-x"
                aria-label="첫 돌파 거리 빼기"
                title="첫 돌파 거리 빼기"
                onClick={() => onChange(togglePivotBreakoutOption(line, "within", false))}
              >
                <CloseIcon size={10} />
              </button>
            </span>
          )}
          {hasCloseRange && (
            <span className="sentence-word scr-opt">
              종가가 기준봉 고가의
              {number("closeMinPct", line.closeMinPct ?? "", (closeMinPct) => onChange({ ...line, closeMinPct }))}~
              {number("closeMaxPct", line.closeMaxPct ?? "", (closeMaxPct) => onChange({ ...line, closeMaxPct }))}% 위인
              <button
                type="button"
                className="scr-opt-x"
                aria-label="종가 위치 빼기"
                title="종가 위치 빼기"
                onClick={() => onChange(togglePivotBreakoutOption(line, "closeRange", false))}
              >
                <CloseIcon size={10} />
              </button>
            </span>
          )}
        </>
      );
    }
    case "ma_position":
      return (
        <>
          <Word><Choice label={choice("값")} value={line.field} options={PRICE_FIELDS} onChange={(field) => onChange({ ...line, field })} />{particle(FIELD_LABEL[line.field], "이", "가")}</Word>
          <Word>{number("length", line.length, (length) => onChange({ ...line, length }))}{unit}</Word>
          <Choice label={choice("계산 방식")} value={line.method} options={METHODS} onChange={(method) => onChange({ ...line, method })} />
          <span>이동평균</span>
          <Word><Choice label={choice("위치")} value={line.side} options={SIDES} onChange={(side) => onChange({ ...line, side })} />인</Word>
        </>
      );
    case "ma_alignment":
      return (
        <>
          <Word>
            {line.lengths.map((length, i) => (
              <span key={i} className="contents">
                {i > 0 && "·"}
                {number(`lengths.${i}`, length, (value) => onChange({ ...line, lengths: line.lengths.map((l, j) => (j === i ? value : l)) }))}
              </span>
            ))}
            {unit}
          </Word>
          <span className="inline-flex">
            <button type="button" className="icon-btn h-6 w-6" aria-label={`${ui.label} 이평 더하기`} title="이평 더하기" disabled={line.lengths.length >= MAX_MA_LINES} onClick={() => onChange(addMaLine(line))}>
              <PlusIcon size={12} />
            </button>
            <button type="button" className="icon-btn h-6 w-6" aria-label={`${ui.label} 이평 빼기`} title="이평 빼기" disabled={line.lengths.length <= MIN_MA_LINES} onClick={() => onChange(removeMaLine(line))}>
              <CloseIcon size={10} />
            </button>
          </span>
          <Choice label={choice("계산 방식")} value={line.method} options={METHODS} onChange={(method) => onChange({ ...line, method })} />
          <span>이동평균이</span>
          <Word><Choice label={choice("배열")} value={line.order} options={ORDERS} onChange={(order) => onChange({ ...line, order })} />인</Word>
        </>
      );
    case "ma_cross":
      return (
        <>
          <Choice label={choice("계산 방식")} value={line.method} options={METHODS} onChange={(method) => onChange({ ...line, method })} />
          {line.fastLine === "ma" ? (
            <>
              <Choice label={choice("짧은 선")} value={line.fastLine} options={FAST_LINES} onChange={(fastLine) => onChange({ ...line, fastLine })} />
              <Word>{number("fast", line.fast, (fast) => onChange({ ...line, fast }))}{unit}선이</Word>
            </>
          ) : (
            <Word><Choice label={choice("짧은 선")} value={line.fastLine} options={FAST_LINES} onChange={(fastLine) => onChange({ ...line, fastLine })} />가</Word>
          )}
          <Word>{number("slow", line.slow, (slow) => onChange({ ...line, slow }))}{unit}선을</Word>
          {direction(line)}
          <span>교차한</span>
        </>
      );
    case "rsi":
      return (
        <>
          <Word>RSI({number("length", line.length, (length) => onChange({ ...line, length }))})가</Word>
          <Choice label={choice("판정")} value={line.test} options={RANGE_OR_BREAKOUT_TESTS} onChange={(test) => onChange({ ...line, test })} />
          {line.test === "range" ? (
            <RangeTokens ui={ui} keys={BOUNDS} unit="" min={line.min} max={line.max} end="인" onChange={(min, max) => onChange({ ...line, min, max })} />
          ) : (
            <>
              <Word>{number("value", line.value, (value) => onChange({ ...line, value }))}{particle(line.value, "을", "를")}</Word>
              {direction(line)}
              <span>돌파한</span>
            </>
          )}
        </>
      );
    case "macd":
      return (
        <>
          <span>MACD(빠른</span>
          <Word>{number("fast", line.fast, (fast) => onChange({ ...line, fast }))},</Word>
          <span>느린</span>
          <Word>{number("slow", line.slow, (slow) => onChange({ ...line, slow }))},</Word>
          <span>시그널</span>
          <Word>{number("signal", line.signal, (signal) => onChange({ ...line, signal }))})가</Word>
          {line.test === "vs_signal" ? (
            <>
              <Choice label={choice("판정")} value={line.test} options={MACD_TESTS} onChange={(test) => onChange({ ...line, test })} />
              <Word><Choice label={choice("위치")} value={line.side} options={SIDES} onChange={(side) => onChange({ ...line, side })} />인</Word>
            </>
          ) : (
            <>
              <Word><Choice label={choice("판정")} value={line.test} options={MACD_TESTS} onChange={(test) => onChange({ ...line, test })} />{particle(labelOf(MACD_TESTS, line.test), "을", "를")}</Word>
              {direction(line)}
              <span>{line.test === "signal_cross" ? "교차한" : "돌파한"}</span>
            </>
          )}
        </>
      );
    case "stochastic":
      return (
        <>
          <span>스토캐스틱(%K</span>
          <Word>{number("k", line.k, (k) => onChange({ ...line, k }))},</Word>
          <span>%D</span>
          <Word>{number("d", line.d, (d) => onChange({ ...line, d }))},</Word>
          <span>평활</span>
          <Word>{number("smooth", line.smooth, (smooth) => onChange({ ...line, smooth }))})의</Word>
          <span>%K가</span>
          {line.test === "cross" ? (
            <>
              <Word><Choice label={choice("판정")} value={line.test} options={STOCHASTIC_TESTS} onChange={(test) => onChange({ ...line, test })} />를</Word>
              {direction(line)}
              <span>교차한</span>
            </>
          ) : (
            <>
              <Choice label={choice("판정")} value={line.test} options={STOCHASTIC_TESTS} onChange={(test) => onChange({ ...line, test })} />
              <RangeTokens ui={ui} keys={BOUNDS} unit="" min={line.min} max={line.max} end="인" onChange={(min, max) => onChange({ ...line, min, max })} />
            </>
          )}
        </>
      );
    case "bollinger":
      return (
        <>
          <span>볼린저 밴드(기간</span>
          <Word>{number("length", line.length, (length) => onChange({ ...line, length }))},</Word>
          <span>배수</span>
          <Word>{number("k", line.k, (k) => onChange({ ...line, k }))})의</Word>
          {line.test === "outside" ? (
            <Word><Choice label={choice("위치")} value={line.side} options={BOLLINGER_SIDES} onChange={(side) => onChange({ ...line, side })} />{towardParticle(labelOf(BOLLINGER_SIDES, line.side))}</Word>
          ) : (
            <>
              <Word><Choice label={choice("밴드")} value={line.band} options={BANDS} onChange={(band) => onChange({ ...line, band })} />{particle(BAND_LABEL[line.band], "을", "를")}</Word>
              {direction(line)}
            </>
          )}
          <Choice label={choice("판정")} value={line.test} options={BOLLINGER_TESTS} onChange={(test) => onChange({ ...line, test })} />
        </>
      );
    case "ichimoku":
      return (
        <>
          <span>일목균형표(전환</span>
          <Word>{number("conversion", line.conversion, (conversion) => onChange({ ...line, conversion }))},</Word>
          <span>기준</span>
          <Word>{number("base", line.base, (base) => onChange({ ...line, base }))},</Word>
          <span>선행</span>
          <Word>{number("spanB", line.spanB, (spanB) => onChange({ ...line, spanB }))},</Word>
          <span>이동</span>
          <Word>{number("displacement", line.displacement, (displacement) => onChange({ ...line, displacement }))})의</Word>
          {line.test === "cloud" ? (
            <>
              <Choice label={choice("판정")} value={line.test} options={ICHIMOKU_TESTS} onChange={(test) => onChange({ ...line, test })} />
              <Word><Choice label={choice("위치")} value={line.side} options={SIDES} onChange={(side) => onChange({ ...line, side })} />인</Word>
            </>
          ) : (
            <>
              <Word><Choice label={choice("판정")} value={line.test} options={ICHIMOKU_TESTS} onChange={(test) => onChange({ ...line, test })} />이</Word>
              <span>기준선을</span>
              {direction(line)}
              <span>교차한</span>
            </>
          )}
        </>
      );
    case "market_cap":
      return <>
        <RangeTokens ui={ui} keys={BOUNDS} unit="억 원" min={line.min} max={line.max} end="이다" onChange={(min, max) => onChange({ ...line, min, max })} />
      </>;
    case "program_net_buy":
    case "whale_net_buy":
      return <>
        <span>최근</span>
        <Word>{number("days", line.days, (days) => onChange({ ...line, days }))}일</Word>
        <RangeTokens ui={ui} keys={["minMillionWon", "maxMillionWon"]} unit="백만 원" min={line.minMillionWon} max={line.maxMillionWon} end="이다" onChange={(minMillionWon, maxMillionWon) => onChange({ ...line, minMillionWon, maxMillionWon })} />
      </>;
    case "vi_triggered":
      return <>
        <span>최근</span>
        <Word>{number("days", line.days, (days) => onChange({ ...line, days }))}일</Word>
        <Word>{number("minCount", line.minCount, (minCount) => onChange({ ...line, minCount }))}회</Word>
        <span>이상이다</span>
      </>;
    case "rank":
      return <>
        <Word>{number("within", line.within, (within) => onChange({ ...line, within }))}위</Word>
        <span>안이다</span>
      </>;
    case "quote_wall":
      return <>
        <Choice label={choice("기준 봉")} value={line.basis} options={QUOTE_WALL_BASES} onChange={(basis) => onChange({ ...line, basis })} />
        <Choice label={choice("방향")} value={line.side} options={QUOTE_WALL_SIDES} onChange={(side) => onChange({ ...line, side })} />
        <span>에</span>
        <Word><Choice label={choice("판정")} value={line.test} options={QUOTE_WALL_TESTS} onChange={(test) => onChange({ ...line, test })} />한</Word>
        <button type="button" aria-label={choice("최소 벽 금액 사용")} aria-pressed={line.minWallEnabled} className="ui-chip" onClick={() => onChange({ ...line, minWallEnabled: !line.minWallEnabled })}>
          최소 벽 금액
        </button>
        {line.minWallEnabled && (
          <Word>{number("minWallEok", line.minWallEok, (minWallEok) => onChange({ ...line, minWallEok }))}억 원 이상</Word>
        )}
      </>;
    case "quote_totals":
      return <>
        <span>총잔량이</span>
        <Word><Choice label={choice("모드")} value={line.mode} options={QUOTE_TOTALS_MODES} onChange={(mode) => onChange(setQuoteTotalsMode(line, mode))} />{line.mode === "to_buy" || line.mode === "to_sell" ? "한" : "인"}</Word>
        <button type="button" aria-label={choice("배수 필터 사용")} aria-pressed={line.minRatioEnabled} className="ui-chip" onClick={() => onChange({ ...line, minRatioEnabled: !line.minRatioEnabled })}>
          배수
        </button>
        {line.minRatioEnabled && (
          <Word>{number("minRatio", line.minRatio, (minRatio) => onChange({ ...line, minRatio }))}배 이상</Word>
        )}
        <MinTotalToggle ui={ui} enabled={line.minTotalEnabled} value={line.minTotalEok} onToggle={() => onChange({ ...line, minTotalEnabled: !line.minTotalEnabled })} onValue={(minTotalEok) => onChange({ ...line, minTotalEok })} />
      </>;
    case "quote_ratio":
      return <>
        <span>호가비가</span>
        <Choice label={choice("판정")} value={line.test} options={RANGE_OR_BREAKOUT_TESTS} onChange={(test) => onChange({ ...line, test })} />
        {line.test === "range" ? (
          <RangeTokens ui={ui} keys={BOUNDS} unit="배" min={line.min} max={line.max} end="인" onChange={(min, max) => onChange({ ...line, min, max })} />
        ) : (
          <>
            <Word>{number("value", line.value, (value) => onChange({ ...line, value }))}배를</Word>
            {direction(line)}
            <span>돌파한</span>
          </>
        )}
        <button type="button" aria-label={choice("연속 유지 사용")} aria-pressed={line.streakEnabled} className="ui-chip" onClick={() => onChange({ ...line, streakEnabled: !line.streakEnabled })}>
          연속 유지
        </button>
        {line.streakEnabled && (
          <Word>{number("streak", line.streak, (streak) => onChange({ ...line, streak }))}봉 이상</Word>
        )}
        <MinTotalToggle ui={ui} enabled={line.minTotalEnabled} value={line.minTotalEok} onToggle={() => onChange({ ...line, minTotalEnabled: !line.minTotalEnabled })} onValue={(minTotalEok) => onChange({ ...line, minTotalEok })} />
      </>;
  }
}
