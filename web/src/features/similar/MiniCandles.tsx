import type { PatternBar } from "../../api/generated/PatternBar";
import type { SavedMiniBar } from "../../api/generated/SavedMiniBar";
import { clampCoreIndex } from "../../stores/similarExplain";
import { fromMiniBars, normalizeBars } from "./patternCandles";

interface MiniCandlesProps {
  bars?: readonly PatternBar[];
  miniBars?: readonly SavedMiniBar[] | null;
  coreStartIndex: number;
  width: number;
  height: number;
  showMa?: boolean;
  className?: string;
}

export function MiniCandles({
  bars = [],
  miniBars = null,
  coreStartIndex,
  width,
  height,
  showMa = false,
  className,
}: MiniCandlesProps) {
  const points = bars.length > 0 ? normalizeBars(bars, coreStartIndex) : fromMiniBars(miniBars ?? []);
  if (points.length === 0) {
    return (
      <svg className={className} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <rect x={0.5} y={0.5} width={width - 1} height={height - 1} rx={2} fill="none" stroke="var(--line)" />
      </svg>
    );
  }

  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    min = Math.min(min, p.l, showMa && p.ma5 !== null ? p.ma5 : p.l, showMa && p.ma20 !== null ? p.ma20 : p.l);
    max = Math.max(max, p.h, showMa && p.ma5 !== null ? p.ma5 : p.h, showMa && p.ma20 !== null ? p.ma20 : p.h);
  }
  const pad = Math.max((max - min) * 0.12, 0.25);
  min -= pad;
  max += pad;

  const padX = 4;
  const padY = 4;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);
  const step = innerW / points.length;
  const bodyW = Math.max(2, Math.min(8, step * 0.62));
  const range = Math.max(max - min, 0.001);
  const yOf = (v: number) => padY + ((max - v) / range) * innerH;
  const xOf = (i: number) => padX + (i + 0.5) * step;

  const clampedCore = clampCoreIndex(coreStartIndex, points.length);

  const buildMaPath = (key: "ma5" | "ma20"): string => {
    let d = "";
    points.forEach((p, i) => {
      const v = p[key];
      if (v === null) return;
      d += `${d === "" ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`;
    });
    return d;
  };

  return (
    <svg className={className} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {showMa && (
        <>
          <path d={buildMaPath("ma20")} fill="none" stroke="var(--ind-2)" strokeWidth={1.1} opacity={0.85} />
          <path d={buildMaPath("ma5")} fill="none" stroke="var(--ind-1)" strokeWidth={1.1} opacity={0.9} />
        </>
      )}
      {points.map((p, i) => {
        const cx = xOf(i);
        const isUp = p.c >= p.o;
        const color = isUp ? "var(--candle-up)" : "var(--candle-down)";
        const opacity = i < clampedCore ? 0.32 : 1;
        const top = yOf(Math.max(p.o, p.c));
        const bottom = yOf(Math.min(p.o, p.c));
        const bodyH = Math.max(1.2, bottom - top);
        return (
          <g key={i} opacity={opacity}>
            <line x1={cx} y1={yOf(p.h)} x2={cx} y2={yOf(p.l)} stroke={color} strokeWidth={1} />
            <rect x={cx - bodyW / 2} y={top} width={bodyW} height={bodyH} fill={color} rx={0.5} />
          </g>
        );
      })}
    </svg>
  );
}
