import type { DayLevelDash } from "../dayLevels";
import type { IndicatorConfig, LineWidth } from "../settings";
import { colorLine, isDashedIndicatorColor, partColor, specLines, type IndicatorKind, type IndicatorSpec, type PlotLineId } from "./kinds";

export type LineDash = DayLevelDash;

export interface LineLook {
  readonly width?: LineWidth;
  readonly dash?: LineDash;
  readonly hidden?: true;
}

export type LineLooks = Readonly<Partial<Record<PlotLineId, LineLook>>>;

export interface LineGroup {
  readonly label: string;
  readonly parts: readonly [PlotLineId, ...PlotLineId[]];
}

export type IchimokuLineId = "conversion" | "base" | "spanA" | "spanB" | "lagging";

export function ichimokuLineWidth(baseWidth: LineWidth, id: IchimokuLineId): number {
  switch (id) {
    case "conversion":
      return baseWidth + 0.6;
    case "base":
      return baseWidth + 1;
    case "spanA":
    case "spanB":
      return baseWidth;
    case "lagging":
      return baseWidth + 0.2;
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

type Styled = Pick<IndicatorConfig, "spec" | "style">;

const LINE_GROUPS: Partial<Record<IndicatorKind, readonly LineGroup[]>> = {
  bollinger: [
    { label: "상단", parts: ["upper"] },
    { label: "중심", parts: ["middle"] },
    { label: "하단", parts: ["lower"] },
  ],
  ichimoku: [
    { label: "전환선", parts: ["conversion"] },
    { label: "기준선", parts: ["base"] },
    { label: "선행스팬 A", parts: ["spanA"] },
    { label: "선행스팬 B", parts: ["spanB"] },
    { label: "후행스팬", parts: ["lagging"] },
  ],
  anchoredVwap: [
    { label: "VWAP", parts: ["avwap"] },
    { label: "±1σ", parts: ["avwapUpper1", "avwapLower1"] },
    { label: "±2σ", parts: ["avwapUpper2", "avwapLower2"] },
  ],
  macd: [
    { label: "MACD", parts: ["macd"] },
    { label: "시그널", parts: ["signal"] },
    { label: "히스토그램", parts: ["histogram"] },
  ],
  stochSlow: [
    { label: "%K", parts: ["k"] },
    { label: "%D", parts: ["d"] },
  ],
  rsi: [
    { label: "RSI", parts: ["rsi"] },
    { label: "시그널", parts: ["signal"] },
  ],
  tickCvd: [
    { label: "초대형(1억+)", parts: ["cvdWhale"] },
    { label: "대형(3천만~1억)", parts: ["cvdLarge"] },
    { label: "중형(5백만~3천만)", parts: ["cvdMid"] },
    { label: "소형(5백만 미만)", parts: ["cvdRetail"] },
  ],
};

export const lineGroupsOf = (kind: IndicatorKind): readonly LineGroup[] => LINE_GROUPS[kind] ?? [];

export const hasLineLooks = (kind: IndicatorKind): boolean => LINE_GROUPS[kind] !== undefined;

export function primaryLineOf(spec: IndicatorSpec): PlotLineId | undefined {
  const slot = colorLine(spec);
  return slot === null ? undefined : specLines(spec)[slot];
}

export function styledLinesOf(spec: IndicatorSpec): readonly PlotLineId[] {
  if (hasLineLooks(spec.kind)) return lineGroupsOf(spec.kind).flatMap((group) => group.parts);
  const primary = spec.kind === "custom" ? undefined : primaryLineOf(spec);
  return primary === undefined ? [] : [primary];
}

const LINE_WIDTH_MAX = 5;

export const lineWidthStep = (width: number): LineWidth => Math.min(LINE_WIDTH_MAX, Math.max(1, Math.round(width))) as LineWidth;

export const isLineHidden = ({ style }: Styled, id: PlotLineId): boolean => style.lines?.[id]?.hidden === true;

function ichimokuWidth(width: LineWidth, id: PlotLineId): number {
  switch (id) {
    case "conversion":
    case "base":
    case "spanA":
    case "spanB":
    case "lagging":
      return ichimokuLineWidth(width, id);
    default:
      return width;
  }
}

export const lineWidthOf = ({ style }: Styled, id: PlotLineId): number => style.lines?.[id]?.width ?? ichimokuWidth(style.width, id);

export const lineDashOf = ({ spec, style }: Styled, id: PlotLineId): LineDash =>
  style.lines?.[id]?.dash ?? (id === "lagging" || isDashedIndicatorColor(partColor(spec, style.colors, id)) ? "dashed" : "solid");

export function withLineLook(lines: LineLooks | undefined, ids: readonly PlotLineId[], patch: { readonly [K in keyof LineLook]?: LineLook[K] | undefined }): LineLooks {
  const next: Partial<Record<PlotLineId, LineLook>> = { ...lines };
  for (const id of ids) {
    const look = Object.fromEntries(Object.entries({ ...next[id], ...patch }).filter(([, value]) => value !== undefined)) as LineLook;
    if (Object.keys(look).length > 0) next[id] = look;
    else delete next[id];
  }
  return next;
}
