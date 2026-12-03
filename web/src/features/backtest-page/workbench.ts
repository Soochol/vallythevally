import type { BacktestResult } from "../../api/generated/BacktestResult";

export type Mode = "write" | "analyze";
export type NarrowView = "code" | "result";
export type ResultTab = "overview" | "trades" | "analysis" | "tuning" | "checks";
export type EditorTab = "readback" | "errors" | "help";

export interface Layout {
  mode: Mode;
  split: number;
}

const SPLIT_MIN = 0.25;
const SPLIT_MAX = 0.7;
export const SPLIT_STEP = 0.02;
export const SPLIT_PERCENT = { min: Math.round(SPLIT_MIN * 100), max: Math.round(SPLIT_MAX * 100) };
export const DEFAULT_LAYOUT: Layout = { mode: "write", split: 0.44 };
export const PARAMS_IN_STRIP = 4;

const LAYOUT_KEY = "vally.backtest.layout";

export function resultTabs(minute: boolean): Array<{ id: ResultTab; label: string }> {
  return [
    { id: "overview", label: "개요" },
    { id: "trades", label: "거래" },
    { id: "analysis", label: "분석" },
    { id: "tuning", label: minute ? "자료" : "튜닝" },
    { id: "checks", label: "검증" },
  ];
}

export const clampSplit = (value: number) => (Number.isFinite(value) ? Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, value)) : DEFAULT_LAYOUT.split);

export function parseLayout(text: string | null): Layout {
  if (!text) return DEFAULT_LAYOUT;
  try {
    const raw = JSON.parse(text) as Partial<Layout> | null;
    return { mode: raw?.mode === "analyze" ? "analyze" : "write", split: clampSplit(typeof raw?.split === "number" ? raw.split : DEFAULT_LAYOUT.split) };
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

const GUIDE_KEY = "vally.backtest.guide";

export type GuideTarget = "code" | "params" | "tabs";

export const GUIDE_STEPS: ReadonlyArray<{ target: GuideTarget; title: string; text: string }> = [
  { target: "code", title: "코드가 원본입니다", text: "왼쪽 코드가 전략 그 자체입니다. 글자를 고치면 잠시 뒤 다시 계산하고, 저장도 이 코드를 그대로 남깁니다." },
  { target: "params", title: "조절기는 코드의 숫자를 고칩니다", text: "param(...)으로 적은 숫자가 조절기가 됩니다. 끌면 코드의 숫자가 바뀌고 결과가 따라옵니다." },
  { target: "tabs", title: "결과는 다섯 탭에 나뉩니다", text: "개요에서 곡선·낙폭·월별을, 거래에서 타점을, 분석·튜닝·검증에서 지표·감도·신뢰도를 봅니다. ?를 누르면 단축키와 이 안내를 다시 볼 수 있습니다." },
];

export function readGuideDone(): boolean {
  try {
    return window.localStorage.getItem(GUIDE_KEY) === "done";
  } catch {
    return true;
  }
}

export function writeGuideDone() {
  try {
    window.localStorage.setItem(GUIDE_KEY, "done");
  } catch {
    return;
  }
}

export function writeLayout(layout: Layout) {
  try {
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    return;
  }
}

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
