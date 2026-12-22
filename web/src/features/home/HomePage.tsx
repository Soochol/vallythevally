import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useUsIndexFutures } from "../../api/usIndexFutures";
import { reducesMotion } from "../../lib/motion";
import { useMarketFlow, useMarketIndex } from "../../session/marketOverview";
import { useAccountStore } from "../../stores/account";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { useIntradaySeries } from "../index-intraday/intradayData";
import { useInView } from "../market-page/useInView";
import { PageFrame } from "../pages/PageFrame";
import { useSendSymbol } from "../pages/sendSymbol";
import { RANK_UNLISTED_TEXT, type RankWhaleRow } from "../phone-rank/rankModel";
import { buildFuturesTickerItems } from "../status/indexTicker";
import { useOverviewOn } from "../status/marketFeed";
import { HomeCommunity } from "./HomeCommunity";
import { buildFlowParties, type FlowMarket } from "./homeFlow";
import { HomeHero, type HomeHeroState } from "./HomeHero";
import { HomeInvestors } from "./HomeInvestors";
import {
  buildBreadthTitle,
  buildHomeStats,
  buildIndexFigure,
  heroVariantOf,
  HOME_INDEX_SERIES,
  homeNavItems,
} from "./homeModel";
import { HomeMoneyFlow, type HomeFlowStatus } from "./HomeMoneyFlow";
import { HomeMoveReasons } from "./HomeMoveReasons";
import { HomeRankingBoard } from "./HomeRankingBoard";
import { HomeSectionNav } from "./HomeSectionNav";
import { HomeSectorMap } from "./HomeSectorMap";
import { HomeStats } from "./HomeStats";
import { buildHomeStocks, type HomeStock } from "./homeStocks";
import { HomeThemes } from "./HomeThemes";
import { HomeWorkspacePreview } from "./HomeWorkspacePreview";
import { type HomeRanking, useHomeRanking } from "./useHomeRanking";
import { useHomeThemeBoard } from "./useHomeThemeBoard";
import "./homePage.css";

const EMPTY_SERIES: readonly [] = Object.freeze([]);
const NO_FUTURES: readonly [] = Object.freeze([]);
const STOCKS_WAIT_MS = 3000;

const rankingSettled = ({ kindOn, feed }: HomeRanking): boolean => !kindOn || feed.page !== null || feed.error !== null;

function useWaited(ms: number): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return waited;
}

export function HomePage() {
  const heroRef = useRef<HTMLElement>(null);
  const rankingRef = useRef<HTMLElement>(null);
  const [animate] = useState(() => !reducesMotion());
  const signedOut = useAccountStore((s) => s.status?.state === "signed_out");
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const indexOn = useOverviewOn("index");
  const flowOn = useOverviewOn("flow");
  const sendSymbol = useSendSymbol();

  const heroInView = useInView(heroRef, { rootMargin: "0px" });
  const rankingInView = useInView(rankingRef, { rootMargin: "0px" });
  const moversPaused = !heroInView && !rankingInView;

  const kospiQuery = useMarketIndex("kospi", { enabled: connected && indexOn });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: connected && indexOn });
  const kospiFlow = useMarketFlow("kospi", "5", { enabled: connected && flowOn });
  const kosdaqFlow = useMarketFlow("kosdaq", "5", { enabled: connected && flowOn });
  const intraday = useIntradaySeries(connected && indexOn ? HOME_INDEX_SERIES : EMPTY_SERIES);
  const tradeAmount = useHomeRanking("tradeAmount", false);
  const gainers = useHomeRanking("gainers", moversPaused);
  const losers = useHomeRanking("losers", moversPaused);
  const themeBoard = useHomeThemeBoard(connected);
  const futuresQuotes = useUsIndexFutures().data?.items;
  const futures = useMemo(() => (futuresQuotes === undefined ? NO_FUTURES : buildFuturesTickerItems(futuresQuotes)), [futuresQuotes]);

  const themes = themeBoard.data?.themes;
  const stocks = useMemo(
    () => buildHomeStocks({ tradeAmount: tradeAmount.rows, movers: [...gainers.rows, ...losers.rows], themes: themes ?? [] }),
    [tradeAmount.rows, gainers.rows, losers.rows, themes],
  );
  const stocksByCode = useMemo(() => new Map(stocks.map((stock) => [stock.code, stock])), [stocks]);
  const waited = useWaited(STOCKS_WAIT_MS);
  const settled = [tradeAmount, gainers, losers].every(rankingSettled) && (themes !== undefined || themeBoard.isError);

  const heroState: HomeHeroState = (() => {
    if (!connected) return { kind: "disconnected" };
    if (stocks.length > 0 && (settled || waited)) return { kind: "ready", stocks };
    if (!settled) return { kind: "loading" };
    if (tradeAmount.feed.error !== null && !tradeAmount.feed.notPrepared) return { kind: "failed", retry: tradeAmount.feed.retry };
    return { kind: "empty" };
  })();

  const kospi = useMemo(() => buildIndexFigure("kospi", kospiQuery.data, intraday.series.kospi), [kospiQuery.data, intraday.series.kospi]);
  const kosdaq = useMemo(() => buildIndexFigure("kosdaq", kosdaqQuery.data, intraday.series.kosdaq), [kosdaqQuery.data, intraday.series.kosdaq]);
  const kospiIndex = kospiQuery.data?.index.status === "ok" ? kospiQuery.data.index.value : null;

  const flowMarkets = useMemo<readonly FlowMarket[]>(
    () => [
      { id: "kospi", label: "코스피", parties: buildFlowParties(kospiQuery.data, kospiFlow.data) },
      { id: "kosdaq", label: "코스닥", parties: buildFlowParties(kosdaqQuery.data, kosdaqFlow.data) },
    ],
    [kospiQuery.data, kospiFlow.data, kosdaqQuery.data, kosdaqFlow.data],
  );
  const flowStatus: HomeFlowStatus = !connected
    ? "disconnected"
    : !flowOn
      ? "unavailable"
      : kospiFlow.isPending || kosdaqFlow.isPending
        ? "pending"
        : kospiFlow.isError || kospiFlow.data?.investors.status === "failed"
          ? "failed"
          : "ready";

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
  const onPickStock = useCallback((stock: HomeStock) => sendSymbol({ code: stock.code, name: stock.name }), [sendSymbol]);

  return (
    <PageFrame title="홈" titleDisplay="sr-only" bleed>
      <div className="home-page" data-testid="logged-in-home" data-motion={animate ? "run" : "still"}>
        <HomeHero
          sectionRef={heroRef}
          variant={heroVariantOf(signedOut)}
          animate={animate}
          title={buildBreadthTitle(kospiQuery.data, kosdaqQuery.data)}
          figures={[kospi, kosdaq]}
          state={heroState}
          receivedAt={kospiQuery.data?.context.receivedAt ?? null}
          onPickStock={onPickStock}
        />
        <HomeSectionNav items={homeNavItems(signedOut)} />
        <HomeStats stats={buildHomeStats(kospiQuery.data, kosdaqQuery.data)} futures={futures} />
        <HomeMoneyFlow
          markets={flowMarkets}
          status={flowStatus}
          retry={() => {
            void kospiFlow.refetch();
            void kosdaqFlow.refetch();
          }}
          animate={animate}
        />
        <HomeSectorMap connected={connected} marketTradeValueEok={kospiIndex?.tradeValueEok ?? null} />
        <HomeRankingBoard
          sectionRef={rankingRef}
          tradeAmount={tradeAmount}
          gainers={gainers}
          losers={losers}
          stocks={stocksByCode}
          onPickRow={onPickRow}
        />
        {!signedOut && <HomeMoveReasons onPickSymbol={sendSymbol} />}
        <HomeThemes connected={connected} board={themeBoard} stocks={stocksByCode} />
        <HomeInvestors stocks={stocksByCode} onPickRow={onPickRow} onPickWhale={onPickWhale} />
        <HomeCommunity />
        {signedOut && <HomeWorkspacePreview connected={connected} kospi={kospi} rows={tradeAmount.rows} onPickRow={onPickRow} />}
      </div>
    </PageFrame>
  );
}
