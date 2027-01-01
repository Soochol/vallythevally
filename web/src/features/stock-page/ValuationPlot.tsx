import { type PointerEvent, useState } from "react";
import { formatPrice, formatWon } from "../../lib/format";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { FIGURE_HEIGHT } from "./FigurePlot";
import { BASE_NAMES, formatBase, formatTimes, ROW_NAMES, type ValuationDay, type ValuationKey } from "./figuresModel";
import { dateTicks } from "./marketModel";
import { datedName, type PriceRangeId } from "./stockPageModel";

const RIGHT_ROOM = 84;
const END_GAP = 10;
const PRICE_BAND = [30, 126] as const;
const BASE_BAND = [180, 246] as const;
const TIMES_BAND = [300, 402] as const;
const HEAD_GAP = 16;

type Scale = (value: number) => number;

function scaleOf(values: readonly number[], [top, bottom]: readonly [number, number]): Scale {
  const byRatio = values.every((value) => value > 0);
  const placed = (value: number) => (byRatio ? Math.log(value) : value);
  const highest = placed(Math.max(...values));
  const lowest = placed(Math.min(...values));
  return (value) => top + ((highest - placed(value)) / (highest - lowest || 1)) * (bottom - top);
}

function linePath(values: readonly (number | null)[], xOf: Scale, yOf: Scale, isStep = false): string {
  return values.map((value, index) => {
    if (value === null) return "";
    const [x, y] = [xOf(index).toFixed(1), yOf(value).toFixed(1)];
    if ((values[index - 1] ?? null) === null) return `M${x} ${y}`;
    return isStep ? `H${x}V${y}` : `L${x} ${y}`;
  }).join("");
}

interface Props {
  readonly valuation: ValuationKey;
  readonly days: readonly ValuationDay[];
  readonly range: PriceRangeId;
  readonly width: number;
}

const isNumber = (value: number | null): value is number => value !== null;

export function ValuationPlot({ valuation, days, range, width }: Props) {
  const [pointed, setPointed] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const right = width - RIGHT_ROOM;
  const last = days.at(-1)!;
  const bases = days.map(({ base }) => base);
  const times = days.map((day) => day.times);
  const highestTimes = Math.max(0, ...times.filter(isNumber));
  const xOf: Scale = (index) => (index / Math.max(1, days.length - 1)) * right;
  const priceY = scaleOf(days.map(({ close }) => close), PRICE_BAND);
  const baseY = scaleOf(bases.filter(isNumber), BASE_BAND);
  const timesY: Scale = (value) => TIMES_BAND[0] + ((highestTimes - value) / (highestTimes || 1)) * (TIMES_BAND[1] - TIMES_BAND[0]);
  const { name, detail } = BASE_NAMES[valuation];
  const label = ROW_NAMES[valuation];
  const head = (top: number, title: string, note: string) => <text data-strong="" data-head="" x={0} y={top - HEAD_GAP}>{title} <tspan>{note}</tspan></text>;
  const end = (y: number, text: string) => <text data-strong="" data-head="" x={right + END_GAP} y={y + 4}>{text}</text>;
  const here = pointed === null ? undefined : days[pointed];

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const index = Math.max(0, Math.min(days.length - 1, Math.round((x / right) * (days.length - 1))));
    const day = days[index]!;
    setPointed(index);
    showTip(event, day.date, () => (
      <>
        <TipTitle>{datedName(day.date)}</TipTitle>
        <TipRow name="주가">{formatWon(day.close)}</TipRow>
        {day.base !== null && <TipRow name={name}>{formatBase(day.base)}</TipRow>}
        {day.base !== null && <TipRow name={label}>{day.times === null ? "없음" : formatTimes(day.times)}</TipRow>}
      </>
    ));
  };
  const leave = () => {
    setPointed(null);
    hideTip();
  };

  return (
    <>
      <svg className="stock-valuation-plot" role="img" aria-label={`주가와 ${name}, ${label}${last.times === null ? "" : `, 지금 ${formatTimes(last.times)}`}`} width={width} height={FIGURE_HEIGHT} onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
        {head(PRICE_BAND[0], "주가", "")}
        <path data-row="price" d={linePath(days.map(({ close }) => close), xOf, priceY)} />
        {end(priceY(last.close), `${formatPrice(last.close, false)}원`)}
        {head(BASE_BAND[0], name, detail)}
        <path data-row="base" d={linePath(bases, xOf, baseY, true)} />
        {last.base !== null && end(baseY(last.base), formatBase(last.base))}
        {head(TIMES_BAND[0], label, `주가 ÷ ${name}`)}
        <path data-row="times" d={linePath(times, xOf, timesY)} />
        {last.times !== null && end(timesY(last.times), formatTimes(last.times))}
        <line x1={0} x2={right} y1={TIMES_BAND[1]} y2={TIMES_BAND[1]} />
        {dateTicks(days.map(({ date }) => date), range === "1y" ? "month" : "year", xOf, right - 24).map(({ index, label: text }) => <text key={index} x={xOf(index)} y={FIGURE_HEIGHT - 6}>{text}</text>)}
        {here !== undefined && pointed !== null && (
          <>
            <line x1={xOf(pointed)} x2={xOf(pointed)} y1={PRICE_BAND[0] - 8} y2={TIMES_BAND[1]} />
            <circle cx={xOf(pointed)} cy={priceY(here.close)} r={4} />
            {here.base !== null && <circle cx={xOf(pointed)} cy={baseY(here.base)} r={4} />}
            {here.times !== null && <circle cx={xOf(pointed)} cy={timesY(here.times)} r={4} />}
          </>
        )}
      </svg>
      {tip}
    </>
  );
}

const ROW_HEIGHT = 62;
const BAR_HEIGHT = 20;
const NAME_ROOM = 120;
const VALUE_ROOM = 64;

export interface PeerTimes {
  readonly name: string;
  readonly times: number;
  readonly isSelf: boolean;
}

export function PeerTimesPlot({ valuation, peers, width }: { readonly valuation: ValuationKey; readonly peers: readonly PeerTimes[]; readonly width: number }) {
  const highest = Math.max(1, ...peers.map(({ times }) => times));
  return (
    <svg className="stock-figure-plot" role="img" aria-label={`테마 종목 ${ROW_NAMES[valuation]}, ${peers.map(({ name, times }) => `${name} ${formatTimes(times)}`).join(", ")}`} width={width} height={FIGURE_HEIGHT}>
      {peers.map(({ name, times, isSelf }, index) => {
        const y = 34 + index * ROW_HEIGHT;
        const length = ((width - NAME_ROOM - VALUE_ROOM) * times) / highest;
        return (
          <g key={name}>
            <text data-strong={isSelf ? "" : undefined} data-head="" x={0} y={y + 15}>{name}</text>
            <rect data-tone-of={isSelf ? "second" : "first"} x={NAME_ROOM} y={y} width={Math.max(1, length)} height={BAR_HEIGHT} rx={4} />
            <text data-strong="" data-head="" x={NAME_ROOM + length + END_GAP} y={y + 15}>{formatTimes(times)}</text>
          </g>
        );
      })}
    </svg>
  );
}
