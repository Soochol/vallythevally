import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import { COMPARE_LABEL } from "../../lib/customCondition";
import { object, partner, subject } from "../../lib/josa";
import { BAND_LABEL, DIRECTION_LABEL, EXTREME_LABEL, FIELD_LABEL, isBarKind, KIND_LABEL, MA_ORDER_LABEL, PERIOD_NAME, PREV_BAR_COMPARE, QUOTE_TOTALS_MODE_LABEL, QUOTE_WALL_SIDE_LABEL, QUOTE_WALL_TEST_LABEL, RANK_LABEL, SIDE_LABEL, UNIT, VALUE_UNIT } from "../../lib/screener";
import type { ConditionDraft, CustomDraft, FieldKey, PriceCompareFields } from "../screen-dialog/screenForm";

export interface NumberWord {
  readonly field: FieldKey;
  readonly value: string;
  readonly unit: string;
}

export type ConditionWord = string | NumberWord;

const number = (field: FieldKey, value: string, unit = ""): NumberWord => ({ field, value, unit });

function range(keys: readonly [FieldKey, FieldKey], min: string, max: string, unit: string): ConditionWord[] {
  const [minKey, maxKey] = keys;
  if (min !== "" && max !== "") return [number(minKey, min), "~", number(maxKey, max, unit)];
  return max !== "" ? [number(maxKey, max, unit), " 이하"] : [number(minKey, min, unit), " 이상"];
}

function comparedPrice(line: PriceCompareFields, period: ScreenPeriod): ConditionWord[] {
  const right = FIELD_LABEL[line.right];
  const particle = (word: string) => (line.test === "equal" ? partner(word) : `${word}보다`);
  const against: ConditionWord[] =
    line.bar === "ago"
      ? [number("ago", line.ago, UNIT[period]), ` 전 ${particle(right)} `]
      : [`${line.bar === "same" ? "" : period === "D" ? "전일 " : "직전 봉 "}${particle(right)} `];
  const test: Record<PriceCompareFields["test"], ConditionWord[]> = {
    above: ["높음"],
    at_least: ["높거나 같음"],
    below: ["낮음"],
    at_most: ["낮거나 같음"],
    equal: ["같음"],
    above_by: [number("pct", line.pct, "%"), " 이상 높음"],
    below_by: [number("pct", line.pct, "%"), " 이상 낮음"],
  };
  return [`${subject(FIELD_LABEL[line.left])} `, ...against, ...test[line.test]];
}

function customWords(line: CustomDraft, name: string): ConditionWord[] {
  if (line.op === "holds") return [`${name} · ${line.output.name}`];
  const apart = line.op === "above" || line.op === "below";
  const compared = COMPARE_LABEL[line.op].replace(/한$/, "").replace(/큰$/, "큼").replace(/작은$/, "작음");
  const head = `${name} · ${line.output.name} `;
  if (line.against.kind === "output") return [`${head}${apart ? line.against.output.name : object(line.against.output.name)}${apart ? "" : " "}${compared}`];
  return [head, number("value", line.against.value), apart ? compared : ` ${compared}`];
}

function kindWords(line: ConditionDraft, indicatorName: string | undefined): ConditionWord[] {
  const unit = UNIT[line.period];
  const toward = "direction" in line ? DIRECTION_LABEL[line.direction] : "";
  switch (line.kind) {
    case "new_high":
    case "new_low": {
      const amount = line.field === "volume" || line.field === "traded_value";
      const high = line.kind === "new_high";
      return [`${amount ? FIELD_LABEL[line.field] : subject(FIELD_LABEL[line.field])} `, number("n", line.n, unit), amount ? (high ? " 최고" : " 최저") : high ? " 신고가" : " 신저가"];
    }
    case "value_range":
      return [`${FIELD_LABEL[line.field]} `, ...range(["min", "max"], line.min, line.max, VALUE_UNIT[line.field].replace(" 원", ""))];
    case "change":
      return [...(line.back === "1" ? ["등락률 "] : [number("back", line.back, unit), " 전보다 "]), ...range(["minPct", "maxPct"], line.minPct, line.maxPct, "%")];
    case "near_extreme":
      return [number("n", line.n, unit), ` ${EXTREME_LABEL[line.extreme]}에서 `, number("withinPct", line.withinPct, "%"), " 안"];
    case "price_compare":
      return comparedPrice(line, line.period);
    case "surge":
      return [`${FIELD_LABEL[line.field]} `, number("n", line.n, unit), " 평균의 ", number("times", line.times, "배"), " 이상"];
    case "volume_percent":
      return [`거래량 ${PREV_BAR_COMPARE[line.period]} `, number("minPct", line.minPct, "%"), " 이상"];
    case "volume_pivot_breakout":
      return [
        number("n", line.n, unit),
        " 최다 거래량 봉의 고가 돌파",
        ...(line.streak !== undefined ? [", ", number("streak", line.streak, "봉"), " 연속"] : []),
        ...(line.within !== undefined ? [", ", number("within", line.within, "봉"), " 안"] : []),
        ...(line.closeMinPct !== undefined || line.closeMaxPct !== undefined ? [", 종가 ", ...range(["closeMinPct", "closeMaxPct"], line.closeMinPct ?? "", line.closeMaxPct ?? "", "%")] : []),
      ];
    case "ma_position":
      return [`${subject(FIELD_LABEL[line.field])} `, number("length", line.length, unit), ` ${line.method === "ema" ? "지수 이평" : "이평"} ${SIDE_LABEL[line.side]}`];
    case "ma_alignment":
      return [...line.lengths.flatMap((length, at): ConditionWord[] => [...(at > 0 ? ["·"] : []), number(`lengths.${at}`, length, at === line.lengths.length - 1 ? unit : "")]), ` ${line.method === "ema" ? "지수 이평" : "이평"} ${MA_ORDER_LABEL[line.order]}`];
    case "ma_cross":
      return [...(line.fastLine === "ma" ? [number("fast", line.fast, unit), " 이평이 "] : ["종가가 "]), number("slow", line.slow, unit), ` ${line.method === "ema" ? "지수 " : ""}이평을 ${toward} 교차`];
    case "rsi":
      return ["RSI(", number("length", line.length), ") ", ...(line.test === "range" ? range(["min", "max"], line.min, line.max, "") : [number("value", line.value), ` ${toward} 돌파`])];
    case "macd": {
      const test = { vs_signal: `시그널 ${SIDE_LABEL[line.side]}`, signal_cross: `시그널을 ${toward} 교차`, zero_breakout: `0선을 ${toward} 돌파` }[line.test];
      return ["MACD(", number("fast", line.fast), ", ", number("slow", line.slow), ", ", number("signal", line.signal), `) ${test}`];
    }
    case "stochastic":
      return ["%K(", number("k", line.k), ", ", number("smooth", line.smooth), ") ", ...(line.test === "cross" ? ["%D(", number("d", line.d), `)를 ${toward} 교차`] : range(["min", "max"], line.min, line.max, ""))];
    case "bollinger":
      return ["볼린저(", number("length", line.length), ", ", number("k", line.k), `) ${line.test === "outside" ? (line.side === "above" ? "상단 위" : "하단 아래") : `${object(BAND_LABEL[line.band])} ${toward} 돌파`}`];
    case "ichimoku":
      return ["일목(", number("conversion", line.conversion), ", ", number("base", line.base), ", ", number("spanB", line.spanB), ", ", number("displacement", line.displacement), `) ${line.test === "cloud" ? `구름 ${SIDE_LABEL[line.side]}` : `전환선이 기준선을 ${toward} 교차`}`];
    case "market_cap":
      return ["시가총액 ", ...range(["min", "max"], line.min, line.max, "억")];
    case "program_net_buy":
    case "whale_net_buy":
      return [`${KIND_LABEL[line.kind]} `, number("days", line.days, "일"), " ", ...range(["minMillionWon", "maxMillionWon"], line.minMillionWon, line.maxMillionWon, "백만")];
    case "vi_triggered":
      return ["VI 발동 ", number("days", line.days, "일"), " 안 ", number("minCount", line.minCount, "회"), " 이상"];
    case "rank":
      return [`${RANK_LABEL[line.by]} `, number("within", line.within, "위"), " 안"];
    case "quote_wall":
      return [`${line.basis === "previous" ? "직전 봉 " : ""}${QUOTE_WALL_SIDE_LABEL[line.side]} ${QUOTE_WALL_TEST_LABEL[line.test]}`, ...(line.minWallEnabled ? [", ", number("minWallEok", line.minWallEok, "억"), " 이상"] : [])];
    case "quote_totals":
      return [`총잔량 ${QUOTE_TOTALS_MODE_LABEL[line.mode]}`, ...(line.minRatioEnabled ? [", ", number("minRatio", line.minRatio, "배"), " 이상"] : []), ...(line.minTotalEnabled ? [", 합 ", number("minTotalEok", line.minTotalEok, "억"), " 이상"] : [])];
    case "quote_ratio":
      return [
        "호가비 ",
        ...(line.test === "range" ? range(["min", "max"], line.min, line.max, "배") : [number("value", line.value, "배"), ` ${toward} 돌파`]),
        ...(line.streakEnabled ? [", ", number("streak", line.streak, "봉"), " 연속"] : []),
        ...(line.minTotalEnabled ? [", 합 ", number("minTotalEok", line.minTotalEok, "억"), " 이상"] : []),
      ];
    case "custom_indicator":
      return customWords(line, indicatorName ?? KIND_LABEL.custom_indicator);
  }
}

export function conditionWords(line: ConditionDraft, indicatorName?: string): ConditionWord[] {
  const bars: ConditionWord[] = isBarKind(line.kind) ? [...(line.period === "D" ? [] : [`${PERIOD_NAME[line.period]} `]), ...(line.recentBars === "1" ? [] : ["최근 ", number("recentBars", line.recentBars, "봉"), " 안 "])] : [];
  return [...bars, ...kindWords(line, indicatorName)];
}

export const isNumberWord = (word: ConditionWord): word is NumberWord => typeof word !== "string";

export const conditionSentence = (words: readonly ConditionWord[]): string => words.map((word) => (isNumberWord(word) ? `${word.value}${word.unit}` : word)).join("");

export function mainNumber(words: readonly ConditionWord[]): NumberWord | null {
  return words.filter(isNumberWord).at(-1) ?? null;
}

export function withNumber(line: ConditionDraft, field: FieldKey, value: string): ConditionDraft {
  if (field.startsWith("lengths.") && line.kind === "ma_alignment") {
    const at = Number(field.slice("lengths.".length));
    return { ...line, lengths: line.lengths.map((length, index) => (index === at ? value : length)) };
  }
  if (field === "value" && line.kind === "custom_indicator") return { ...line, against: { kind: "value", value } };
  return { ...line, [field]: value } as ConditionDraft;
}
