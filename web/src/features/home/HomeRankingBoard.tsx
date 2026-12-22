import type { RefObject } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { buildRankingTitle, HOME_RANKING_LIMIT } from "./homeModel";
import { HomeRankingList } from "./HomeRankingList";
import { HomeSectionHead } from "./HomeSectionHead";
import type { HomeStock } from "./homeStocks";
import type { HomeRanking } from "./useHomeRanking";

export function HomeRankingBoard({
  sectionRef,
  tradeAmount,
  gainers,
  losers,
  stocks,
  onPickRow,
}: {
  readonly sectionRef: RefObject<HTMLElement | null>;
  readonly tradeAmount: HomeRanking;
  readonly gainers: HomeRanking;
  readonly losers: HomeRanking;
  readonly stocks: ReadonlyMap<SymbolCode, HomeStock>;
  readonly onPickRow: (row: RankingRow) => void;
}) {
  return (
    <section ref={sectionRef} className="home-section" data-home-section="ranking" aria-label="국내 주식 순위">
      <HomeSectionHead title={buildRankingTitle(tradeAmount.rows) ?? "국내 주식 순위"} more={{ to: "/market?view=breadth", label: "순위 전체" }} />
      <div className="home-columns" data-columns="three">
        {[tradeAmount, gainers, losers].map((ranking) => (
          <HomeRankingList key={ranking.kind} ranking={ranking} stocks={stocks} limit={HOME_RANKING_LIMIT} onPick={onPickRow} />
        ))}
      </div>
    </section>
  );
}
