import type { CSSProperties, ReactNode } from "react";
import type { PhoneDirection } from "./types";

export function matrixTintPercent(intensity: number): number {
  if (!Number.isFinite(intensity) || intensity <= 0) return 0;
  const clamped = Math.max(0, Math.min(1, intensity));
  return Math.round(24 + clamped * 60);
}

export interface MatrixCellProps {
  readonly value: ReactNode;
  readonly tone?: PhoneDirection;
  readonly intensity?: number;
  readonly empty?: boolean;
  readonly label?: string;
  readonly onClick?: () => void;
  readonly className?: string;
}

type MatrixCellStyle = CSSProperties & { readonly "--matrix-pct": string };

export function MatrixCell({
  value,
  tone = "flat",
  intensity = 0,
  empty = false,
  label,
  onClick,
  className = "",
}: MatrixCellProps) {
  const pct = empty ? 0 : matrixTintPercent(intensity);
  const style: MatrixCellStyle = { "--matrix-pct": `${pct}%` };
  const classes = className ? `phone-matrix-cell num ${className}` : "phone-matrix-cell num";

  if (onClick) {
    return (
      <button
        type="button"
        aria-label={label}
        data-tone={empty ? undefined : tone}
        data-empty={empty ? "true" : undefined}
        style={style}
        onClick={onClick}
        className={classes}
      >
        {value}
      </button>
    );
  }

  return (
    <span
      role={label ? "cell" : undefined}
      aria-label={label}
      data-tone={empty ? undefined : tone}
      data-empty={empty ? "true" : undefined}
      style={style}
      className={classes}
    >
      {value}
    </span>
  );
}

export interface MatrixGridProps {
  readonly columns: number;
  readonly rowHeaderWidth?: string;
  readonly children: ReactNode;
  readonly ariaLabel?: string;
  readonly className?: string;
}

export function MatrixGrid({
  columns,
  rowHeaderWidth,
  children,
  ariaLabel,
  className = "",
}: MatrixGridProps) {
  const colMin = columns > 4 ? "var(--touch-min)" : "0";
  const template = rowHeaderWidth
    ? `${rowHeaderWidth} repeat(${Math.max(1, columns)}, minmax(${colMin}, 1fr))`
    : `repeat(${Math.max(1, columns)}, minmax(${colMin}, 1fr))`;

  return (
    <div
      role={ariaLabel ? "grid" : undefined}
      aria-label={ariaLabel}
      style={{ gridTemplateColumns: template }}
      className={className ? `phone-matrix-grid ${className}` : "phone-matrix-grid"}
    >
      {children}
    </div>
  );
}
