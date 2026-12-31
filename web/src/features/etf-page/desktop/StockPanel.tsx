import { useEffect, useMemo, useRef, useState } from "react";
import { useEtfOwnership, useEtfStock } from "../../../api/etf";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { SymbolMark } from "../../list/SymbolMark";
import { ErrorState, Skeleton } from "../../overlay/State";
import { useSendSymbol } from "../../pages/sendSymbol";
import { aboutWon, signedText, toneOf, weightText } from "./etfText";
import { type MarketCaps, moveWon } from "./moveAmounts";
import { ownershipStory } from "./ownershipStory";
import { StockAlertButton } from "./StockAlertButton";
import type { FundMove, MoveSide } from "./stockMoves";
import { useDayRates } from "./useDayRates";
import { spanText, type StockMovesResult } from "./useStockMoves";
import { largestWeight, WeightMoveRow } from "./WeightMoveRow";

const SHOWN_ROWS = 8;
const SIDE_NAME: Readonly<Record<MoveSide, string>> = { bought: "담은 ETF", sold: "덜어낸 ETF" };

const NO_MOVES_TEXT: Readonly<Record<StockMovesResult["state"], string>> = {
  ready: "이 기간에 비중을 바꾼 액티브 ETF가 없습니다.",
  pending: "바꾼 ETF를 불러오는 중입니다.",
  failed: "바꾼 ETF를 받지 못했습니다.",
  "too-few-days": "바꾼 ETF는 이틀치 자료가 모이면 나옵니다.",
};

function MovedSide({ side, rows, limit, scaleBps, caps, catalog, onOpenFund }: { side: MoveSide; rows: readonly FundMove[]; limit: number; scaleBps: number; caps: MarketCaps; catalog: ReadonlySet<string>; onOpenFund: (code: string) => void }) {
  const [everyRowShown, setEveryRowShown] = useState(false);
  const shown = everyRowShown ? rows : rows.slice(0, limit);
  return (
    <div role="group" aria-label={SIDE_NAME[side]}>
      <div className="eb-part-head">
        <h3 className="page-part-title">{SIDE_NAME[side]} {rows.length}개</h3>
        <span className="eb-hint">빈 점은 전, 찬 점은 뒤 비중</span>
      </div>
      {shown.map((move) => (
        <WeightMoveRow key={move.fundCode} name={move.fundName} move={move} won={moveWon(move, caps)} scaleBps={scaleBps} onOpen={catalog.has(move.fundCode) ? () => onOpenFund(move.fundCode) : undefined} />
      ))}
      {shown.length < rows.length && <button type="button" className="btn eb-more" onClick={() => setEveryRowShown(true)}>그 밖에 {rows.length - shown.length}개 보기</button>}
    </div>
  );
}

function MovedFunds({ bought, sold, caps, catalog, onOpenFund }: { bought: readonly FundMove[]; sold: readonly FundMove[]; caps: MarketCaps; catalog: ReadonlySet<string>; onOpenFund: (code: string) => void }) {
  const smallerLimit = Math.min(bought.length, sold.length, SHOWN_ROWS / 2);
  const sides: readonly { side: MoveSide; rows: readonly FundMove[] }[] = [{ side: "bought", rows: bought }, { side: "sold", rows: sold }];
  return sides
    .filter(({ rows }) => rows.length > 0)
    .toSorted((a, b) => b.rows.length - a.rows.length)
    .map(({ side, rows }, index) => (
      <MovedSide key={side} side={side} rows={rows} limit={index === 0 ? SHOWN_ROWS - smallerLimit : smallerLimit} scaleBps={largestWeight([...bought, ...sold])} caps={caps} catalog={catalog} onOpenFund={onOpenFund} />
    ));
}

export function StockPanel({
  code,
  wallMoves,
  caps,
  funds,
  startHere,
  onOpenFund,
}: {
  code: string;
  wallMoves: StockMovesResult;
  caps: MarketCaps;
  funds: readonly EtfFundSummary[];
  startHere: boolean;
  onOpenFund: (code: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const stock = useEtfStock(code);
  const ownership = useEtfOwnership(code).data?.ownership ?? null;
  const { rates, dayName } = useDayRates(useMemo(() => [code], [code]));
  const send = useSendSymbol();
  const catalog = useMemo(() => new Set(funds.map((fund) => fund.code)), [funds]);
  const holders = useMemo(() => (stock.data?.holders ?? []).toSorted((a, b) => b.weightBps - a.weightBps), [stock.data]);
  const moves = wallMoves.state === "ready" ? (wallMoves.stocks.find((entry) => entry.code === code) ?? null) : null;
  const name = moves?.name ?? stock.data?.name ?? code;
  const rate = rates.get(code) ?? null;
  const touchedWon = stock.data?.flow5dWon ?? 0;
  const heaviest = Math.max(1, holders[0]?.weightBps ?? 0);
  useEffect(() => {
    if (startHere) panel.current?.scrollIntoView({ block: "center" });
  }, [startHere, code]);

  return (
    <div ref={panel} className="eb-stock" role="group" aria-label={`${name} 자세히`}>
      <div className="eb-stock-id">
        <div className="eb-stock-name">
          <SymbolMark code={code} name={name} />
          <h3 className="page-part-title">{name}</h3>
          {rate !== null && <span data-tone={toneOf(rate)}>{dayName} {signedText(rate)}%</span>}
        </div>
        <p className="eb-stock-story">
          {wallMoves.state === "ready" && (moves === null
            ? `${spanText(wallMoves)} 비중을 바꾼 액티브 ETF가 없습니다.`
            : `${spanText(wallMoves)} 액티브 ETF ${moves.bought.length}개가 담고 ${moves.sold.length}개가 덜어냈습니다.`)}
          {stock.data !== undefined && ` 지금은 ETF ${funds.length}개 가운데 ${holders.length}개에 들어 있습니다.`}
          {ownership !== null && ` ${ownershipStory(ownership)}`}
          {touchedWon !== 0 && <> ETF에 들고 난 돈을 비중대로 나누면 5일 동안 이 종목{touchedWon > 0 ? "에" : "에서"} <span data-tone={toneOf(touchedWon)}>약 {aboutWon(touchedWon)}이 {touchedWon > 0 ? "들어온" : "나간"}</span> 셈입니다.</>}
        </p>
        <div className="eb-actions">
          <button type="button" className="btn" data-opens-chart="" onClick={() => send({ code, name })}>차트 열기</button>
          <StockAlertButton key={code} code={code} name={name} />
        </div>
      </div>
      <div className="eb-stock-part">{moves === null ? <p className="eb-quiet">{NO_MOVES_TEXT[wallMoves.state]}</p> : <MovedFunds key={code} bought={moves.bought} sold={moves.sold} caps={caps} catalog={catalog} onOpenFund={onOpenFund} />}</div>
      <div className="eb-stock-part">
        <h3 className="page-part-title">가장 크게 담고 있는 ETF</h3>
        {stock.isPending && <Skeleton label="담고 있는 ETF를 불러오는 중" shape="row" rows={SHOWN_ROWS} />}
        {stock.isError && stock.data === undefined && <ErrorState message="담고 있는 ETF를 받지 못했습니다" retry={() => void stock.refetch()} />}
        {stock.data !== undefined && holders.length === 0 && <p className="eb-quiet">담고 있는 ETF가 없습니다.</p>}
        {holders.slice(0, SHOWN_ROWS).map(({ fund, weightBps }) => (
          <button key={fund.code} type="button" className="eb-row" data-shape="bar" onClick={() => onOpenFund(fund.code)}>
            <span className="eb-row-name">{fund.name}</span>
            <span className="eb-bar" aria-hidden="true"><i style={{ width: `${(weightBps / heaviest) * 100}%` }} /></span>
            <span className="eb-row-value"><b>{weightText(weightBps)}%</b></span>
          </button>
        ))}
      </div>
    </div>
  );
}
