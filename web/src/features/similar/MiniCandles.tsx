import type { PatternBar } from "../../api/generated/PatternBar";
import type { SavedMiniBar } from "../../api/generated/SavedMiniBar";
import { clampCoreIndex } from "../../stores/similarExplain";

interface CandlePoint {
  readonly o: number;
  readonly h: number;
  readonly l: number;
  readonly c: number;
  readonly ma5: number | null;
  readonly ma20: number | null;
}

export interface EqualAtrScale {
  readonly min: number;
  readonly max: number;
}

function finiteOrNull(v: number | null): number | null {
  return v !== null && Number.isFinite(v) ? v : null;
}

function normalizeBars(bars: readonly PatternBar[], coreStartIndex: number): CandlePoint[] {
  const valid = bars.filter((b) => Number.isFinite(b.open) && Number.isFinite(b.high) && Number.isFinite(b.low) && Number.isFinite(b.close));
  if (valid.length === 0) return [];
  const start = clampCoreIndex(coreStartIndex, valid.length);
  const anchor = valid[start]!.open;
  const atrSum = valid.reduce((acc, b) => {
    const a = b.atr20 !== null && Number.isFinite(b.atr20) && b.atr20 > 0 ? b.atr20 : Math.max(Math.abs(b.high - b.low), 1);
    return acc + (Number.isFinite(a) ? a : 1);
  }, 0);
  const atr = atrSum / valid.length || 1;
  return valid.map((b) => ({
    o: (b.open - anchor) / atr,
    h: (b.high - anchor) / atr,
    l: (b.low - anchor) / atr,
    c: (b.close - anchor) / atr,
    ma5: finiteOrNull(b.ma5) !== null ? (b.ma5! - anchor) / atr : null,
    ma20: finiteOrNull(b.ma20) !== null ? (b.ma20! - anchor) / atr : null,
  }));
}

function fromMiniBars(bars: readonly SavedMiniBar[]): CandlePoint[] {
  return bars
    .filter((b) => Number.isFinite(b.o) && Number.isFinite(b.h) && Number.isFinite(b.l) && Number.isFinite(b.c))
    .map((b) => ({ o: b.o, h: b.h, l: b.l, c: b.c, ma5: null, ma20: null }));
}

export function computeSharedAtrScale(
  refBars: readonly PatternBar[],
  refCoreStart: number,
  caseBars: readonly PatternBar[],
  caseCoreStart: number,
  fallbackCaseMini?: readonly SavedMiniBar[] | null,
): EqualAtrScale {
  const a = normalizeBars(refBars, refCoreStart);
  const b = caseBars.length > 0 ? normalizeBars(caseBars, caseCoreStart) : fromMiniBars(fallbackCaseMini ?? []);
  const all = [...a, ...b];
  if (all.length === 0) return { min: -1, max: 1 };
  let min = Infinity;
  let max = -Infinity;
  for (const p of all) {
    min = Math.min(min, p.l, p.ma5 ?? p.l, p.ma20 ?? p.l);
    max = Math.max(max, p.h, p.ma5 ?? p.h, p.ma20 ?? p.h);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 };
  const pad = Math.max((max - min) * 0.12, 0.25);
  return { min: min - pad, max: max + pad };
}

interface MiniCandlesProps {
  bars?: readonly PatternBar[];
  miniBars?: readonly SavedMiniBar[] | null;
  coreStartIndex: number;
  width: number;
  height: number;
  variant: "ref" | "case";
  showMa?: boolean;
  scale?: EqualAtrScale;
  className?: string;
}

export function MiniCandles({
  bars = [],
  miniBars = null,
  coreStartIndex,
  width,
  height,
  variant,
  showMa = false,
  scale,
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

  let min = scale?.min ?? Infinity;
  let max = scale?.max ?? -Infinity;
  if (!scale) {
    for (const p of points) {
      min = Math.min(min, p.l, showMa && p.ma5 !== null ? p.ma5 : p.l, showMa && p.ma20 !== null ? p.ma20 : p.l);
      max = Math.max(max, p.h, showMa && p.ma5 !== null ? p.ma5 : p.h, showMa && p.ma20 !== null ? p.ma20 : p.h);
    }
    const pad = Math.max((max - min) * 0.12, 0.25);
    min -= pad;
    max += pad;
  }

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
  const bandX = padX + clampedCore * step;
  const bandW = innerW - clampedCore * step;
  const bandFill = variant === "case" ? "var(--case-soft)" : "var(--accent-soft)";
  const bandStroke = variant === "case" ? "var(--case)" : "var(--line-strong)";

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
      <rect x={bandX} y={1} width={Math.max(1, bandW)} height={height - 2} rx={2} fill={bandFill} />
      <line x1={bandX} y1={1} x2={bandX} y2={height - 1} stroke={bandStroke} strokeWidth={1} strokeDasharray="2 2" opacity={0.75} />
      {scale && (
        <line x1={padX} y1={yOf(0)} x2={width - padX} y2={yOf(0)} stroke="var(--line)" strokeWidth={1} strokeDasharray="2 2" />
      )}
      {showMa && (
        <>
          <path d={buildMaPath("ma20")} fill="none" stroke="var(--ind-2)" strokeWidth={1.1} opacity={0.85} />
          <path d={buildMaPath("ma5")} fill="none" stroke="var(--ind-1)" strokeWidth={1.1} opacity={0.9} />
        </>
      )}
      {points.map((p, i) => {
        const cx = xOf(i);
        const isUp = p.c >= p.o;
        const color = isUp ? "var(--up)" : "var(--down)";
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
