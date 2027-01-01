import { memo, type PointerEvent, type RefObject, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatLevel, signedEok, toneOf } from "./marketFormat";
import {
  buildPlotXProjection,
  lastValue,
  levelAt,
  LINE_LABEL,
  levelsRange,
  linesRange,
  nearestStop,
  projectedDotsPath,
  projectedAreaPath,
  projectedLinePath,
  projectedY,
  valueAt,
  yFraction,
  type AxisMark,
  type FlowChart,
  type Frame,
  type LineKey,
  type PlotPoint,
  type PlotRange,
  type PlotXProjection,
} from "./cumulativeLines";

const FLOW_FALLBACK: Frame = { width: 320, height: 124 };
const LEVEL_FALLBACK: Frame = { width: 320, height: 42 };
const COMPACT_FALLBACK: Frame = { width: 320, height: 120 };

export interface FlowHover {
  at: number;
  label: string;
  level: number | null;
}

const MAX_DOTTED_STOPS = 16;
const MIN_TICK_GAP = 0.1;
const LEVEL_TICK_GAP = 0.25;
const END_DOT_RADIUS = 3.5;
const LEVEL_PAD = 6;
const FLOW_PAD = 10;
const VOID_LABEL_MIN_PX = 70;
const VOID_TEXT_BELOW_THRESHOLD = 40;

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
  pad = 0,
  showEndDots = false,
  voidUntilAt,
  stretchLinear = true,
  filled = false,
  signed = false,
}: {
  label: string;
  lines: readonly PlottedLine[];
  range: PlotRange;
  dotted: boolean;
  rule: PlotRule | null;
  projection: PlotXProjection;
  height: number;
  pad?: number;
  showEndDots?: boolean;
  voidUntilAt?: number;
  stretchLinear?: boolean;
  filled?: boolean;
  signed?: boolean;
}) {
  const signInk = useId();
  const svgHeight = Math.max(1, height);
  const ruleY = rule === null ? svgHeight / 2 : projectedY(range, rule.value, svgHeight, pad);
  const voidX =
    voidUntilAt === undefined ? 0 : Math.max(0, Math.min(projection.width, projection.xOf(voidUntilAt)));
  return (
    <svg
      className="mk-lines-plot"
      viewBox={`0 0 ${projection.width} ${svgHeight}`}
      role="img"
      aria-label={label}
      preserveAspectRatio={stretchLinear && projection.kind === "linear" ? "none" : undefined}
    >
      {signed && (
        <linearGradient id={signInk} gradientUnits="userSpaceOnUse" x1={0} x2={0} y1={0} y2={svgHeight}>
          <stop className="mk-sign-stop" data-tone="up" offset={ruleY / svgHeight} />
          <stop className="mk-sign-stop" data-tone="down" offset={ruleY / svgHeight} />
        </linearGradient>
      )}
      {voidX > 0 && (
        <>
          <rect
            className="mk-lines-void-band"
            data-void-band=""
            x={0}
            y={0}
            width={voidX}
            height={svgHeight}
            rx={6}
          />
          {voidX > VOID_LABEL_MIN_PX && (
            <text
              className="mk-lines-void-text"
              x={voidX / 2}
              y={ruleY < VOID_TEXT_BELOW_THRESHOLD ? ruleY + 24 : ruleY - 10}
              textAnchor="middle"
            >
              모으기 전
            </text>
          )}
        </>
      )}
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
      {filled &&
        rule !== null &&
        lines.map(({ key, segments, tone }) => (
          <path key={key} className="mk-line-area" data-line={key} data-tone={tone} style={signed ? { fill: `url(#${signInk})` } : undefined} d={projectedAreaPath(segments, range, svgHeight, projection.xOf, ruleY, pad)} />
        ))}
      {lines.map(({ key, segments, tone }) => (
        <path
          key={key}
          className="mk-line"
          data-line={key}
          data-tone={tone}
          style={signed ? { stroke: `url(#${signInk})` } : undefined}
          d={projectedLinePath(segments, range, svgHeight, projection.xOf, pad)}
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
            style={signed ? { stroke: `url(#${signInk})` } : undefined}
            d={projectedDotsPath(segments, range, svgHeight, projection.xOf, pad)}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      {(showEndDots || projection.kind === "intraday") &&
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
              cy={projectedY(range, last.value, svgHeight, pad)}
              r={END_DOT_RADIUS}
            />
          );
        })}
    </svg>
  );
});

function AxisLabels({
  ticks,
  range,
  height,
  pad = 0,
}: {
  ticks: readonly { value: number; label: string }[];
  range: PlotRange;
  height?: number;
  pad?: number;
}) {
  return (
    <ul className="mk-lines-yaxis" aria-hidden="true">
      {ticks.map(({ value, label }) => {
        const top =
          height !== undefined && pad > 0
            ? `${Math.min(height - 6, Math.max(8, projectedY(range, value, height, pad)))}px`
            : `${yFraction(range, value) * 100}%`;
        return (
          <li key={value} style={{ top }}>{label}</li>
        );
      })}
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

function cursorLeftPercent(projection: PlotXProjection, at: number): number {
  return Math.min(1, Math.max(0, projection.xOf(at) / Math.max(projection.width, 1))) * 100;
}

function PlotPointer({
  chart,
  projection,
  hoveredAt,
  onSelectStop,
  testId,
}: {
  chart: FlowChart;
  projection: PlotXProjection;
  hoveredAt: number | null;
  onSelectStop: (stop: AxisMark | null) => void;
  testId?: string;
}) {
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / Math.max(box.width, 1)) * projection.width;
    const at = projection.atOf(x);
    if (at === null) {
      onSelectStop(null);
      return;
    }
    onSelectStop(nearestStop(chart, at));
  };
  return (
    <div className="mk-lines-pointer" data-phone-swipe="off" onPointerMove={onMove} onPointerLeave={() => onSelectStop(null)} data-testid={testId}>
      {hoveredAt !== null && <span className="mk-lines-cursor" style={{ left: `${cursorLeftPercent(projection, hoveredAt)}%` }} />}
    </div>
  );
}

export function PlotXAxis({ projection }: { projection: PlotXProjection }) {
  if (projection.kind === "intraday") {
    return (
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
    );
  }
  const lastIndex = Math.max(1, projection.labels.length - 1);
  return (
    <ul className="mk-lines-xaxis" data-mode="linear" aria-hidden="true">
      {projection.labels.map((mark, index) => (
        <li
          key={`${mark}-${index}`}
          data-edge={index === 0 ? "l" : index === lastIndex ? "r" : undefined}
          style={{ left: `${(index / lastIndex) * 100}%` }}
        >
          {mark}
        </li>
      ))}
    </ul>
  );
}

export interface FlowPlotLayout {
  readonly range: PlotRange;
  readonly levels: PlotRange;
  readonly projection: PlotXProjection;
  readonly flowHeight: number;
  readonly levelHeight: number;
  readonly levelLines: readonly PlottedLine[];
  readonly flowLines: readonly PlottedLine[];
  readonly levelRule: PlotRule | null;
  readonly flowRule: PlotRule;
}

export function useFlowPlotLayout({
  chart,
  shown,
  levelBase,
  flowRef,
  levelRef,
  hasEmptyFlow = false,
}: {
  chart: FlowChart | null;
  shown: readonly LineKey[];
  levelBase?: LevelBase;
  flowRef: RefObject<HTMLDivElement | null>;
  levelRef: RefObject<HTMLDivElement | null>;
  hasEmptyFlow?: boolean;
}): FlowPlotLayout | null {
  const hasLevels = chart !== null && chart.levels.length > 0;
  const measureFlow = chart !== null && (!hasEmptyFlow || !hasLevels);
  const measureLevel = chart !== null && hasLevels;
  const flowSize = useMeasuredSize(flowRef, FLOW_FALLBACK, measureFlow);
  const levelSize = useMeasuredSize(levelRef, LEVEL_FALLBACK, measureLevel);

  return useMemo(() => {
    if (chart === null) return null;
    const range = linesRange(chart, shown);
    const levels = levelsRange(chart, range, levelBase === undefined ? [] : [levelBase.close]);
    const plotWidth = measureFlow ? flowSize.width : levelSize.width;
    const projection = buildPlotXProjection(chart, { from: range.from, to: range.to }, plotWidth);
    return {
      range,
      levels,
      projection,
      flowHeight: flowSize.height,
      levelHeight: levelSize.height,
      levelLines: [{ key: "level", segments: chart.levelSegments ?? [chart.levels], tone: levelBase?.tone }],
      flowLines: shown.map((key) => ({ key, segments: chart.series[key] })),
      levelRule: levelBase === undefined ? null : { value: levelBase.close, kind: "base" },
      flowRule: { value: 0, kind: "zero" },
    };
  }, [chart, shown, levelBase, measureFlow, flowSize.width, flowSize.height, levelSize.width, levelSize.height]);
}

const END_LABEL_HEIGHT = 34;

interface EndLabel {
  readonly key: LineKey;
  readonly value: number;
  center: number;
}

export function spreadLabels(labels: readonly EndLabel[], height: number, slot: number): EndLabel[] {
  const sorted = labels.map((label) => ({ ...label })).toSorted((a, b) => a.center - b.center);
  let floor = slot / 2;
  for (const label of sorted) {
    label.center = Math.max(label.center, floor);
    floor = label.center + slot;
  }
  let ceiling = height - slot / 2;
  for (const label of sorted.toReversed()) {
    label.center = Math.min(label.center, ceiling);
    ceiling = label.center - slot;
  }
  return sorted;
}

function LineEndLabels({ chart, layout, hoveredStop }: { chart: FlowChart; layout: FlowPlotLayout; hoveredStop: AxisMark | null }) {
  const labels = layout.flowLines.flatMap(({ key }): EndLabel[] => {
    if (key === "level") return [];
    const value = hoveredStop === null ? lastValue(chart, key) : valueAt(chart, key, hoveredStop.at);
    return value === null ? [] : [{ key, value, center: projectedY(layout.range, value, layout.flowHeight, FLOW_PAD) }];
  });
  const slot = Math.min(END_LABEL_HEIGHT, layout.flowHeight / Math.max(labels.length, 1));
  return (
    <ul className="mk-line-ends" aria-label="누적선 값">
      {spreadLabels(labels, layout.flowHeight, slot).map(({ key, value, center }) => (
        <li key={key} data-line={key} style={{ top: center }}>
          <span>{LINE_LABEL[key]}</span>
          <b className="mk-num" data-tone={toneOf(Math.round(value))}>{signedEok(Math.round(value))}</b>
        </li>
      ))}
    </ul>
  );
}

export function LevelPlotPane({
  chart,
  layout,
  label,
  levelLabel = "지수",
  levelDecimals = 0,
  levelBase,
  hoveredStop,
  onPointerHover,
  filled = false,
}: {
  chart: FlowChart;
  layout: FlowPlotLayout;
  label: string;
  levelLabel?: string;
  levelDecimals?: number;
  levelBase?: LevelBase;
  hoveredStop: AxisMark | null;
  onPointerHover: (stop: AxisMark | null) => void;
  filled?: boolean;
}) {
  return (
    <>
      <AxisLabels
        ticks={levelTicks(layout.levels, levelBase?.close, levelDecimals)}
        range={layout.levels}
        height={layout.levelHeight}
        pad={LEVEL_PAD}
      />
      <Plot
        label={`${label} ${levelLabel}`}
        lines={layout.levelLines}
        range={layout.levels}
        dotted={false}
        rule={layout.levelRule}
        projection={layout.projection}
        height={layout.levelHeight}
        pad={LEVEL_PAD}
        showEndDots
        stretchLinear={false}
        filled={filled}
      />
      <PlotPointer
        chart={chart}
        projection={layout.projection}
        hoveredAt={hoveredStop?.at ?? null}
        onSelectStop={onPointerHover}
        testId="level-pointer"
      />
    </>
  );
}

export function FlowPlotPane({
  chart,
  layout,
  label,
  seriesLabel = "누적 순매수",
  hoveredStop,
  onPointerHover,
  filled = false,
}: {
  chart: FlowChart;
  layout: FlowPlotLayout;
  label: string;
  seriesLabel?: string;
  hoveredStop: AxisMark | null;
  onPointerHover: (stop: AxisMark | null) => void;
  filled?: boolean;
}) {
  return (
    <>
      <AxisLabels
        ticks={flowTicks(layout.range)}
        range={layout.range}
        height={layout.flowHeight}
        pad={FLOW_PAD}
      />
      <Plot
        label={`${label} ${seriesLabel}`}
        lines={layout.flowLines}
        range={layout.range}
        dotted={false}
        rule={layout.flowRule}
        projection={layout.projection}
        height={layout.flowHeight}
        pad={FLOW_PAD}
        showEndDots
        voidUntilAt={chart.voidUntilAt}
        stretchLinear={false}
        filled={filled}
      />
      {filled && <LineEndLabels chart={chart} layout={layout} hoveredStop={hoveredStop} />}
      <PlotPointer
        chart={chart}
        projection={layout.projection}
        hoveredAt={hoveredStop?.at ?? null}
        onSelectStop={onPointerHover}
        testId="flow-pointer"
      />
    </>
  );
}

export function FlowPlot({
  chart,
  shown,
  label,
  seriesLabel = "누적 순매수",
  hover,
  onHover,
  signed = false,
}: {
  chart: FlowChart;
  shown: readonly LineKey[];
  label: string;
  seriesLabel?: string;
  signed?: boolean;
  hover: FlowHover | null;
  onHover: (next: FlowHover | null) => void;
}) {
  const flowRef = useRef<HTMLDivElement>(null);
  const isIntraday = chart.xAxis.kind === "intraday";
  const flowSize = useMeasuredSize(flowRef, COMPACT_FALLBACK, isIntraday);

  const range = useMemo(() => linesRange(chart, shown), [chart, shown]);
  const plotWidth = isIntraday ? flowSize.width : COMPACT_FALLBACK.width;
  const projection = useMemo(
    () => buildPlotXProjection(chart, { from: range.from, to: range.to }, plotWidth),
    [chart, range.from, range.to, plotWidth],
  );
  const flowHeight = isIntraday ? flowSize.height : COMPACT_FALLBACK.height;
  const dotted = chart.stops.length <= MAX_DOTTED_STOPS;

  const flowLines = useMemo<readonly PlottedLine[]>(
    () => shown.map((key) => ({ key, segments: chart.series[key] })),
    [chart.series, shown],
  );
  const flowRule = useMemo<PlotRule>(() => ({ value: 0, kind: "zero" }), []);

  return (
    <div className="mk-lines">
      <div className="mk-lines-main">
        <div ref={flowRef} className="mk-lines-flow">
          <AxisLabels ticks={flowTicks(range)} range={range} />
          <Plot
            label={`${label} ${seriesLabel}`}
            lines={flowLines}
            range={range}
            dotted={dotted}
            rule={flowRule}
            projection={projection}
            height={flowHeight}
            voidUntilAt={chart.voidUntilAt}
            filled={signed}
            signed={signed}
          />
          <PlotPointer
            chart={chart}
            projection={projection}
            hoveredAt={hover?.at ?? null}
            onSelectStop={(stop) =>
              onHover(stop === null ? null : { at: stop.at, label: stop.label, level: levelAt(chart, stop.at) })
            }
            testId="flow-pointer"
          />
        </div>
        <PlotXAxis projection={projection} />
      </div>
    </div>
  );
}
