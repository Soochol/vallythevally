import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchBarsPage } from "../../api/bars";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { quoteBook, useRealtimeStore } from "../../stores/realtime";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { buildIntradaySeries, formatMonthDay, observationDay, type SeriesIntradayData } from "./percent";
import { INDEX_SERIES_META, isIndexSeries } from "./series";

interface LoadedPages {
  readonly minute: BarsPage;
  readonly daily: BarsPage | null;
}

interface SeriesLoadState {
  readonly loading: boolean;
  readonly pages: LoadedPages | null;
  readonly error: string | null;
}

export interface SeriesRuntime {
  readonly id: IndexSeries;
  readonly loading: boolean;
  readonly error: string | null;
  readonly data: SeriesIntradayData | null;
}

export interface IntradayFeedResult {
  readonly series: Readonly<Partial<Record<IndexSeries, SeriesRuntime>>>;
  readonly anyLoaded: boolean;
  readonly initialLoading: boolean;
  readonly allFailed: boolean;
  readonly firstError: string | null;
  readonly priorDayLabel: string | null;
  readonly liveConnected: boolean;
  readonly paused: boolean;
  togglePaused(): void;
  retrySeries(id: IndexSeries): void;
  retryAll(): void;
}

const SKELETON_DELAY_MS = 400;

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "자료를 받지 못했습니다";
}

export function useIntradaySeries(selectedSeries: readonly IndexSeries[]): IntradayFeedResult {
  const selectedKey = selectedSeries
    .filter((id) => INDEX_SERIES_META[id].available && INDEX_SERIES_META[id].symbol !== null)
    .join(",");
  const availableSelected = useMemo<readonly IndexSeries[]>(
    () => (selectedKey === "" ? [] : selectedKey.split(",").filter(isIndexSeries)),
    [selectedKey],
  );

  const [paused, setPaused] = useState(false);
  const [loads, setLoads] = useState<Partial<Record<IndexSeries, SeriesLoadState>>>({});
  const [retrySeq, setRetrySeq] = useState<Partial<Record<IndexSeries, number>>>({});
  const [quotes, setQuotes] = useState<Partial<Record<IndexSeries, Quote>>>({});
  const [skeletonReady, setSkeletonReady] = useState(false);

  const connection = useRealtimeStore((s) => s.connection);
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const liveConnected = connection.socket === "open" && connection.status.realtime === "live";

  const loadsRef = useRef(loads);
  loadsRef.current = loads;
  const fetchedSeqRef = useRef<Partial<Record<IndexSeries, number>>>({});
  const controllersRef = useRef<Map<IndexSeries, AbortController>>(new Map());

  const activeSymbols = useMemo(() => {
    const out: SymbolCode[] = [];
    for (const id of availableSelected) {
      const sym = INDEX_SERIES_META[id].symbol;
      if (sym !== null) out.push(sym);
    }
    return out;
  }, [availableSelected]);

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    const activeSet = new Set(availableSelected);
    for (const [id, controller] of controllersRef.current) {
      if (!activeSet.has(id)) {
        controller.abort();
        controllersRef.current.delete(id);
        delete fetchedSeqRef.current[id];
        setLoads((prev) => {
          const current = prev[id];
          if (!current || !current.loading) return prev;
          return { ...prev, [id]: { ...current, loading: false } };
        });
      }
    }

    for (const id of availableSelected) {
      const symbol = INDEX_SERIES_META[id].symbol;
      if (symbol === null) continue;
      const existing = loadsRef.current[id];
      const seq = retrySeq[id] ?? 0;
      const lastSeq = fetchedSeqRef.current[id];
      const inFlight = controllersRef.current.has(id);
      const settled = existing !== undefined && !existing.loading && (existing.pages !== null || existing.error !== null);
      if ((settled || inFlight) && lastSeq === seq) continue;

      controllersRef.current.get(id)?.abort();
      fetchedSeqRef.current[id] = seq;

      const controller = new AbortController();
      controllersRef.current.set(id, controller);
      setLoads((prev) => ({
        ...prev,
        [id]: {
          loading: true,
          pages: prev[id]?.pages ?? null,
          error: null,
        },
      }));

      void Promise.all([
        fetchBarsPage({ symbol, venue: null, period: "1m", limit: 500 }, controller.signal),
        fetchBarsPage({ symbol, venue: null, period: "D", limit: 10 }, controller.signal),
      ]).then(
        ([minute, daily]) => {
          if (controllersRef.current.get(id) === controller) {
            controllersRef.current.delete(id);
          }
          if (controller.signal.aborted) return;
          setLoads((prev) => ({
            ...prev,
            [id]: { loading: false, pages: { minute, daily }, error: null },
          }));
        },
        (error: unknown) => {
          if (controllersRef.current.get(id) === controller) {
            controllersRef.current.delete(id);
          }
          if (controller.signal.aborted) return;
          setLoads((prev) => ({
            ...prev,
            [id]: {
              loading: false,
              pages: prev[id]?.pages ?? null,
              error: errorText(error),
            },
          }));
        },
      );
    }
  }, [availableSelected, retrySeq]);

  useEffect(() => {
    if (paused || activeSymbols.length === 0) return;
    const release = quoteBook.lease(activeSymbols);

    let rafId = 0;
    const flush = () => {
      rafId = 0;
      setQuotes((prev) => {
        let changed = false;
        const next: Partial<Record<IndexSeries, Quote>> = { ...prev };
        for (const id of availableSelected) {
          const sym = INDEX_SERIES_META[id].symbol;
          if (sym === null) continue;
          const q = quoteBook.get(sym).quote;
          if (q && q !== prev[id]) {
            next[id] = q;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    const scheduleFlush = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(flush);
    };

    const unsubs = availableSelected.flatMap((id) => {
      const sym = INDEX_SERIES_META[id].symbol;
      if (sym === null) return [];
      return [quoteBook.subscribe(sym, scheduleFlush)];
    });
    scheduleFlush();

    return () => {
      release();
      for (const unsub of unsubs) unsub();
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [paused, availableSelected, activeSymbols]);

  const series = useMemo(() => {
    const map: Partial<Record<IndexSeries, SeriesRuntime>> = {};
    for (const id of availableSelected) {
      const load = loads[id];
      const liveQuote = paused ? null : quotes[id] ?? null;
      const data = load?.pages ? buildIntradaySeries(load.pages.minute, load.pages.daily, liveQuote) : null;
      map[id] = {
        id,
        loading: load ? load.loading : true,
        error: load?.error ?? null,
        data,
      };
    }
    return map;
  }, [availableSelected, loads, quotes, paused]);

  const anyLoaded = useMemo(
    () => availableSelected.some((id) => series[id]?.data !== null && series[id]?.data !== undefined),
    [availableSelected, series],
  );
  const anyLoading = useMemo(
    () => availableSelected.some((id) => series[id]?.loading === true),
    [availableSelected, series],
  );
  const allFailed = useMemo(
    () => availableSelected.length > 0 && !anyLoaded && !anyLoading && availableSelected.every((id) => series[id]?.error !== null),
    [availableSelected, anyLoaded, anyLoading, series],
  );
  const firstError = useMemo(() => {
    for (const id of availableSelected) {
      const err = series[id]?.error;
      if (err) return err;
    }
    return null;
  }, [availableSelected, series]);

  const waitingInitial = availableSelected.length > 0 && !anyLoaded && anyLoading;
  useEffect(() => {
    if (!waitingInitial) {
      setSkeletonReady(false);
      return;
    }
    const timer = window.setTimeout(() => setSkeletonReady(true), SKELETON_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [waitingInitial]);

  const priorDayLabel = useMemo(() => {
    let maxDay = Number.NEGATIVE_INFINITY;
    for (const id of availableSelected) {
      const d = series[id]?.data?.day;
      if (d !== undefined && d > maxDay) maxDay = d;
    }
    if (!Number.isFinite(maxDay)) return null;
    const todayObs = observationDay(serverNow(serverTimeOrigin));
    return maxDay < todayObs ? formatMonthDay(maxDay) : null;
  }, [availableSelected, series, serverTimeOrigin]);

  const retrySeries = useCallback((id: IndexSeries) => {
    setRetrySeq((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  }, []);

  const retryAll = useCallback(() => {
    setRetrySeq((prev) => {
      const next = { ...prev };
      for (const id of availableSelected) {
        next[id] = (prev[id] ?? 0) + 1;
      }
      return next;
    });
  }, [availableSelected]);

  const togglePaused = useCallback(() => {
    setPaused((prev) => !prev);
  }, []);

  return {
    series,
    anyLoaded,
    initialLoading: waitingInitial && skeletonReady,
    allFailed,
    firstError,
    priorDayLabel,
    liveConnected,
    paused,
    togglePaused,
    retrySeries,
    retryAll,
  };
}
