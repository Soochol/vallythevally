import type { BacktestFillAt } from "../../../api/generated/BacktestFillAt";
import type { ScriptAnalysis, ScriptSummaryLine } from "../../../wasm/script/script";
import { NAME_PATTERN } from "../../../lib/codeName";
import { appendStatement, callArgRange, callSpans, formatNumber, locate, nameUses, setCallArg, setParamValue, type ArgName, type Located } from "../codeText";
import type { BarUnit } from "./phrase";

export type FillAt = BacktestFillAt;

export interface Hold {
  bars: number;
  at: FillAt;
}

export interface FillTimes {
  buyAt: FillAt;
  hold: Hold | null;
}

export type Analyze = (source: string) => ScriptAnalysis;

export const AT_LABEL: Record<FillAt, string> = { open: "시가", close: "종가" };

export function fillWords(bar: BarUnit) {
  const one = bar === "일" ? "날" : bar;
  return { buy: { open: `다음${bar === "일" ? "" : " "}${one} 시가`, close: `${bar === "일" ? "신호일" : `신호 난 ${bar}`} 종가` } satisfies Record<FillAt, string>, boughtBar: `산 ${one}`, sameBar: bar === "일" ? "그날" : `그 ${bar}` };
}

const numberIn = (text: string | undefined) => (text === undefined ? null : Number(text.replaceAll(",", "")));

export function fillTimesOf(summary: ReadonlyArray<ScriptSummaryLine>): FillTimes {
  const buy = summary.find((line) => line.text.startsWith("매수: "));
  const stop = summary.find((line) => line.text.startsWith("시간 청산: "))?.text;
  let hold: Hold | null = null;
  if (stop?.includes("산 봉의 종가에")) hold = { bars: 0, at: "close" };
  else if (stop) {
    const closed = numberIn(/산 봉에서 ([\d,.]+)봉 뒤 종가/.exec(stop)?.[1]);
    const bars = closed ?? numberIn(/진입 뒤 ([\d,.]+)봉/.exec(stop)?.[1]);
    if (bars !== null) hold = { bars, at: closed === null ? "open" : "close" };
  }
  return { buyAt: buy?.text.includes("그 봉 종가에 산다") ? "close" : "open", hold };
}

export const minBars = (buyAt: FillAt, sellAt: FillAt) => (buyAt === "open" && sellAt === "close" ? 0 : 1);

export const canFillAtClose = (source: string, minute: boolean) => !minute && callSpans(source, "rebalance").length === 0;

const BARE_NAME = new RegExp(`^${NAME_PATTERN}$`);

function numberEdits(located: Located, call: string, arg: ArgName, value: number): string[] {
  const span = callSpans(located.source, call)[0];
  if (!span) return [];
  const range = callArgRange(located.source, span, arg);
  const written = range ? located.source.slice(range.start, range.end) : "";
  const param = range && located.params.find((item) => (item.range.start >= range.start && item.range.end <= range.end) || (BARE_NAME.test(written) && item.name === written.normalize("NFC") && nameUses(located.source, written) === 2));
  const tuned = param && value >= param.low && value <= param.high ? [setParamValue(located, param.id, value).source] : [];
  return [...tuned, setCallArg(located.source, span, arg, formatNumber(value))];
}

function firstHolding(sources: string[], analyze: Analyze, holds: (summary: ScriptSummaryLine[]) => boolean): Located | null {
  for (const source of sources) {
    const analysis = analyze(source);
    if (analysis.ok && holds(analysis.summary)) return locate(source, analysis.source);
  }
  return null;
}

const withAt = (source: string, call: string, at: FillAt) => {
  const span = callSpans(source, call)[0];
  return span ? setCallArg(source, span, { name: "at", position: null }, at === "close" ? '"close"' : null) : source;
};

export function retimed(located: Located, want: FillTimes, analyze: Analyze): Located | null {
  const analysis = analyze(located.source);
  if (!analysis.ok) return null;
  const now = fillTimesOf(analysis.summary);
  const counted = want.hold && want.hold.bars !== now.hold?.bars ? numberEdits(located, "time_stop", { name: "bars", position: 0 }, want.hold.bars) : [located.source];
  const timed = counted.map((source) => {
    const bought = want.buyAt === now.buyAt ? source : withAt(source, "buy", want.buyAt);
    return want.hold && want.hold.at !== now.hold?.at ? withAt(bought, "time_stop", want.hold.at) : bought;
  });
  return firstHolding(timed, analyze, (summary) => {
    const read = fillTimesOf(summary);
    return read.buyAt === want.buyAt && read.hold?.bars === want.hold?.bars && read.hold?.at === want.hold?.at;
  });
}

export function takeProfitsOf(source: string, summary: ReadonlyArray<ScriptSummaryLine>): { count: number; pct: number | null } {
  const count = callSpans(source, "take_profit").length;
  const line = count === 1 ? summary.find((item) => /^(분할 )?익절: /.test(item.text)) : undefined;
  return { count, pct: numberIn(line && /([\d,.]+)% 오르면/.exec(line.text)?.[1]) };
}

export function withTakeProfit(located: Located, pct: number, analyze: Analyze): Located | null {
  const { count } = takeProfitsOf(located.source, []);
  if (count > 1) return null;
  const sources = count === 0 ? [appendStatement(located, `take_profit(${formatNumber(pct)})`).source] : numberEdits(located, "take_profit", { name: "pct", position: 0 }, pct);
  return firstHolding(sources, analyze, (summary) => takeProfitsOf(sources[0]!, summary).pct === pct);
}
