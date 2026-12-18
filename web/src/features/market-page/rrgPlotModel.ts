import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import type { Point2D } from "./proFormat";
import type { PlacedLabel } from "./RrgSeriesMark";

export type RrgTrailLimit = 12 | 30 | "all";

export const RRG_TRAIL_THRESHOLD = 48;
export const RRG_SVG_W = 760;
export const RRG_SVG_H = 460;
export const RRG_PAD_L = 56;
export const RRG_PAD_R = 26;
export const RRG_PAD_T = 26;
export const RRG_PAD_B = 46;

export const QUADRANT_PILL_WIDTH: Record<MarketOverviewRrgQuadrant, number> = {
  improving: 80,
  leading: 48,
  lagging: 48,
  weakening: 84,
};

export interface LabelBox {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

export const QUADRANT_BADGE_BOXES: readonly LabelBox[] = [
  { x1: RRG_PAD_L + 6, x2: RRG_PAD_L + 14 + QUADRANT_PILL_WIDTH.improving, y1: RRG_PAD_T + 6, y2: RRG_PAD_T + 36 },
  { x1: RRG_SVG_W - RRG_PAD_R - 14 - QUADRANT_PILL_WIDTH.leading, x2: RRG_SVG_W - RRG_PAD_R - 6, y1: RRG_PAD_T + 6, y2: RRG_PAD_T + 36 },
  { x1: RRG_PAD_L + 6, x2: RRG_PAD_L + 14 + QUADRANT_PILL_WIDTH.lagging, y1: RRG_SVG_H - RRG_PAD_B - 36, y2: RRG_SVG_H - RRG_PAD_B - 6 },
  { x1: RRG_SVG_W - RRG_PAD_R - 14 - QUADRANT_PILL_WIDTH.weakening, x2: RRG_SVG_W - RRG_PAD_R - 6, y1: RRG_SVG_H - RRG_PAD_B - 36, y2: RRG_SVG_H - RRG_PAD_B - 6 },
];

export function pickTrailCodes(
  list: readonly Pick<MarketOverviewRrgSeries, "code">[],
  limit: RrgTrailLimit,
  pinnedCode: string | null,
  hoveredCode: string | null,
): ReadonlySet<string> {
  const picked = new Set<string>();
  if (limit === "all") {
    for (const item of list) picked.add(item.code);
    return picked;
  }
  const cap = Math.min(limit, list.length);
  for (let idx = 0; idx < cap; idx += 1) {
    picked.add(list[idx]!.code);
  }
  if (pinnedCode !== null || hoveredCode !== null) {
    for (const item of list) {
      if (item.code === pinnedCode || item.code === hoveredCode) {
        picked.add(item.code);
      }
    }
  }
  return picked;
}

export function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

export function labelBoxOf(label: PlacedLabel, name: string): LabelBox {
  const width = Math.max(44, name.length * 12 + 16);
  const x1 =
    label.anchor === "start"
      ? label.x - 2
      : label.anchor === "end"
        ? label.x - width + 2
        : label.x - width / 2;
  const x2 = x1 + width;
  return { x1, x2, y1: label.y - 14, y2: label.y + 6 };
}

function isBoxInPlot(box: LabelBox): boolean {
  return (
    box.x1 >= RRG_PAD_L + 4 &&
    box.x2 <= RRG_SVG_W - RRG_PAD_R - 4 &&
    box.y1 >= RRG_PAD_T + 4 &&
    box.y2 <= RRG_SVG_H - RRG_PAD_B - 4
  );
}

function originBoxOf(center: Point2D): LabelBox {
  return { x1: center.x - 19, x2: center.x + 19, y1: center.y - 13, y2: center.y + 13 };
}

function localCandidates(head: Point2D): PlacedLabel[] {
  const minX = RRG_PAD_L + 6;
  const maxX = RRG_SVG_W - RRG_PAD_R - 6;
  return [
    { x: head.x + 12, y: head.y + 4, anchor: "start" },
    { x: head.x - 12, y: head.y + 4, anchor: "end" },
    { x: head.x, y: head.y - 14, anchor: "middle" },
    { x: head.x, y: head.y + 22, anchor: "middle" },
    { x: Math.min(head.x + 6, maxX), y: head.y + 22, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: head.y + 22, anchor: "start" },
    { x: Math.min(head.x + 6, maxX), y: head.y - 14, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: head.y - 14, anchor: "start" },
  ];
}

function badgeClearCandidates(head: Point2D): PlacedLabel[] {
  const minX = RRG_PAD_L + 6;
  const maxX = RRG_SVG_W - RRG_PAD_R - 6;
  const clampedY = Math.min(RRG_SVG_H - RRG_PAD_B - 12, Math.max(RRG_PAD_T + 20, head.y + 4));
  const belowTopBadgeY = RRG_PAD_T + 52;
  const aboveBottomBadgeY = RRG_SVG_H - RRG_PAD_B - 44;
  return [
    { x: Math.min(head.x + 6, maxX), y: belowTopBadgeY, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: belowTopBadgeY, anchor: "start" },
    { x: Math.min(head.x + 6, maxX), y: aboveBottomBadgeY, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: aboveBottomBadgeY, anchor: "start" },
    { x: RRG_SVG_W - RRG_PAD_R - 126, y: clampedY, anchor: "end" },
    { x: RRG_PAD_L + 122, y: clampedY, anchor: "start" },
  ];
}

export function placeNodeLabels(
  entries: readonly { series: Pick<MarketOverviewRrgSeries, "code" | "name" | "changeRate">; head: Point2D }[],
  center: Point2D,
): Map<string, PlacedLabel> {
  const placed: LabelBox[] = [...QUADRANT_BADGE_BOXES, originBoxOf(center)];
  const positions = new Map<string, PlacedLabel>();
  const ordered = [...entries].sort(
    (a, b) => Math.abs(b.series.changeRate) - Math.abs(a.series.changeRate),
  );
  for (const entry of ordered) {
    const { series, head } = entry;
    for (const label of localCandidates(head)) {
      const box = labelBoxOf(label, series.name);
      if (!isBoxInPlot(box)) continue;
      if (!placed.some((other) => boxesOverlap(box, other))) {
        placed.push(box);
        positions.set(series.code, label);
        break;
      }
    }
  }
  return positions;
}

export function resolveActiveLabel(
  name: string,
  head: Point2D,
  center: Point2D,
  occupiedLabels: readonly LabelBox[] = [],
): PlacedLabel {
  const staticObstacles: readonly LabelBox[] = [...QUADRANT_BADGE_BOXES, originBoxOf(center)];
  const allObstacles: readonly LabelBox[] =
    occupiedLabels.length > 0 ? [...staticObstacles, ...occupiedLabels] : staticObstacles;
  const all = [...localCandidates(head), ...badgeClearCandidates(head)];
  for (const label of all) {
    const box = labelBoxOf(label, name);
    if (isBoxInPlot(box) && !allObstacles.some((other) => boxesOverlap(box, other))) {
      return label;
    }
  }
  if (occupiedLabels.length > 0) {
    for (const label of all) {
      const box = labelBoxOf(label, name);
      if (isBoxInPlot(box) && !staticObstacles.some((other) => boxesOverlap(box, other))) {
        return label;
      }
    }
  }
  for (const label of all) {
    const box = labelBoxOf(label, name);
    if (isBoxInPlot(box) && !QUADRANT_BADGE_BOXES.some((badge) => boxesOverlap(box, badge))) {
      return label;
    }
  }
  return { x: (RRG_PAD_L + RRG_SVG_W - RRG_PAD_R) / 2, y: RRG_PAD_T + 52, anchor: "middle" };
}
