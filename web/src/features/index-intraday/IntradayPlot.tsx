import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import { indicatorCssColor, isDashedIndicatorColor } from "../../chart/indicators/kinds";
import { type Density, densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { readDensityCssPx } from "../../styles/cssDensity";
import {
  clampLabelX,
  computeFoldedTimeTicks,
  computeTimeDomain,
  computeTimeScale,
  computeTimeTicks,
  formatMinuteClock,
  overlapsFoldMark,
  TIME_LABEL_WIDTH,
  timeLabelsOverlap,
} from "../../lib/intradayTimeAxis";
import { computeYDomain, computeYTicks, decimatePoints, formatYTicks } from "./axis";
import { formatIndexPrice, formatSignedPct, pointAtOrBefore, type SeriesIntradayData } from "./percent";
import { INDEX_SERIES_META, type IndexLineWidth, type IndexSeriesColor } from "../../layout/windows/indexSeries";

export interface PlotSeriesEntry {
  readonly id: IndexSeries;
  readonly data: SeriesIntradayData | null;
  readonly color: IndexSeriesColor;
  readonly width: IndexLineWidth;
}

type DrawnSeries = PlotSeriesEntry & { readonly data: SeriesIntradayData };

interface IntradayPlotProps {
  readonly entries: readonly PlotSeriesEntry[];
  readonly chartBg: string;
  readonly priorDayLabel: string | null;
  onSendSymbol(series: IndexSeries): void;
  onRetrySeries(series: IndexSeries): void;
}

const Y_AXIS_WIDTH = 52;
const PRICE_MIN_WIDTH = 420;
const PLOT_RIGHT_PAD = 12;
const TIME_LABEL_EDGE = 4;
const LABEL_LINE_MAX = 18;
const DIMMED_LINE_OPACITY = 0.25;
const PRIOR_DAY_SPACE = 14;
const PLOT_TOP = 10;
const Y_TICK_MIN_GAP = 32;

function signOf(pct: number): "up" | "down" | "flat" {
  return pct > 0 ? "up" : pct < 0 ? "down" : "flat";
}

function hasData(entry: PlotSeriesEntry): entry is DrawnSeries {
  return entry.data !== null;
}

function buildLinePath(
  points: readonly { readonly minute: number; readonly pct: number }[],
  xOf: (m: number) => number,
  yOf: (p: number) => number,
): string {
  if (points.length === 0) return "";
  let d = "";
  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    const x = xOf(pt.minute).toFixed(1);
    const y = yOf(pt.pct).toFixed(1);
    d += i === 0 ? `M${x} ${y}` : `L${x} ${y}`;
  }
  return d;
}

function readPlotDensityMetrics(density: Density) {
  const spec = densitySpec(density);
  const chipH = readDensityCssPx("--win-chip-h", spec.winChipPx);
  const colheadH = readDensityCssPx("--win-colhead-h", spec.winColheadPx);
  const xAxisHeight = Math.max(16, colheadH - 4);
  return {
    labelHeight: Math.min(chipH, LABEL_LINE_MAX) * 2,
    xAxisHeight,
    hoverBadgeHeight: xAxisHeight - 4,
  };
}

export function IntradayPlot({ entries, chartBg, priorDayLabel, onSendSymbol, onRetrySeries }: IntradayPlotProps) {
  const density = useDensity();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 480, height: 220 });
  const [hoverMinute, setHoverMinute] = useState<number | null>(null);
  const [pointedSeries, setPointedSeries] = useState<IndexSeries | null>(null);
  const plotMetrics = useMemo(() => readPlotDensityMetrics(density), [density]);

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: Math.floor(rect.width), height: Math.floor(rect.height) },
        );
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const drawn = useMemo(() => entries.filter(hasData), [entries]);
  const timeDomain = useMemo(() => computeTimeDomain(drawn.flatMap((entry) => entry.data.points.map((pt) => pt.minute))), [drawn]);
  const yDomain = useMemo(() => computeYDomain(drawn.flatMap((entry) => entry.data.points.map((pt) => pt.pct))), [drawn]);

  const showPrice = size.width >= PRICE_MIN_WIDTH;
  const plotLeft = Y_AXIS_WIDTH;
  const plotRight = Math.max(plotLeft + 20, size.width - PLOT_RIGHT_PAD);
  const labelRightEdge = size.width - TIME_LABEL_EDGE;
  const plotTop = PLOT_TOP + (priorDayLabel === null ? 0 : PRIOR_DAY_SPACE);
  const plotBottom = Math.max(plotTop + 20, size.height - plotMetrics.xAxisHeight);
  const plotHeight = plotBottom - plotTop;

  const latestMinute = Math.max(...drawn.map((entry) => entry.data.latestMinute));
  const timeScale = computeTimeScale(timeDomain, latestMinute, plotLeft, plotRight, labelRightEdge);
  const { fold, xOf } = timeScale;
  const shownRight = fold === null ? plotRight : fold.x;
  const ySpan = Math.max(0.0001, yDomain.max - yDomain.min);
  const yOf = (pct: number) => plotBottom - ((pct - yDomain.min) / ySpan) * plotHeight;

  const xTicks =
    fold === null
      ? computeTimeTicks(timeDomain, plotLeft, plotRight - plotLeft, labelRightEdge)
      : computeFoldedTimeTicks(timeScale, fold, plotRight, labelRightEdge);
  const yTicks = computeYTicks(yDomain, Math.max(2, Math.min(6, Math.floor(plotHeight / Y_TICK_MIN_GAP))));
  const yTickLabels = formatYTicks(yTicks);
  const lineOpacity = (id: IndexSeries) => (pointedSeries === null || pointedSeries === id ? undefined : DIMMED_LINE_OPACITY);

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const minute = Math.round(timeScale.minuteAt(x));
    const inside = x >= plotLeft && x <= shownRight && y >= plotTop && y <= plotBottom && minute <= latestMinute;
    setHoverMinute(inside ? minute : null);
  };

  const hoverClock = hoverMinute === null ? null : formatMinuteClock(hoverMinute);
  const badgeX = hoverMinute === null ? null : clampLabelX(xOf(hoverMinute), labelRightEdge);
  const visibleTicks = badgeX === null ? xTicks : xTicks.filter((tick) => !timeLabelsOverlap(tick.labelX, badgeX));
  const shownPoint = (series: SeriesIntradayData) =>
    (hoverMinute === null ? null : pointAtOrBefore(series.points, hoverMinute)) ?? series.points.at(-1) ?? null;

  return (
    <>
      <div className="idx-legend" role="group" aria-label="지수 범례" onPointerLeave={() => setPointedSeries(null)}>
        {entries.map((entry) => {
          const { name } = INDEX_SERIES_META[entry.id];
          const point = entry.data === null ? null : shownPoint(entry.data);
          const pctText = point === null ? null : formatSignedPct(point.pct);
          return (
            <button
              key={entry.id}
              type="button"
              className="idx-label"
              data-series-label={entry.id}
              data-value={pctText ?? undefined}
              title={point === null ? `${name} 다시 받기` : `${name} 연동된 차트로 보기`}
              style={{ height: plotMetrics.labelHeight }}
              onPointerEnter={() => setPointedSeries(point === null ? null : entry.id)}
              onClick={() => (point === null ? onRetrySeries(entry.id) : onSendSymbol(entry.id))}
            >
              <span className="idx-label-line">
                <i className="idx-swatch" style={{ background: indicatorCssColor(entry.color, chartBg) }} />
                <span className="idx-label-name">{name}</span>
              </span>
              {point === null ? (
                <span className="idx-label-line idx-label-retry">다시 받기</span>
              ) : (
                <span className="idx-label-line">
                  <span className="idx-label-pct" data-sign={signOf(point.pct)}>
                    {pctText}
                  </span>
                  {showPrice && <span className="idx-label-price">{formatIndexPrice(point.close)}</span>}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div ref={wrapRef} className="idx-plot-wrap" onPointerMove={onPointerMove} onPointerLeave={() => setHoverMinute(null)}>
        <svg
          className="idx-svg"
          width={size.width}
          height={size.height}
          viewBox={`0 0 ${size.width} ${size.height}`}
          role="img"
          aria-label="지수 당일 등락률 그래프"
        >
          {yTicks.map((tick, index) => {
            const y = yOf(tick);
            return (
              <g key={tick} data-y-tick={yTickLabels[index]}>
                <line x1={plotLeft} x2={shownRight} y1={y} y2={y} stroke={tick === 0 ? "var(--line-strong)" : "var(--grid-h)"} strokeWidth={1} />
                {fold !== null && (
                  <line x1={fold.x} x2={plotRight} y1={y} y2={y} stroke={tick === 0 ? "var(--line-strong)" : "var(--line)"} strokeWidth={1} strokeDasharray="1 5" />
                )}
                <text x={plotLeft - 6} y={y + 3.5} textAnchor="end" className="idx-axis-text">
                  {yTickLabels[index]}
                </text>
              </g>
            );
          })}

          {visibleTicks.map((tick) => {
            const label = formatMinuteClock(tick.minute);
            return (
              <text key={tick.minute} x={tick.labelX} y={size.height - 5} textAnchor="middle" className="idx-axis-text" data-time-tick={label}>
                {label}
              </text>
            );
          })}

          {fold !== null && (badgeX === null || !overlapsFoldMark(badgeX, fold.markX)) && (
            <text x={fold.markX} y={size.height - 5} textAnchor="middle" className="idx-axis-text" data-time-fold="">
              ⋯
            </text>
          )}

          {drawn.toReversed().map((entry) => (
            <path
              key={entry.id}
              d={buildLinePath(decimatePoints(entry.data.points, Math.max(80, Math.floor(shownRight - plotLeft))), xOf, yOf)}
              fill="none"
              stroke={indicatorCssColor(entry.color, chartBg)}
              strokeWidth={entry.width}
              strokeDasharray={isDashedIndicatorColor(entry.color) ? "4 3" : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity={lineOpacity(entry.id)}
              data-series-line={entry.id}
              data-series-color={entry.color}
              data-series-width={String(entry.width)}
            />
          ))}

          {hoverMinute !== null && (
            <line
              x1={xOf(hoverMinute)}
              x2={xOf(hoverMinute)}
              y1={plotTop}
              y2={plotBottom}
              stroke="var(--crosshair)"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
          )}

          {drawn.toReversed().map((entry) => {
            const point = shownPoint(entry.data);
            if (!point) return null;
            return (
              <circle key={entry.id} cx={xOf(point.minute)} cy={yOf(point.pct)} r={Math.max(3, entry.width + 1)} fill={indicatorCssColor(entry.color, chartBg)} opacity={lineOpacity(entry.id)} />
            );
          })}

          {hoverClock !== null && badgeX !== null && (
            <g pointerEvents="none" data-hover-time-badge={hoverClock}>
              <rect
                x={badgeX - TIME_LABEL_WIDTH / 2}
                y={plotBottom + 2}
                width={TIME_LABEL_WIDTH}
                height={plotMetrics.hoverBadgeHeight}
                rx={4}
                fill="var(--text)"
              />
              <text x={badgeX} y={size.height - 5} textAnchor="middle" className="idx-badge-text">
                {hoverClock}
              </text>
            </g>
          )}
        </svg>

        {priorDayLabel !== null && (
          <span className="idx-prior-day" style={{ left: plotLeft }}>
            직전 거래일 {priorDayLabel}
          </span>
        )}
      </div>
    </>
  );
}
