import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import { ACCUMULATION_SURGE_THRESHOLD } from "./etfModel";
import type { RadarZoomPreset } from "./etfUrlState";

export type RadarLaneMode = "side" | "only" | "none";

export interface RadarBrushDomain {
  readonly x0: number;
  readonly x1: number;
  readonly c0: number;
  readonly c1: number;
  readonly lane: RadarLaneMode;
}

export interface RadarDomain extends RadarBrushDomain {
  readonly maxM: number;
  readonly clip: boolean;
}

const CLIP_CAPS = [0.3, 0.5, 1, 2, 3, 5] as const;
const EPS = 1e-9;

export function rowEtfCount(row: EtfAccumulationRow, direction: EtfAccumulationDirection): number {
  return direction === "sell" ? row.sellingEtfCount : row.buyingEtfCount;
}

export function rowEdgeCount(row: EtfAccumulationRow, direction: EtfAccumulationDirection): number {
  return direction === "sell" ? row.removedEtfCount : row.addedEtfCount;
}

export function rowMagnitude(row: EtfAccumulationRow, direction: EtfAccumulationDirection): number | null {
  if (row.medianRealChange === null) return null;
  return direction === "sell" ? Math.abs(row.medianRealChange) : Math.max(0, row.medianRealChange);
}

export function computeRadarDomain(
  rows: readonly EtfAccumulationRow[],
  direction: EtfAccumulationDirection,
  zoom: RadarZoomPreset,
  brush: RadarBrushDomain | null,
): RadarDomain {
  let maxC = 4;
  const mags: number[] = [];
  for (const row of rows) {
    const c = rowEtfCount(row, direction);
    if (c > maxC) maxC = c;
    const m = rowMagnitude(row, direction);
    if (m !== null) mags.push(m);
  }
  mags.sort((a, b) => a - b);
  const actualMax = mags.length > 0 ? mags[mags.length - 1]! : 0;
  const unclippedMaxM = Math.max(0.5, Math.ceil(Math.max(0.4, actualMax) * 10) / 10);
  const p96 = mags.length > 0 ? mags[Math.min(mags.length - 1, Math.floor(mags.length * 0.96))]! : 0;
  const cap = CLIP_CAPS.find((value) => value >= p96);
  const clip = cap !== undefined && cap < actualMax - EPS;
  const maxM = clip ? cap : unclippedMaxM;

  let x0 = 0;
  let x1 = maxM;
  let c0 = 0.5;
  let c1 = maxC + 0.5;
  let lane: RadarLaneMode = "side";

  if (brush !== null) {
    x0 = brush.x0;
    x1 = brush.x1;
    c0 = brush.c0;
    c1 = brush.c1;
    lane = brush.lane;
  } else if (zoom === "hi") {
    x0 = ACCUMULATION_SURGE_THRESHOLD;
    c0 = 2.5;
  } else if (zoom === "dense") {
    x1 = ACCUMULATION_SURGE_THRESHOLD;
    c1 = 2.5;
    lane = "none";
  } else if (zoom === "surge") {
    x0 = ACCUMULATION_SURGE_THRESHOLD;
    lane = "none";
  } else if (zoom === "new") {
    lane = "only";
  }

  x1 = Math.min(x1, maxM);
  c1 = Math.min(c1, maxC + 0.5);
  if (x1 <= x0) x1 = x0 + 0.01;
  if (c1 <= c0) c1 = c0 + 1;

  return { x0, x1, c0, c1, lane, maxM, clip };
}

export function isRowInDomain(
  row: EtfAccumulationRow,
  direction: EtfAccumulationDirection,
  domain: RadarDomain,
): boolean {
  const c = rowEtfCount(row, direction);
  if (c <= domain.c0 || c >= domain.c1) return false;
  const m = rowMagnitude(row, direction);
  if (m === null) return domain.lane !== "none";
  if (domain.lane === "only") return false;
  return m >= domain.x0 - EPS && (m < domain.x1 || domain.x1 >= domain.maxM - EPS);
}
