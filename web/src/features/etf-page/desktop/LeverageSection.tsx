import { type CSSProperties, useMemo, useState } from "react";
import { useEtfLeverage } from "../../../api/etf";
import type { EtfLeverageRow } from "../../../api/generated/EtfLeverageRow";
import type { EtfLeverageTarget } from "../../../api/generated/EtfLeverageTarget";
import { Badge } from "../../ui/Badge";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { aboutWon, dayText, signedText, toneOf } from "./etfText";
import { leverageHeadline, type LeverageOrder, leverageOrder, orderText, TARGET_NAME, timesText } from "./leverageOrders";
import { PageBlock } from "./PageBlock";
import { useDayRates } from "./useDayRates";
import { TipRow, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";

const MAX_RATE = 8;
const RATE_STEP = 0.05;
const SHOWN_FUNDS = 4;
const SMALLEST_SCALE_WON = 1e11;
const WIDEST_BAR = 36;
const LEVERAGE_SKELETON_HEIGHT = 280;

type FillStyle = CSSProperties & { readonly "--density-fill": string };

function RateSlider({ name, rate, onRate }: { name: string; rate: number; onRate: (rate: number) => void }) {
  const style: FillStyle = { "--density-fill": `${((rate + MAX_RATE) / (MAX_RATE * 2)) * 100}%` };
  return (
    <div className="ui-density-slider" style={style}>
      <div className="ui-density-track" aria-hidden="true"><div className="ui-density-fill" /></div>
      <input type="range" className="ui-density-input" aria-label={`${name} 등락률`} aria-valuetext={`${signedText(rate)}%`} min={-MAX_RATE} max={MAX_RATE} step={RATE_STEP} value={rate} onChange={(event) => onRate(Number(event.target.value))} />
    </div>
  );
}

function LeverageLine({ row, order, rate, scaleWon, onRate }: { row: EtfLeverageRow; order: LeverageOrder | null; rate: number | null; scaleWon: number; onRate: (rate: number) => void }) {
  const { tip, showTip, hideTip } = usePointerTip();
  const name = TARGET_NAME[row.target];
  return (
    <div className="eb-leverage" role="group" aria-label={`${name}, ${order === null ? "등락률 자료 없음" : orderText(order)}`}>
      <span className="eb-leverage-name"><b>{name}</b><small>ETF {row.exposures[0]?.funds.length ?? 0}개</small></span>
      <RateSlider name={name} rate={Math.max(-MAX_RATE, Math.min(MAX_RATE, rate ?? 0))} onRate={onRate} />
      <b className="eb-row-value" data-tone={rate === null ? undefined : toneOf(rate)}>{rate === null ? "자료 없음" : `${signedText(rate)}%`}</b>
      {order !== null && rate !== null && <div
        className="eb-leverage-plot"
        data-side={order.won < 0 ? "out" : "in"}
        style={{ "--eb-size": `${(Math.abs(order.won) / scaleWon) * WIDEST_BAR}%` } as CSSProperties}
        onPointerMove={(event) => showTip(event, `${row.target}/${rate}`, () => (
          <>
            <TipTitle>{name} {orderText(order)}</TipTitle>
            {order.funds.slice(0, SHOWN_FUNDS).map((fund) => <TipRow key={fund.code} name={fund.name}>약 {aboutWon((fund.fullMoveWon * rate) / 100)}</TipRow>)}
          </>
        ))}
        onPointerLeave={hideTip}
      >
        <i />
        <span>
          {order.timesUsual !== null && <b>{timesText(order.timesUsual)}</b>}
          <small data-tone={toneOf(order.won)}>{orderText(order)}</small>
        </span>
      </div>}
      {tip}
    </div>
  );
}

export function LeverageSection() {
  const leverage = useEtfLeverage();
  const rows = useMemo(() => (leverage.data?.rows ?? []).filter((row) => row.exposures.length > 0), [leverage.data]);
  const live = useDayRates(useMemo(() => rows.map((row) => row.rateCode), [rows]));
  const [asked, setAsked] = useState<Readonly<Partial<Record<EtfLeverageTarget, number>>>>({});
  const rateOf = (row: EtfLeverageRow): number | null => asked[row.target] ?? live.rates.get(row.rateCode) ?? null;
  const lines = rows.map((row) => {
    const rate = rateOf(row);
    return { row, rate, order: rate === null ? null : leverageOrder(row, rate, live.day) };
  });
  const orders = lines.flatMap(({ order }) => (order === null ? [] : [order]));
  const scaleWon = Math.max(SMALLEST_SCALE_WON, ...orders.map((order) => Math.abs(order.won)));
  const changed = Object.keys(asked).length > 0;
  const sizedOn = orders[0]?.sizedOn;

  return (
    <PageBlock
      name="레버리지 ETF 마감 주문"
      headline={leverageHeadline(orders, changed)}
      lead={sizedOn === undefined ? undefined : `${dayText(sizedOn)} ETF 크기에 등락률을 곱한 어림입니다. 선물과 스와프로 맞추는 몫도 들어 있어 실제 주문 금액과 다릅니다.`}
      actions={
        <>
          <Badge>어림</Badge>
          <button type="button" className="btn" disabled={!changed} onClick={() => setAsked({})}>지금 등락률로</button>
        </>
      }
    >
      {leverage.isError && leverage.data === undefined ? (
        <ErrorState message="레버리지 ETF 자료를 받지 못했습니다" retry={() => void leverage.refetch()} />
      ) : leverage.data === undefined ? (
        <Skeleton label="레버리지 ETF 자료를 불러오는 중" shape="row" rows={4} minHeight={LEVERAGE_SKELETON_HEIGHT} />
      ) : lines.length === 0 ? (
        <EmptyState kind="waiting" title="레버리지 ETF의 크기 자료를 기다리는 중입니다" />
      ) : (
        <div>
          {lines.map(({ row, rate, order }) => <LeverageLine key={row.target} row={row} order={order} rate={rate} scaleWon={scaleWon} onRate={(rate) => setAsked((current) => ({ ...current, [row.target]: rate }))} />)}
        </div>
      )}
    </PageBlock>
  );
}
