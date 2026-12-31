import { useId, useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useElementSize } from "../heatmap-page/useElementSize";
import { toneOf } from "../market-page/marketFormat";
import { clockLabel, DAY_FROM_MINUTE, rateAtMinute, rateTicks, REGULAR_CLOSE_MINUTE, type StoryLine } from "./storyLine";
import { rateTickLabel } from "./swarmLayout";
import type { StoryStock } from "./themeStories";

const TOP_ROOM = 12;
const AXIS_ROOM = 28;
const LABEL_APART = 50;
const LABEL_HALF = 16;

interface StoryChartProps {
  readonly line: StoryLine;
  readonly stocks: readonly StoryStock[];
  readonly stockLines: ReadonlyMap<SymbolCode, StoryLine>;
  readonly rate: number;
  readonly hot: StoryStock | null;
  readonly articleMinute: number | null;
  readonly closeMinute: number;
}

export function StoryChart({ line, stocks, stockLines, rate, hot, articleMinute, closeMinute }: StoryChartProps) {
  const box = useRef<SVGSVGElement>(null);
  const { w: width, h: height } = useElementSize(box);
  const clip = useId();
  const [low, high] = useMemo(() => {
    const rates = [line, ...stockLines.values()].flatMap((each) => each.map((point) => point.rate));
    return [Math.min(0, ...rates), Math.max(0, ...rates)];
  }, [line, stockLines]);

  const x = (minute: number) => ((minute - DAY_FROM_MINUTE) / (closeMinute - DAY_FROM_MINUTE)) * width;
  const y = (value: number) => TOP_ROOM + ((high - value) / (high - low || 1)) * (height - TOP_ROOM - AXIS_ROOM);
  const path = (each: StoryLine) => each.map((point, index) => `${index === 0 ? "M" : "L"}${x(point.minute).toFixed(1)} ${y(point.rate).toFixed(1)}`).join("");

  const shown = hot === null ? line : (stockLines.get(hot.code) ?? line);
  const tone = toneOf(hot?.rate ?? rate);
  const articleRate = articleMinute === null ? null : rateAtMinute(shown, articleMinute);
  const articleX = articleMinute === null || articleRate === null ? 0 : x(articleMinute);
  const ticks = rateTicks(low, high);
  const times = [
    { minute: DAY_FROM_MINUTE, anchor: "start" as const },
    ...(closeMinute > REGULAR_CLOSE_MINUTE ? [{ minute: REGULAR_CLOSE_MINUTE, anchor: "middle" as const }] : []),
    { minute: closeMinute, anchor: "end" as const },
  ];

  return (
    <svg ref={box} className="home-story-chart" aria-hidden="true" data-testid="home-story-chart">
      {width > 0 && height > 0 && (
        <>
          <defs>
            <clipPath id={`${clip}-before`}>
              <rect x={-LABEL_HALF} y={-LABEL_HALF} width={articleX + LABEL_HALF} height={height + LABEL_HALF * 2} />
            </clipPath>
            <clipPath id={`${clip}-after`}>
              <rect x={articleX} y={-LABEL_HALF} width={width - articleX + LABEL_HALF} height={height + LABEL_HALF * 2} />
            </clipPath>
          </defs>
          {ticks.map((tick) => (
            <line key={tick} className="home-story-grid" x1={0} x2={width} y1={y(tick)} y2={y(tick)} />
          ))}
          {stocks.length > 1 &&
            stocks.map((stock) => (
              <path key={stock.code} className="home-story-thin" data-tone={toneOf(stock.rate)} data-faint={hot !== null} d={path(stockLines.get(stock.code) ?? [])} />
            ))}
          {articleRate !== null && <path className="home-story-line" data-before="" data-tone={tone} clipPath={`url(#${clip}-before)`} d={path(shown)} />}
          <g clipPath={`url(#${clip}-after)`}>
            <path className="home-story-line" data-drawn={hot === null} data-tone={tone} pathLength={1} d={path(shown)} />
          </g>
          {articleRate !== null && articleMinute !== null && (
            <g className="home-story-mark" data-tone={tone}>
              <line x1={articleX} x2={articleX} y1={TOP_ROOM / 2} y2={height - AXIS_ROOM + TOP_ROOM / 2} />
              <circle cx={articleX} cy={y(articleRate)} r={6} />
            </g>
          )}
          {ticks.map((tick) => (
            <text key={tick} className="home-story-tick" x={0} y={y(tick) - 5}>
              {rateTickLabel(tick)}
            </text>
          ))}
          {times
            .filter(({ minute }) => articleRate === null || Math.abs(x(minute) - articleX) > LABEL_APART)
            .map(({ minute, anchor }) => (
              <text key={minute} x={x(minute)} y={height - 4} textAnchor={anchor}>
                {clockLabel(minute)}
              </text>
            ))}
          {articleRate !== null && articleMinute !== null && (
            <text className="home-story-time" x={Math.max(LABEL_HALF, Math.min(width - LABEL_HALF, articleX))} y={height - 4} textAnchor="middle">
              {clockLabel(articleMinute)}
            </text>
          )}
        </>
      )}
    </svg>
  );
}
