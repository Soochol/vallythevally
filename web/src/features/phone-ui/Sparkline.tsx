import { memo } from "react";
import type { PhoneDirection } from "./types";

export interface SparklineGeometry {
  readonly linePoints: string;
  readonly areaPoints: string;
  readonly baselineY: number | null;
  readonly direction: PhoneDirection;
}

const PAD_Y = 2;

const round = (value: number): string => value.toFixed(1);

export function buildSparklineGeometry(
  values: readonly number[],
  width: number,
  height: number,
  prevClose?: number,
): SparklineGeometry {
  const usableWidth = Math.max(1, width);
  const usableHeight = Math.max(PAD_Y * 2 + 1, height);
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) {
    return { linePoints: "", areaPoints: "", baselineY: null, direction: "flat" };
  }

  const baseValue = prevClose !== undefined && Number.isFinite(prevClose) ? prevClose : finite[0]!;
  const lastValue = finite[finite.length - 1]!;
  const direction: PhoneDirection = lastValue > baseValue ? "up" : lastValue < baseValue ? "down" : "flat";

  let min = baseValue;
  let max = baseValue;
  for (const value of finite) {
    if (value < min) min = value;
    if (value > max) max = value;
  }

  const range = max - min;
  const innerHeight = usableHeight - PAD_Y * 2;
  const toY = (value: number): number =>
    range === 0 ? usableHeight / 2 : PAD_Y + ((max - value) / range) * innerHeight;

  const coords: readonly { readonly x: number; readonly y: number }[] =
    finite.length === 1
      ? [
          { x: 0, y: toY(finite[0]!) },
          { x: usableWidth, y: toY(finite[0]!) },
        ]
      : finite.map((value, index) => ({
          x: (index / (finite.length - 1)) * usableWidth,
          y: toY(value),
        }));

  const linePoints = coords.map((point) => `${round(point.x)},${round(point.y)}`).join(" ");
  const areaPoints = `0,${usableHeight} ${linePoints} ${usableWidth},${usableHeight}`;
  const baselineY = prevClose !== undefined && Number.isFinite(prevClose) ? toY(prevClose) : null;

  return { linePoints, areaPoints, baselineY, direction };
}

export interface SparklineProps {
  readonly values: readonly number[];
  readonly prevClose?: number;
  readonly direction?: PhoneDirection;
  readonly width?: number;
  readonly height?: number;
  readonly filled?: boolean;
  readonly label?: string;
  readonly className?: string;
}

export const Sparkline = memo(function Sparkline({
  values,
  prevClose,
  direction,
  width = 52,
  height = 20,
  filled = false,
  label,
  className = "",
}: SparklineProps) {
  const geometry = buildSparklineGeometry(values, width, height, prevClose);
  const resolvedDirection = direction ?? geometry.direction;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-direction={resolvedDirection}
      className={className ? `phone-spark ${className}` : "phone-spark"}
    >
      {filled && geometry.areaPoints !== "" && (
        <polygon points={geometry.areaPoints} className="phone-spark-fill" />
      )}
      {geometry.baselineY !== null && (
        <line
          x1={0}
          x2={width}
          y1={round(geometry.baselineY)}
          y2={round(geometry.baselineY)}
          className="phone-spark-base"
        />
      )}
      {geometry.linePoints !== "" && (
        <polyline points={geometry.linePoints} className="phone-spark-line" />
      )}
    </svg>
  );
});
