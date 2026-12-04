import type { BacktestResult } from "../../api/generated/BacktestResult";

export type LayoutMode = "studio" | "focus";
export type NarrowView = "code" | "result";
export type ResultTab = "perf" | "trades" | "verify";
export type EditorTab = "readback" | "errors" | "help";

export interface Layout {
  mode: LayoutMode;
  split: number;
}

const SPLIT_MIN = 0.25;
const SPLIT_MAX = 0.7;
export const SPLIT_STEP = 0.02;
export const SPLIT_PERCENT = { min: Math.round(SPLIT_MIN * 100), max: Math.round(SPLIT_MAX * 100) };
export const DEFAULT_LAYOUT: Layout = { mode: "studio", split: 0.44 };
export const PARAMS_IN_STRIP = 4;

const LAYOUT_KEY = "vally.backtest.layout";

export interface ResultTabSpec {
  id: ResultTab;
  label: string;
  question: string;
}

export const RESULT_TABS: ReadonlyArray<ResultTabSpec> = [
  { id: "perf", label: "성과", question: "벌었나" },
  { id: "trades", label: "거래", question: "왜 벌고 잃었나" },
  { id: "verify", label: "검증", question: "믿어도 되나" },
];

export const clampSplit = (value: number) => (Number.isFinite(value) ? Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, value)) : DEFAULT_LAYOUT.split);

export function parseLayout(text: string | null): Layout {
  if (!text) return DEFAULT_LAYOUT;
  try {
    const raw = JSON.parse(text) as Partial<Layout> | null;
    return { mode: raw?.mode === "focus" ? "focus" : "studio", split: clampSplit(typeof raw?.split === "number" ? raw.split : DEFAULT_LAYOUT.split) };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function readLayout(): Layout {
  try {
    return parseLayout(window.localStorage.getItem(LAYOUT_KEY));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function writeLayout(layout: Layout) {
  try {
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    return;
  }
}

const RUN_KEY = "vally.backtest.run";

export function readAutoRun(): boolean {
  try {
    return window.localStorage.getItem(RUN_KEY) !== "manual";
  } catch {
    return true;
  }
}

export function writeAutoRun(auto: boolean) {
  try {
    window.localStorage.setItem(RUN_KEY, auto ? "auto" : "manual");
  } catch {
    return;
  }
}

export const RUN_LIMIT_MS = 10_000;

export function editorTabAfter(tab: EditorTab, hadErrors: boolean, hasErrors: boolean): EditorTab {
  if (hasErrors && !hadErrors && tab === "readback") return "errors";
  if (!hasErrors && hadErrors && tab === "errors") return "readback";
  return tab;
}

export const WIDE_MIN = 1000;

export interface Check {
  key: string;
  tone: "ok" | "caution" | "info";
  title: string;
  text: string;
  lean?: string;
  remedy?: string;
}

export type TrustGrade = "좋음" | "주의" | "약함";

export function trustGrade(checks: readonly Check[]): TrustGrade {
  const cautions = checks.filter((check) => check.tone === "caution").length;
  return cautions === 0 ? "좋음" : cautions === 1 ? "주의" : "약함";
}

const BADGE_LEAN: Record<BacktestResult["badges"][number]["kind"], { lean: string; remedy: string }> = {
  approximate: { lean: "불확실", remedy: "그 계열을 빼거나, 근사 오차가 작은 대형주로 universe를 좁힙니다." },
  range: { lean: "구간이 짧아짐", remedy: "그 계열을 빼면 전체 기간으로 돌릴 수 있습니다." },
  missing: { lean: "신호가 빠짐", remedy: "그 계열 없이 쓰거나 자료가 있는 기간으로 strategy(start=)를 줄입니다." },
};

export const BADGE_LABEL: Record<BacktestResult["badges"][number]["kind"], string> = { approximate: "근사", range: "범위", missing: "자료 없음" };

const FEW_TRADES = 30;

export function illusionGap(result: BacktestResult): number | null {
  const ghostEnd = result.ghost.at(-1);
  const realEnd = result.equity.at(-1);
  if (!ghostEnd || !realEnd) return null;
  return ((ghostEnd.equity - realEnd.equity) / result.metrics.startEquity) * 100;
}

export function checksOf(result: BacktestResult): Check[] {
  const count = result.metrics.trades.toLocaleString("ko-KR");
  const survivors: Check = result.survivorsOnly
    ? {
        key: "survivors",
        tone: "caution",
        title: "생존 편향",
        lean: "실제보다 좋게",
        remedy: "최근 구간으로 strategy(start=)를 좁히면 빠진 종목의 영향이 줄어듭니다.",
        text:
          result.delisted > 0
            ? `상장폐지 종목은 보존을 시작한 뒤 빠진 ${result.delisted.toLocaleString("ko-KR")}개만 들어 있습니다. 그 전에 사라진 종목이 빠져 수익이 실제보다 좋게 나올 수 있습니다.`
            : "생존 종목만 들어 있어 수익이 실제보다 좋게 나올 수 있습니다.",
      }
    : { key: "survivors", tone: "ok", title: "생존 편향", text: "상장폐지 종목을 포함했습니다." };
  const badges = result.badges.map((badge): Check => ({ key: `badge-${badge.series}`, tone: badge.kind === "missing" ? "caution" : "info", title: `${BADGE_LABEL[badge.kind]} ${badge.series}`, text: badge.message, ...BADGE_LEAN[badge.kind] }));
  const trades: Check =
    result.metrics.trades < FEW_TRADES
      ? { key: "trades", tone: "caution", title: "거래 수", text: `닫힌 거래가 ${count}건뿐이라 지표가 우연일 수 있습니다.`, lean: "우연에 흔들림", remedy: `기간을 늘리거나 조건을 넓혀 닫힌 거래를 ${FEW_TRADES}건 넘게 만듭니다.` }
      : { key: "trades", tone: "ok", title: "거래 수", text: `닫힌 거래 ${count}건으로 지표를 냈습니다.` };
  const gap = illusionGap(result);
  const illusion: Check[] = gap === null ? [] : [{ key: "illusion", tone: "info", title: "환상 차이", text: gap >= 0 ? `비용·체결 제약이 수익의 ${gap.toFixed(1)}%p를 가져갑니다.` : `비용·체결 제약을 끈 곡선보다 ${Math.abs(gap).toFixed(1)}%p 높습니다.`, ...(gap >= 0 ? { lean: "비용만큼 낮게", remedy: "거래가 잦으면 보유를 늘리거나 거래대금이 큰 종목으로 좁혀 비용을 줄입니다." } : { lean: "비용을 끈 곡선보다 높게", remedy: "체결 제약이 나쁜 거래를 막아 준 셈입니다. 거래 탭에서 체결되지 않은 신호가 어떤 종목이었는지 확인합니다." }) }];
  const benchmark = result.benchmark;
  const coverage: Check[] = benchmark && result.firstDay !== null && benchmark.fromDay > result.firstDay ? [{ key: "benchmark", tone: "info", title: `벤치마크 ${benchmark.name}`, text: `${benchmark.name} 종가는 ${benchmark.fromDay}부터 있어 그 전은 시작값으로 두고 비교했습니다.`, lean: "앞 구간 비교가 약함", remedy: `strategy(start="${benchmark.fromDay}")로 시작하면 처음부터 지수와 비교합니다.` }] : [];
  return [survivors, ...badges, trades, ...illusion, ...coverage];
}

export interface WindowReturn {
  index: number;
  from: string;
  to: string;
  returnPct: number;
  benchPct: number | null;
}

export function windowReturns(result: BacktestResult, count = 5): WindowReturn[] {
  const points = result.equity;
  if (points.length < 2 || count < 1) return [];
  const slots = Math.min(count, points.length - 1);
  const benchByDate = result.benchmark ? new Map(result.benchmark.equity.map((p) => [p.date, p.equity])) : null;
  const last = points.length - 1;
  const out: WindowReturn[] = [];
  for (let k = 0; k < slots; k++) {
    const start = Math.round((last * k) / slots);
    const end = Math.round((last * (k + 1)) / slots);
    if (end <= start) continue;
    const a = points[start]!;
    const b = points[end]!;
    const returnPct = a.equity > 0 ? ((b.equity / a.equity) - 1) * 100 : 0;
    const ba = benchByDate?.get(a.date);
    const bb = benchByDate?.get(b.date);
    const benchPct = ba !== undefined && bb !== undefined && ba > 0 ? ((bb / ba) - 1) * 100 : null;
    out.push({ index: out.length, from: a.date, to: b.date, returnPct, benchPct });
  }
  return out;
}
