import { type PointerEvent, useRef, useState } from "react";
import { formatMillionWonCompact, formatSignedMillionWonCompact, formatSignedVolume, formatVolume } from "../../lib/format";
import { useElementSize } from "../heatmap-page/useElementSize";
import { toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { SectionHead } from "./SectionHead";
import { dayName, investorHeadline, INVESTORS } from "./stockPageModel";
import type { InvestorTotals } from "./useStockPageData";

const HEIGHT = 280;
const TOP_ROOM = 16;
const BOTTOM_ROOM = 32;
const NAME_ROOM = 124;
const NAME_GAP = 10;
const NAME_DISTANCE = 18;

const FORMATS = {
  amount: { plain: formatMillionWonCompact, signed: formatSignedMillionWonCompact },
  shares: { plain: (shares: number) => `${formatVolume(shares)}주`, signed: (shares: number) => `${shares > 0 ? "+" : ""}${formatSignedVolume(shares)}주` },
} as const;

function spreadApart(spots: readonly { readonly key: string; readonly y: number }[]): ReadonlyMap<string, number> {
  const placed = new Map<string, number>();
  let above = -Infinity;
  for (const { key, y } of spots.toSorted((a, b) => a.y - b.y)) {
    above = Math.max(y, above + NAME_DISTANCE);
    placed.set(key, above);
  }
  const overflow = Math.max(0, above - (HEIGHT - BOTTOM_ROOM));
  return new Map([...placed].map(([key, y]) => [key, y - overflow]));
}

function InvestorPlot({ totals, width }: { readonly totals: InvestorTotals; readonly width: number }) {
  const [pointed, setPointed] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const { days } = totals;
  const { signed } = FORMATS[totals.unit];
  const right = width - NAME_ROOM;
  const values = days.flatMap((day) => INVESTORS.map(({ key }) => day[key]));
  const [lowest, highest] = [Math.min(0, ...values), Math.max(0, ...values)];
  const xOf = (index: number) => (index / (days.length - 1)) * right;
  const yOf = (value: number) => TOP_ROOM + ((highest - value) / (highest - lowest || 1)) * (HEIGHT - TOP_ROOM - BOTTOM_ROOM);
  const last = days.at(-1)!;
  const names = spreadApart(INVESTORS.map(({ key }) => ({ key, y: yOf(last[key]) })));

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const index = Math.max(0, Math.min(days.length - 1, Math.round((x / right) * (days.length - 1))));
    const day = days[index]!;
    setPointed(index);
    showTip(event, day.day, () => (
      <>
        <TipTitle>{dayName(day.day)}까지</TipTitle>
        {INVESTORS.map(({ key, name }) => <TipRow key={key} name={name} tone={toneOf(day[key])}>{signed(day[key])}</TipRow>)}
      </>
    ));
  };
  const leave = () => {
    setPointed(null);
    hideTip();
  };

  return (
    <>
      <svg className="stock-investor-plot" role="img" aria-label={`투자자별 누적 순매수, ${INVESTORS.map(({ key, name }) => `${name} ${signed(last[key])}`).join(", ")}`} width={width} height={HEIGHT} onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
        <line x1={0} x2={right} y1={yOf(0)} y2={yOf(0)} />
        {pointed !== null && <line x1={xOf(pointed)} x2={xOf(pointed)} y1={TOP_ROOM} y2={HEIGHT - BOTTOM_ROOM} />}
        {INVESTORS.map(({ key, name }) => (
          <g key={key} data-investor={key}>
            <path d={days.map((day, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(day[key]).toFixed(1)}`).join("")} />
            <circle cx={right} cy={yOf(last[key])} r={4} />
            <text data-strong="" x={right + NAME_GAP} y={names.get(key)! + 4}>{name} {signed(last[key])}</text>
          </g>
        ))}
        <text x={0} y={HEIGHT - 4}>{dayName(days[0]!.day)}</text>
        <text x={right} y={HEIGHT - 4} textAnchor="end">{dayName(last.day)}</text>
      </svg>
      {tip}
    </>
  );
}

export function InvestorSection({ totals }: { readonly totals: InvestorTotals }) {
  const stage = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(stage);
  const { days, unit } = totals;
  return (
    <section className="page-section stock-section" aria-label="누가 사고 있나">
      <SectionHead name="누가 사고 있나" headline={investorHeadline(days.at(-1)!, FORMATS[unit].plain)} />
      <p className="stock-note">{dayName(days[0]!.day)}부터 쌓은 순매수입니다</p>
      <div ref={stage} className="stock-plot">{width > 0 && <InvestorPlot totals={totals} width={width} />}</div>
    </section>
  );
}
