import type { ReactNode, RefObject } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { buildRankingTitle, HOME_RANKING_LIMIT } from "./homeModel";
import { HomeRankingList } from "./HomeRankingList";
import type { HomeStocks } from "./useHomeStocks";

const SECTION = sectionOf("ranking");

export function HomeRankingBoard({
  sectionRef,
  stocks,
  onPickRow,
  children,
}: {
  readonly sectionRef: RefObject<HTMLElement | null>;
  readonly stocks: HomeStocks;
  readonly onPickRow: (row: RankingRow) => void;
  readonly children?: ReactNode;
}) {
  const { tradeAmount, gainers, losers, byCode } = stocks;
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} headline={buildRankingTitle(tradeAmount.rows)}>
      <div className="home-columns" data-columns="three">
        {[tradeAmount, gainers, losers].map((ranking) => (
          <HomeRankingList key={ranking.kind} ranking={ranking} stocks={byCode} limit={HOME_RANKING_LIMIT} onPick={onPickRow} />
        ))}
      </div>
      {children}
    </MarketSection>
  );
}
