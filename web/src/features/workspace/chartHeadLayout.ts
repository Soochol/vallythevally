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

const LIVE_VIEW_MIN_WIDTH: Readonly<Record<ChartHeadLayoutInput["variant"], number>> = {
  dock: 608,
  window: 688,
};

const PINNED_VIEW_BASE_WIDTH: Readonly<Record<ChartHeadLayoutInput["variant"], number>> = {
  dock: 608,
  window: 660,
};

const SETTINGS_TEXT_MIN_WIDTH = 540;
const DATE_CHIP_WIDTH = 220;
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

  const periodMinWidth = (hasPinnedChip ? PINNED_VIEW_BASE_WIDTH[variant] + DATE_CHIP_WIDTH : LIVE_VIEW_MIN_WIDTH[variant])
    + (hasReplaySlot ? REPLAY_TOOL_WIDTH : 0)
    + (hasSimilar ? SIMILAR_TOOLS_WIDTH : 0);
  const period: PeriodDisplay = width < periodMinWidth ? "compact" : "expanded";

  return { period, tools };
}

export function settingsTextFits({ width, pastView, matchedDay = false, hasSimilar, hasReplaySlot }: ChartHeadLayoutInput): boolean {
  if (width === null) return true;
  const besides = (pastView || matchedDay ? DATE_CHIP_WIDTH : 0) + (hasReplaySlot ? REPLAY_TOOL_WIDTH : 0) + (hasSimilar ? SIMILAR_TOOLS_WIDTH : 0);
  return width >= SETTINGS_TEXT_MIN_WIDTH + besides;
}
