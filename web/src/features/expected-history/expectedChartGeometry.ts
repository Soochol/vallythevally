import {
  type ActiveExpectedSession,
  expectedDomainEnd,
  type ExpectedReference,
  expectedReferenceOf,
  PARTIAL_COVERAGE_GAP_SEC,
  sessionElapsedSec,
  sessionStartUnix,
} from "./model";

const SLOT_COUNT = 36;
const RIGHT_PAD_PX = 14;
const TOP_PAD_PX = 6;
const VOLUME_HEIGHT_SHARE = 0.25;
const VOLUME_BOTTOM_PAD_PX = 2;
const MIN_VOLUME_BAR_PX = 2;
const SLOT_GAP_PX = 2;
const PRICE_VOLUME_GAP_PX = 8;
const COMPACT_PRICE_VOLUME_GAP_PX = 4;
const COMPACT_CHART_HEIGHT_PX = 48;
const REFERENCE_REACH = 1.4;
const MIN_SPAN_RATIO = 0.015;
const REFERENCE_LABEL_ROOM_PX = 16;
const REFERENCE_LABEL_ABOVE_PX = 5;
const REFERENCE_LABEL_BELOW_PX = 13;

interface ChartPoint {
  readonly x: number;
  readonly y: number;
}

export interface ExpectedVolumeBar extends ChartPoint {
  readonly width: number;
  readonly height: number;
  readonly now: boolean;
}

export interface ExpectedReferenceMark extends ExpectedReference {
  readonly y: number;
  readonly labelY: number;
}

export interface ExpectedChartGeometry {
  readonly linePath: string;
  readonly areaPath: string;
  readonly tip: ChartPoint;
  readonly bars: readonly ExpectedVolumeBar[];
  readonly reference: ExpectedReferenceMark | null;
  readonly outcome: ChartPoint | null;
}

interface SlotPoint {
  readonly slot: number;
  readonly sec: number;
  readonly price: number;
  readonly qty: number;
}

function lastPointPerSlot(session: ActiveExpectedSession, domainEnd: number): readonly SlotPoint[] {
  const startUnix = sessionStartUnix(session) ?? 0;
  const bySlot = new Map<number, SlotPoint>();
  for (const { t, price, qty } of session.expectedSeries) {
    const sec = Math.max(0, t - startUnix);
    const slot = Math.min(SLOT_COUNT - 1, Math.floor((sec / domainEnd) * SLOT_COUNT));
    bySlot.set(slot, { slot, sec, price, qty });
  }
  return [...bySlot.values()];
}

function smoothPath(points: readonly ChartPoint[]): string {
  return points
    .map(({ x, y }, index) => {
      const before = points[index - 1];
      if (before === undefined) return `M${x.toFixed(1)},${y.toFixed(1)}`;
      const middle = ((before.x + x) / 2).toFixed(1);
      return `C${middle},${before.y.toFixed(1)},${middle},${y.toFixed(1)},${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join("");
}

function priceRange(prices: readonly number[], optional: readonly number[]): { readonly low: number; readonly high: number } {
  let low = Math.min(...prices);
  let high = Math.max(...prices);
  const middle = (low + high) / 2;
  const reach = Math.max(high - low, middle * MIN_SPAN_RATIO, 1) * REFERENCE_REACH;
  for (const price of optional) {
    if (Math.abs(price - middle) > reach) continue;
    low = Math.min(low, price);
    high = Math.max(high, price);
  }
  if (low < high) return { low, high };
  const step = Math.max(1, Math.round(low * 0.005));
  return { low: low - step, high: high + step };
}

export function expectedChartGeometry({
  session,
  previousClose,
  width,
  height,
  ended,
  outcomePrice,
}: {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly width: number;
  readonly height: number;
  readonly ended: boolean;
  readonly outcomePrice: number | null;
}): ExpectedChartGeometry | null {
  const domainEnd = Math.max(1, expectedDomainEnd(session));
  const points = lastPointPerSlot(session, domainEnd);
  const first = points[0];
  const latest = points[points.length - 1];
  if (first === undefined || latest === undefined) return null;

  const plotWidth = width - RIGHT_PAD_PX;
  const volumeHeight = Math.round(height * VOLUME_HEIGHT_SHARE);
  const compact = height < COMPACT_CHART_HEIGHT_PX;

  const reference = compact ? null : expectedReferenceOf(session, previousClose);
  const { low, high } = priceRange(
    points.map((point) => point.price),
    [reference?.price, outcomePrice].filter((price) => price !== null && price !== undefined),
  );
  const inRange = (price: number): boolean => price >= low && price <= high;
  const xOf = (sec: number): number => (Math.min(domainEnd, sec) / domainEnd) * plotWidth;
  const shownReference = reference !== null && inRange(reference.price) ? reference : null;
  const labelAbove = shownReference !== null && shownReference.price > latest.price;
  const priceTop = labelAbove ? REFERENCE_LABEL_ROOM_PX : TOP_PAD_PX;
  const roomyGap = shownReference !== null && !labelAbove ? REFERENCE_LABEL_ROOM_PX : PRICE_VOLUME_GAP_PX;
  const priceBottom = height - volumeHeight - (compact ? COMPACT_PRICE_VOLUME_GAP_PX : roomyGap);
  const yOf = (price: number): number => priceTop + (1 - (price - low) / (high - low)) * (priceBottom - priceTop);
  const referenceMark = (mark: ExpectedReference): ExpectedReferenceMark => {
    const y = yOf(mark.price);
    return { ...mark, y, labelY: labelAbove ? y - REFERENCE_LABEL_ABOVE_PX : y + REFERENCE_LABEL_BELOW_PX };
  };

  const tipSec = ended ? latest.sec : Math.max(latest.sec, sessionElapsedSec(session));
  const tip = { x: xOf(tipSec), y: yOf(latest.price) };
  const startX = first.sec <= PARTIAL_COVERAGE_GAP_SEC ? 0 : xOf(first.sec);
  const linePath = smoothPath([
    { x: startX, y: yOf(first.price) },
    ...points.map((point) => ({ x: xOf(point.sec), y: yOf(point.price) })),
    tip,
  ]);

  const maxQty = Math.max(...points.map((point) => point.qty));
  const slotWidth = plotWidth / SLOT_COUNT;
  const bars = maxQty > 0
    ? points.map((point) => {
        const barHeight = Math.max(MIN_VOLUME_BAR_PX, (point.qty / maxQty) * volumeHeight);
        return {
          x: point.slot * slotWidth + SLOT_GAP_PX / 2,
          y: height - VOLUME_BOTTOM_PAD_PX - barHeight,
          width: Math.max(1, slotWidth - SLOT_GAP_PX),
          height: barHeight,
          now: !ended && point === latest,
        };
      })
    : [];

  return {
    linePath,
    areaPath: `${linePath}L${tip.x.toFixed(1)},${priceBottom}L${startX.toFixed(1)},${priceBottom}Z`,
    tip,
    bars,
    reference: shownReference === null ? null : referenceMark(shownReference),
    outcome: ended && outcomePrice !== null && inRange(outcomePrice) ? { x: plotWidth, y: yOf(outcomePrice) } : null,
  };
}
