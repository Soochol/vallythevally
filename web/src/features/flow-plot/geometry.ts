import type { FlowGeometry } from "./types";

export const COMPACT_WIDTH = 300;
export const VALUE_AXIS_WIDTH = 44;
export const TIME_AXIS_HEIGHT = 16;
export const TOP_PADDING = 4;
export const BAR_GAP = 4;
const BAR_SHARE = 0.26;
const MIN_BAR_HEIGHT = 20;
const SINGLE_WINDOW_MIN_HEIGHT = 280;
const BAND_SHARE = 0.34;
const BAND_MIN_HEIGHT = 96;
const BAND_MAX_HEIGHT = 180;

export function flowGeometry(width: number, height: number): FlowGeometry {
  const compact = width < COMPACT_WIDTH;
  const plotWidth = Math.max(1, width - (compact ? 0 : VALUE_AXIS_WIDTH));
  const body = Math.max(1, height - TIME_AXIS_HEIGHT - TOP_PADDING);
  const barHeight = Math.min(body - 1, Math.max(MIN_BAR_HEIGHT, Math.round(body * BAR_SHARE)));
  const plotHeight = Math.max(1, body - barHeight - BAR_GAP);
  return {
    width,
    height,
    compact,
    plot: { x: 0, y: TOP_PADDING, w: plotWidth, h: plotHeight },
    bars: { x: 0, y: TOP_PADDING + plotHeight + BAR_GAP, w: plotWidth, h: barHeight },
    timeAxisY: height - TIME_AXIS_HEIGHT,
  };
}

export function flowBandHeight(windowHeight: number): number {
  return Math.min(BAND_MAX_HEIGHT, Math.max(BAND_MIN_HEIGHT, Math.round(windowHeight * BAND_SHARE)));
}

export function flowCollapsesTable(windowHeight: number): boolean {
  return windowHeight < SINGLE_WINDOW_MIN_HEIGHT;
}
