import { useMemo, useState } from "react";
import { useEtfFund, useEtfShares } from "../../../api/etf";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import type { EtfSharesLatest } from "../../../api/generated/EtfSharesLatest";
import { ChevronLeftIcon } from "../../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import type { FundSection } from "./desktopUrl";
import { plainWon, signedWon, toneOf } from "./etfText";
import { FundCash } from "./FundCash";
import { FundHoldings } from "./FundHoldings";
import { FundPicker } from "./FundPicker";
import type { FundFigures } from "./fundSearch";
import { FundSimilar } from "./FundSimilar";
import { PageBlock } from "./PageBlock";
import { type HoldingMove, type MoveSide, movesOfFund } from "./stockMoves";
import { useStockMoves } from "./useStockMoves";
import { largestWeight, WeightMoveRow } from "./WeightMoveRow";

const SHARES_DAYS = 20;
const SHOWN_MOVES = 8;
const MAP_SKELETON_HEIGHT = 460;

function MoneyFigure({ name, won, signed }: { name: string; won: number | null; signed: boolean }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd data-tone={signed ? toneOf(won) : undefined}>{won === null ? "자료 없음" : signed ? signedWon(won) : plainWon(won)}</dd>
    </div>
  );
}

function FundHead({ name, lead, latest, onBack, onPickOther }: { name: string; lead: string; latest: EtfSharesLatest | null; onBack: () => void; onPickOther: () => void }) {
  return (
    <header className="eb-fund-head">
      <button type="button" className="btn btn-ghost eb-back" onClick={onBack}><ChevronLeftIcon size={16} />ETF 전체</button>
      <div className="eb-head">
        <div className="eb-story">
          <h2 className="page-section-title">{name}</h2>
          <p className="eb-lead">{lead}</p>
        </div>
        <dl className="eb-money">
          <MoneyFigure name="시가총액" won={latest?.marketCapWon ?? null} signed={false} />
          <MoneyFigure name="5일 자금" won={latest?.netFlow5dWon ?? null} signed />
          <MoneyFigure name="20일 자금" won={latest?.netFlow20dWon ?? null} signed />
        </dl>
        <button type="button" className="btn" onClick={onPickOther}>다른 ETF</button>
      </div>
    </header>
  );
}

function MoveList({ side, moves, scaleBps }: { side: MoveSide; moves: readonly HoldingMove[]; scaleBps: number }) {
  return (
    <div>
      <h3 className="page-part-title">{side === "bought" ? "담은 종목" : "덜어낸 종목"} {moves.length}개</h3>
      {moves.length === 0 && <p className="eb-quiet">이 기간에는 없습니다.</p>}
      {moves.slice(0, SHOWN_MOVES).map((move) => <WeightMoveRow key={move.code} name={move.name} move={move} scaleBps={scaleBps} />)}
      {moves.length > SHOWN_MOVES && <p className="eb-hint">그 밖에 {moves.length - SHOWN_MOVES}개</p>}
    </div>
  );
}

function leadOf(fund: EtfFundSummary, unchanged: boolean): string {
  const benchmark = fund.benchmark === "" ? "" : ` 기준 지수는 ${fund.benchmark}입니다.`;
  const still = unchanged ? " 최근 5일 동안 비중을 바꾼 종목은 없습니다." : "";
  return `${fund.issuer}의 ${fund.style === "active" ? "액티브" : "패시브"} ETF이고, 담은 종목은 ${fund.holdingsCount}개입니다.${benchmark}${still}`;
}

export function FundView({
  code,
  funds,
  figures,
  compareWith,
  startAt,
  onBack,
  onOpenFund,
  onOpenStock,
  onCompare,
}: {
  code: string;
  funds: readonly EtfFundSummary[];
  figures: FundFigures;
  compareWith: string | null;
  startAt: FundSection | null;
  onBack: () => void;
  onOpenFund: (code: string) => void;
  onOpenStock: (code: string) => void;
  onCompare: (code: string) => void;
}) {
  const fund = funds.find((entry) => entry.code === code) ?? null;
  const detail = useEtfFund(fund === null ? null : code);
  const shares = useEtfShares(code, SHARES_DAYS);
  const stockMoves = useStockMoves(5, fund?.style === "passive" ? "all" : "active");
  const [picking, setPicking] = useState(false);
  const moves = useMemo(() => (stockMoves.state === "ready" ? movesOfFund(stockMoves.stocks, code) : null), [stockMoves, code]);
  const changed = moves === null ? null : moves.bought.length + moves.sold.length;
  const settled = detail.data !== undefined && stockMoves.state !== "pending" && !shares.isPending;
  const startsAt = (section: FundSection) => settled && startAt === section;
  const name = fund?.name ?? shares.data?.name ?? null;

  if (name === null) {
    if (shares.isPending) return <Skeleton label="ETF를 불러오는 중" shape="chart" minHeight={MAP_SKELETON_HEIGHT} />;
    return <EmptyState title="찾을 수 없는 ETF입니다" action="ETF 전체 보기" onAction={onBack}>{code} 코드의 ETF가 목록에 없습니다.</EmptyState>;
  }

  return (
    <div className="eb-page page-sections">
      <FundHead
        name={name}
        lead={fund === null ? "구성 자료는 없고 자금 자료만 있는 ETF입니다." : leadOf(fund, changed === 0)}
        latest={shares.data?.latest ?? null}
        onBack={onBack}
        onPickOther={() => setPicking(true)}
      />
      {fund !== null && detail.isError && detail.data === undefined && <ErrorState message="ETF 구성을 받지 못했습니다" retry={() => void detail.refetch()} />}
      {fund !== null && detail.isPending && <Skeleton label="ETF 구성을 불러오는 중" shape="chart" minHeight={MAP_SKELETON_HEIGHT} />}
      {detail.data !== undefined && fund !== null && (
        <FundHoldings key={code} fundName={name} holdings={detail.data.holdings} moves={moves} onOpenStock={onOpenStock} />
      )}
      {stockMoves.state === "failed" && fund !== null && <ErrorState message="바뀐 종목을 받지 못했습니다" retry={stockMoves.retry} />}
      {moves !== null && changed !== null && changed > 0 && (
        <PageBlock
          name="바뀐 종목"
          title={`최근 5일 동안 ${moves.bought.length}종목을 담고 ${moves.sold.length}종목을 덜어냈습니다`}
          lead={fund?.style === "passive" ? "지수를 따르는 ETF라 지수 구성이 바뀔 때만 움직입니다." : "매니저가 산 만큼과 판 만큼을 봅니다. 주가가 올라서 저절로 커진 비중은 뺐습니다."}
          startHere={startsAt("changes")}
        >
          <div className="eb-two">
            <MoveList side="bought" moves={moves.bought} scaleBps={largestWeight([...moves.bought, ...moves.sold])} />
            <MoveList side="sold" moves={moves.sold} scaleBps={largestWeight([...moves.bought, ...moves.sold])} />
          </div>
        </PageBlock>
      )}
      {shares.data !== undefined && shares.data.points.length > 0 && <FundCash series={shares.data} startHere={startsAt("cash")} />}
      {fund !== null && detail.data !== undefined && (
        <FundSimilar key={`similar-${code}`} fund={fund} funds={funds} holdings={detail.data.holdings} compareWith={compareWith} startHere={startsAt("similar")} onCompare={onCompare} onOpenFund={onOpenFund} />
      )}
      {picking && (
        <FundPicker
          funds={funds.filter((entry) => entry.code !== code)}
          figures={figures}
          onPick={(next) => {
            setPicking(false);
            onOpenFund(next);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
