import { type PointerEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type { IndexArrangement } from "../../api/generated/IndexArrangement";
import type { IndexScale } from "../../api/generated/IndexScale";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { IndexSpan } from "../../api/generated/IndexSpan";
import { indicatorCssColor } from "../../chart/indicators/kinds";
import { observeDensityAttr, readDensityCssPx } from "../../styles/cssDensity";
import { CLOSING_AUCTION_START, clampLabelX, computeTimeDomain, computeTimeTicks, computeYDomain, computeYTicks, decimatePoints, REGULAR_END, REGULAR_START, TIME_LABEL_WIDTH, timeLabelsOverlap, type NumericRange } from "./axis";
import { placeEndTags } from "./endTags";
import { formatIndexPrice, formatMinuteClock, formatSignedChange, formatSignedPct, pointAtOrBefore, type SeriesIntradayData } from "./percent";
import { INDEX_SERIES_META, type IndexLineWidth, type IndexSeriesColor } from "./series";

export interface PlotSeriesEntry {
  readonly id: IndexSeries;
  readonly data: SeriesIntradayData;
  readonly color: IndexSeriesColor;
  readonly width: IndexLineWidth;
}

interface IntradayPlotProps {
  readonly entries: readonly PlotSeriesEntry[];
  readonly span: IndexSpan;
  readonly scale: IndexScale;
  readonly arrangement: IndexArrangement;
  readonly chartBg: string;
  readonly hoverMinute: number | null;
  onHoverMinute(minute: number | null): void;
  onSendSymbol(series: IndexSeries): void;
}

const END_TAG_WIDTH = 56;
const Y_AXIS_WIDTH = 46;
const PAD_LEFT_COMPACT = 6;
const HIDE_Y_AXIS_WIDTH = 420;
const SHOW_READOUT_NAME_WIDTH = 360;
const SHOW_READOUT_PRICE_WIDTH = 720;

function formatYTick(v: number): string {
  const abs = Math.abs(v);
  const digits = abs < 0.25 && abs > 0 ? 2 : abs % 1 === 0 ? 0 : 1;
  const text = `${abs.toFixed(digits)}%`;
  if (v > 0) return `+${text}`;
  if (v < 0) return `-${text}`;
  return "0%";
}

function tickColor(v: number): string {
  if (v > 0) return "var(--up)";
  if (v < 0) return "var(--down)";
  return "var(--text-3)";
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

function readPlotDensityMetrics() {
  const chipH = readDensityCssPx("--win-chip-h", 16);
  const colheadH = readDensityCssPx("--win-colhead-h", 24);
  const endTagHeight = chipH + 2;
  const xAxisHeight = Math.max(16, colheadH - 4);
  const readoutHeight = Math.max(16, colheadH - 4);
  return {
    endTagHeight,
    xAxisHeight,
    readoutHeight,
    padTop: readoutHeight + 6,
    hoverBadgeHeight: xAxisHeight - 4,
  };
}

export function IntradayPlot({
  entries,
  span,
  scale,
  arrangement,
  chartBg,
  hoverMinute,
  onHoverMinute,
  onSendSymbol,
}: IntradayPlotProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 480, height: 220 });
  const [plotMetrics, setPlotMetrics] = useState(readPlotDensityMetrics);
  const hatchId = useId();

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
      const next = readPlotDensityMetrics();
      setPlotMetrics((prev) =>
        prev.endTagHeight === next.endTagHeight && prev.xAxisHeight === next.xAxisHeight ? prev : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    const unobserveDensity = observeDensityAttr(measure);
    return () => {
      observer.disconnect();
      unobserveDensity();
    };
  }, []);

  const allMinutes = useMemo(() => {
    const out: number[] = [];
    for (const entry of entries) {
      for (const pt of entry.data.points) out.push(pt.minute);
    }
    return out;
  }, [entries]);

  const allPcts = useMemo(() => {
    const out: number[] = [];
    for (const entry of entries) {
      for (const pt of entry.data.points) out.push(pt.pct);
    }
    return out;
  }, [entries]);

  const timeDomain = useMemo(() => computeTimeDomain(span, allMinutes), [span, allMinutes]);
  const yDomain = useMemo(() => computeYDomain(scale, allPcts), [scale, allPcts]);

  if (arrangement === "grid") {
    return (
      <div ref={wrapRef} className="idx-grid" data-arrangement="grid">
        {entries.map((entry) => (
          <MiniSeriesPlot
            key={entry.id}
            entry={entry}
            timeDomain={timeDomain}
            yDomain={yDomain}
            chartBg={chartBg}
            onSendSymbol={onSendSymbol}
          />
        ))}
      </div>
    );
  }

  const showYAxis = size.width >= HIDE_Y_AXIS_WIDTH;
  const padLeft = showYAxis ? Y_AXIS_WIDTH : PAD_LEFT_COMPACT;
  const padRight = END_TAG_WIDTH + 6;
  const plotLeft = padLeft;
  const plotRight = Math.max(plotLeft + 20, size.width - padRight);
  const plotTop = plotMetrics.padTop;
  const plotBottom = Math.max(plotTop + 20, size.height - plotMetrics.xAxisHeight);
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const xSpan = Math.max(1, timeDomain.max - timeDomain.min);
  const ySpan = Math.max(0.0001, yDomain.max - yDomain.min);
  const xOf = (minute: number) => plotLeft + ((minute - timeDomain.min) / xSpan) * plotWidth;
  const yOf = (pct: number) => plotBottom - ((pct - yDomain.min) / ySpan) * plotHeight;

  const xTicks = computeTimeTicks(timeDomain, plotLeft, plotWidth, size.width);
  const yTicks = computeYTicks(yDomain);

  const placedTags = placeEndTags(
    entries.map((entry) => ({ id: entry.id, targetY: yOf(entry.data.lastPct) })),
    plotTop,
    plotBottom,
    plotMetrics.endTagHeight,
    2,
  );
  const tagById = new Map(placedTags.map((tag) => [tag.id, tag]));

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < plotLeft || x > plotRight || y < plotTop || y > plotBottom) {
      onHoverMinute(null);
      return;
    }
    const ratio = (x - plotLeft) / plotWidth;
    const minute = Math.round(timeDomain.min + ratio * xSpan);
    onHoverMinute(minute);
  };

  const onPointerLeave = () => {
    onHoverMinute(null);
  };

  const hoveredRows =
    hoverMinute === null
      ? []
      : entries
          .map((entry) => {
            const pt = pointAtOrBefore(entry.data.points, hoverMinute);
            return pt ? { entry, pt } : null;
          })
          .filter((item): item is { entry: PlotSeriesEntry; pt: NonNullable<ReturnType<typeof pointAtOrBefore>> } => item !== null);

  const hoverClock = hoverMinute === null ? null : formatMinuteClock(hoverMinute);
  const badgeX = hoverMinute === null ? null : clampLabelX(xOf(hoverMinute), size.width);
  const visibleTicks = badgeX === null ? xTicks : xTicks.filter((tick) => !timeLabelsOverlap(tick.labelX, badgeX));

  return (
    <div
      ref={wrapRef}
      className="idx-plot-wrap"
      data-arrangement="overlay"
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      <svg
        className="idx-svg"
        width={size.width}
        height={size.height}
        viewBox={`0 0 ${size.width} ${size.height}`}
        role="img"
        aria-label="지수 당일 등락률 그래프"
      >
        <defs>
          <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--text-3)" strokeWidth="1" opacity="0.22" />
          </pattern>
        </defs>

        {timeDomain.min < REGULAR_START && (
          <g data-pre-open-band="true">
            <rect
              x={xOf(timeDomain.min)}
              y={plotTop}
              width={Math.max(0, xOf(REGULAR_START) - xOf(timeDomain.min))}
              height={plotHeight}
              fill="var(--ind-4)"
              opacity="0.07"
            />
            {plotWidth >= 360 && (
              <text x={xOf(timeDomain.min) + 3} y={plotTop + 11} className="idx-band-label">
                선물 선행
              </text>
            )}
          </g>
        )}

        {CLOSING_AUCTION_START < timeDomain.max && REGULAR_END > timeDomain.min && (
          <rect
            x={xOf(Math.max(timeDomain.min, CLOSING_AUCTION_START))}
            y={plotTop}
            width={Math.max(0, xOf(Math.min(timeDomain.max, REGULAR_END)) - xOf(Math.max(timeDomain.min, CLOSING_AUCTION_START)))}
            height={plotHeight}
            fill={`url(#${hatchId})`}
          />
        )}

        {timeDomain.max > REGULAR_END && (
          <g>
            <rect
              x={xOf(REGULAR_END)}
              y={plotTop}
              width={Math.max(0, xOf(timeDomain.max) - xOf(REGULAR_END))}
              height={plotHeight}
              fill="var(--ind-4)"
              opacity="0.07"
            />
          </g>
        )}

        {yTicks.map((tick) => {
          const y = yOf(tick);
          const isZero = tick === 0;
          return (
            <g key={tick}>
              <line
                x1={plotLeft}
                x2={plotRight}
                y1={y}
                y2={y}
                stroke={isZero ? "var(--line-strong)" : "var(--grid-h)"}
                strokeWidth={1}
                strokeDasharray={isZero ? "4 3" : undefined}
              />
              {showYAxis && (
                <text x={plotLeft - 6} y={y + 3.5} textAnchor="end" className="idx-axis-text" fill={tickColor(tick)}>
                  {formatYTick(tick)}
                </text>
              )}
            </g>
          );
        })}

        {xTicks.map((tick) => (
          <line key={tick.minute} x1={tick.x} x2={tick.x} y1={plotTop} y2={plotBottom} stroke="var(--grid)" strokeWidth={1} />
        ))}
        {visibleTicks.map((tick) => {
          const label = formatMinuteClock(tick.minute);
          return (
            <text
              key={tick.minute}
              x={tick.labelX}
              y={size.height - 5}
              textAnchor="middle"
              className="idx-axis-text"
              fill="var(--text-3)"
              data-time-tick={label}
            >
              {label}
            </text>
          );
        })}

        {entries.map((entry) => {
          const meta = INDEX_SERIES_META[entry.id];
          const cssColor = indicatorCssColor(entry.color, chartBg);
          const points = decimatePoints(entry.data.points, Math.max(80, Math.floor(plotWidth)));
          const d = buildLinePath(points, xOf, yOf);
          return (
            <path
              key={entry.id}
              d={d}
              fill="none"
              stroke={cssColor}
              strokeWidth={entry.width}
              strokeDasharray={meta.dashed ? "6 3" : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
              data-series-line={entry.id}
              data-series-color={entry.color}
              data-series-width={String(entry.width)}
            />
          );
        })}

        {hoverMinute !== null && (
          <g pointerEvents="none">
            <line
              x1={xOf(hoverMinute)}
              x2={xOf(hoverMinute)}
              y1={plotTop}
              y2={plotBottom}
              stroke="var(--crosshair)"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            {hoveredRows.map(({ entry, pt }) => {
              const cssColor = indicatorCssColor(entry.color, chartBg);
              return (
                <circle
                  key={entry.id}
                  cx={xOf(pt.minute)}
                  cy={yOf(pt.pct)}
                  r={Math.max(3, entry.width + 1)}
                  fill={cssColor}
                  stroke="var(--surface)"
                  strokeWidth={1.5}
                />
              );
            })}
          </g>
        )}

        {hoverClock !== null && badgeX !== null && (
          <g pointerEvents="none" data-hover-time-badge={hoverClock}>
            <rect
              x={badgeX - TIME_LABEL_WIDTH / 2}
              y={plotBottom + 2}
              width={TIME_LABEL_WIDTH}
              height={plotMetrics.hoverBadgeHeight}
              rx={3}
              fill="var(--text)"
            />
            <text x={badgeX} y={size.height - 5} textAnchor="middle" className="idx-axis-text" fill="var(--surface)">
              {hoverClock}
            </text>
          </g>
        )}

        {entries.map((entry) => {
          const tag = tagById.get(entry.id);
          if (!tag) return null;
          const cssColor = indicatorCssColor(entry.color, chartBg);
          const tagX = plotRight + 4;
          const tagTop = Math.round(tag.y - plotMetrics.endTagHeight / 2);
          const lastPoint = entry.data.points.at(-1);
          const endX = lastPoint ? xOf(lastPoint.minute) : plotRight;
          const label = formatSignedPct(entry.data.lastPct);
          return (
            <g
              key={entry.id}
              className="idx-end-tag"
              data-end-tag={entry.id}
              data-tag-top={String(tagTop)}
              data-tag-height={String(plotMetrics.endTagHeight)}
              data-value={label}
              onDoubleClick={() => onSendSymbol(entry.id)}
            >
              {tag.leader && (
                <line
                  x1={endX}
                  y1={tag.targetY}
                  x2={tagX}
                  y2={tag.y}
                  stroke={cssColor}
                  strokeWidth={1}
                  opacity="0.7"
                />
              )}
              <rect x={tagX} y={tagTop} width={END_TAG_WIDTH - 2} height={plotMetrics.endTagHeight} rx={3} fill={cssColor} />
              <text x={tagX + (END_TAG_WIDTH - 2) / 2} y={tagTop + plotMetrics.endTagHeight * 0.7} textAnchor="middle" className="idx-end-tag-text">
                {label}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="idx-hud" data-testid="idx-hud" style={{ height: plotMetrics.readoutHeight }}>
        {hoverMinute !== null && hoveredRows.length > 0 && (
          <>
            <span className="idx-hud-time">{formatMinuteClock(hoverMinute)}</span>
            {hoveredRows.map(({ entry, pt }) => {
              const meta = INDEX_SERIES_META[entry.id];
              const cssColor = indicatorCssColor(entry.color, chartBg);
              const pctText = formatSignedPct(pt.pct);
              return (
                <span key={entry.id} className="idx-hud-item" data-series-hud={entry.id} data-value={pctText}>
                  <i
                    className="idx-swatch"
                    style={{
                      borderTopColor: cssColor,
                      borderTopWidth: entry.width,
                      borderTopStyle: meta.dashed ? "dashed" : "solid",
                    }}
                  />
                  {size.width >= SHOW_READOUT_NAME_WIDTH && <span className="idx-hud-name">{meta.shortName}</span>}
                  <span className="idx-hud-pct" data-sign={pt.pct > 0 ? "up" : pt.pct < 0 ? "down" : "flat"}>
                    {pctText}
                  </span>
                  {size.width >= SHOW_READOUT_PRICE_WIDTH && (
                    <span className="idx-hud-price">
                      {formatIndexPrice(pt.close)} ({formatSignedChange(pt.change)})
                    </span>
                  )}
                </span>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

function MiniSeriesPlot({
  entry,
  timeDomain,
  yDomain,
  chartBg,
  onSendSymbol,
}: {
  readonly entry: PlotSeriesEntry;
  readonly timeDomain: NumericRange;
  readonly yDomain: NumericRange;
  readonly chartBg: string;
  onSendSymbol(series: IndexSeries): void;
}) {
  const meta = INDEX_SERIES_META[entry.id];
  const cssColor = indicatorCssColor(entry.color, chartBg);
  const w = 220;
  const h = 92;
  const padX = 6;
  const padY = 8;
  const xSpan = Math.max(1, timeDomain.max - timeDomain.min);
  const ySpan = Math.max(0.0001, yDomain.max - yDomain.min);
  const xOf = (m: number) => padX + ((m - timeDomain.min) / xSpan) * (w - padX * 2);
  const yOf = (p: number) => h - padY - ((p - yDomain.min) / ySpan) * (h - padY * 2);
  const zeroY = yOf(0);
  const d = buildLinePath(entry.data.points, xOf, yOf);
  const sign = entry.data.lastPct > 0 ? "up" : entry.data.lastPct < 0 ? "down" : "flat";

  return (
    <div
      className="idx-grid-cell"
      data-grid-series={entry.id}
      onDoubleClick={() => onSendSymbol(entry.id)}
    >
      <div className="idx-grid-cell-head">
        <span className="idx-grid-cell-name">
          <i
            className="idx-swatch"
            style={{
              borderTopColor: cssColor,
              borderTopWidth: entry.width,
              borderTopStyle: meta.dashed ? "dashed" : "solid",
            }}
          />
          {meta.name}
        </span>
        <span className="idx-grid-cell-pct" data-sign={sign}>
          {formatSignedPct(entry.data.lastPct)}
        </span>
      </div>
      <svg className="idx-grid-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <line x1={padX} x2={w - padX} y1={zeroY} y2={zeroY} stroke="var(--line-strong)" strokeWidth={1} strokeDasharray="3 3" />
        <path
          d={d}
          fill="none"
          stroke={cssColor}
          strokeWidth={entry.width}
          strokeDasharray={meta.dashed ? "6 3" : undefined}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          data-series-line={entry.id}
          data-series-color={entry.color}
          data-series-width={String(entry.width)}
        />
      </svg>
    </div>
  );
}
