import { memo, type PointerEvent, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatSignedContracts } from "./futuresModel";
import { formatLevel, signedEok, toneOf } from "./marketFormat";
import {
  buildPlotXProjection,
  contractsAt,
  lastValue,
  levelAt,
  levelsRange,
  LINE_LABEL,
  linesRange,
  nearestStop,
  projectedDotsPath,
  projectedLinePath,
  valueAt,
  yFraction,
  type FlowChart,
  type Frame,
  type LineKey,
  type PlotPoint,
  type PlotRange,
  type PlotXProjection,
} from "./cumulativeLines";

const FRAME: Frame = { width: 320, height: 120 };
const FLOW_FALLBACK: Frame = { width: 640, height: 220 };
const LEVEL_FALLBACK: Frame = { width: 640, height: 52 };

export type PlotSize = "flow" | "compact";

export interface FlowHover {
  at: number;
  label: string;
  level: number | null;
}

const MAX_DOTTED_STOPS = 16;
const MIN_TICK_GAP = 0.1;
const LEVEL_TICK_GAP = 0.25;
const END_DOT_RADIUS = 3.5;

const wholeLevel = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

export function LineSwatch({ line }: { line: LineKey }) {
  return <i className="mk-swatch" data-line={line} aria-hidden="true" />;
}

export interface LevelBase {
  close: number;
  tone: ReturnType<typeof toneOf>;
}

interface PlottedLine {
  key: LineKey | "level";
  segments: readonly (readonly PlotPoint[])[];
  tone?: LevelBase["tone"];
}

interface PlotRule {
  value: number;
  kind: "zero" | "base";
}

function useMeasuredSize(ref: RefObject<HTMLDivElement | null>, fallback: Frame, enabled: boolean): Frame {
  const [size, setSize] = useState<Frame>(fallback);
  useLayoutEffect(() => {
    if (!enabled) return;
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const next = { width: Math.floor(rect.width), height: Math.floor(rect.height) };
      setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, enabled]);
  return size;
}

const Plot = memo(function Plot({
  label,
  lines,
  range,
  dotted,
  rule,
  projection,
  height,
}: {
  label: string;
  lines: readonly PlottedLine[];
  range: PlotRange;
  dotted: boolean;
  rule: PlotRule | null;
  projection: PlotXProjection;
  height: number;
}) {
  const svgHeight = Math.max(1, height);
  const ruleY = rule === null ? 0 : yFraction(range, rule.value) * svgHeight;
  return (
    <svg
      className="mk-lines-plot"
      viewBox={`0 0 ${projection.width} ${svgHeight}`}
      role="img"
      aria-label={label}
      preserveAspectRatio={projection.kind === "linear" ? "none" : undefined}
    >
      {projection.fold !== null && (
        <rect
          className="mk-lines-fold-band"
          data-time-fold-band=""
          x={projection.fold.x}
          y={0}
          width={projection.fold.width}
          height={svgHeight}
        />
      )}
      {rule !== null && (
        <line
          className={rule.kind === "zero" ? "mk-lines-zero" : "mk-lines-base"}
          x1={0}
          x2={projection.shownRight}
          y1={ruleY}
          y2={ruleY}
        />
      )}
      {rule !== null && projection.fold !== null && (
        <line
          className="mk-lines-fold-rule"
          data-time-fold-rule=""
          x1={projection.fold.x}
          x2={projection.width}
          y1={ruleY}
          y2={ruleY}
        />
      )}
      {lines.map(({ key, segments, tone }) => (
        <path
          key={key}
          className="mk-line"
          data-line={key}
          data-tone={tone}
          d={projectedLinePath(segments, range, svgHeight, projection.xOf)}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {dotted &&
        lines.map(({ key, segments, tone }) => (
          <path
            key={key}
            className="mk-line-dots"
            data-line={key}
            data-tone={tone}
            d={projectedDotsPath(segments, range, svgHeight, projection.xOf)}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      {projection.kind === "intraday" &&
        lines.map(({ key, segments, tone }) => {
          const last = segments.at(-1)?.at(-1);
          if (last === undefined) return null;
          return (
            <circle
              key={key}
              className="mk-line-end"
              data-line={key}
              data-tone={tone}
              data-end-dot={key}
              cx={projection.xOf(last.at)}
              cy={yFraction(range, last.value) * svgHeight}
              r={END_DOT_RADIUS}
            />
          );
        })}
    </svg>
  );
});

function AxisLabels({ ticks, range }: { ticks: readonly { value: number; label: string }[]; range: PlotRange }) {
  return (
    <ul className="mk-lines-yaxis" aria-hidden="true">
      {ticks.map(({ value, label }) => (
        <li key={value} style={{ top: `${yFraction(range, value) * 100}%` }}>{label}</li>
      ))}
    </ul>
  );
}

const flowTicks = (range: PlotRange) =>
  [range.max, 0, range.min]
    .filter((value, index) => index === 1 || Math.abs(yFraction(range, value) - yFraction(range, 0)) >= MIN_TICK_GAP)
    .map((value) => ({ value, label: value === 0 ? "0" : signedEok(Math.round(value)) }));

function levelTicks(range: PlotRange, base: number | undefined, decimals: number) {
  const format = decimals === 2 ? formatLevel : (value: number) => wholeLevel.format(value);
  const ends = [...new Set([range.max, range.min])];
  const baseShown = base !== undefined && ends.every((value) => Math.abs(yFraction(range, value) - yFraction(range, base)) >= LEVEL_TICK_GAP);
  return [...ends, ...(baseShown ? [base] : [])].map((value) => ({ value, label: format(value) }));
}

function PlotPointer({
  chart,
  projection,
  hover,
  onHover,
  testId,
}: {
  chart: FlowChart;
  projection: PlotXProjection;
  hover: FlowHover | null;
  onHover: (next: FlowHover | null) => void;
  testId?: string;
}) {
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / Math.max(box.width, 1)) * projection.width;
    const at = projection.atOf(x);
    if (at === null) {
      onHover(null);
      return;
    }
    const stop = nearestStop(chart, at);
    onHover({ at: stop.at, label: stop.label, level: levelAt(chart, stop.at) });
  };
  const left = hover === null ? 0 : Math.min(1, Math.max(0, projection.xOf(hover.at) / Math.max(projection.width, 1)));
  return (
    <div className="mk-lines-pointer" onPointerMove={onMove} onPointerLeave={() => onHover(null)} data-testid={testId}>
      {hover !== null && <span className="mk-lines-cursor" style={{ left: `${left * 100}%` }} />}
    </div>
  );
}

function LinesLegend({
  chart,
  shown,
  hover,
  lineLabels,
}: {
  chart: FlowChart;
  shown: readonly LineKey[];
  hover: FlowHover | null;
  lineLabels?: Partial<Record<LineKey, string>>;
}) {
  const timeLabel = hover?.label ?? chart.stops.at(-1)?.label ?? "";
  return (
    <ul className="mk-legend" aria-label="누적선 범례">
      <li className="mk-legend-time mk-num" data-testid="legend-time">{timeLabel}</li>
      {shown.map((key) => {
        const value = hover === null ? lastValue(chart, key) : valueAt(chart, key, hover.at);
        const contracts = hover === null ? null : contractsAt(chart, key, hover.at);
        return (
          <li key={key} data-line={key}>
            <LineSwatch line={key} />
            <span>{lineLabels?.[key] ?? LINE_LABEL[key]}</span>
            <b className="mk-num">{value === null ? "—" : signedEok(Math.round(value))}</b>
            {contracts !== null && <span className="mk-legend-contracts mk-num">({formatSignedContracts(contracts)})</span>}
          </li>
        );
      })}
    </ul>
  );
}

export function FlowPlot({
  chart,
  shown,
  label,
  seriesLabel = "누적 순매수",
  levelLabel = "지수",
  levelDecimals = 0,
  lineLabels,
  levelBase,
  flowEmptyMessage,
  size = "flow",
  hover,
  onHover,
}: {
  chart: FlowChart;
  shown: readonly LineKey[];
  label: string;
  seriesLabel?: string;
  levelLabel?: string;
  levelDecimals?: number;
  lineLabels?: Partial<Record<LineKey, string>>;
  levelBase?: LevelBase;
  flowEmptyMessage?: string;
  size?: PlotSize;
  hover: FlowHover | null;
  onHover: (next: FlowHover | null) => void;
}) {
  const flowRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const isIntraday = chart.xAxis.kind === "intraday";
  const hasLevels = chart.levels.length > 0;
  const flowSize = useMeasuredSize(flowRef, FLOW_FALLBACK, isIntraday);
  const levelSize = useMeasuredSize(levelRef, LEVEL_FALLBACK, isIntraday && hasLevels);

  const range = useMemo(() => linesRange(chart, shown), [chart, shown]);
  const levels = useMemo(() => levelsRange(chart, range, levelBase === undefined ? [] : [levelBase.close]), [chart, range, levelBase]);
  const plotWidth = isIntraday ? flowSize.width : FRAME.width;
  const projection = useMemo(
    () => buildPlotXProjection(chart, { from: range.from, to: range.to }, plotWidth),
    [chart, range.from, range.to, plotWidth],
  );
  const flowHeight = isIntraday ? flowSize.height : FRAME.height;
  const levelHeight = isIntraday ? levelSize.height : FRAME.height;
  const dotted = chart.stops.length <= MAX_DOTTED_STOPS;

  const levelLines = useMemo<readonly PlottedLine[]>(
    () => [{ key: "level", segments: chart.levelSegments ?? [chart.levels], tone: levelBase?.tone }],
    [chart.levelSegments, chart.levels, levelBase?.tone],
  );
  const flowLines = useMemo<readonly PlottedLine[]>(
    () => shown.map((key) => ({ key, segments: chart.series[key] })),
    [chart.series, shown],
  );
  const levelRule = useMemo<PlotRule | null>(
    () => (levelBase === undefined ? null : { value: levelBase.close, kind: "base" }),
    [levelBase],
  );
  const flowRule = useMemo<PlotRule>(() => ({ value: 0, kind: "zero" }), []);

  return (
    <div className="mk-lines" data-size={size}>
      {hasLevels && (
        <div ref={levelRef} className="mk-lines-level">
          <AxisLabels ticks={levelTicks(levels, levelBase?.close, levelDecimals)} range={levels} />
          <Plot
            label={`${label} ${levelLabel}`}
            lines={levelLines}
            range={levels}
            dotted={dotted}
            rule={levelRule}
            projection={projection}
            height={levelHeight}
          />
          <PlotPointer chart={chart} projection={projection} hover={hover} onHover={onHover} testId="level-pointer" />
        </div>
      )}
      <div className="mk-lines-main">
        {size === "flow" && flowEmptyMessage === undefined && (
          <LinesLegend chart={chart} shown={shown} hover={hover} lineLabels={lineLabels} />
        )}
        <div ref={flowRef} className="mk-lines-flow">
          {flowEmptyMessage !== undefined ? (
            <div className="mk-lines-empty-flow" data-testid="futures-night-no-flow">
              {flowEmptyMessage}
            </div>
          ) : (
            <>
              <AxisLabels ticks={flowTicks(range)} range={range} />
              <Plot
                label={`${label} ${seriesLabel}`}
                lines={flowLines}
                range={range}
                dotted={dotted}
                rule={flowRule}
                projection={projection}
                height={flowHeight}
              />
              <PlotPointer chart={chart} projection={projection} hover={hover} onHover={onHover} testId="flow-pointer" />
            </>
          )}
        </div>
        {projection.kind === "intraday" ? (
          <ul className="mk-lines-xaxis" data-mode="intraday" aria-hidden="true">
            {projection.ticks.map((tick) => (
              <li key={tick.key} data-time-tick={tick.label} style={{ left: `${tick.x}px` }}>
                {tick.label}
              </li>
            ))}
            {projection.fold !== null && (
              <li data-time-fold="" style={{ left: `${projection.fold.markX}px` }}>
                ⋯
              </li>
            )}
          </ul>
        ) : (
          <ul className="mk-lines-xaxis" aria-hidden="true">
            {projection.labels.map((mark, index) => (
              <li key={`${mark}-${index}`}>{mark}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
