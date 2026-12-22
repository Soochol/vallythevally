import { useEffect, useMemo, useRef } from "react";
import { useEtfStock } from "../../../api/etf";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { SymbolMark } from "../../list/SymbolMark";
import { ErrorState, Skeleton } from "../../overlay/State";
import { useSendSymbol } from "../../pages/sendSymbol";
import type { MoveWindow } from "./desktopUrl";
import { signedText, toneOf, weightText } from "./etfText";
import type { StockMoves } from "./stockMoves";
import { useDayRates } from "./useDayRates";
import { largestWeight, WeightMoveRow } from "./WeightMoveRow";

const SHOWN_ROWS = 8;

function MovedFunds({ moves, catalog, onOpenFund }: { moves: StockMoves | null; catalog: ReadonlySet<string>; onOpenFund: (code: string) => void }) {
  if (moves === null) return <p className="eb-quiet">이 기간에 비중을 바꾼 액티브 ETF가 없습니다.</p>;
  const side = moves.bought.length >= moves.sold.length ? "bought" : "sold";
  const rows = moves[side];
  const scaleBps = largestWeight(rows);
  return (
    <>
      <div className="eb-part-head">
        <h3 className="page-part-title">{side === "bought" ? "담은 ETF" : "덜어낸 ETF"} {rows.length}개</h3>
        <span className="eb-hint">빈 점은 전, 찬 점은 뒤 비중</span>
      </div>
      {rows.slice(0, SHOWN_ROWS).map((move) => (
        <WeightMoveRow key={move.fundCode} name={move.fundName} move={move} scaleBps={scaleBps} onOpen={catalog.has(move.fundCode) ? () => onOpenFund(move.fundCode) : undefined} />
      ))}
      {rows.length > SHOWN_ROWS && <p className="eb-hint">그 밖에 {rows.length - SHOWN_ROWS}개</p>}
    </>
  );
}

export function StockPanel({
  code,
  moves,
  window,
  funds,
  startHere,
  onOpenFund,
}: {
  code: string;
  moves: StockMoves | null;
  window: MoveWindow;
  funds: readonly EtfFundSummary[];
  startHere: boolean;
  onOpenFund: (code: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const stock = useEtfStock(code);
  const { rates, dayName } = useDayRates(useMemo(() => [code], [code]));
  const send = useSendSymbol();
  const catalog = useMemo(() => new Set(funds.map((fund) => fund.code)), [funds]);
  const holders = useMemo(() => (stock.data?.holders ?? []).toSorted((a, b) => b.weightBps - a.weightBps), [stock.data]);
  const name = moves?.name ?? stock.data?.name ?? code;
  const rate = rates.get(code) ?? null;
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
          {moves === null
            ? `최근 ${window}일 동안 비중을 바꾼 액티브 ETF가 없습니다.`
            : `최근 ${window}일 동안 액티브 ETF ${moves.bought.length}개가 담고 ${moves.sold.length}개가 덜어냈습니다.`}
          {stock.data !== undefined && ` 지금은 ETF ${funds.length}개 가운데 ${holders.length}개에 들어 있습니다.`}
        </p>
        <button type="button" className="btn" onClick={() => send({ code, name })}>차트 열기</button>
      </div>
      <div className="eb-stock-part"><MovedFunds moves={moves} catalog={catalog} onOpenFund={onOpenFund} /></div>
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
