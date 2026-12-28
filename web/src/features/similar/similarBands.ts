import type { KstDate } from "../../api/generated/KstDate";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import { barsForTradingDays, findDateIndices, type DateIndexRange } from "./chartBridge";
import type { ClampState } from "./rangeSelect";

export interface SimilarSelectionBand {
  readonly range: DateIndexRange;
  readonly clamped: ClampState;
  readonly draft: boolean;
  readonly suggested: boolean;
}

export interface SimilarBandScene {
  readonly caseRange: DateIndexRange | null;
  readonly afterEndIdx: number | null;
  readonly selection: SimilarSelectionBand | null;
}

export const EMPTY_BAND_SCENE: SimilarBandScene = { caseRange: null, afterEndIdx: null, selection: null };

export interface BandDates {
  readonly start: KstDate;
  readonly end: KstDate;
}

export interface BandPixels {
  readonly left: number;
  readonly right: number;
}

export interface AfterFlowPixels extends BandPixels {
  readonly boundaryX: number | null;
}

export type SelectionHit = "resize-left" | "resize-right" | "move";

export const BAND_VERTICAL_INSET = 4;
export const BAND_MIN_HEIGHT = 24;
export const HANDLE_HIT_HALF_WIDTH = 6;
const SUGGESTED_BARS = 5;
const MIN_BAND_WIDTH = 6;
const MIN_AFTER_WIDTH = 8;
const MIN_HALF_BAR = 3;
const HALF_BAR_RATIO = 0.45;

export function bandHeight(plotHeight: number): number {
  return Math.max(BAND_MIN_HEIGHT, plotHeight - BAND_VERTICAL_INSET * 2);
}

export function bandPixels(
  range: DateIndexRange,
  logicalToX: (index: number) => number | null,
  barSpacing: number,
  plotWidth: number,
): BandPixels | null {
  if (plotWidth <= 0) return null;
  const x1 = logicalToX(range.startIdx);
  const x2 = logicalToX(range.endIdx);
  if (x1 === null || x2 === null) return null;
  const half = Math.max(MIN_HALF_BAR, barSpacing * HALF_BAR_RATIO);
  const left = Math.max(0, Math.min(x1, x2) - half);
  const right = Math.min(plotWidth, Math.max(x1, x2) + half);
  if (right <= left) return null;
  return { left, right: left + Math.min(plotWidth - left, Math.max(MIN_BAND_WIDTH, right - left)) };
}

export function afterFlowPixels(
  caseRange: DateIndexRange,
  afterEndIdx: number,
  logicalToX: (index: number) => number | null,
  barSpacing: number,
  plotWidth: number,
): AfterFlowPixels | null {
  const afterStartIdx = caseRange.endIdx + 1;
  if (afterStartIdx > afterEndIdx || plotWidth <= 0) return null;
  const xEnd = logicalToX(afterEndIdx);
  if (xEnd === null) return null;
  const half = Math.max(MIN_HALF_BAR, barSpacing * HALF_BAR_RATIO);
  const casePixels = bandPixels(caseRange, logicalToX, barSpacing, plotWidth);
  let rawLeft: number;
  if (casePixels !== null) {
    rawLeft = casePixels.right;
  } else {
    const xStart = logicalToX(afterStartIdx);
    rawLeft = xStart !== null ? xStart - half : 0;
  }
  const left = Math.max(0, rawLeft);
  const right = Math.min(plotWidth, xEnd + half);
  if (right - left < MIN_AFTER_WIDTH) return null;
  return { left, right, boundaryX: rawLeft > 0 && rawLeft < plotWidth ? rawLeft : null };
}

export function hitTestSelection(pixels: BandPixels, x: number): SelectionHit | null {
  const nearLeft = Math.abs(x - pixels.left);
  const nearRight = Math.abs(x - pixels.right);
  if (nearLeft <= HANDLE_HIT_HALF_WIDTH && nearLeft <= nearRight) return "resize-left";
  if (nearRight <= HANDLE_HIT_HALF_WIDTH) return "resize-right";
  if (x > pixels.left && x < pixels.right) return "move";
  return null;
}

export interface BandPlot {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function hitSelectionAt(
  plot: BandPlot,
  range: DateIndexRange,
  logicalToX: (index: number) => number | null,
  barSpacing: number,
  localX: number,
  localY: number,
): SelectionHit | null {
  const y = localY - plot.top;
  if (y < BAND_VERTICAL_INSET || y > BAND_VERTICAL_INSET + bandHeight(plot.height)) return null;
  const pixels = bandPixels(range, logicalToX, barSpacing, plot.width);
  return pixels === null ? null : hitTestSelection(pixels, localX - plot.left);
}

function rangeEquals(a: DateIndexRange | null, b: DateIndexRange | null): boolean {
  if (a === b) return true;
  return a !== null && b !== null && a.startIdx === b.startIdx && a.endIdx === b.endIdx;
}

export function sceneEquals(a: SimilarBandScene, b: SimilarBandScene): boolean {
  if (a === b) return true;
  if (!rangeEquals(a.caseRange, b.caseRange) || a.afterEndIdx !== b.afterEndIdx) return false;
  if (a.selection === b.selection) return true;
  return (
    a.selection !== null &&
    b.selection !== null &&
    a.selection.clamped === b.selection.clamped &&
    a.selection.draft === b.selection.draft &&
    a.selection.suggested === b.selection.suggested &&
    rangeEquals(a.selection.range, b.selection.range)
  );
}

export function isSceneEmpty(scene: SimilarBandScene): boolean {
  return scene.caseRange === null && scene.afterEndIdx === null && scene.selection === null;
}

export interface BandResolveInput {
  readonly bars: readonly Bar[];
  readonly hasOlderBars: boolean;
  readonly caseDates: BandDates | null;
  readonly refDates: BandDates | null;
  readonly suggestsRecent: boolean;
  readonly afterFlowDays: number;
  readonly period: Period;
}

function recentRange(barCount: number): DateIndexRange | null {
  return barCount < SUGGESTED_BARS ? null : { startIdx: barCount - SUGGESTED_BARS, endIdx: barCount - 1 };
}

export function resolveBandScene({ bars, hasOlderBars, caseDates, refDates, suggestsRecent, afterFlowDays, period }: BandResolveInput): SimilarBandScene {
  const caseRange = caseDates ? findDateIndices(bars, caseDates.start, caseDates.end, hasOlderBars, period) : null;
  let afterEndIdx: number | null = null;
  if (caseRange) {
    const candidate = Math.min(bars.length - 1, caseRange.endIdx + barsForTradingDays(afterFlowDays, period));
    if (candidate > caseRange.endIdx) afterEndIdx = candidate;
  }
  const refRange = refDates ? findDateIndices(bars, refDates.start, refDates.end, hasOlderBars, period) : null;
  const range = refRange ?? (suggestsRecent && period === "D" ? recentRange(bars.length) : null);
  const selection = range ? { range, clamped: null, draft: false, suggested: refRange === null } : null;
  return { caseRange, afterEndIdx, selection };
}

export function sceneWithDraft(range: DateIndexRange, clamped: ClampState): SimilarBandScene {
  return { caseRange: null, afterEndIdx: null, selection: { range, clamped, draft: true, suggested: false } };
}

export function sceneAttributes(scene: SimilarBandScene): Record<string, string | undefined> {
  const span = (range: DateIndexRange | null) => (range ? `${range.startIdx}-${range.endIdx}` : undefined);
  return {
    "data-scene-case": span(scene.caseRange),
    "data-scene-after-end": scene.afterEndIdx === null ? undefined : String(scene.afterEndIdx),
    "data-scene-selection": span(scene.selection?.range ?? null),
    "data-scene-suggested": scene.selection?.suggested ? "true" : undefined,
    "data-scene-draft": scene.selection?.draft ? "true" : undefined,
    "data-scene-clamped": scene.selection?.clamped ?? undefined,
  };
}
