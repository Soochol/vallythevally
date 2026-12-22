import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { Link, useNavigate } from "react-router";
import type { HeatmapSource } from "../../api/generated/HeatmapSource";
import { usePublicMode } from "../../api/serverMode";
import { heatmapBoardQuery } from "../../session/heatmapBoard";
import { useAccountStore } from "../../stores/account";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useVenue } from "../../stores/ui";
import { signedRate } from "../market-page/marketFormat";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { buildHomeThemeCards } from "./homeModel";
import { useSeen } from "./useSeen";

export function HomeThemes() {
  const ref = useRef<HTMLElement>(null);
  const { seen } = useSeen(ref);
  const navigate = useNavigate();
  const venue = useVenue();
  const publicMode = usePublicMode();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const accountStatus = useAccountStore((s) => s.status);
  const source: HeatmapSource | null =
    accountStatus?.state === "signed_out" ? "kiwoom" : publicMode && accountStatus === null ? null : "mine";
  const query = useQuery({
    ...heatmapBoardQuery(venue, "rate", publicMode, source ?? "mine"),
    enabled: connected && seen && source !== null,
  });
  const cards = useMemo(() => buildHomeThemeCards(query.data?.themes ?? []), [query.data?.themes]);

  const body = (() => {
    if (!connected) return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    if (query.isError && query.data === undefined) {
      return <ErrorState message="테마를 받지 못했습니다" retry={() => void query.refetch()} />;
    }
    if (query.data === undefined) return <Skeleton label="테마를 불러오는 중" shape="row" rows={2} />;
    if (cards.length === 0) return <EmptyState kind="none" title="표시할 테마가 없습니다" />;
    return (
      <ul className="home-theme-grid">
        {cards.map((card) => (
          <li key={card.id}>
            <button type="button" className="home-theme-card" data-home-theme={card.id} onClick={() => navigate("/heatmap")}>
              <span className="home-theme-name">{card.name}</span>
              <span className="home-theme-rate num" data-tone={card.direction}>
                {signedRate(card.rate)}
              </span>
              <span className="home-theme-breadth num">
                오름 {card.rising} · 내림 {card.falling}
              </span>
              {card.leaderName !== null && <span className="home-theme-leader">대장 {card.leaderName}</span>}
            </button>
          </li>
        ))}
      </ul>
    );
  })();

  return (
    <section ref={ref} className="home-section" data-home-section="themes" aria-label="오늘의 테마">
      <div className="home-section-head">
        <h2 className="home-section-title">오늘의 테마</h2>
        <p className="home-section-sub">거래대금으로 가중한 등락률이 높은 테마입니다.</p>
        <Link to="/heatmap" className="home-more-link">
          히트맵 →
        </Link>
      </div>
      {body}
    </section>
  );
}
