import { useState } from "react";
import { type EtfStockFlowWindow, useEtfStockFlows } from "../../../api/etf";
import type { EtfStockFlowRow } from "../../../api/generated/EtfStockFlowRow";
import { SymbolMark } from "../../list/SymbolMark";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { aboutWon, dayText, signedWon } from "./etfText";
import { PageBlock } from "./PageBlock";
import { TipRow, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";

const SKELETON_HEIGHT = 440;

type WindowKey = "1" | "5" | "20";
const WINDOW_DAYS: Readonly<Record<WindowKey, EtfStockFlowWindow>> = { "1": 1, "5": 5, "20": 20 };
const WINDOW_OPTIONS: readonly SegmentedOption<WindowKey>[] = [
  { value: "1", label: "1일" },
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

const tradedShare = ({ flowWon, tradedWon }: EtfStockFlowRow): string => (tradedWon === null || tradedWon === 0 ? "자료 없음" : `${((Math.abs(flowWon) / tradedWon) * 100).toFixed(1)}%`);

function TouchedStocks({ title, side, rows, largestWon, oneDay, onOpenStock }: { title: string; side: "bought" | "sold"; rows: readonly EtfStockFlowRow[]; largestWon: number; oneDay: boolean; onOpenStock: (code: string) => void }) {
  const { tip, showTip, hideTip } = usePointerTip();
  return (
    <div role="group" aria-label={title}>
      <div className="eb-part-head">
        <h3 className="page-part-title">{title}</h3>
        {oneDay && rows.length > 0 && <span className="eb-hint">오른쪽은 그날 거래대금과 견준 크기</span>}
      </div>
      {rows.length === 0 && <p className="eb-quiet">이 기간에는 없습니다.</p>}
      {rows.map((row) => (
        <button
          key={row.code}
          type="button"
          className="eb-row"
          data-shape="touched"
          data-side={side}
          data-share={oneDay}
          onClick={() => {
            hideTip();
            onOpenStock(row.code);
          }}
          onPointerMove={(event) => showTip(event, row.code, () => <><TipTitle>{row.name}</TipTitle>{row.funds.map((fund) => <TipRow key={fund.code} name={fund.name}>{signedWon(fund.flowWon)}</TipRow>)}</>)}
          onPointerLeave={hideTip}
        >
          <SymbolMark code={row.code} name={row.name} size="result" />
          <span className="eb-row-name">{row.name}</span>
          <span className="eb-bar" aria-hidden="true"><i style={{ width: `${(Math.abs(row.flowWon) / largestWon) * 100}%` }} /></span>
          <span className="eb-row-value"><b>{aboutWon(row.flowWon)}</b></span>
          {oneDay && <span className="eb-row-value">{tradedShare(row)}</span>}
        </button>
      ))}
      {tip}
    </div>
  );
}

export function StockFlowSection({ onOpenStock }: { onOpenStock: (code: string) => void }) {
  const [window, setWindow] = useState<WindowKey>("5");
  const flows = useEtfStockFlows(WINDOW_DAYS[window]);
  const { data } = flows;
  const empty = data !== undefined && data.inflows.length + data.outflows.length === 0;
  const largestWon = Math.max(1, ...[...(data?.inflows ?? []), ...(data?.outflows ?? [])].map((row) => Math.abs(row.flowWon)));
  const top = data?.inflows[0];
  const bottom = data?.outflows[0];
  const headline = top !== undefined
    ? `ETF에 들고 난 돈을 비중대로 나누면 ${top.name}에 약 ${aboutWon(top.flowWon)}이 들어갔습니다`
    : bottom !== undefined
      ? `ETF에 들고 난 돈을 비중대로 나누면 ${bottom.name}에서 약 ${aboutWon(bottom.flowWon)}이 나갔습니다`
      : null;
  const lead = data === undefined || empty || data.toDate === null
    ? undefined
    : `구성 자료가 있는 국내 주식 ETF ${data.fundCount}개로 셈한 어림입니다. ${data.fromDate === null || data.fromDate === data.toDate ? "" : `${dayText(data.fromDate)}부터 `}${dayText(data.toDate)}까지의 자료입니다.`;
  return (
    <PageBlock name="ETF 돈이 닿은 종목" headline={headline} lead={lead} actions={<Segmented label="종목에 닿은 돈 기간" mode="pressed" options={WINDOW_OPTIONS} value={window} onChange={(next) => setWindow(next)} />}>
      {flows.isError && data === undefined ? (
        <ErrorState message="ETF 돈이 닿은 종목을 받지 못했습니다" retry={() => void flows.refetch()} />
      ) : data === undefined ? (
        <Skeleton label="ETF 돈이 닿은 종목을 불러오는 중" shape="row" rows={12} minHeight={SKELETON_HEIGHT} />
      ) : empty ? (
        <EmptyState kind="waiting" title="종목마다 나눌 자금 자료를 기다리는 중입니다" />
      ) : (
        <div className="eb-two">
          <TouchedStocks title="들어온 돈이 닿은 종목" side="bought" rows={data.inflows} largestWon={largestWon} oneDay={data.window === 1} onOpenStock={onOpenStock} />
          <TouchedStocks title="나간 돈이 닿은 종목" side="sold" rows={data.outflows} largestWon={largestWon} oneDay={data.window === 1} onOpenStock={onOpenStock} />
        </div>
      )}
    </PageBlock>
  );
}
