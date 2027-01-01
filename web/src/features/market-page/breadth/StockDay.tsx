import { useId, useRef } from "react";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { clockLabel, DAY_FROM_MINUTE, type LinePoint, type StoryLine } from "../../home/storyLine";
import { SymbolMark } from "../../list/SymbolMark";
import { signedRate, toneOf } from "../marketFormat";
import type { RankedStock } from "./rankedStocks";

const PLOT_TOP = 24;
const AXIS_ROOM = 44;
const LABEL_HALF = 56;
const LABEL_ABOVE = -10;
const LABEL_BELOW = 19;

function DayPlot({ line, falling, closeMinute }: { readonly line: StoryLine; readonly falling: boolean; readonly closeMinute: number }) {
  const box = useRef<SVGSVGElement>(null);
  const fade = useId();
  const { w: width, h: height } = useElementSize(box);
  const rates = line.map(({ rate }) => rate);
  const [low, high] = [Math.min(0, ...rates), Math.max(0, ...rates)];
  const floor = height - AXIS_ROOM;
  const x = (minute: number) => ((minute - DAY_FROM_MINUTE) / (closeMinute - DAY_FROM_MINUTE)) * width;
  const y = (rate: number) => PLOT_TOP + ((high - rate) / (high - low || 1)) * (floor - PLOT_TOP);
  const farther = (a: LinePoint, b: LinePoint): LinePoint => ((falling ? b.rate < a.rate : b.rate > a.rate) ? b : a);
  const farthest = line.reduce(farther);
  const [peakX, peakY] = [x(farthest.minute), y(farthest.rate)];
  const path = line.map(({ minute, rate }) => `${x(minute).toFixed(1)} ${y(rate).toFixed(1)}`).join("L");
  const zero = y(0).toFixed(1);

  return (
    <svg ref={box} className="bd-stock-plot" data-tone={falling ? "down" : "up"} aria-hidden="true" data-testid="breadth-stock-plot">
      {width > 0 && height > 0 && (
        <>
          <linearGradient id={fade} x1={0} x2={0} y1={falling ? 1 : 0} y2={falling ? 0 : 1}>
            <stop offset={0} stopColor="currentColor" stopOpacity={0.32} />
            <stop offset={1} stopColor="currentColor" stopOpacity={0.03} />
          </linearGradient>
          <path d={`M${x(line[0]!.minute).toFixed(1)} ${zero}L${path}L${x(line.at(-1)!.minute).toFixed(1)} ${zero}Z`} fill={`url(#${fade})`} />
          <line x1={0} x2={width} y1={zero} y2={zero} />
          <path className="bd-stock-line" d={`M${path}`} />
          <circle cx={peakX} cy={peakY} r={4} />
          <text className="bd-stock-peak" x={Math.max(LABEL_HALF, Math.min(width - LABEL_HALF, peakX))} y={peakY + (falling ? LABEL_BELOW : LABEL_ABOVE)} textAnchor="middle">
            {clockLabel(farthest.minute)} {signedRate(farthest.rate)}
          </text>
          <text x={0} y={height - 4}>
            {clockLabel(DAY_FROM_MINUTE)}
          </text>
          <text x={width} y={height - 4} textAnchor="end">
            {clockLabel(closeMinute)}
          </text>
        </>
      )}
    </svg>
  );
}

export function StockDay({ stock, measure, line, received, closeMinute }: { readonly stock: RankedStock; readonly measure: string; readonly line: StoryLine | undefined; readonly received: boolean; readonly closeMinute: number }) {
  const { code, name, rate, words } = stock;
  return (
    <section className="bd-stock" aria-label="고른 종목">
      <div className="bd-stock-head">
        <SymbolMark code={code} name={name} size="list" />
        <h3>{name}</h3>
        {rate !== null && (
          <b className="num" data-tone={toneOf(rate)}>
            {signedRate(rate)}
          </b>
        )}
        <p>{words === "" ? "확인된 이유가 없습니다" : words}</p>
        <small className="num">
          {measure} {stock.measure}
        </small>
      </div>
      {line === undefined || line.length < 2 || rate === null ? <p className="bd-stock-none">{received && "오늘 움직임 자료가 없습니다"}</p> : <DayPlot line={line} falling={rate < 0} closeMinute={closeMinute} />}
    </section>
  );
}
