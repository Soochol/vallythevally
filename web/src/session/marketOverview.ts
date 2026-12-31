import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import type { Market } from "../api/generated/Market";
import type { MarketBreadthCard } from "../api/generated/MarketBreadthCard";
import type { MarketFearGreedCard } from "../api/generated/MarketFearGreedCard";
import type { MarketFeatured } from "../api/generated/MarketFeatured";
import type { MarketNetLeaders } from "../api/generated/MarketNetLeaders";
import type { MarketOverviewCreditCard } from "../api/generated/MarketOverviewCreditCard";
import type { MarketOverviewDerivedCard } from "../api/generated/MarketOverviewDerivedCard";
import type { MarketOverviewFlowCard } from "../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewIntradayFlow } from "../api/generated/MarketOverviewIntradayFlow";
import type { MarketOverviewPeriod } from "../api/generated/MarketOverviewPeriod";
import type { MarketOverviewProCard } from "../api/generated/MarketOverviewProCard";
import type { MarketOverviewScope } from "../api/generated/MarketOverviewScope";
import type { MarketOverviewSectorsCard } from "../api/generated/MarketOverviewSectorsCard";
import type { MarketOverviewStreaksCard } from "../api/generated/MarketOverviewStreaksCard";
import type { MarketOverviewTurnoverCard } from "../api/generated/MarketOverviewTurnoverCard";
import type { NetLeaderInvestor } from "../api/generated/NetLeaderInvestor";
import type { NetLeaderPeriod } from "../api/generated/NetLeaderPeriod";
import { serverMarketClosedNow } from "../stores/marketClosed";
import { useServerCalendarStore } from "../api/serverMode";
import { isFuturesNightPollWindowKst, isPollWindowKst, pollIntervalMs } from "../lib/marketSession";
import { serverNow, useServerClock } from "../api/serverClock";
import { fetchBarsPage } from "../api/bars";
import type { BarsPage } from "../api/generated/BarsPage";
import { getJson } from "../api/http";
import { withReadableFailedParts } from "../api/readableErrorBodies";

export const MARKET_REFRESH_MS = 60_000;

export const refetchWhileMarketOpen = (refreshMs: number, endSecond?: number) => (): number =>
  pollIntervalMs(refreshMs, Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000), serverMarketClosedNow(), endSecond);

const refetchFuturesIntraday = (refreshMs: number) => (): number => {
  const nowSec = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
  const closedToday = serverMarketClosedNow();
  if (isPollWindowKst(nowSec, closedToday)) return refreshMs;
  const { closedDays, openOverrides } = useServerCalendarStore.getState();
  if (isFuturesNightPollWindowKst(nowSec, { closedDays, openOverrides, marketClosedToday: closedToday ?? null })) {
    return refreshMs;
  }
  return pollIntervalMs(refreshMs, nowSec, closedToday);
};

const refreshingBase = { staleTime: MARKET_REFRESH_MS, refetchInterval: refetchWhileMarketOpen(MARKET_REFRESH_MS) } as const;
const refreshing = { ...refreshingBase, placeholderData: keepPreviousData } as const;

const path = (route: string, market: Market, period?: MarketOverviewPeriod) =>
  `/api/market-overview/${route}?market=${market}${period === undefined ? "" : `&period=${period}`}`;

const scopedPath = (route: string, scope: MarketOverviewScope) => `/api/market-overview/${route}?scope=${scope}`;

const getCard = async <T,>(url: string, signal: AbortSignal): Promise<T> => withReadableFailedParts(await getJson<T>(url, signal));

export const marketIndexQuery = (market: Market) =>
  queryOptions({ queryKey: ["market-overview", "index", market], queryFn: ({ signal }) => getCard<MarketOverviewIndexCard>(path("index", market), signal), ...refreshing });

const INDEX_SYMBOL: Record<Market, string> = { kospi: "IDX:001", kosdaq: "IDX:101" };

export type IndexBarPeriod = "1m" | "D";

export const INDEX_BAR_LIMIT: Record<IndexBarPeriod, number> = { "1m": 500, D: 100 };

const MAX_BARS_PER_PAGE = 1000;

async function fetchIndexBars(market: Market, period: IndexBarPeriod, count: number, signal: AbortSignal): Promise<BarsPage> {
  const symbol = INDEX_SYMBOL[market];
  const latest = await fetchBarsPage({ symbol, venue: null, period, limit: Math.min(count, MAX_BARS_PER_PAGE) }, signal);
  let bars = latest.bars;
  let before = latest.nextBefore;
  for (let page = 1; page < Math.ceil(count / MAX_BARS_PER_PAGE) && before !== null; page += 1) {
    const older = await fetchBarsPage({ symbol, venue: null, period, limit: Math.min(count - bars.length, MAX_BARS_PER_PAGE), before }, signal).catch(() => null);
    if (older === null) break;
    bars = [...older.bars, ...bars];
    before = older.nextBefore;
  }
  return { ...latest, bars, nextBefore: before };
}

export const marketIndexBarsQuery = (market: Market, period: IndexBarPeriod, count: number = INDEX_BAR_LIMIT[period]) =>
  queryOptions({
    queryKey: ["market-overview", "index-bars", market, period, count],
    queryFn: ({ signal }) => fetchIndexBars(market, period, count, signal),
    ...refreshing,
  });

export const marketSectorsQuery = (market: Market) =>
  queryOptions({ queryKey: ["market-overview", "sectors", market], queryFn: ({ signal }) => getCard<MarketOverviewSectorsCard>(path("sectors", market), signal), ...refreshing });

export const marketFlowQuery = (market: Market, period: MarketOverviewPeriod) =>
  queryOptions({ queryKey: ["market-overview", "flow", market, period], queryFn: ({ signal }) => getCard<MarketOverviewFlowCard>(path("flow", market, period), signal), ...refreshing });

export const marketIntradayQuery = (market: Market) =>
  queryOptions({
    queryKey: ["market-overview", "flow-intraday", market],
    queryFn: ({ signal }) => getCard<MarketOverviewIntradayFlow>(path("flow/intraday", market), signal),
    ...refreshing,
    refetchInterval: market === "kospi" ? refetchFuturesIntraday(MARKET_REFRESH_MS) : refreshing.refetchInterval,
  });

export const marketTurnoverQuery = (market: Market, period: MarketOverviewPeriod) =>
  queryOptions({ queryKey: ["market-overview", "turnover", market, period], queryFn: ({ signal }) => getCard<MarketOverviewTurnoverCard>(path("turnover", market, period), signal), ...refreshing });

export const marketCreditQuery = (market: Market, period: MarketOverviewPeriod) =>
  queryOptions({ queryKey: ["market-overview", "credit", market, period], queryFn: ({ signal }) => getCard<MarketOverviewCreditCard>(path("credit", market, period), signal), ...refreshing });

export const marketStreaksQuery = (market: Market) =>
  queryOptions({ queryKey: ["market-overview", "streaks", market], queryFn: ({ signal }) => getCard<MarketOverviewStreaksCard>(path("streaks", market), signal), ...refreshing });

export const marketDerivedQuery = (scope: MarketOverviewScope) =>
  queryOptions({
    queryKey: ["market-overview", "derived", scope],
    queryFn: ({ signal }) => getCard<MarketOverviewDerivedCard>(scopedPath("derived", scope), signal),
    ...refreshingBase,
    placeholderData: (previous) => (previous !== undefined && previous.scope === scope ? previous : undefined),
  });

export const marketProQuery = (scope: MarketOverviewScope) =>
  queryOptions({
    queryKey: ["market-overview", "pro", scope],
    queryFn: ({ signal }) => getCard<MarketOverviewProCard>(scopedPath("pro", scope), signal),
    ...refreshingBase,
    placeholderData: (previous) => (previous !== undefined && previous.scope === scope ? previous : undefined),
  });

export const marketNetLeadersQuery = (investor: NetLeaderInvestor, period: NetLeaderPeriod) =>
  queryOptions({
    queryKey: ["market-overview", "net-leaders", investor, period],
    queryFn: ({ signal }) => getCard<MarketNetLeaders>(`/api/market-overview/net-leaders?investor=${investor}&period=${period}`, signal),
    ...refreshingBase,
    placeholderData: (previous) => (previous !== undefined && previous.investor === investor && previous.period === period ? previous : undefined),
  });

export const marketBreadthQuery = () =>
  queryOptions({ queryKey: ["market-overview", "breadth"], queryFn: ({ signal }) => getCard<MarketBreadthCard>("/api/market-overview/breadth", signal), ...refreshing });

export const marketFearGreedQuery = () =>
  queryOptions({ queryKey: ["market-overview", "fear-greed"], queryFn: ({ signal }) => getCard<MarketFearGreedCard>("/api/market-overview/fear-greed", signal), ...refreshing });

export const marketFeaturedQuery = () =>
  queryOptions({ queryKey: ["market-overview", "featured"], queryFn: ({ signal }) => getCard<MarketFeatured>("/api/market-overview/featured", signal), ...refreshing });

type Gate = { enabled: boolean };

export const useMarketIndex = (market: Market, { enabled }: Gate) => useQuery({ ...marketIndexQuery(market), enabled });
export const useMarketIndexBars = (market: Market, period: IndexBarPeriod, { enabled }: Gate, count?: number) => useQuery({ ...marketIndexBarsQuery(market, period, count), enabled });
export const useMarketSectors = (market: Market, { enabled }: Gate) => useQuery({ ...marketSectorsQuery(market), enabled });
export const useMarketFlow = (market: Market, period: MarketOverviewPeriod, { enabled }: Gate) => useQuery({ ...marketFlowQuery(market, period), enabled });
export const useMarketIntraday = (market: Market, { enabled }: Gate) => useQuery({ ...marketIntradayQuery(market), enabled });
export const useMarketTurnover = (market: Market, period: MarketOverviewPeriod, { enabled }: Gate) => useQuery({ ...marketTurnoverQuery(market, period), enabled });
export const useMarketCredit = (market: Market, period: MarketOverviewPeriod, { enabled }: Gate) => useQuery({ ...marketCreditQuery(market, period), enabled });
export const useMarketStreaks = (market: Market, { enabled }: Gate) => useQuery({ ...marketStreaksQuery(market), enabled });
export const useMarketDerived = (scope: MarketOverviewScope, { enabled }: Gate) => useQuery({ ...marketDerivedQuery(scope), enabled });
export const useMarketNetLeaders = (investor: NetLeaderInvestor, period: NetLeaderPeriod, { enabled }: Gate) => useQuery({ ...marketNetLeadersQuery(investor, period), enabled });
export const useMarketBreadth = ({ enabled }: Gate) => useQuery({ ...marketBreadthQuery(), enabled });
export const useMarketFearGreed = ({ enabled }: Gate) => useQuery({ ...marketFearGreedQuery(), enabled });
export const useMarketFeatured = ({ enabled }: Gate) => useQuery({ ...marketFeaturedQuery(), enabled });
export const useMarketPro = (scope: MarketOverviewScope, { enabled }: Gate) => useQuery({ ...marketProQuery(scope), enabled });
