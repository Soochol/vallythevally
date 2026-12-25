import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import { readableThemeName } from "./marketFormat";
import type { Point2D } from "./proFormat";

export interface RotationMark {
  readonly series: MarketOverviewRrgSeries;
  readonly head: Point2D;
  readonly trail: readonly Point2D[];
  readonly distance: number;
}

export interface RotationLabel {
  readonly code: string;
  readonly x: number;
  readonly y: number;
}

const X_ROOM = 1.1;
const Y_ROOM = 1.3;
const CURVE_STEPS = 8;
const LABEL_HEIGHT = 16;
const LABEL_CHAR_WIDTH = 12;
const LABEL_EDGE = 4;
const CORNER = { width: 160, height: 46 } as const;

export function layoutRotation(list: readonly MarketOverviewRrgSeries[], width: number, height: number): RotationMark[] {
  const points = list.flatMap((series) => series.points);
  const reachX = Math.max(Number.EPSILON, ...points.map((point) => Math.abs(point.rsRatio - 100))) * X_ROOM;
  const reachY = Math.max(Number.EPSILON, ...points.map((point) => Math.abs(point.rsMomentum - 100))) * Y_ROOM;
  return list.flatMap((series) => {
    const trail = series.points.map((point) => ({
      x: (width / 2) * (1 + (point.rsRatio - 100) / reachX),
      y: (height / 2) * (1 - (point.rsMomentum - 100) / reachY),
    }));
    const head = trail.at(-1);
    if (head === undefined) return [];
    return [{ series, head, trail, distance: Math.hypot(head.x / width - 0.5, head.y / height - 0.5) }];
  });
}

function smoothTrail(points: readonly Point2D[]): Point2D[] {
  const curved: Point2D[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const before = points[Math.max(0, index - 1)]!;
    const from = points[index]!;
    const to = points[index + 1]!;
    const after = points[Math.min(points.length - 1, index + 2)]!;
    for (let step = 0; step < CURVE_STEPS; step += 1) {
      const u = step / CURVE_STEPS;
      const at = (axis: "x" | "y") =>
        0.5 *
        (2 * from[axis] +
          (to[axis] - before[axis]) * u +
          (2 * before[axis] - 5 * from[axis] + 4 * to[axis] - after[axis]) * u * u +
          (3 * from[axis] - before[axis] - 3 * to[axis] + after[axis]) * u * u * u);
      curved.push({ x: at("x"), y: at("y") });
    }
  }
  curved.push(points.at(-1)!);
  return curved;
}

export function taperedTrail(points: readonly Point2D[], headWidth: number): string {
  if (points.length < 2) return "";
  const curve = smoothTrail(points);
  const left: string[] = [];
  const right: string[] = [];
  curve.forEach((point, index) => {
    const before = curve[Math.max(0, index - 1)]!;
    const after = curve[Math.min(curve.length - 1, index + 1)]!;
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const half = (headWidth / 2) * (index / (curve.length - 1));
    const dx = (-(after.y - before.y) / length) * half;
    const dy = ((after.x - before.x) / length) * half;
    left.push(`${(point.x + dx).toFixed(1)},${(point.y + dy).toFixed(1)}`);
    right.push(`${(point.x - dx).toFixed(1)},${(point.y - dy).toFixed(1)}`);
  });
  return `M${left.join("L")}L${right.toReversed().join("L")}Z`;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width + LABEL_EDGE && a.x + a.width + LABEL_EDGE > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

export function placeRotationLabels(marks: readonly RotationMark[], width: number, height: number, limit: number): RotationLabel[] {
  const taken: Box[] = [0, width - CORNER.width].flatMap((x) => [0, height - CORNER.height].map((y) => ({ x, y, ...CORNER })));
  const labels: RotationLabel[] = [];
  for (const mark of marks.toSorted((a, b) => b.distance - a.distance)) {
    if (labels.length >= limit) break;
    const labelWidth = readableThemeName(mark.series.name).length * LABEL_CHAR_WIDTH;
    const candidates = [
      { dx: 10, dy: 0 },
      { dx: -10 - labelWidth, dy: 0 },
      { dx: -labelWidth / 2, dy: -17 },
      { dx: -labelWidth / 2, dy: 17 },
      { dx: 8, dy: -14 },
      { dx: 8, dy: 14 },
    ];
    const box = candidates
      .map(({ dx, dy }): Box => ({ x: mark.head.x + dx, y: mark.head.y + dy - LABEL_HEIGHT / 2, width: labelWidth, height: LABEL_HEIGHT }))
      .find((candidate) => candidate.x > LABEL_EDGE && candidate.x + labelWidth < width - LABEL_EDGE && candidate.y > 2 && candidate.y + LABEL_HEIGHT < height - 2 && !taken.some((other) => overlaps(candidate, other)));
    if (box === undefined) continue;
    taken.push(box);
    labels.push({ code: mark.series.code, x: box.x, y: box.y + LABEL_HEIGHT - 3 });
  }
  return labels;
}
