import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { RANK_NOT_PREPARED_TEXT } from "../phone-rank/rankModel";
import { priceCell, rateCell } from "../ranking/rankingFormat";
import { estimatedAmountWon, formatAmountWon, type HomeStock } from "./homeStocks";
import { HomeStockRow } from "./HomeStockRow";
import type { HomeRanking, HomeRankingKind } from "./useHomeRanking";

const LIST_TITLE: Record<HomeRankingKind, string> = {
  tradeAmount: "거래대금 상위",
  gainers: "상승률 상위",
  losers: "하락률 상위",
  foreignNetBuy: "외국인 순매수 상위",
  institutionNetBuy: "기관 순매수 상위",
};

function rankingDetail(row: RankingRow, stock: HomeStock | undefined): string {
  if (row.figures.kind === "netAmounts") return `순매수 ${formatAmountWon(row.figures.net)}`;
  if (stock !== undefined) return `${stock.approximate ? "약 " : ""}${formatAmountWon(stock.amountWon)}`;
  const amountWon = estimatedAmountWon(row);
  return amountWon > 0 ? formatAmountWon(amountWon) : "—";
}

export function HomeRankingList({
  ranking,
  stocks,
  limit,
  onPick,
}: {
  readonly ranking: HomeRanking;
  readonly stocks: ReadonlyMap<SymbolCode, HomeStock>;
  readonly limit: number;
  readonly onPick: (row: RankingRow) => void;
}) {
  const { feed, connected, kindOn, kind } = ranking;
  const rows = ranking.rows.slice(0, limit);

  const body = (() => {
    if (!connected) return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    if (!kindOn) return <EmptyState kind="none" title="이 순위는 볼 수 없습니다" />;
    if (feed.page === null && feed.notPrepared) return <EmptyState kind="none" title={RANK_NOT_PREPARED_TEXT} />;
    if (feed.page === null && feed.error !== null) return <ErrorState message="순위를 받지 못했습니다" retry={feed.retry} />;
    if (feed.page === null) return <Skeleton label="순위를 불러오는 중" shape="row" rows={limit} />;
    if (rows.length === 0) return <EmptyState kind="none" title="순위가 비어 있습니다" />;
    return (
      <>
        {feed.failure !== null && (
          <p role="status" className="home-stale-note">
            갱신하지 못했습니다. 이전 순위를 표시 중입니다.
          </p>
        )}
        <ol className="home-rows">
          {rows.map((row) => {
            const stock = stocks.get(row.code);
            const rate = rateCell(stock?.rate ?? row.changeRate);
            return (
              <li key={`${row.rank}-${row.code}`}>
                <HomeStockRow
                  code={row.code}
                  name={row.name}
                  detail={rankingDetail(row, stock)}
                  value={priceCell(stock?.price ?? row.price).text}
                  onPick={() => onPick(row)}
                >
                  <span className="home-row-rate num" data-tone={rate.tone}>
                    {rate.text}
                  </span>
                </HomeStockRow>
              </li>
            );
          })}
        </ol>
      </>
    );
  })();

  return (
    <div className="home-list" data-home-ranking-list={kind}>
      <h3 className="home-list-title">{LIST_TITLE[kind]}</h3>
      {body}
    </div>
  );
}
