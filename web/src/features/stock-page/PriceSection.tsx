import { type PointerEvent, type RefObject, useId, useMemo, useRef, useState } from "react";
import type { StockStoryEvent } from "../../api/generated/StockStoryEvent";
import type { StockStorySource } from "../../api/generated/StockStorySource";
import { type Direction, formatPercent, formatPrice, formatVolume, formatWon } from "../../lib/format";
import { useElementSize } from "../heatmap-page/useElementSize";
import { toneOf } from "../market-page/marketFormat";
import { TipNote, TipRow, TipText, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { Segmented } from "../ui/Segmented";
import { dateTicks } from "./marketModel";
import { unitOf } from "./periodEnds";
import { EventTable, PriceTable } from "./PriceTables";
import { type DayClose, datedName, daysInRange, type PickedPoint, PRICE_RANGES, type PriceRangeId, showsEvents, sourceName, storyMarks, yearBands, type YearProfits } from "./stockPageModel";

const NARROW_WIDTH = 600;
const [TALL, SHORT] = [400, 300];
const TOP_ROOM = 44;
const BOTTOM_ROOM = 26;
const LABEL_ROOM = 24;
const LEAST_RIGHT_ROOM = 72;
const LAST_GAP = 6;
const LAST_CHARACTER_ROOM = 8.5;
const EDGE = 4;
const TEXT_HALF = 32;
const MARK_HIT = 14;
const MARK_RADIUS = 6;
const PICKED_RADIUS = 8;
const NARROWEST_NAMED_BAND = 40;

interface PlotProps {
  readonly name: string;
  readonly days: readonly DayClose[];
  readonly events: readonly StockStoryEvent[];
  readonly picked: PickedPoint | null;
  readonly profits: YearProfits | null;
  readonly tone: Direction;
  readonly width: number;
  readonly sourceNames: (event: StockStoryEvent) => string;
}

function MarkTip({ text, note }: { readonly text: string; readonly note: string }) {
  return (
    <span className="stock-event-tip">
      <TipText>{text}</TipText>
      <TipNote>{note}</TipNote>
    </span>
  );
}

const articleTip = (source: StockStorySource) => <MarkTip key={source.id} text={source.label} note={sourceName(source)} />;

function PricePlot({ name, days, events, picked, profits, tone, width, sourceNames }: PlotProps) {
  const fade = useId();
  const [pointed, setPointed] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const height = width < NARROW_WIDTH ? SHORT : TALL;
  const floor = height - BOTTOM_ROOM;
  const closes = days.map(({ close }) => close);
  const lastPrice = formatPrice(closes[closes.length - 1]!, false);
  const right = width - Math.max(LEAST_RIGHT_ROOM, LAST_GAP + lastPrice.length * LAST_CHARACTER_ROOM);
  const [lowest, highest] = [Math.min(...closes), Math.max(...closes)];
  const xOf = (index: number) => EDGE + (index / Math.max(1, days.length - 1)) * (right - EDGE);
  const yOf = (close: number) => TOP_ROOM + LABEL_ROOM + ((highest - close) / (highest - lowest || 1)) * (floor - TOP_ROOM - 2 * LABEL_ROOM);
  const nearText = (x: number) => Math.max(TEXT_HALF, Math.min(right - TEXT_HALF, x));
  const line = days.map(({ close }, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(close).toFixed(1)}`).join("");
  const lastIndex = days.length - 1;
  const [highIndex, lowIndex] = [closes.indexOf(highest), closes.indexOf(lowest)];
  const marks = storyMarks(days, events, picked);
  const bands = profits === null ? [] : yearBands(days, profits.byYear);

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
    const mark = marks.find(({ index }) => Math.hypot(xOf(index) - x, yOf(days[index]!.close) - y) <= MARK_HIT);
    const index = mark?.index ?? Math.max(0, Math.min(lastIndex, Math.round(((x - EDGE) / (right - EDGE)) * lastIndex)));
    const day = days[index]!;
    const before = days[index - 1];
    const rate = before === undefined ? null : (day.close / before.close - 1) * 100;
    setPointed(index);
    showTip(event, `${mark === undefined ? "day" : "event"}-${day.date}`, () => (
      <>
        <TipTitle>{datedName(day.date)}</TipTitle>
        <TipRow name="종가" tone={rate === null ? undefined : toneOf(rate)}>{formatWon(day.close)}{rate !== null && ` ${formatPercent(rate)}`}</TipRow>
        {mark === undefined && <TipRow name="거래량">{formatVolume(day.volume)}주</TipRow>}
        {mark?.events.map((marked) => <MarkTip key={marked.text} text={marked.text} note={sourceNames(marked)} />)}
        {mark?.articles.map(articleTip)}
      </>
    ));
  };
  const leave = () => {
    setPointed(null);
    hideTip();
  };

  return (
    <>
      <svg className="stock-price-plot" data-testid="stock-price-plot" data-tone={tone} role="img" aria-label={`${name} 종가, 최고 ${formatWon(highest)}, 최저 ${formatWon(lowest)}, 마지막 ${formatWon(closes[lastIndex]!)}`} width={width} height={height} onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
        <defs>
          <linearGradient id={fade} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--stock-ink)" stopOpacity="0.26" />
            <stop offset="1" stopColor="var(--stock-ink)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {bands.map(({ year, from, to, profit }, order) => {
          const middle = (xOf(from) + xOf(to)) / 2;
          const named = xOf(to) - xOf(from) >= NARROWEST_NAMED_BAND;
          return (
            <g key={year} data-year={year}>
              <rect data-band={order % 2 === 0 ? "even" : "odd"} x={xOf(from)} y={TOP_ROOM} width={xOf(to) - xOf(from)} height={floor - TOP_ROOM} />
              {named && profit !== null && <text data-strong="" data-loss={profit < 0 ? "" : undefined} x={middle} y={TOP_ROOM - 10} textAnchor="middle">{formatSignedWon(profit)}</text>}
              {named && <text x={middle} y={height - 4} textAnchor="middle">{year}</text>}
            </g>
          );
        })}
        {profits === null && dateTicks(days.map(({ date }) => date), "month", xOf, right - TEXT_HALF).map(({ index, label }) => <text key={index} x={xOf(index)} y={height - 4}>{label}</text>)}
        <path d={`${line}L${xOf(lastIndex)} ${floor}L${xOf(0)} ${floor}Z`} fill={`url(#${fade})`} />
        <path data-line="" d={line} />
        {highIndex !== lastIndex && <text x={nearText(xOf(highIndex))} y={yOf(highest) - 8} textAnchor="middle">{formatPrice(highest, false)}</text>}
        {lowIndex !== lastIndex && <text x={nearText(xOf(lowIndex))} y={yOf(lowest) + 18} textAnchor="middle">{formatPrice(lowest, false)}</text>}
        <text data-last="" x={right + LAST_GAP} y={yOf(closes[lastIndex]!) + 4}>{lastPrice}</text>
        {pointed !== null && days[pointed] !== undefined && (
          <>
            <line x1={xOf(pointed)} x2={xOf(pointed)} y1={TOP_ROOM} y2={floor} />
            <circle data-here="" cx={xOf(pointed)} cy={yOf(days[pointed]!.close)} r={4} />
          </>
        )}
        {marks.map(({ index, events: [event], lit }) => (
          <circle
            key={index}
            data-testid={event === undefined ? "stock-article-mark" : "stock-event"}
            data-direction={event?.direction ?? "article"}
            data-lit={lit}
            cx={xOf(index)}
            cy={yOf(days[index]!.close)}
            r={event !== undefined && picked !== null && lit ? PICKED_RADIUS : MARK_RADIUS}
          />
        ))}
      </svg>
      {tip}
    </>
  );
}

interface Props extends Omit<PlotProps, "width" | "profits"> {
  readonly profits: YearProfits;
  readonly range: PriceRangeId;
  readonly onRange: (range: PriceRangeId) => void;
  readonly section: RefObject<HTMLElement | null>;
}

function hintOf(range: PriceRangeId, profits: YearProfits, hasEvents: boolean, isPicked: boolean): string {
  if (showsEvents(range) && isPicked) return "또렷한 점은 고른 내용의 기사와 공시가 나온 날입니다";
  if (showsEvents(range)) return hasEvents ? "점은 그날 있었던 일입니다" : "종가";
  if (profits.byYear.size === 0) return "종가";
  return profits.partial === null ? "위 숫자는 그해 영업이익입니다" : `위 숫자는 그해 영업이익입니다. ${profits.partial.year}년은 ${profits.partial.quarter}분기까지입니다`;
}

export function PriceSection({ days, events, picked, profits, range, onRange, section, ...plot }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const tabled = useMediaQuery(PHONE_QUERY);
  const { w: width } = useElementSize(stage, !tabled);
  const shown = useMemo(() => daysInRange(days, range), [days, range]);
  const withEvents = showsEvents(range);
  const partial = withEvents ? null : profits.partial;
  return (
    <section ref={section} className="stock-price" aria-label="주가">
      <div className="stock-price-head">
        {!tabled ? <p className="stock-note">{hintOf(range, profits, events.length > 0, picked !== null)}</p>
          : partial !== null && <p className="stock-note">{partial.year}년 영업이익은 {partial.quarter}분기까지입니다</p>}
        <Segmented label="주가 기간" size="sm" value={range} onChange={onRange} options={PRICE_RANGES.map(({ id, label }) => ({ value: id, label }))} />
      </div>
      {tabled ? shown.length > 1 && (
        <>
          <PriceTable days={days} shown={shown} unit={unitOf(range)} profits={withEvents ? null : profits} />
          {withEvents && <EventTable days={shown} marks={storyMarks(shown, events, picked)} sourceNames={plot.sourceNames} />}
        </>
      ) : (
        <div ref={stage} className="stock-plot">
          {width > 0 && shown.length > 1 && <PricePlot {...plot} days={shown} width={width} events={withEvents ? events : []} picked={withEvents ? picked : null} profits={withEvents ? null : profits} />}
        </div>
      )}
    </section>
  );
}
