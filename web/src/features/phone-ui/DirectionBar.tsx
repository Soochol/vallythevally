import type { CSSProperties } from "react";
import type { PhoneDirection } from "./types";

export interface DirectionBarSpan {
  readonly direction: PhoneDirection;
  readonly leftPct: number;
  readonly widthPct: number;
}

export function computeDirectionBarSpan(value: number, maxAbs: number): DirectionBarSpan {
  if (!Number.isFinite(value) || value === 0) {
    return { direction: "flat", leftPct: 50, widthPct: 0 };
  }
  const denom = Number.isFinite(maxAbs) && maxAbs > 0 ? maxAbs : Math.abs(value);
  const ratio = Math.min(1, Math.abs(value) / denom);
  const halfWidth = ratio * 50;
  if (value > 0) {
    return { direction: "up", leftPct: 50, widthPct: halfWidth };
  }
  return { direction: "down", leftPct: 50 - halfWidth, widthPct: halfWidth };
}

export interface DirectionBarProps {
  readonly value: number;
  readonly maxAbs: number;
  readonly width?: number | string;
  readonly label?: string;
  readonly className?: string;
}

export function DirectionBar({ value, maxAbs, width = 96, label, className = "" }: DirectionBarProps) {
  const span = computeDirectionBarSpan(value, maxAbs);
  const barStyle: CSSProperties = { width };
  const fillStyle: CSSProperties = {
    left: `${span.leftPct.toFixed(2)}%`,
    width: `${span.widthPct.toFixed(2)}%`,
  };

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-direction={span.direction}
      style={barStyle}
      className={className ? `phone-dirbar ${className}` : "phone-dirbar"}
    >
      {span.widthPct > 0 && (
        <span
          data-direction={span.direction}
          style={fillStyle}
          className="phone-dirbar-fill"
        />
      )}
    </span>
  );
}
