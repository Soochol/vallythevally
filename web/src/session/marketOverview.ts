import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import type { Market } from "../api/generated/Market";
import type { MarketOverviewDerivedCard } from "../api/generated/MarketOverviewDerivedCard";
import type { MarketOverviewFlowCard } from "../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewIntradayFlow } from "../api/generated/MarketOverviewIntradayFlow";
import type { MarketOverviewPeriod } from "../api/generated/MarketOverviewPeriod";
import type { MarketOverviewProCard } from "../api/generated/MarketOverviewProCard";
import type { MarketOverviewScope } from "../api/generated/MarketOverviewScope";
import type { MarketOverviewSectorsCard } from "../api/generated/MarketOverviewSectorsCard";
import type { MarketOverviewStreaksCard } from "../api/generated/MarketOverviewStreaksCard";
import type { MarketOverviewThemesCard } from "../api/generated/MarketOverviewThemesCard";
import type { MarketOverviewTurnoverCard } from "../api/generated/MarketOverviewTurnoverCard";
import type { MarketOverviewViCard } from "../api/generated/MarketOverviewViCard";
import type { Ranking } from "../api/generated/Ranking";
import { serverMarketClosedNow } from "../stores/marketClosed";
import { pollIntervalMs } from "../lib/marketSession";
import { serverNow, useServerClock } from "../api/serverClock";
import { fetchBarsPage } from "../api/bars";
import { getJson } from "../api/http";
import { fetchRanking } from "../api/rankings";
import { withReadableFailedParts } from "../api/readableErrorBodies";

export const MARKET_REFRESH_MS = 60_000;

export const refetchWhileMarketOpen = (refreshMs: number) => (): number =>
  pollIntervalMs(refreshMs, Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000), serverMarketClosedNow());

const refreshingBase = { staleTime: MARKET_REFRESH_MS, refetchInterval: refetchWhileMarketOpen(MARKET_REFRESH_MS), retry: false } as const;
const refreshing = { ...refreshingBase, placeholderData: keepPreviousData } as const;

const path = (route: string, market: Market, period?: MarketOverviewPeriod) =>
  `/api/market-overview/${route}?market=${market}${period === undefined ? "" : `&period=${period}`}`;

const scopedPath = (route: string, scope: MarketOverviewScope) => `/api/market-overview/${route}?scope=${scope}`;

const getCard = async <T,>(url: string, signal: AbortSignal): Promise<T> => withReadableFailedParts(await getJson<T>(url, signal));

export const marketIndexQuery = (market: Market) =>
  queryOptions({ queryKey: ["market-overview", "index", market], queryFn: ({ signal }) => getCard<MarketOverviewIndexCard>(path("index", market), signal), ...refreshing });

const INDEX_SYMBOL: Record<Market, string> = { kospi: "IDX:001", kosdaq: "IDX:101" };

export type IndexBarPeriod = "1m" | "D";

const INDEX_BAR_LIMIT: Record<IndexBarPeriod, number> = { "1m": 500, D: 100 };

export const marketIndexBarsQuery = (market: Market, period: IndexBarPeriod) =>
  queryOptions({
    queryKey: ["market-overview", "index-bars", market, period],
    queryFn: ({ signal }) => fetchBarsPage({ symbol: INDEX_SYMBOL[market], venue: null, period, limit: INDEX_BAR_LIMIT[period] }, signal),
    ...refreshing,
  });

export const marketSectorsQuery = (market: Market) =>
  queryOptions({ queryKey: ["market-overview", "sectors", market], queryFn: ({ signal }) => getCard<MarketOverviewSectorsCard>(path("sectors", market), signal), ...refreshing });

export const marketFlowQuery = (market: Market, period: MarketOverviewPeriod) =>
  queryOptions({ queryKey: ["market-overview", "flow", market, period], queryFn: ({ signal }) => getCard<MarketOverviewFlowCard>(path("flow", market, period), signal), ...refreshing });

export const marketIntradayQuery = (market: Market) =>
  queryOptions({ queryKey: ["market-overview", "flow-intraday", market], queryFn: ({ signal }) => getCard<MarketOverviewIntradayFlow>(path("flow/intraday", market), signal), ...refreshing });

export const marketTurnoverQuery = (market: Market, period: MarketOverviewPeriod) =>
  queryOptions({ queryKey: ["market-overview", "turnover", market, period], queryFn: ({ signal }) => getCard<MarketOverviewTurnoverCard>(path("turnover", market, period), signal), ...refreshing });

export const marketStreaksQuery = (market: Market) =>
  queryOptions({ queryKey: ["market-overview", "streaks", market], queryFn: ({ signal }) => getCard<MarketOverviewStreaksCard>(path("streaks", market), signal), ...refreshing });

export const marketDerivedQuery = (scope: MarketOverviewScope) =>
  queryOptions({
    queryKey: ["market-overview", "derived", scope],
    queryFn: ({ signal }) => getCard<MarketOverviewDerivedCard>(scopedPath("derived", scope), signal),
    ...refreshingBase,
    placeholderData: (previous) => (previous !== undefined && previous.scope === scope ? previous : undefined),
  });

export const marketThemesQuery = () =>
  queryOptions({ queryKey: ["market-overview", "themes"], queryFn: ({ signal }) => getCard<MarketOverviewThemesCard>("/api/market-overview/themes", signal), ...refreshing });

export const marketViQuery = (scope: MarketOverviewScope) =>
  queryOptions({
    queryKey: ["market-overview", "vi", scope],
    queryFn: ({ signal }) => getCard<MarketOverviewViCard>(scopedPath("vi", scope), signal),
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

export const marketRankingQuery = (ranking: Ranking) =>
  queryOptions({ queryKey: ["market-overview", "ranking", ranking], queryFn: () => fetchRanking(ranking, 1, "user"), ...refreshing });

type Gate = { enabled: boolean };

export const useMarketIndex = (market: Market, { enabled }: Gate) => useQuery({ ...marketIndexQuery(market), enabled });
export const useMarketIndexBars = (market: Market, period: IndexBarPeriod, { enabled }: Gate) => useQuery({ ...marketIndexBarsQuery(market, period), enabled });
export const useMarketSectors = (market: Market, { enabled }: Gate) => useQuery({ ...marketSectorsQuery(market), enabled });
export const useMarketFlow = (market: Market, period: MarketOverviewPeriod, { enabled }: Gate) => useQuery({ ...marketFlowQuery(market, period), enabled });
export const useMarketIntraday = (market: Market, { enabled }: Gate) => useQuery({ ...marketIntradayQuery(market), enabled });
export const useMarketTurnover = (market: Market, period: MarketOverviewPeriod, { enabled }: Gate) => useQuery({ ...marketTurnoverQuery(market, period), enabled });
export const useMarketStreaks = (market: Market, { enabled }: Gate) => useQuery({ ...marketStreaksQuery(market), enabled });
export const useMarketDerived = (scope: MarketOverviewScope, { enabled }: Gate) => useQuery({ ...marketDerivedQuery(scope), enabled });
export const useMarketThemes = ({ enabled }: Gate) => useQuery({ ...marketThemesQuery(), enabled });
export const useMarketVi = (scope: MarketOverviewScope, { enabled }: Gate) => useQuery({ ...marketViQuery(scope), enabled });
export const useMarketPro = (scope: MarketOverviewScope, { enabled }: Gate) => useQuery({ ...marketProQuery(scope), enabled });
export const useMarketRanking = (ranking: Ranking, { enabled }: Gate) => useQuery({ ...marketRankingQuery(ranking), enabled });
