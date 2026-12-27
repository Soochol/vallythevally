import type { IPrimitivePaneRenderer, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { toChartTime } from "../../lib/time";
import type { Point } from "./protocol";

export interface PaintLayer {
  readonly color: string;
  readonly dimColor: string;
  readonly points: readonly Point[];
}

export interface PaintSpan {
  readonly from: Time;
  readonly to: Time;
  readonly color: string;
}

export function changeCache<T>(): (key: readonly unknown[], make: () => T) => T {
  let held: { readonly key: readonly unknown[]; readonly value: T } | null = null;
  return (key, make) => {
    if (held === null || held.key.length !== key.length || held.key.some((part, i) => part !== key[i])) held = { key, value: make() };
    return held.value;
  };
}

export const tailKey = (rows: readonly unknown[]): readonly unknown[] => [rows, rows.length, rows.at(-1)];

export function firstFrom(count: number, reached: (index: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (reached(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function backgroundSpans({ color, dimColor, points }: PaintLayer, bars: readonly Bar[]): PaintSpan[] {
  const spans: { from: Time; to: Time; color: string }[] = [];
  let joined = false;
  let at = 0;
  for (const bar of bars) {
    while (at < points.length && points[at]!.t < bar.t) at++;
    const point = points[at];
    if (point?.t !== bar.t || point.v === 0) {
      joined = false;
      continue;
    }
    const time = toChartTime(bar.t);
    const shade = point.dim ? dimColor : color;
    const last = joined ? spans.at(-1) : undefined;
    if (last?.color === shade) last.to = time;
    else spans.push({ from: time, to: time, color: shade });
    joined = true;
  }
  return spans;
}

export function barColorsOf(layers: readonly Pick<PaintLayer, "color" | "points">[]): ReadonlyMap<UnixSeconds, string> {
  const colors = new Map<UnixSeconds, string>();
  for (const { color, points } of layers) {
    for (const point of points) if (point.v !== 0) colors.set(point.t, color);
  }
  return colors;
}

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export class BackgroundPrimitive implements ISeriesPrimitive<Time> {
  private layers: readonly (readonly PaintSpan[])[] = [];
  private attachment: SeriesAttachedParameter<Time> | null = null;
  private readonly views = [{
    zOrder: () => "bottom" as const,
    renderer: (): IPrimitivePaneRenderer => ({ draw: (target) => this.draw(target) }),
  }];

  attached(attachment: SeriesAttachedParameter<Time>): void {
    this.attachment = attachment;
  }

  detached(): void {
    this.attachment = null;
    this.layers = [];
  }

  show(layers: readonly (readonly PaintSpan[])[]): void {
    if (layers === this.layers) return;
    this.layers = layers;
    this.attachment?.requestUpdate();
  }

  paneViews() {
    return this.views;
  }

  private draw(target: DrawTarget): void {
    const attachment = this.attachment;
    if (!attachment || this.layers.length === 0) return;
    const scale = attachment.chart.timeScale();
    const half = scale.options().barSpacing / 2;
    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio }) => {
      context.save();
      for (const spans of this.layers) {
        const first = firstFrom(spans.length, (i) => (scale.timeToCoordinate(spans[i]!.to) ?? Number.POSITIVE_INFINITY) + half > 0);
        for (let i = first; i < spans.length; i++) {
          const span = spans[i]!;
          const from = scale.timeToCoordinate(span.from);
          const to = scale.timeToCoordinate(span.to);
          if (from === null || to === null) continue;
          const left = Math.round((from - half) * horizontalPixelRatio);
          if (left >= bitmapSize.width) break;
          context.fillStyle = span.color;
          context.fillRect(left, 0, Math.round((to + half) * horizontalPixelRatio) - left, bitmapSize.height);
        }
      }
      context.restore();
    });
  }
}
