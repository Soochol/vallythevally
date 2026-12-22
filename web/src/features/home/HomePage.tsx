import { useCallback, useMemo, useState } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useUsIndexFutures } from "../../api/usIndexFutures";
import { reducesMotion } from "../../lib/motion";
import { useMarketFlow, useMarketIndex } from "../../session/marketOverview";
import { useAccountStore } from "../../stores/account";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useIntradaySeries } from "../index-intraday/intradayData";
import { PageFrame } from "../pages/PageFrame";
import { useSendSymbol } from "../pages/sendSymbol";
import { RANK_UNLISTED_TEXT, type RankWhaleRow } from "../phone-rank/rankModel";
import { buildFuturesTickerItems } from "../status/indexTicker";
import { useOverviewOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
import { HomeCommunityCard } from "./HomeCommunityCard";
import { HomeEtfFlows } from "./HomeEtfFlows";
import { HomeHero, type HomeHeroChartState } from "./HomeHero";
import { HomeIndexCards } from "./HomeIndexCards";
import { HomeMoneyFlow } from "./HomeMoneyFlow";
import { HomeMoveReasons } from "./HomeMoveReasons";
import { HomeNetBuyLeaders } from "./HomeNetBuyLeaders";
import { HomeRankingBoard } from "./HomeRankingBoard";
import { HomeReveal } from "./HomeReveal";
import { HomeSectionNav } from "./HomeSectionNav";
import { HomeStartCta } from "./HomeStartCta";
import { HomeThemes } from "./HomeThemes";
import { HomeWorkspaceShowcase } from "./HomeWorkspaceShowcase";
import {
  buildHomeFlowSentence,
  buildHomeInvestorRows,
  buildIndexSummaryRows,
  heroVariantOf,
  HOME_INDEX_SERIES,
  HOME_MARKET_TABS,
  homeNavItems,
  type HomeIndexRow,
  type HomeMarketTab,
  resolveHomeMarketMeta,
} from "./homeModel";
import { useHomeRanking } from "./useHomeRanking";
import "./homePage.css";

const EMPTY_SERIES: readonly [] = Object.freeze([]);
const NO_FUTURES: readonly [] = Object.freeze([]);

export function HomePage() {
  const [selectedMarket, setSelectedMarket] = useState<HomeMarketTab>("kospi");
  const [animate] = useState(() => !reducesMotion());
  const signedOut = useAccountStore((s) => s.status?.state === "signed_out");
  const connection = useRealtimeStore((state) => state.connection);
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const indexOn = useOverviewOn("index");
  const flowOn = useOverviewOn("flow");
  const nowSeconds = useServerTime("minute");
  const sendSymbol = useSendSymbol();

  const kospiQuery = useMarketIndex("kospi", { enabled: connected && indexOn });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: connected && indexOn });
  const flowQuery = useMarketFlow(selectedMarket, "5", { enabled: connected && flowOn });
  const intraday = useIntradaySeries(connected && indexOn ? HOME_INDEX_SERIES : EMPTY_SERIES);
  const tradeAmount = useHomeRanking("tradeAmount", false);
  const futuresQuery = useUsIndexFutures();
  const futuresQuotes = futuresQuery.data?.items;
  const futures = useMemo(() => (futuresQuotes === undefined ? NO_FUTURES : buildFuturesTickerItems(futuresQuotes)), [futuresQuotes]);
  const navItems = homeNavItems(signedOut);

  const selectedQuery = selectedMarket === "kospi" ? kospiQuery : kosdaqQuery;
  const selectedCard = selectedQuery.data;

  const meta = useMemo(
    () =>
      resolveHomeMarketMeta({
        nowMs: nowSeconds * 1000,
        selectedCard,
        fallbackCard: kospiQuery.data,
        connection,
        link,
      }),
    [nowSeconds, selectedCard, kospiQuery.data, connection, link],
  );

  const summaryRows = useMemo(
    () =>
      buildIndexSummaryRows({
        kospiCard: kospiQuery.data,
        kosdaqCard: kosdaqQuery.data,
        intradaySeries: intraday.series,
      }),
    [kospiQuery.data, kosdaqQuery.data, intraday.series],
  );
  const selectedRow =
    summaryRows.find((row): row is HomeIndexRow => row.kind === "index" && row.id === selectedMarket)
    ?? (summaryRows[0] as HomeIndexRow);

  const marketFlow = flowQuery.data?.context.market === selectedMarket ? flowQuery.data : undefined;
  const investorSummary = useMemo(() => buildHomeInvestorRows(selectedCard, marketFlow), [selectedCard, marketFlow]);
  const sentence = useMemo(
    () => (connected && flowOn ? buildHomeFlowSentence(investorSummary.rows) : []),
    [connected, flowOn, investorSummary.rows],
  );

  const runtime = intraday.series[selectedMarket];
  const points = runtime?.data?.points ?? [];
  const chart: HomeHeroChartState = (() => {
    if (!connected) return { kind: "disconnected" };
    if (!indexOn) return { kind: "unavailable" };
    if (points.length === 0 && (runtime?.loading === true || selectedQuery.isPending)) return { kind: "loading" };
    if (points.length === 0 && runtime?.error !== null && runtime?.error !== undefined) {
      return { kind: "failed", retry: () => intraday.retrySeries(selectedMarket) };
    }
    return { kind: "ready", points, base: runtime?.data?.base ?? selectedRow.prevClose };
  })();

  const basisLabel = !connected
    ? "연결 안 됨"
    : intraday.priorDayLabel !== null
      ? `${intraday.priorDayLabel} 종가 기준`
      : "장중 · 1분";
  const selectedIndex = selectedCard?.index.status === "ok" ? selectedCard.index.value : null;
  const marketLabel = HOME_MARKET_TABS.find((tab) => tab.id === selectedMarket)?.label ?? "";

  const onPickRow = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(RANK_UNLISTED_TEXT);
        return;
      }
      sendSymbol({ code: row.code, name: row.name });
    },
    [sendSymbol],
  );
  const onPickWhale = useCallback((row: RankWhaleRow) => sendSymbol({ code: row.code, name: row.name }), [sendSymbol]);

  return (
    <PageFrame title="홈" titleDisplay="sr-only">
      <div className="home-page" data-testid="logged-in-home" data-motion={animate ? "run" : "still"}>
        <HomeHero
          variant={heroVariantOf(signedOut)}
          animate={animate}
          meta={meta}
          selectedMarket={selectedMarket}
          onSelectMarket={setSelectedMarket}
          selectedRow={selectedRow}
          basisLabel={basisLabel}
          nxtPreMarket={selectedIndex?.basis === "nxtPreMarket"}
          chart={chart}
          sentence={sentence}
          tapeRows={tradeAmount.rows}
          onPickRow={onPickRow}
        />
        <HomeSectionNav items={navItems} />
        <HomeReveal animate={animate}>
          <HomeIndexCards rows={summaryRows} receivedAt={meta.receivedAt} futures={futures} />
        </HomeReveal>
        <HomeReveal animate={animate}>
          <HomeMoneyFlow marketLabel={marketLabel} summary={investorSummary} connected={connected} flowOn={flowOn} />
        </HomeReveal>
        <HomeReveal animate={animate}>
          <HomeRankingBoard tradeAmount={tradeAmount} onPickRow={onPickRow} onPickWhale={onPickWhale} />
        </HomeReveal>
        <HomeReveal animate={animate}>
          <HomeMoveReasons onPickSymbol={sendSymbol} />
        </HomeReveal>
        <HomeReveal animate={animate}>
          <HomeThemes />
        </HomeReveal>
        <HomeReveal animate={animate}>
          <HomeNetBuyLeaders onPickRow={onPickRow} />
        </HomeReveal>
        <HomeReveal animate={animate}>
          <HomeEtfFlows />
        </HomeReveal>
        <HomeReveal animate={animate}>
          <HomeCommunityCard />
        </HomeReveal>
        {signedOut && (
          <>
            <HomeReveal animate={animate}>
              <HomeWorkspaceShowcase />
            </HomeReveal>
            <HomeReveal animate={animate}>
              <HomeStartCta />
            </HomeReveal>
          </>
        )}
      </div>
    </PageFrame>
  );
}
