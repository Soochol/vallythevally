import { MINUS } from "../../lib/format";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewMaHistoryPoint } from "../../api/generated/MarketOverviewMaHistoryPoint";

const oneDecimal = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const MARKET_LABEL: Record<Market, string> = {
  kospi: "코스피",
  kosdaq: "코스닥",
};

export const formatPercent = (value: number): string => `${oneDecimal.format(value)}%`;

export function formatMonthDay(day: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  return match === null ? day : `${Number(match[1])}월 ${Number(match[2])}일`;
}

export function formatSnapshotDayLabel(day: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  if (match !== null) return `${match[1]}/${match[2]} 마감 기준`;
  return `${day} 마감 기준`;
}

const MIDDLE_BUCKET = "-0.5~+0.5%";

export const bucketText = (label: string): string => (label === MIDDLE_BUCKET ? "±0.5" : label.replaceAll("-", MINUS).replace(/^([^≤≥].*)~(.*)%$/, "$1\u2009~\u2009$2"));

const BUCKET_EDGES = [-30, -10, -5, -2, -0.5, 0.5, 2, 5, 10, 30] as const;

export const bucketRateRange = (index: number): readonly [number, number] => [BUCKET_EDGES[index]!, BUCKET_EDGES[index + 1]!];

export function bucketTone(label: string): "up" | "down" | "flat" {
  const trimmed = label.trim();
  if (trimmed.includes("-0.5~+0.5") || trimmed.includes("−0.5~+0.5")) return "flat";
  if (trimmed.startsWith("+") || trimmed.startsWith("≥+")) return "up";
  if (trimmed.startsWith("-") || trimmed.startsWith("≤-") || trimmed.startsWith("−")) return "down";
  return "flat";
}

export function thrustToneOf(percent: number): "up" | "down" | "flat" {
  if (percent >= 60) return "up";
  if (percent <= 40) return "down";
  return "flat";
}

export interface SparklinePoint {
  x: number;
  y: number;
}

export function maSparklinePoints(
  history: readonly MarketOverviewMaHistoryPoint[],
  width: number,
  height: number,
): SparklinePoint[] {
  if (history.length === 0) return [];
  const pad = 4;
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  if (history.length === 1) {
    const clamped = Math.min(100, Math.max(0, history[0]!.above20Pct));
    return [{ x: width / 2, y: pad + ((100 - clamped) / 100) * innerH }];
  }
  const step = innerW / (history.length - 1);
  return history.map((point, index) => {
    const clamped = Math.min(100, Math.max(0, point.above20Pct));
    return {
      x: pad + index * step,
      y: pad + ((100 - clamped) / 100) * innerH,
    };
  });
}

export function maSparklinePath(history: readonly MarketOverviewMaHistoryPoint[], width: number, height: number): string {
  const points = maSparklinePoints(history, width, height);
  if (points.length === 0) return "";
  if (points.length === 1) {
    const point = points[0]!;
    const halfTick = Math.min(4, Math.max(1, (width - 8) / 2));
    return `M${(point.x - halfTick).toFixed(1)},${point.y.toFixed(1)} L${(point.x + halfTick).toFixed(1)},${point.y.toFixed(1)}`;
  }
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(" ");
}
