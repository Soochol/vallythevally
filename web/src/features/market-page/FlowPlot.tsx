import { memo, type PointerEvent } from "react";
import { signedEok, toneOf } from "./marketFormat";
import {
  dotsPath,
  levelAt,
  levelsRange,
  LINE_LABEL,
  linePath,
  linesRange,
  nearestStop,
  lastValue,
  valueAt,
  xFraction,
  yFraction,
  type FlowChart,
  type LineKey,
  type PlotPoint,
  type PlotRange,
} from "./cumulativeLines";

const FRAME = { width: 320, height: 120 };

export type PlotSize = "flow" | "compact";

export interface FlowHover {
  at: number;
  label: string;
  level: number | null;
}

const MAX_DOTTED_STOPS = 16;
const MIN_TICK_GAP = 0.1;
const LEVEL_TICK_GAP = 0.25;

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

const Plot = memo(function Plot({ label, lines, range, dotted, rule }: { label: string; lines: readonly PlottedLine[]; range: PlotRange; dotted: boolean; rule: PlotRule | null }) {
  const ruleY = rule === null ? 0 : yFraction(range, rule.value) * FRAME.height;
  return (
    <svg className="mk-lines-plot" viewBox={`0 0 ${FRAME.width} ${FRAME.height}`} role="img" aria-label={label} preserveAspectRatio="none">
      {rule !== null && <line className={rule.kind === "zero" ? "mk-lines-zero" : "mk-lines-base"} x1={0} x2={FRAME.width} y1={ruleY} y2={ruleY} />}
      {lines.map(({ key, segments, tone }) => (
        <path key={key} className="mk-line" data-line={key} data-tone={tone} d={linePath(segments, range, FRAME)} vectorEffect="non-scaling-stroke" />
      ))}
      {dotted && lines.map(({ key, segments, tone }) => (
        <path key={key} className="mk-line-dots" data-line={key} data-tone={tone} d={dotsPath(segments, range, FRAME)} vectorEffect="non-scaling-stroke" />
      ))}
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

function levelTicks(range: PlotRange, base: number | undefined) {
  const ends = [...new Set([range.max, range.min])];
  const baseShown = base !== undefined && ends.every((value) => Math.abs(yFraction(range, value) - yFraction(range, base)) >= LEVEL_TICK_GAP);
  return [...ends, ...(baseShown ? [base] : [])].map((value) => ({ value, label: wholeLevel.format(value) }));
}

function PlotPointer({ chart, range, hover, onHover, testId }: { chart: FlowChart; range: PlotRange; hover: FlowHover | null; onHover: (next: FlowHover | null) => void; testId?: string }) {
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(box.width, 1)));
    const stop = nearestStop(chart, range.from + fraction * (range.to - range.from));
    onHover({ at: stop.at, label: stop.label, level: levelAt(chart, stop.at) });
  };
  const left = hover === null ? 0 : Math.min(1, Math.max(0, xFraction(range, hover.at)));
  return (
    <div className="mk-lines-pointer" onPointerMove={onMove} onPointerLeave={() => onHover(null)} data-testid={testId}>
      {hover !== null && <span className="mk-lines-cursor" style={{ left: `${left * 100}%` }} />}
    </div>
  );
}

function LinesLegend({ chart, shown, hover }: { chart: FlowChart; shown: readonly LineKey[]; hover: FlowHover | null }) {
  const timeLabel = hover?.label ?? chart.stops.at(-1)?.label ?? "";
  return (
    <ul className="mk-legend" aria-label="누적선 범례">
      <li className="mk-legend-time mk-num" data-testid="legend-time">{timeLabel}</li>
      {shown.map((key) => {
        const value = hover === null ? lastValue(chart, key) : valueAt(chart, key, hover.at);
        return (
          <li key={key} data-line={key}>
            <LineSwatch line={key} />
            <span>{LINE_LABEL[key]}</span>
            <b className="mk-num">{value === null ? "—" : signedEok(Math.round(value))}</b>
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
  levelBase,
  size = "flow",
  hover,
  onHover,
}: {
  chart: FlowChart;
  shown: readonly LineKey[];
  label: string;
  seriesLabel?: string;
  levelBase?: LevelBase;
  size?: PlotSize;
  hover: FlowHover | null;
  onHover: (next: FlowHover | null) => void;
}) {
  const range = linesRange(chart, shown);
  const levels = levelsRange(chart, range, levelBase === undefined ? [] : [levelBase.close]);
  const dotted = chart.stops.length <= MAX_DOTTED_STOPS;
  const middle = Math.round((range.from + range.to) / 2);
  return (
    <div className="mk-lines" data-size={size}>
      {chart.levels.length > 0 && (
        <div className="mk-lines-level">
          <AxisLabels ticks={levelTicks(levels, levelBase?.close)} range={levels} />
          <Plot
            label={`${label} 지수`}
            lines={[{ key: "level", segments: [chart.levels], tone: levelBase?.tone }]}
            range={levels}
            dotted={dotted}
            rule={levelBase === undefined ? null : { value: levelBase.close, kind: "base" }}
          />
          <PlotPointer chart={chart} range={range} hover={hover} onHover={onHover} testId="level-pointer" />
        </div>
      )}
      <div className="mk-lines-main">
        {size === "flow" && <LinesLegend chart={chart} shown={shown} hover={hover} />}
        <div className="mk-lines-flow">
          <AxisLabels ticks={flowTicks(range)} range={range} />
          <Plot label={`${label} ${seriesLabel}`} lines={shown.map((key) => ({ key, segments: chart.series[key] }))} range={range} dotted={dotted} rule={{ value: 0, kind: "zero" }} />
          <PlotPointer chart={chart} range={range} hover={hover} onHover={onHover} testId="flow-pointer" />
        </div>
        <ul className="mk-lines-xaxis" aria-hidden="true">
          {[range.from, middle, range.to].map((at) => <li key={at}>{chart.markLabel(at)}</li>)}
        </ul>
      </div>
    </div>
  );
}
