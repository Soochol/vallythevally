import { type PointerEvent, type ReactNode, useId, useRef, useState } from "react";
import type { MarketBreadthDay } from "../../../api/generated/MarketBreadthDay";
import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import { MINUS } from "../../../lib/format";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { clockLabel, DAY_FROM_MINUTE, REGULAR_CLOSE_MINUTE } from "../../home/storyLine";
import { formatCount, signedRate, toneOf } from "../marketFormat";
import { dayLabel, firstTwo, moverBars, signedPointsPct, upDownOf } from "./breadthStories";

const AXIS_ROOM = 26;
const CLOCK_HALF = 18;
const DATE_HALF = 34;
const BAND_OPACITY = [1, 0.72, 0.46, 0.24, 0.35, 0.24, 0.46, 0.72, 1] as const;
const FLAT_BAND = 4;
const NARROW_WIDTH = 560;
const LIMIT_RATE = 30;
const HILL_AXIS_POWER = 0.55;
const HILL_HEIGHT_POWER = 0.62;
const HILL_TICKS = [-20, -10, -5, -2, 0, 2, 5, 10, 20] as const;
const SMALL_HILL_TICKS = [-30, -10, 0, 10, 30] as const;
const HILL_TOP = 30;
const SMALL_HILL_TOP = 10;
const MARK_LENGTH = 16;
const HOT_MARK_LENGTH = 44;

type Spot = readonly [number, number];

const pathOf = (spots: readonly Spot[]): string => spots.map(([x, y], at) => `${at === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
const areaOf = (upper: readonly Spot[], lower: readonly Spot[]): string => `${pathOf([...upper, ...lower.toReversed()])}Z`;
const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
const percent = (part: number, whole: number): string => `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`;

function Figure({ label, value, tone, line }: { readonly label: string; readonly value: string; readonly tone?: "up" | "down" | "flat"; readonly line?: "middle" | "index" }) {
  return (
    <span>
      {line !== undefined && <i className="bd-key" data-line={line} aria-hidden="true" />}
      <small>{label}</small>
      <b className="num" data-tone={tone}>
        {value}
      </b>
    </span>
  );
}

const Figures = ({ children }: { readonly children: ReactNode }) => <p className="bd-read">{children}</p>;

function useChart() {
  const box = useRef<SVGSVGElement>(null);
  const { w: width, h: height } = useElementSize(box);
  const [pointerX, setPointerX] = useState<number | null>(null);
  const pointer = {
    onPointerMove: (event: PointerEvent<SVGSVGElement>) => setPointerX(event.clientX - event.currentTarget.getBoundingClientRect().left),
    onPointerLeave: () => setPointerX(null),
  };
  return { box, width, height, pointerX, pointer, ready: width > 0 && height > 0 };
}

const nearestOf = (xs: readonly number[], x: number): number => xs.reduce((best, each, at) => (Math.abs(each - x) < Math.abs(xs[best]! - x) ? at : best), 0);

export function DayChart({ today }: { readonly today: MarketBreadthToday }) {
  const { box, width, height, pointerX, pointer, ready } = useChart();
  const { samples } = today;
  const floor = height - AXIS_ROOM;
  const xs = samples.map(({ minute }) => ((minute - DAY_FROM_MINUTE) / (REGULAR_CLOSE_MINUTE - DAY_FROM_MINUTE)) * width);
  const at = pointerX === null ? null : nearestOf(xs, pointerX);
  const counts = at === null ? today.counts : samples[at]!.counts;
  const { up, down, total } = upDownOf(counts);
  const reached = samples.map((sample) => {
    const whole = upDownOf(sample.counts).total || 1;
    return sample.counts.reduce<number[]>((shares, count) => [...shares, shares.at(-1)! + count / whole], [0]);
  });
  const edge = (step: number): readonly Spot[] => reached.map((shares, index) => [xs[index]!, floor * (1 - shares[step]!)]);

  return (
    <>
      <Figures>
        <Figure label="오른 종목" value={percent(up, total)} tone="up" />
        <Figure label="내린 종목" value={percent(down, total)} tone="down" />
        <Figure label="5% 넘게 오름" value={formatCount(counts[7]! + counts[8]!)} />
        <Figure label="5% 넘게 내림" value={formatCount(counts[0]! + counts[1]!)} />
      </Figures>
      <svg ref={box} className="home-story-chart" aria-hidden="true" data-testid="breadth-day" {...pointer}>
        {ready && (
          <>
            {BAND_OPACITY.map((opacity, band) => (
              <path key={band} className="bd-band" data-tone={band === FLAT_BAND ? "flat" : band < FLAT_BAND ? "down" : "up"} opacity={opacity} d={areaOf(edge(band + 1), edge(band))} />
            ))}
            <line className="bd-half" x1={0} x2={width} y1={floor / 2} y2={floor / 2} />
            <text x={0} y={height - 4}>
              {clockLabel(DAY_FROM_MINUTE)}
            </text>
            <text x={width} y={height - 4} textAnchor="end">
              {clockLabel(REGULAR_CLOSE_MINUTE)}
            </text>
            {at !== null && (
              <>
                <line className="bd-cursor" x1={xs[at]} x2={xs[at]} y1={0} y2={floor} />
                <text className="home-story-tick home-story-time" x={clamp(xs[at]!, CLOCK_HALF, width - CLOCK_HALF)} y={height - 4} textAnchor="middle">
                  {clockLabel(samples[at]!.minute)}
                </text>
              </>
            )}
          </>
        )}
      </svg>
    </>
  );
}

export function MoversChart({ index, movers }: { readonly index: string; readonly movers: MarketIndexMovers }) {
  const { box, width, height, ready } = useChart();
  const two = firstTwo(movers);
  const bars = width < NARROW_WIDTH ? moverBars(index, movers, 4, 1) : moverBars(index, movers, 7, 3);
  const ends = bars.flatMap((bar) => [bar.from, bar.to]);
  const [low, high] = [Math.min(0, ...ends), Math.max(0, ...ends)];
  const top = AXIS_ROOM;
  const floor = height - 46;
  const y = (value: number) => top + ((high - value) / (high - low || 1)) * (floor - top);
  const slot = width / bars.length;
  const thick = Math.min(58, slot * 0.62);
  const letters = Math.max(3, Math.floor(slot / 11.5));

  return (
    <>
      <Figures>
        <Figure label={index} value={signedRate(movers.changeRate)} tone={toneOf(movers.changeRate)} />
        {two !== null && (
          <>
            <Figure label="두 종목" value={signedPointsPct(two.points)} tone={toneOf(two.points)} />
            <Figure label="나머지" value={signedPointsPct(movers.changeRate - two.points)} tone={toneOf(movers.changeRate - two.points)} />
          </>
        )}
      </Figures>
      <svg ref={box} className="home-story-chart" aria-hidden="true" data-testid="breadth-movers">
        {ready && (
          <>
            <line className="home-story-grid" x1={0} x2={width} y1={y(0)} y2={y(0)} />
            {bars.map((bar, at) => {
              const value = bar.to - bar.from;
              const center = slot * (at + 0.5);
              const upper = y(Math.max(bar.from, bar.to));
              const tall = Math.max(2, Math.abs(y(bar.from) - y(bar.to)));
              const name = bar.label.length > letters ? `${bar.label.slice(0, letters - 1)}…` : bar.label;
              return (
                <g key={bar.key} className="bd-bar" data-kind={bar.kind}>
                  <rect data-tone={toneOf(value)} x={center - thick / 2} y={upper} width={thick} height={tall} rx={Math.min(6, tall / 2)} />
                  <text className="home-story-time" x={center} y={value < 0 ? upper + tall + 15 : upper - 7} textAnchor="middle">
                    {signedPointsPct(value).replace("%p", "")}
                  </text>
                  {at < bars.length - 1 && <line className="bd-link" x1={center + thick / 2} x2={center + slot - thick / 2} y1={y(bar.to)} y2={y(bar.to)} />}
                  <text className="bd-name" x={center} y={height - 8} textAnchor="middle">
                    {name}
                  </text>
                </g>
              );
            })}
          </>
        )}
      </svg>
    </>
  );
}

export interface HillStock {
  readonly code: string;
  readonly name: string;
  readonly rate: number | null;
}

export function RateHill({ counts, stocks, hotCode, small = false }: { readonly counts: readonly number[]; readonly stocks: readonly HillStock[]; readonly hotCode: string | null; readonly small?: boolean }) {
  const { box, width, height, ready } = useChart();
  const clip = useId();
  const floor = height - AXIS_ROOM;
  const top = small ? SMALL_HILL_TOP : HILL_TOP;
  const x = (rate: number) => width / 2 + Math.sign(rate) * (Math.min(LIMIT_RATE, Math.abs(rate)) / LIMIT_RATE) ** HILL_AXIS_POWER * (width / 2 - 14);
  const middle = (counts.length - 1) / 2;
  const rateAt = (step: number) => (step - middle) / 2;
  const density = counts.map((count, step) => count / Math.max(1, x(rateAt(step) + 0.25) - x(rateAt(step) - 0.25)));
  const smooth = density.map((each, step) => ((density[step - 1] ?? each) + 2 * each + (density[step + 1] ?? each)) / 4);
  const peak = Math.max(...smooth) || 1;
  const ridge = smooth.map((each, step): Spot => [x(rateAt(step)), floor - (each / peak) ** HILL_HEIGHT_POWER * (floor - top)]);
  const hill = areaOf(ridge, [
    [x(-LIMIT_RATE), floor],
    [x(LIMIT_RATE), floor],
  ]);

  return (
    <svg ref={box} className="home-story-chart" aria-hidden="true" data-testid="breadth-hill" data-small={small}>
      {ready && (
        <>
          <defs>
            <clipPath id={`${clip}-down`}>
              <rect x={0} y={0} width={width / 2} height={height} />
            </clipPath>
            <clipPath id={`${clip}-up`}>
              <rect x={width / 2} y={0} width={width / 2} height={height} />
            </clipPath>
          </defs>
          <path className="bd-hill" data-tone="down" data-dim={stocks.length > 0} clipPath={`url(#${clip}-down)`} d={hill} />
          <path className="bd-hill" data-tone="up" data-dim={stocks.length > 0} clipPath={`url(#${clip}-up)`} d={hill} />
          <line className="home-story-grid" x1={0} x2={width} y1={floor} y2={floor} />
          {(small ? SMALL_HILL_TICKS : HILL_TICKS).map((rate) => (
            <text key={rate} x={x(rate)} y={height - 6} textAnchor={rate === -LIMIT_RATE ? "start" : rate === LIMIT_RATE ? "end" : "middle"}>
              {`${rate > 0 ? "+" : rate < 0 ? MINUS : ""}${Math.abs(rate)}%`}
            </text>
          ))}
          {stocks.map((stock) => {
            if (stock.rate === null) return null;
            const hot = stock.code === hotCode;
            const spot = x(stock.rate);
            const tip = floor - (hot ? HOT_MARK_LENGTH : MARK_LENGTH);
            const inward = spot > width / 2;
            return (
              <g key={stock.code} className="bd-mark" data-tone={toneOf(stock.rate)} data-hot={hot}>
                <line x1={spot} x2={spot} y1={tip} y2={floor} />
                {hot && (
                  <text className="home-story-tick" x={spot + (inward ? -9 : 9)} y={tip + 10} textAnchor={inward ? "end" : "start"}>
                    {stock.name}
                  </text>
                )}
              </g>
            );
          })}
        </>
      )}
    </svg>
  );
}

function linePieces(days: readonly MarketBreadthDay[], spotOf: (at: number, rate: number) => Spot): string {
  return days
    .map((day, at) => {
      if (day.kospiRate === null) return "";
      const [x, y] = spotOf(at, day.kospiRate);
      const starts = (days[at - 1]?.kospiRate ?? null) === null;
      return `${starts ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join("");
}

export function DaysChart({ days }: { readonly days: readonly MarketBreadthDay[] }) {
  const { box, width, height, pointerX, pointer, ready } = useChart();
  const floor = height - AXIS_ROOM;
  const xs = days.map((_, at) => (days.length === 1 ? width : (at / (days.length - 1)) * width));
  const at = pointerX === null ? null : nearestOf(xs, pointerX);
  const shown = days[at ?? days.length - 1]!;
  const low = Math.min(0, ...days.map((day) => Math.min(day.p10, day.kospiRate ?? 0)));
  const high = Math.max(0, ...days.map((day) => Math.max(day.p90, day.kospiRate ?? 0)));
  const y = (rate: number) => 8 + ((high - rate) / (high - low || 1)) * (floor - 16);
  const line = (rate: (day: MarketBreadthDay) => number): readonly Spot[] => days.map((day, index) => [xs[index]!, y(rate(day))]);

  return (
    <>
      <Figures>
        <Figure label="가운데 종목" value={signedRate(shown.median)} tone={toneOf(shown.median)} line="middle" />
        {shown.kospiRate !== null && <Figure label="코스피" value={signedRate(shown.kospiRate)} tone={toneOf(shown.kospiRate)} line="index" />}
        <Figure label="오른 종목" value={`${Math.round(shown.risingPct)}%`} />
      </Figures>
      <svg ref={box} className="home-story-chart" aria-hidden="true" data-testid="breadth-days" {...pointer}>
        {ready && (
          <>
            <path className="bd-spread" opacity={0.08} d={areaOf(line((day) => day.p90), line((day) => day.p10))} />
            <path className="bd-spread" opacity={0.13} d={areaOf(line((day) => day.p75), line((day) => day.p25))} />
            <line className="home-story-grid" x1={0} x2={width} y1={y(0)} y2={y(0)} />
            <text className="home-story-tick" x={0} y={y(0) - 5}>
              0%
            </text>
            <path className="bd-line" data-line="middle" d={pathOf(line((day) => day.median))} />
            <path className="bd-line" data-line="index" d={linePieces(days, (index, rate) => [xs[index]!, y(rate)])} />
            <text x={0} y={height - 4}>
              {dayLabel(days[0]!.date)}
            </text>
            <text x={width} y={height - 4} textAnchor="end">
              {dayLabel(days.at(-1)!.date)}
            </text>
            {at !== null && (
              <>
                <line className="bd-cursor" x1={xs[at]} x2={xs[at]} y1={0} y2={floor} />
                <circle className="bd-point" data-line="middle" cx={xs[at]} cy={y(shown.median)} r={5} />
                {shown.kospiRate !== null && <circle className="bd-point" data-line="index" cx={xs[at]} cy={y(shown.kospiRate)} r={4} />}
                <text className="home-story-tick home-story-time" x={clamp(xs[at]!, DATE_HALF, width - DATE_HALF)} y={height - 4} textAnchor="middle">
                  {dayLabel(shown.date)}
                </text>
              </>
            )}
          </>
        )}
      </svg>
    </>
  );
}
