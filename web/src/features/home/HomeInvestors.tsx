import { useRef } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { RankWhaleRow } from "../phone-rank/rankModel";
import { HomeEtfFlows } from "./HomeEtfFlows";
import { HOME_NET_BUY_LIMIT } from "./homeModel";
import { HomeRankingList } from "./HomeRankingList";
import type { HomeStock } from "./homeStocks";
import { HomeWhaleList } from "./HomeWhaleList";
import { useHomeRanking } from "./useHomeRanking";
import { useSeen } from "./useSeen";

export function HomeInvestors({
  stocks,
  onPickRow,
  onPickWhale,
}: {
  readonly stocks: ReadonlyMap<SymbolCode, HomeStock>;
  readonly onPickRow: (row: RankingRow) => void;
  readonly onPickWhale: (row: RankWhaleRow) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const { inView, seen } = useSeen(ref);
  const foreign = useHomeRanking("foreignNetBuy", !inView);
  const institution = useHomeRanking("institutionNetBuy", !inView);
  const institutionMissing = institution.feed.page === null && institution.feed.notPrepared;

  return (
    <section ref={ref} className="home-section" data-home-section="investors" aria-label="수급 상위와 ETF 자금 유입">
      <div className="home-columns" data-columns="two">
        <HomeRankingList ranking={foreign} stocks={stocks} limit={HOME_NET_BUY_LIMIT} onPick={onPickRow} />
        {!institutionMissing && <HomeRankingList ranking={institution} stocks={stocks} limit={HOME_NET_BUY_LIMIT} onPick={onPickRow} />}
        <HomeEtfFlows enabled={seen} />
        <HomeWhaleList limit={HOME_NET_BUY_LIMIT} onPick={onPickWhale} />
      </div>
    </section>
  );
}
