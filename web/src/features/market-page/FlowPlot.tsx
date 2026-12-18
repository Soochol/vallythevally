import { memo, useState, type PointerEvent } from "react";
import { signedEok } from "./marketFormat";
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
const TOOLTIP_FLIP_FRACTION = 0.55;

const wholeLevel = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const exactLevel = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function LineSwatch({ line }: { line: LineKey }) {
  return <i className="mk-swatch" data-line={line} aria-hidden="true" />;
}

interface PlottedLine {
  key: LineKey | "level";
  segments: readonly (readonly PlotPoint[])[];
}

const Plot = memo(function Plot({ label, lines, range, dotted, zero }: { label: string; lines: readonly PlottedLine[]; range: PlotRange; dotted: boolean; zero: boolean }) {
  return (
    <svg className="mk-lines-plot" viewBox={`0 0 ${FRAME.width} ${FRAME.height}`} role="img" aria-label={label} preserveAspectRatio="none">
      {zero && <line className="mk-lines-zero" x1={0} x2={FRAME.width} y1={yFraction(range, 0) * FRAME.height} y2={yFraction(range, 0) * FRAME.height} />}
      {lines.map(({ key, segments }) => (
        <path key={key} className="mk-line" data-line={key} d={linePath(segments, range, FRAME)} vectorEffect="non-scaling-stroke" />
      ))}
      {dotted && lines.map(({ key, segments }) => (
        <path key={key} className="mk-line-dots" data-line={key} d={dotsPath(segments, range, FRAME)} vectorEffect="non-scaling-stroke" />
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

const levelTicks = (range: PlotRange) => [...new Set([range.max, range.min])].map((value) => ({ value, label: wholeLevel.format(value) }));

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

export function FlowPlot({ chart, shown, label, seriesLabel = "누적 순매수" }: { chart: FlowChart; shown: readonly LineKey[]; label: string; seriesLabel?: string }) {
  const range = linesRange(chart, shown);
  const levels = levelsRange(chart, range);
  const dotted = chart.stops.length <= MAX_DOTTED_STOPS;
  const middle = Math.round((range.from + range.to) / 2);
  return (
    <div className="mk-lines">
      <div className="mk-lines-level">
        {chart.levels.length > 0 && (
          <>
            <AxisLabels ticks={levelTicks(levels)} range={levels} />
            <Plot label={`${label} 지수`} lines={[{ key: "level", segments: [chart.levels] }]} range={levels} dotted={dotted} zero={false} />
          </>
        )}
      </div>
      <div className="mk-lines-flow">
        <AxisLabels ticks={flowTicks(range)} range={range} />
        <Plot label={`${label} ${seriesLabel}`} lines={shown.map((key) => ({ key, segments: chart.series[key] }))} range={range} dotted={dotted} zero />
      </div>
      <PointerLayer chart={chart} range={range} shown={shown} />
      <ul className="mk-lines-xaxis" aria-hidden="true">
        {[range.from, middle, range.to].map((at) => <li key={at}>{chart.markLabel(at)}</li>)}
      </ul>
    </div>
  );
}
