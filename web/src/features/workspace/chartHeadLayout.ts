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
  readonly hasPastViewAction: boolean;
  readonly hasSimilar: boolean;
  readonly hasReplay: boolean;
}

const PAST_VIEW_MIN_WIDTH: Readonly<Record<ChartHeadLayoutInput["variant"], number>> = {
  dock: 596,
  window: 636,
};

const LIVE_SIMILAR_MIN_WIDTH: Readonly<Record<ChartHeadLayoutInput["variant"], number>> = {
  dock: 510,
  window: 550,
};

const REPLAY_TOOL_WIDTH = 28;
const SIMILAR_TOOLS_WIDTH = 80;

export function resolveChartHeadLayout(input: ChartHeadLayoutInput): ChartHeadLayout {
  const { width, variant, pastView, matchedDay = false, hasPastViewAction, hasSimilar, hasReplay } = input;
  if (width === null) return { period: "expanded", tools: "inline" };

  const narrow = width < WINDOW_WIDTH_STEPS.W2;
  const hasPinnedChip = pastView || matchedDay;
  const tools: ToolsDisplay = !narrow
    ? "inline"
    : hasPinnedChip
      ? "more-keep-jump"
      : hasPastViewAction || hasSimilar || hasReplay
        ? "more-all"
        : "inline";

  const extraReplay = hasReplay ? REPLAY_TOOL_WIDTH : 0;
  const pastMinWidth = PAST_VIEW_MIN_WIDTH[variant] + extraReplay + (hasSimilar ? SIMILAR_TOOLS_WIDTH : 0);
  const liveSimilarMinWidth = LIVE_SIMILAR_MIN_WIDTH[variant] + extraReplay;
  const period: PeriodDisplay =
    width < WINDOW_WIDTH_STEPS.W3
    || (hasPinnedChip && width < pastMinWidth)
    || (hasSimilar && width < liveSimilarMinWidth)
      ? "compact"
      : "expanded";

  return { period, tools };
}
