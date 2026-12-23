import { WINDOW_WIDTH_STEPS } from "../../layout/windowSteps";

export type PeriodDisplay = "expanded" | "compact";
export type ToolsDisplay = "inline" | "more-all" | "more-keep-jump";

export interface ChartHeadLayout {
  readonly period: PeriodDisplay;
  readonly tools: ToolsDisplay;
}

export interface ChartHeadLayoutInput {
  readonly width: number | null;
  readonly variant: "dock" | "window";
  readonly pastView: boolean;
  readonly matchedDay?: boolean;
  readonly hasSimilar: boolean;
  readonly hasReplaySlot: boolean;
}

const PAST_VIEW_MIN_WIDTH: Readonly<Record<ChartHeadLayoutInput["variant"], number>> = {
  dock: 652,
  window: 692,
};

const LIVE_VIEW_MIN_WIDTH: Readonly<Record<ChartHeadLayoutInput["variant"], number>> = {
  dock: 580,
  window: 660,
};

const REPLAY_TOOL_WIDTH = 28;
const SIMILAR_TOOLS_WIDTH = 80;

export function resolveChartHeadLayout(input: ChartHeadLayoutInput): ChartHeadLayout {
  const { width, variant, pastView, matchedDay = false, hasSimilar, hasReplaySlot } = input;
  if (width === null) return { period: "expanded", tools: "inline" };

  const hasPinnedChip = pastView || matchedDay;
  const toolsMinWidth = WINDOW_WIDTH_STEPS.W2 + (hasPinnedChip && hasReplaySlot ? REPLAY_TOOL_WIDTH : 0);
  const narrow = width < toolsMinWidth;
  const tools: ToolsDisplay = !narrow
    ? "inline"
    : hasPinnedChip
      ? "more-keep-jump"
      : "more-all";

  const viewMinWidth = (hasPinnedChip ? PAST_VIEW_MIN_WIDTH : LIVE_VIEW_MIN_WIDTH)[variant];
  const periodMinWidth = viewMinWidth + (hasReplaySlot ? REPLAY_TOOL_WIDTH : 0) + (hasSimilar ? SIMILAR_TOOLS_WIDTH : 0);
  const period: PeriodDisplay = width < periodMinWidth ? "compact" : "expanded";

  return { period, tools };
}
