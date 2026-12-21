import { useMemo, useState } from "react";
import { useMarketFlow, useMarketIndex } from "../../session/marketOverview";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { useIntradaySeries } from "../index-intraday/intradayData";
import { PageFrame } from "../pages/PageFrame";
import { useOverviewOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
import { Badge, type BadgeTone } from "../ui/Badge";
import { HomeCommunityCard } from "./HomeCommunityCard";
import { HomeMarketSummary } from "./HomeMarketSummary";
import { HomeRankingCard } from "./HomeRankingCard";
import { HomeSectorMapCard } from "./HomeSectorMapCard";
import { HOME_INDEX_SERIES, type HomeMarketTab, resolveHomeMarketMeta } from "./homeModel";
import "./homePage.css";

const EMPTY_SERIES: readonly [] = Object.freeze([]);

function badgeToneFor(kind: "live" | "delayed" | "offline"): BadgeTone {
  if (kind === "live") return "success";
  if (kind === "offline") return "warning";
  return "neutral";
}

export function HomePage() {
  const [selectedMarket, setSelectedMarket] = useState<HomeMarketTab>("kospi");
  const connection = useRealtimeStore((state) => state.connection);
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const indexOn = useOverviewOn("index");
  const flowOn = useOverviewOn("flow");
  const nowSeconds = useServerTime("minute");

  const kospiQuery = useMarketIndex("kospi", { enabled: connected && indexOn });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: connected && indexOn });
  const flowQuery = useMarketFlow(selectedMarket, "5", { enabled: connected && flowOn });
  const intraday = useIntradaySeries(connected && indexOn ? HOME_INDEX_SERIES : EMPTY_SERIES);

  const meta = useMemo(
    () =>
      resolveHomeMarketMeta({
        nowMs: nowSeconds * 1000,
        selectedCard: selectedMarket === "kospi" ? kospiQuery.data : kosdaqQuery.data,
        fallbackCard: kospiQuery.data,
        connection,
        link,
      }),
    [nowSeconds, selectedMarket, kospiQuery.data, kosdaqQuery.data, connection, link],
  );

  return (
    <PageFrame title="홈" titleDisplay="sr-only">
      <div className="home-page" data-testid="logged-in-home">
        <div className="home-brief-bar">
          <div className="home-brief-title-wrap">
            <span className="home-brief-date">{meta.dateLabel}</span>
            <span className="home-brief-sub">오늘 시장 요약</span>
          </div>
          <div className="home-brief-status">
            <Badge tone={badgeToneFor(meta.sessionBadge.kind)} dot>
              {meta.sessionBadge.label}
            </Badge>
          </div>
        </div>

        <HomeMarketSummary
          selectedMarket={selectedMarket}
          onSelectMarket={setSelectedMarket}
          kospiQuery={kospiQuery}
          kosdaqQuery={kosdaqQuery}
          flowQuery={flowQuery}
          intraday={intraday}
          connected={connected}
          indexOn={indexOn}
          flowOn={flowOn}
          receivedAt={meta.receivedAt}
        />

        <div className="home-mid-grid">
          <HomeRankingCard />
          <HomeSectorMapCard />
        </div>

        <HomeCommunityCard />
      </div>
    </PageFrame>
  );
}
