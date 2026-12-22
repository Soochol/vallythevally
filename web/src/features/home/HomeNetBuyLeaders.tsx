import { useRef } from "react";
import { Link } from "react-router";
import type { RankingRow } from "../../api/generated/RankingRow";
import { RankingList } from "./HomeRankingBoard";
import { HOME_NET_BUY_LIMIT } from "./homeModel";
import { useHomeRanking } from "./useHomeRanking";
import { useSeen } from "./useSeen";

export function HomeNetBuyLeaders({ onPickRow }: { readonly onPickRow: (row: RankingRow) => void }) {
  const ref = useRef<HTMLElement>(null);
  const { inView } = useSeen(ref);
  const foreign = useHomeRanking("foreignNetBuy", !inView);
  const institution = useHomeRanking("institutionNetBuy", !inView);

  return (
    <section
      ref={ref}
      className="home-section"
      data-home-section="investors"
      data-home-section-active={inView ? "true" : "false"}
      aria-label="외국인·기관 순매수 상위"
    >
      <div className="home-section-head">
        <h2 className="home-section-title">수급 상위</h2>
        <p className="home-section-sub">오늘 외국인과 기관이 가장 많이 사들인 종목입니다.</p>
        <Link to="/market?view=flow" className="home-more-link">
          수급 전체 →
        </Link>
      </div>
      <div className="home-pair-grid">
        <RankingList ranking={foreign} onPick={onPickRow} limit={HOME_NET_BUY_LIMIT} />
        <RankingList ranking={institution} onPick={onPickRow} limit={HOME_NET_BUY_LIMIT} />
      </div>
    </section>
  );
}
