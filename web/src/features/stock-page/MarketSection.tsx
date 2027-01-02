import { type PointerEvent, useMemo, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import { formatPercent } from "../../lib/format";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { MARKET_LABEL } from "../../lib/symbol";
import { useElementSize } from "../heatmap-page/useElementSize";
import { readableThemeName, toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { Segmented } from "../ui/Segmented";
import { averageReturns, COMPARE_RANGES, compareHeadline, compareLead, dateTicks, INDEX_CODE, returnsOn } from "./marketModel";
import { CompareTable, type ComparedLine } from "./MarketTables";
import { unitOf } from "./periodEnds";
import { SectionHead } from "./SectionHead";
import { type DayClose, datedName, daysInRange, periodText, type PriceRangeId, type ThemePeers } from "./stockPageModel";
import { useIndexCloses, useMemberCloses } from "./useStockPageData";

const HEIGHT = 400;
const TOP_ROOM = 14;
const BOTTOM_ROOM = 36;
const RIGHT_ROOM = 72;
const LABEL_GAP = 8;
const LABEL_DISTANCE = 17;
const LONG_RANGES: ReadonlySet<PriceRangeId> = new Set<PriceRangeId>(["3y", "5y"]);

function spreadApart(spots: readonly { readonly side: string; readonly y: number }[]): ReadonlyMap<string, number> {
  const placed = new Map<string, number>();
  let above = -Infinity;
  for (const { side, y } of spots.toSorted((a, b) => a.y - b.y)) {
    above = Math.max(y, above + LABEL_DISTANCE);
    placed.set(side, above);
  }
  return placed;
}

function ComparePlot({ dates, lines, unit, width }: { readonly dates: readonly KstDate[]; readonly lines: readonly ComparedLine[]; readonly unit: "month" | "year"; readonly width: number }) {
  const [pointed, setPointed] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const right = width - RIGHT_ROOM;
  const values = lines.flatMap(({ rates }) => rates);
  const [lowest, highest] = [Math.min(0, ...values), Math.max(0, ...values)];
  const xOf = (index: number) => (index / Math.max(1, dates.length - 1)) * right;
  const yOf = (rate: number) => TOP_ROOM + ((highest - rate) / (highest - lowest || 1)) * (HEIGHT - TOP_ROOM - BOTTOM_ROOM);
  const ends = spreadApart(lines.map(({ side, rates }) => ({ side, y: yOf(rates.at(-1)!) })));

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const index = Math.max(0, Math.min(dates.length - 1, Math.round((x / right) * (dates.length - 1))));
    setPointed(index);
    showTip(event, dates[index]!, () => (
      <>
        <TipTitle>{datedName(dates[index]!)}</TipTitle>
        {lines.map(({ side, name, rates }) => <TipRow key={side} name={name} tone={toneOf(rates[index]!)}>{formatPercent(rates[index]!)}</TipRow>)}
      </>
    ));
  };
  const leave = () => {
    setPointed(null);
    hideTip();
  };

  return (
    <>
      <svg className="stock-compare-plot" role="img" aria-label={`수익률 비교, ${lines.map(({ name, rates }) => `${name} ${formatPercent(rates.at(-1)!)}`).join(", ")}`} width={width} height={HEIGHT} onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
        <line x1={0} x2={right} y1={yOf(0)} y2={yOf(0)} />
        {pointed !== null && <line x1={xOf(pointed)} x2={xOf(pointed)} y1={TOP_ROOM} y2={HEIGHT - BOTTOM_ROOM} />}
        {lines.toReversed().map(({ side, rates }) => (
          <g key={side} data-side-of={side}>
            <path d={rates.map((rate, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(rate).toFixed(1)}`).join("")} />
            <text x={right + LABEL_GAP} y={ends.get(side)! + 4}>{formatPercent(rates.at(-1)!)}</text>
          </g>
        ))}
        {dateTicks(dates, unit, xOf, right - 24).map(({ index, label }) => <text key={index} x={xOf(index)} y={HEIGHT - 6}>{label}</text>)}
      </svg>
      {tip}
    </>
  );
}

interface Props {
  readonly name: string;
  readonly market: Market;
  readonly days: readonly DayClose[];
  readonly peers: ThemePeers | null;
  readonly onOpenChart: () => void;
}

export function CompareSection({ name, market, days, peers, onOpenChart }: Props) {
  const [range, setRange] = useState<PriceRangeId>("1y");
  const stage = useRef<HTMLDivElement>(null);
  const tabled = useMediaQuery(PHONE_QUERY);
  const { w: width } = useElementSize(stage, !tabled);
  const span = LONG_RANGES.has(range) ? "five-years" : "year";
  const index = useIndexCloses(INDEX_CODE[market], span).data;
  const others = useMemo(() => (peers === null ? null : { ...peers, members: peers.members.slice(1) }), [peers]);
  const members = useMemberCloses(others, span);
  const dates = useMemo(() => daysInRange(days, range).map(({ date }) => date), [days, range]);
  const own = useMemo(() => returnsOn(dates, days), [dates, days]);
  if (own === null) return null;
  const indexRates = index === undefined ? null : returnsOn(dates, index);
  const theme = members === null ? null : averageReturns(dates, members);
  const themeName = others === null ? "" : `${readableThemeName(others.theme)} 테마`;
  const lines: readonly ComparedLine[] = [
    { side: "own", name, rates: own },
    ...(indexRates === null ? [] : [{ side: "index" as const, name: MARKET_LABEL[market], rates: indexRates }]),
    ...(theme === null ? [] : [{ side: "theme" as const, name: themeName, rates: theme.rates }]),
  ];
  const rate = own.at(-1)!;
  const themeNote = theme !== null && others !== null && <p className="stock-note">{themeName}는 {theme.used.map((at) => others.members[at]!.name).join(", ")}{theme.used.length > 1 && "의 평균"}입니다</p>;
  return (
    <div className="stock-section">
      <div className="stock-figure-bar">
        <SectionHead name="가격과 수급" headline={tabled ? null : compareHeadline(name, rate, periodText(dates.map((date) => ({ date })), range))} />
        <div className="stock-figure-controls">
          <button type="button" className="btn" onClick={onOpenChart}>차트에서 보기</button>
          <Segmented label="수익률 기간" size="sm" value={range} onChange={(next) => setRange(next)} options={COMPARE_RANGES.map(({ id, label }) => ({ value: id, label }))} />
        </div>
      </div>
      {tabled ? (
        <>
          <CompareTable dates={dates} lines={lines} unit={unitOf(range)} />
          {themeNote}
        </>
      ) : (
        <>
          <p className="stock-lead stock-compare-lead">{compareLead(rate, lines.slice(1).map((line) => ({ name: line.name, rate: line.rates.at(-1)! })))}</p>
          <div className="stock-compare">
            <div ref={stage} className="stock-plot" style={{ minHeight: HEIGHT }}>{width > 0 && <ComparePlot dates={dates} lines={lines} unit={span === "year" ? "month" : "year"} width={width} />}</div>
            <div>
              <ul>
                {lines.map(({ side, name: lineName, rates }) => <li key={side} data-side-of={side}><span>{lineName}</span><strong>{formatPercent(rates.at(-1)!)}</strong></li>)}
              </ul>
              {themeNote}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
