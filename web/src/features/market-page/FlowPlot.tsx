import { memo, useState, type PointerEvent } from "react";
import { signedEok, toneOf } from "./marketFormat";
import {
  dotsPath,
  levelAt,
  levelsRange,
  LINE_LABEL,
  linePath,
  linesRange,
  nearestStop,
  valueAt,
  xFraction,
  yFraction,
  type AxisMark,
  type FlowChart,
  type LineKey,
  type PlotPoint,
  type PlotRange,
} from "./cumulativeLines";

const FRAME = { width: 320, height: 120 };
const MAX_DOTTED_STOPS = 16;
const MIN_TICK_GAP = 0.1;
const LEVEL_TICK_GAP = 0.25;
const TOOLTIP_FLIP_FRACTION = 0.55;

const wholeLevel = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const exactLevel = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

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

function PointerLayer({ chart, range, shown }: { chart: FlowChart; range: PlotRange; shown: readonly LineKey[] }) {
  const [stop, setStop] = useState<AxisMark | null>(null);
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(box.width, 1)));
    setStop(nearestStop(chart, range.from + fraction * (range.to - range.from)));
  };
  const left = stop === null ? 0 : Math.min(1, Math.max(0, xFraction(range, stop.at)));
  const level = stop === null ? null : levelAt(chart, stop.at);
  return (
    <div className="mk-lines-pointer" onPointerMove={onMove} onPointerLeave={() => setStop(null)} data-testid="flow-pointer">
      {stop !== null && (
        <>
          <span className="mk-lines-cursor" style={{ left: `${left * 100}%` }} />
          <div className="mk-lines-tip" role="tooltip" data-side={left > TOOLTIP_FLIP_FRACTION ? "left" : "right"} style={{ left: `${left * 100}%` }}>
            <strong>{stop.label}</strong>
            {level !== null && <span data-line="level"><i className="mk-swatch" data-line="level" aria-hidden="true" />지수 <b>{exactLevel.format(level)}</b></span>}
            {shown.map((key) => {
              const value = valueAt(chart, key, stop.at);
              return <span key={key} data-line={key}><LineSwatch line={key} />{LINE_LABEL[key]} <b>{value === null ? "—" : signedEok(Math.round(value))}</b></span>;
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function FlowPlot({ chart, shown, label, seriesLabel = "누적 순매수", levelBase }: { chart: FlowChart; shown: readonly LineKey[]; label: string; seriesLabel?: string; levelBase?: LevelBase }) {
  const range = linesRange(chart, shown);
  const levels = levelsRange(chart, range, levelBase === undefined ? [] : [levelBase.close]);
  const dotted = chart.stops.length <= MAX_DOTTED_STOPS;
  const middle = Math.round((range.from + range.to) / 2);
  return (
    <div className="mk-lines">
      <div className="mk-lines-level">
        {chart.levels.length > 0 && (
          <>
            <AxisLabels ticks={levelTicks(levels, levelBase?.close)} range={levels} />
            <Plot
              label={`${label} 지수`}
              lines={[{ key: "level", segments: [chart.levels], tone: levelBase?.tone }]}
              range={levels}
              dotted={dotted}
              rule={levelBase === undefined ? null : { value: levelBase.close, kind: "base" }}
            />
          </>
        )}
      </div>
      <div className="mk-lines-flow">
        <AxisLabels ticks={flowTicks(range)} range={range} />
        <Plot label={`${label} ${seriesLabel}`} lines={shown.map((key) => ({ key, segments: chart.series[key] }))} range={range} dotted={dotted} rule={{ value: 0, kind: "zero" }} />
      </div>
      <PointerLayer chart={chart} range={range} shown={shown} />
      <ul className="mk-lines-xaxis" aria-hidden="true">
        {[range.from, middle, range.to].map((at) => <li key={at}>{chart.markLabel(at)}</li>)}
      </ul>
    </div>
  );
}
