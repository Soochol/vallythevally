import { isExpectedQuote } from "../../lib/expectedQuote";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { WatchMicroRow } from "../../api/generated/WatchMicroRow";
import { fetchWatchMicro } from "../../api/microSeries";
import { useSymbolInfosQuery } from "../../api/queries";
import { usePublicMode } from "../../api/serverMode";
import { fetchQuotes } from "../../api/userData";
import { isIndexCode } from "../../lib/symbol";
import { displayOrder } from "../../lib/watchlist";
import {
  useMarketFlow,
  useMarketIndex,
  useMarketPro,
  useMarketSectors,
  useMarketStreaks,
} from "../../session/marketOverview";
import { useAccountStore } from "../../stores/account";
import { useFeedLink } from "../../stores/kiwoomLink";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook, useRealtimeStore, whaleBook } from "../../stores/realtime";
import { useVenue } from "../../stores/ui";
import { resolveList, useWatchlists, useWatchlistStore } from "../../stores/watchlist";
import { useIntradaySeries } from "../index-intraday/intradayData";
import { toneOf } from "../market-page/marketFormat";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { usePhoneLive } from "../phone-shell/usePhoneVisibility";
import type { MiniMapTile } from "../phone-ui/types";
import { useOverviewOn } from "../status/marketFeed";
import { readHomeSnapshot, writeHomeSnapshot } from "./cache";
import {
  buildIndexCards,
  buildSectorTiles,
  buildSubjectFlowRows,
  resolveConnectionBadge,
  resolveMarketContext,
} from "./model";
import { formatMoverSignalBadge, rankHomeMovers } from "./movers";
import {
  HOME_CANDIDATE_LIMIT,
  HOME_INDEX_SERIES,
  HOME_INDEX_SYMBOLS,
  HOME_MAX_LIVE_SUBSCRIPTIONS,
  HOME_MOVER_LIMIT,
  HOME_WATCH_PREVIEW_LIMIT,
  type HomeConnectionBadge,
  type HomeIndexCardModel,
  type HomeMoverCardModel,
  type HomePrimaryIndexId,
  type HomeSnapshot,
  type HomeSubjectFlowRow,
  type HomeWatchPreviewRow,
} from "./types";

const HOME_SNAPSHOT_STALE_MS = 60_000;
const LIVE_QUOTE_THROTTLE_MS = 250;
const EMPTY_MOVERS: readonly HomeMoverCardModel[] = [];

export interface HomeDataResult {
  readonly connectionBadge: HomeConnectionBadge;
  readonly showWatchCard: boolean;
  readonly watchListName: string;
  readonly watchListCount: number;
  readonly watchPreview: readonly HomeWatchPreviewRow[];
  readonly indices: readonly HomeIndexCardModel[];
  readonly receivedAt: number | null;
  readonly phase: MarketOverviewPhase | null;
  readonly subjects: readonly HomeSubjectFlowRow[];
  readonly movers: readonly HomeMoverCardModel[];
  readonly sectorTiles: readonly MiniMapTile[];
  readonly hasWatchlistSymbols: boolean;
  readonly watchlistLoading: boolean;
  readonly sectorsLoading: boolean;
  readonly fromCache: boolean;
  readonly liveSubscriptionCount: number;
  readonly renderedRowCount: number;
}

export function useHomeData({
  active,
  liveActive,
  selectedIndex = "kospi",
}: {
  readonly active: boolean;
  readonly liveActive: boolean;
  readonly selectedIndex?: HomePrimaryIndexId;
}): HomeDataResult {
  const [cachedSnapshot] = useState<HomeSnapshot | null>(() => readHomeSnapshot());
  const { resumeCount } = usePhoneLive();
  const connection = useRealtimeStore((state) => state.connection);
  const accountStatus = useAccountStore((state) => state.status);
  const link = useFeedLink();
  const venue = useVenue();
  const publicMode = usePublicMode();
  const lists = useWatchlists();
  const watchListId = usePhoneShellStore((state) => state.watchListId);
  const watchlistLoaded = useWatchlistStore((state) => state.loadedRevision !== null);

  const showWatchCard = accountStatus?.state !== "signed_out";
  const activeList = useMemo(() => resolveList(lists, watchListId), [lists, watchListId]);
  const activeListSymbols = useMemo(() => displayOrder(activeList), [activeList]);
  const watchListCount = showWatchCard ? activeListSymbols.length : 0;
  const watchPreviewSymbols = useMemo(
    () => (showWatchCard ? activeListSymbols.slice(0, HOME_WATCH_PREVIEW_LIMIT) : []),
    [showWatchCard, activeListSymbols],
  );

  const connected = link === null || link.state === "connected";
  const indexOn = useOverviewOn("index");
  const flowOn = useOverviewOn("flow");
  const sectorsOn = useOverviewOn("sectors");
  const streaksOn = useOverviewOn("streaks");

  const liveGate = active && liveActive;
  const overviewGate = liveGate && connected;
  const kospiIndexQuery = useMarketIndex("kospi", { enabled: overviewGate && indexOn });
  const kosdaqIndexQuery = useMarketIndex("kosdaq", { enabled: overviewGate && indexOn });
  const flowQuery = useMarketFlow(selectedIndex, "5", { enabled: overviewGate && flowOn });
  const sectorsQuery = useMarketSectors("kospi", { enabled: overviewGate && sectorsOn });
  const proQuery = useMarketPro("all", { enabled: overviewGate && indexOn });
  const kospiStreaksQuery = useMarketStreaks("kospi", { enabled: overviewGate && streaksOn });
  const kosdaqStreaksQuery = useMarketStreaks("kosdaq", { enabled: overviewGate && streaksOn });

  const intraday = useIntradaySeries(HOME_INDEX_SERIES);

  const candidates = useMemo(() => {
    const unique: SymbolCode[] = [];
    const seen = new Set<SymbolCode>();
    for (const list of lists) {
      for (const code of displayOrder(list)) {
        if (seen.has(code) || isIndexCode(code)) continue;
        seen.add(code);
        unique.push(code);
        if (unique.length >= HOME_CANDIDATE_LIMIT) return unique;
      }
    }
    return unique;
  }, [lists]);

  const querySymbols = useMemo(() => {
    const seen = new Set<SymbolCode>();
    const combined: SymbolCode[] = [];
    for (const code of watchPreviewSymbols) {
      if (seen.has(code)) continue;
      seen.add(code);
      combined.push(code);
    }
    for (const code of candidates) {
      if (seen.has(code)) continue;
      seen.add(code);
      combined.push(code);
    }
    return combined;
  }, [watchPreviewSymbols, candidates]);

  const candidatesKey = candidates.join(",");
  const querySymbolsKey = querySymbols.join(",");
  const symbolInfosQuery = useSymbolInfosQuery(querySymbols, { enabled: liveGate });
  const symbolInfos = symbolInfosQuery.data;

  const quotesQuery = useQuery({
    queryKey: ["phone-home", "quotes", venue, querySymbolsKey] as const,
    queryFn: ({ signal }) => fetchQuotes(querySymbols, venue, signal),
    enabled: liveGate && querySymbols.length > 0,
    placeholderData: keepPreviousData,
    staleTime: HOME_SNAPSHOT_STALE_MS,
    refetchInterval: liveGate && !publicMode ? HOME_SNAPSHOT_STALE_MS : false,
  });

  const microQuery = useQuery({
    queryKey: ["phone-home", "micro", candidatesKey] as const,
    queryFn: ({ signal }) => fetchWatchMicro(candidates, signal),
    enabled: liveGate && candidates.length > 0,
    staleTime: HOME_SNAPSHOT_STALE_MS,
    refetchInterval: liveGate && !publicMode ? HOME_SNAPSHOT_STALE_MS : false,
  });

  const quotesSettled = quotesQuery.data !== undefined && !quotesQuery.isPlaceholderData;

  const { symbolNames, symbolKinds } = useMemo(() => {
    const names = new Map<SymbolCode, string>();
    const kinds = new Map<SymbolCode, SymbolKind>();
    for (const item of cachedSnapshot?.movers ?? EMPTY_MOVERS) {
      if (item.name && item.name !== item.symbol) names.set(item.symbol, item.name);
    }
    for (const info of symbolInfos) {
      names.set(info.code, info.name);
      kinds.set(info.code, info.kind);
    }
    return { symbolNames: names, symbolKinds: kinds };
  }, [cachedSnapshot, symbolInfos]);

  const quoteMap = useMemo(() => {
    const map = new Map<SymbolCode, Quote>();
    for (const quote of quotesQuery.data ?? []) map.set(quote.symbol, quote);
    return map;
  }, [quotesQuery.data]);

  const allRankedMovers = useMemo(() => {
    if (candidates.length === 0) {
      if (!watchlistLoaded && cachedSnapshot && cachedSnapshot.movers.length > 0) {
        return cachedSnapshot.movers;
      }
      return [];
    }

    const microMap = new Map<SymbolCode, WatchMicroRow>();
    for (const row of microQuery.data?.rows ?? []) microMap.set(row.symbol, row);

    const brokerBook = proQuery.data?.brokerBook.status === "ok" ? proQuery.data.brokerBook.value : null;
    const streakBoards = [
      {
        buying: kospiStreaksQuery.data?.buying.status === "ok" ? kospiStreaksQuery.data.buying.value : null,
        selling: kospiStreaksQuery.data?.selling.status === "ok" ? kospiStreaksQuery.data.selling.value : null,
      },
      {
        buying: kosdaqStreaksQuery.data?.buying.status === "ok" ? kosdaqStreaksQuery.data.buying.value : null,
        selling: kosdaqStreaksQuery.data?.selling.status === "ok" ? kosdaqStreaksQuery.data.selling.value : null,
      },
    ];

    if (!quotesSettled && cachedSnapshot && cachedSnapshot.movers.length > 0) {
      const placeholderCoversAll =
        quotesQuery.data !== undefined && candidates.every((code) => quoteMap.has(code));
      if (!placeholderCoversAll) {
        const candidateSet = new Set(candidates);
        const cachedMatching = cachedSnapshot.movers.filter((item) => candidateSet.has(item.symbol));
        if (cachedMatching.length > 0) {
          return cachedMatching.map((item) => {
            const prevQuote = quoteMap.get(item.symbol);
            if (prevQuote === undefined) return item;
            return {
              ...item,
              price: prevQuote.price,
              changeRate: prevQuote.changeRate,
              direction: toneOf(prevQuote.changeRate),
            };
          });
        }
      }
    }

    return rankHomeMovers({
      symbols: candidates,
      symbolNames,
      quotes: quoteMap,
      microRows: microMap,
      whaleSummaries: whaleBook.getSnapshot().summaries,
      brokerBook,
      streakBoards,
      limit: Math.max(HOME_MOVER_LIMIT, candidates.length),
    });
  }, [
    candidates,
    watchlistLoaded,
    cachedSnapshot,
    symbolNames,
    quotesSettled,
    quotesQuery.data,
    quoteMap,
    microQuery.data,
    proQuery.data,
    kospiStreaksQuery.data,
    kosdaqStreaksQuery.data,
  ]);

  const rankedMovers = useMemo(
    () => allRankedMovers.slice(0, HOME_MOVER_LIMIT),
    [allRankedMovers],
  );

  const topMoverSymbols = useMemo(
    () => rankedMovers.map((item) => item.symbol).slice(0, HOME_MOVER_LIMIT),
    [rankedMovers],
  );

  const liveQuoteSymbols = useMemo(() => {
    const budget = Math.max(0, HOME_MAX_LIVE_SUBSCRIPTIONS - HOME_INDEX_SYMBOLS.length);
    const seen = new Set<SymbolCode>();
    const combined: SymbolCode[] = [];
    for (const sym of watchPreviewSymbols) {
      if (seen.has(sym) || combined.length >= budget) continue;
      seen.add(sym);
      combined.push(sym);
    }
    for (const sym of topMoverSymbols) {
      if (seen.has(sym) || combined.length >= budget) continue;
      seen.add(sym);
      combined.push(sym);
    }
    return combined;
  }, [watchPreviewSymbols, topMoverSymbols]);

  const liveQuoteKey = liveQuoteSymbols.join(",");
  const [liveQuotes, setLiveQuotes] = useState<ReadonlyMap<SymbolCode, Quote>>(() => new Map());

  useEffect(() => {
    if (!liveActive || liveQuoteKey === "") return;
    const leased = liveQuoteKey.split(",");
    const release = quoteBook.lease(leased);

    let dirty = false;
    let rafId = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let lastFlushAt = 0;

    const flush = () => {
      rafId = 0;
      if (!dirty) return;
      dirty = false;
      lastFlushAt = performance.now();
      setLiveQuotes((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const sym of leased) {
          const incoming = quoteBook.get(sym).quote;
          if (incoming !== undefined && prev.get(sym) !== incoming) {
            next.set(sym, incoming);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    const scheduleRaf = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(flush);
    };

    const markDirty = () => {
      dirty = true;
      const elapsed = performance.now() - lastFlushAt;
      if (elapsed >= LIVE_QUOTE_THROTTLE_MS) {
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        scheduleRaf();
        return;
      }
      if (timerId === null) {
        timerId = setTimeout(() => {
          timerId = null;
          scheduleRaf();
        }, LIVE_QUOTE_THROTTLE_MS - elapsed);
      }
    };

    const unsubs = leased.map((sym) => quoteBook.subscribe(sym, markDirty));
    markDirty();

    return () => {
      release();
      for (const unsub of unsubs) unsub();
      if (timerId !== null) clearTimeout(timerId);
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [liveActive, liveQuoteKey]);

  const moverBySymbol = useMemo(() => {
    const map = new Map<SymbolCode, HomeMoverCardModel>();
    for (const item of cachedSnapshot?.movers ?? EMPTY_MOVERS) {
      map.set(item.symbol, item);
    }
    for (const item of allRankedMovers) {
      map.set(item.symbol, item);
    }
    return map;
  }, [cachedSnapshot, allRankedMovers]);

  const watchPreview = useMemo<readonly HomeWatchPreviewRow[]>(() => {
    if (!showWatchCard) return [];
    return watchPreviewSymbols.map((code) => {
      const liveQuote = liveQuotes.get(code);
      const fetchedQuote = quoteMap.get(code);
      const quote = liveQuote ?? fetchedQuote ?? null;
      const mover = moverBySymbol.get(code);
      const price = quote?.price ?? mover?.price ?? null;
      const changeRate = quote?.changeRate ?? mover?.changeRate ?? null;
      const signalText = mover ? formatMoverSignalBadge(mover.axes, mover.crossConfirmed) : null;
      return {
        symbol: code,
        name: symbolNames.get(code) ?? code,
        kind: symbolKinds.get(code),
        quote,
        tradedMillionWon: quote?.tradedMillionWon ?? null,
        signalText,
        price,
        changeRate,
        direction: changeRate !== null ? toneOf(changeRate) : "flat",
        crossConfirmed: mover?.crossConfirmed ?? false,
      };
    });
  }, [showWatchCard, watchPreviewSymbols, liveQuotes, quoteMap, moverBySymbol, symbolNames, symbolKinds]);

  const movers = useMemo(
    () =>
      rankedMovers.map((item) => {
        const liveQuote = liveQuotes.get(item.symbol);
        const traded = isExpectedQuote(liveQuote) ? tradedQuoteOf(quoteBook.get(item.symbol)) : liveQuote;
        if (traded === undefined) return item;
        return {
          ...item,
          price: traded.price,
          changeRate: traded.changeRate,
          direction: toneOf(traded.changeRate),
        };
      }),
    [rankedMovers, liveQuotes],
  );

  const indices = useMemo(
    () =>
      buildIndexCards({
        kospiCard: kospiIndexQuery.data,
        kosdaqCard: kosdaqIndexQuery.data,
        intradaySeries: intraday.series,
        cached: cachedSnapshot?.indices,
      }),
    [kospiIndexQuery.data, kosdaqIndexQuery.data, intraday.series, cachedSnapshot],
  );

  const activeIndexCard =
    selectedIndex === "kospi" ? kospiIndexQuery.data : kosdaqIndexQuery.data;

  const marketContext = useMemo(
    () =>
      resolveMarketContext(
        activeIndexCard ?? kospiIndexQuery.data,
        flowQuery.data,
        cachedSnapshot !== null
          ? { receivedAt: cachedSnapshot.receivedAt, phase: cachedSnapshot.phase }
          : undefined,
      ),
    [activeIndexCard, kospiIndexQuery.data, flowQuery.data, cachedSnapshot],
  );

  const subjects = useMemo(
    () =>
      buildSubjectFlowRows(
        activeIndexCard,
        flowQuery.data,
        selectedIndex === "kospi" ? cachedSnapshot?.subjects : undefined,
      ),
    [activeIndexCard, flowQuery.data, selectedIndex, cachedSnapshot],
  );

  const sectorTiles = useMemo(
    () => buildSectorTiles(sectorsQuery.data, cachedSnapshot?.sectorTiles),
    [sectorsQuery.data, cachedSnapshot],
  );

  const connectionBadge = useMemo(
    () =>
      resolveConnectionBadge({
        connection,
        link,
        phase: marketContext.phase,
      }),
    [connection, link, marketContext.phase],
  );

  const hasLiveIndex =
    kospiIndexQuery.data !== undefined || kosdaqIndexQuery.data !== undefined;

  const hasLiveData =
    hasLiveIndex
    || flowQuery.data !== undefined
    || sectorsQuery.data !== undefined
    || intraday.anyLoaded;

  const fromCache = !hasLiveIndex && cachedSnapshot !== null;

  const cachedMovers = cachedSnapshot?.movers ?? EMPTY_MOVERS;
  const moversReadyForSnapshot =
    candidates.length === 0
      ? watchlistLoaded
      : quotesSettled && !symbolInfosQuery.isPending;

  useEffect(() => {
    if (!liveGate || !hasLiveData) return;
    const existing = readHomeSnapshot();
    const persistedMovers = moversReadyForSnapshot
      ? movers
      : (existing?.movers ?? cachedMovers);
    const persistedSubjects =
      selectedIndex === "kospi"
        ? subjects
        : (existing?.subjects ?? cachedSnapshot?.subjects ?? subjects);
    writeHomeSnapshot({
      version: 1,
      savedAt: Date.now(),
      indices,
      receivedAt: marketContext.receivedAt,
      phase: marketContext.phase,
      subjects: persistedSubjects,
      movers: persistedMovers,
      sectorTiles,
    });
  }, [
    liveGate,
    hasLiveData,
    selectedIndex,
    indices,
    marketContext,
    subjects,
    movers,
    moversReadyForSnapshot,
    cachedMovers,
    cachedSnapshot,
    sectorTiles,
  ]);

  const lastResumeRef = useRef(resumeCount);
  const refetchAll = () => {
    if (connected && indexOn) {
      void kospiIndexQuery.refetch();
      void kosdaqIndexQuery.refetch();
      void proQuery.refetch();
    }
    if (connected && flowOn) void flowQuery.refetch();
    if (connected && sectorsOn) void sectorsQuery.refetch();
    if (connected && streaksOn) {
      void kospiStreaksQuery.refetch();
      void kosdaqStreaksQuery.refetch();
    }
    if (querySymbols.length > 0) {
      void quotesQuery.refetch();
    }
    if (candidates.length > 0) {
      void microQuery.refetch();
    }
  };
  const refetchAllRef = useRef(refetchAll);
  refetchAllRef.current = refetchAll;

  useEffect(() => {
    if (!liveActive || resumeCount <= lastResumeRef.current) return;
    lastResumeRef.current = resumeCount;
    refetchAllRef.current();
  }, [liveActive, resumeCount]);

  const liveSubscriptionCount = liveActive
    ? Math.min(HOME_MAX_LIVE_SUBSCRIPTIONS, HOME_INDEX_SYMBOLS.length + liveQuoteSymbols.length)
    : 0;

  const renderedRowCount =
    watchPreview.length + indices.length + subjects.length + sectorTiles.length;
  const hasWatchlistSymbols = candidates.length > 0;
  const watchlistLoading = !watchlistLoaded && cachedSnapshot === null;
  const sectorsLoading = sectorsQuery.isPending && sectorTiles.length === 0;

  return {
    connectionBadge,
    showWatchCard,
    watchListName: activeList.name,
    watchListCount,
    watchPreview,
    indices,
    receivedAt: marketContext.receivedAt,
    phase: marketContext.phase,
    subjects,
    movers,
    sectorTiles,
    hasWatchlistSymbols,
    watchlistLoading,
    sectorsLoading,
    fromCache,
    liveSubscriptionCount,
    renderedRowCount,
  };
}
