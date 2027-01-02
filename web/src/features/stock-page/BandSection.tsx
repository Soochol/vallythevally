import { type PointerEvent, useMemo, useRef, useState } from "react";
import type { ForeignHoldingDay } from "../../api/generated/ForeignHoldingDay";
import { formatMillionWonCompact, formatPercent, formatPrice, formatSignedMillionWonCompact, formatSignedVolume, formatVolume, formatWon } from "../../lib/format";
import { object, topic } from "../../lib/josa";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { useElementSize } from "../heatmap-page/useElementSize";
import { toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { Segmented } from "../ui/Segmented";
import { BAND_RANGES, busiestBand, dateTicks, type InvestorBands, type PriceBands, priceBands, priceTicks, roundedPrice } from "./marketModel";
import { BandTable, InvestorAverageTable } from "./MarketTables";
import { type DayClose, daysInRange, periodText, type PriceRangeId } from "./stockPageModel";
import type { InvestorYear } from "./useStockPageData";

const NARROW_WIDTH = 700;
const [TALL, SHORT] = [460, 400];
const [MANY_BANDS, FEW_BANDS, TABLE_BANDS] = [26, 20, 8];
const TOP_ROOM = 30;
const BOTTOM_ROOM = 24;
const RIGHT_ROOM = 64;
const PRICE_SHARE = 0.36;
const TICK_DISTANCE = 16;

const FORMATS = {
  amount: { plain: (amount: number) => formatMillionWonCompact(Math.abs(amount)), signed: formatSignedMillionWonCompact },
  shares: { plain: (shares: number) => `${formatVolume(Math.round(Math.abs(shares)))}주`, signed: (shares: number) => `${shares > 0 ? "+" : ""}${formatSignedVolume(Math.round(shares))}주` },
} as const;

const bandPrices = ({ low, size }: PriceBands, band: number): string => `${formatPrice(roundedPrice(low + band * size), false)}~${formatPrice(roundedPrice(low + (band + 1) * size), false)}원`;

interface PlotProps {
  readonly days: readonly DayClose[];
  readonly bands: PriceBands;
  readonly unit: InvestorYear["unit"];
  readonly width: number;
}

function BandPlot({ days, bands, unit, width }: PlotProps) {
  const [pointed, setPointed] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const isNarrow = width < NARROW_WIDTH;
  const height = isNarrow ? SHORT : TALL;
  const count = bands.volumes.length;
  const highest = bands.low + bands.size * count;
  const floor = height - BOTTOM_ROOM;
  const bandHeight = (floor - TOP_ROOM) / count;
  const yOf = (price: number) => TOP_ROOM + ((highest - price) / (highest - bands.low)) * (floor - TOP_ROOM);
  const topOf = (band: number) => floor - (band + 1) * bandHeight;
  const inner = width - RIGHT_ROOM;
  const gap = isNarrow ? 10 : 20;
  const priceWidth = isNarrow ? 0 : Math.round(inner * PRICE_SHARE);
  const column = (inner - priceWidth - gap * (isNarrow ? 2 : 4)) / (isNarrow ? 3 : 4);
  const firstColumn = isNarrow ? 0 : priceWidth + gap * 2 + column;
  const xOf = (index: number) => (index / Math.max(1, days.length - 1)) * priceWidth;
  const mostVolume = Math.max(1, ...bands.volumes);
  const mostNet = Math.max(1, ...bands.investors.flatMap(({ nets }) => nets.map(Math.abs)));
  const now = days.at(-1)!.close;
  const { signed } = FORMATS[unit];

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
    const band = Math.max(0, Math.min(count - 1, Math.floor((floor - y) / bandHeight)));
    setPointed(band);
    showTip(event, String(band), () => (
      <>
        <TipTitle>{bandPrices(bands, band)}</TipTitle>
        {bands.investors.map(({ key, name, nets }) => <TipRow key={key} name={name} tone={toneOf(nets[band]!)}>{signed(nets[band]!)}</TipRow>)}
        <TipRow name="전체 거래량의">{((bands.volumes[band]! / bands.volume) * 100).toFixed(1)}%</TipRow>
      </>
    ));
  };
  const leave = () => {
    setPointed(null);
    hideTip();
  };

  return (
    <>
      <svg className="stock-band-plot" role="img" aria-label={`가격대별 순매수, ${bands.investors.map(({ name, total }) => `${name} ${signed(total)}`).join(", ")}`} width={width} height={height} onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
        {pointed !== null && <rect data-band="" x={0} y={topOf(pointed)} width={inner} height={bandHeight} />}
        {!isNarrow && (
          <>
            <text x={0} y={14}>주가</text>
            <path d={days.map(({ close }, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(close).toFixed(1)}`).join("")} />
            {dateTicks(days.map(({ date }) => date), "month", xOf, priceWidth - 20).map(({ index, label }) => <text key={index} x={xOf(index)} y={height - 4}>{label}</text>)}
            <text x={priceWidth + gap} y={14}>전체 거래량</text>
            {bands.volumes.map((volume, band) => <rect key={band} data-volume="" x={priceWidth + gap} y={topOf(band) + 1} width={Math.max(1, (volume / mostVolume) * column)} height={bandHeight - 2} rx={2} />)}
          </>
        )}
        {bands.investors.map(({ key, name, nets }, order) => {
          const middle = firstColumn + order * (column + gap) + column / 2;
          return (
            <g key={key}>
              <text data-strong="" x={middle} y={14} textAnchor="middle">{name}</text>
              <line x1={middle} x2={middle} y1={TOP_ROOM} y2={floor} />
              {nets.map((net, band) => {
                const length = (Math.abs(net) / mostNet) * (column / 2);
                return <rect key={band} data-net={net < 0 ? "down" : "up"} x={net < 0 ? middle - length : middle} y={topOf(band) + 1} width={Math.max(0.5, length)} height={bandHeight - 2} rx={2} />;
              })}
            </g>
          );
        })}
        <line data-now="" x1={0} x2={inner} y1={yOf(now)} y2={yOf(now)} />
        <text data-strong="" x={inner + 8} y={yOf(now) + 4}>{formatPrice(now, false)}</text>
        {priceTicks(bands.low, highest).filter((price) => Math.abs(yOf(price) - yOf(now)) > TICK_DISTANCE).map((price) => <text key={price} x={inner + 8} y={yOf(price) + 4}>{formatPrice(price, false)}</text>)}
      </svg>
      {tip}
    </>
  );
}

function bandHeadline({ investors }: PriceBands, unit: InvestorYear["unit"], period: string): string {
  const { name, above, total } = investors[0]!;
  const amount = above === 0 ? total : above;
  const place = above === 0 ? "" : "지금보다 비싼 가격에서 ";
  return `${period} ${topic(name)} ${place}${object(FORMATS[unit].plain(amount))} ${amount < 0 ? "순매도" : "순매수"}했습니다`;
}

interface InvestorCardProps {
  readonly investor: InvestorBands;
  readonly bands: PriceBands;
  readonly unit: InvestorYear["unit"];
  readonly now: number;
  readonly weights: readonly ForeignHoldingDay[];
}

function InvestorCard({ investor, bands, unit, now, weights }: InvestorCardProps) {
  const { name, total, boughtAt, soldAt } = investor;
  const [firstWeight, lastWeight] = [weights[0], weights.at(-1)];
  const gap = boughtAt === null ? null : (now / boughtAt - 1) * 100;
  return (
    <div>
      <h3 className="page-part-title">{name} <span data-tone={toneOf(total)}>{FORMATS[unit].signed(total)}</span></h3>
      <p>{bandPrices(bands, busiestBand(investor))}에서 가장 많이 {total >= 0 ? "샀습니다" : "팔았습니다"}</p>
      <dl>
        {boughtAt !== null && <div><dt>순매수한 날의 평균 가격</dt><dd>{formatWon(roundedPrice(boughtAt))}</dd></div>}
        {gap !== null && <div><dt>지금 주가와 차이</dt><dd data-tone={toneOf(gap)}>{formatPercent(gap)}</dd></div>}
        {soldAt !== null && <div><dt>순매도한 날의 평균 가격</dt><dd>{formatWon(roundedPrice(soldAt))}</dd></div>}
        {firstWeight !== undefined && lastWeight !== undefined && <div><dt>보유율</dt><dd>{firstWeight.weightPct.toFixed(1)}% → {lastWeight.weightPct.toFixed(1)}%</dd></div>}
      </dl>
    </div>
  );
}

interface Props {
  readonly days: readonly DayClose[];
  readonly investors: InvestorYear;
  readonly weights: readonly ForeignHoldingDay[];
}

export function BandSection({ days, investors, weights }: Props) {
  const [range, setRange] = useState<PriceRangeId>("1y");
  const stage = useRef<HTMLDivElement>(null);
  const tabled = useMediaQuery(PHONE_QUERY);
  const { w: width } = useElementSize(stage, !tabled);
  const shown = useMemo(() => daysInRange(days, range), [days, range]);
  const count = tabled ? TABLE_BANDS : width < NARROW_WIDTH ? FEW_BANDS : MANY_BANDS;
  const bands = useMemo(() => priceBands(shown, investors.days, investors.unit, count), [shown, investors, count]);
  if (bands === null) return null;
  const from = shown[0]!.date;
  const now = shown.at(-1)!.close;
  const foreignWeights = weights.filter(({ day }) => day >= from);
  return (
    <div className="stock-section" data-testid="stock-bands">
      <div className="stock-figure-bar">
        <h3 className="page-section-title">{tabled ? "가격대별 순매수" : bandHeadline(bands, investors.unit, periodText(shown, range))}</h3>
        <Segmented label="매물대 기간" size="sm" value={range} onChange={(next) => setRange(next)} options={BAND_RANGES.map(({ id, label }) => ({ value: id, label }))} />
      </div>
      <p className="stock-note">가격대마다 누가 더 사고 더 팔았는지 봅니다. {!tabled && "오른쪽 빨강은 순매수, 왼쪽 파랑은 순매도입니다. "}하루 거래를 그날 저가와 고가 사이에 고르게 나눈 어림값입니다</p>
      {tabled ? (
        <>
          <BandTable bands={bands} signed={FORMATS[investors.unit].signed} now={now} />
          <InvestorAverageTable bands={bands} now={now} weights={foreignWeights} />
        </>
      ) : (
        <>
          <div ref={stage} className="stock-plot">{width > 0 && <BandPlot days={shown} bands={bands} unit={investors.unit} width={width} />}</div>
          <div className="stock-investors">
            {bands.investors.map((investor) => <InvestorCard key={investor.key} investor={investor} bands={bands} unit={investors.unit} now={now} weights={investor.key === "foreign" ? foreignWeights : []} />)}
          </div>
        </>
      )}
    </div>
  );
}
