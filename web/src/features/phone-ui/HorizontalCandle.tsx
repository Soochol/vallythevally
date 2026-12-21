import type { Quote } from "../../api/generated/Quote";
import { formatPrice } from "../../lib/format";
import type { PhoneDirection } from "./types";
import "./phoneUi.css";

export interface HorizontalCandleData {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly price: number;
  readonly prevClose?: number | null;
}

export interface HorizontalCandleGeometry {
  readonly width: number;
  readonly height: number;
  readonly wickX1: number;
  readonly wickX2: number;
  readonly midY: number;
  readonly bodyX: number;
  readonly bodyY: number;
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly prevCloseX: number | null;
  readonly direction: PhoneDirection;
}

export interface HorizontalCandleProps {
  readonly data: HorizontalCandleData | null | undefined;
  readonly width?: number;
  readonly height?: number;
  readonly isIndex?: boolean;
  readonly className?: string;
}

function isPositiveFinite(value: number | undefined | null): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function extractHorizontalCandle(
  quote: Quote | undefined | null,
): HorizontalCandleData | null {
  if (!quote) return null;
  const { open, high, low, price, change } = quote;
  if (
    !isPositiveFinite(open) ||
    !isPositiveFinite(high) ||
    !isPositiveFinite(low) ||
    !isPositiveFinite(price) ||
    high < low
  ) {
    return null;
  }
  const prevClose = Number.isFinite(change) && price - change > 0 ? price - change : null;
  return { open, high, low, price, prevClose };
}

export function computeHorizontalCandleGeometry(
  data: HorizontalCandleData,
  width = 60,
  height = 16,
): HorizontalCandleGeometry {
  const prevClose = isPositiveFinite(data.prevClose) ? data.prevClose : null;
  const min = Math.min(data.low, data.open, data.price, prevClose ?? data.low);
  const max = Math.max(data.high, data.open, data.price, prevClose ?? data.high);
  const padX = 2;
  const span = max - min;
  const xOf = (value: number) =>
    span <= 0 ? width / 2 : padX + ((value - min) / span) * (width - padX * 2);

  const wickX1 = xOf(data.low);
  const wickX2 = xOf(data.high);
  const midY = height / 2;
  const openX = xOf(data.open);
  const priceX = xOf(data.price);
  const bodyX = Math.min(openX, priceX);
  const bodyWidth = Math.max(2, Math.abs(priceX - openX));
  const bodyHeight = Math.round(height * 0.44);
  const bodyY = (height - bodyHeight) / 2;
  const prevCloseX = prevClose !== null ? xOf(prevClose) : null;
  const direction: PhoneDirection =
    data.price > data.open ? "up" : data.price < data.open ? "down" : "flat";

  return {
    width,
    height,
    wickX1,
    wickX2,
    midY,
    bodyX,
    bodyY,
    bodyWidth,
    bodyHeight,
    prevCloseX,
    direction,
  };
}

export function HorizontalCandle({
  data,
  width = 60,
  height = 16,
  isIndex = false,
  className,
}: HorizontalCandleProps) {
  if (!data) return null;
  const geom = computeHorizontalCandleGeometry(data, width, height);
  const label = `오늘 저가 ${formatPrice(data.low, isIndex)} 고가 ${formatPrice(data.high, isIndex)} 시가 ${formatPrice(data.open, isIndex)}`;

  return (
    <svg
      width={geom.width}
      height={geom.height}
      viewBox={`0 0 ${geom.width} ${geom.height}`}
      role="img"
      aria-label={label}
      data-horizontal-candle=""
      data-direction={geom.direction}
      className={className ? `phone-hcandle ${className}` : "phone-hcandle"}
    >
      <line
        className="phone-hcandle-wick"
        x1={geom.wickX1}
        x2={geom.wickX2}
        y1={geom.midY}
        y2={geom.midY}
        strokeWidth={1.5}
      />
      <rect
        className="phone-hcandle-body"
        x={geom.bodyX}
        y={geom.bodyY}
        width={geom.bodyWidth}
        height={geom.bodyHeight}
      />
      {geom.prevCloseX !== null && (
        <line
          className="phone-hcandle-prev"
          x1={geom.prevCloseX}
          x2={geom.prevCloseX}
          y1={0}
          y2={geom.height}
          strokeWidth={1}
        />
      )}
    </svg>
  );
}
