import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchBarsPage } from "../../api/bars";
import { retryDelay, shouldRetry } from "../../api/retry";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { quoteBook } from "../../stores/realtime";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useWindowVisible } from "../workspace/windowVisibility";
import { accumulateLiveQuote, buildIntradaySeries, formatMonthDay, observationDay, type LiveMinuteBuckets, type SeriesIntradayData } from "./percent";
import { INDEX_SERIES_META, isIndexSeries } from "../../layout/windows/indexSeries";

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

  const visible = useWindowVisible();
  const [loads, setLoads] = useState<Partial<Record<IndexSeries, SeriesLoadState>>>({});
  const [retrySeq, setRetrySeq] = useState<Partial<Record<IndexSeries, number>>>({});
  const [liveBuckets, setLiveBuckets] = useState<Partial<Record<IndexSeries, LiveMinuteBuckets>>>({});
  const [skeletonReady, setSkeletonReady] = useState(false);

  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);

  const loadsRef = useRef(loads);
  loadsRef.current = loads;
  const liveAccumRef = useRef<Partial<Record<IndexSeries, LiveMinuteBuckets>>>({});
  const fetchedSeqRef = useRef<Partial<Record<IndexSeries, number>>>({});
  const controllersRef = useRef<Map<IndexSeries, AbortController>>(new Map());
  const retryTimersRef = useRef<Map<IndexSeries, number>>(new Map());
  const autoRetriesRef = useRef<Partial<Record<IndexSeries, number>>>({});

  const cancelAutoRetry = useCallback((id: IndexSeries) => {
    const timer = retryTimersRef.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    retryTimersRef.current.delete(id);
    delete autoRetriesRef.current[id];
  }, []);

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
    const retryTimers = retryTimersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      for (const timer of retryTimers.values()) window.clearTimeout(timer);
      retryTimers.clear();
    };
  }, []);

  useEffect(() => {
    if (!visible) {
      for (const controller of controllersRef.current.values()) controller.abort();
      controllersRef.current.clear();
      for (const id of [...retryTimersRef.current.keys()]) cancelAutoRetry(id);
      autoRetriesRef.current = {};
      fetchedSeqRef.current = {};
      setLoads((prev) => {
        let changed = false;
        const next: Partial<Record<IndexSeries, SeriesLoadState>> = { ...prev };
        for (const [id, entry] of Object.entries(prev) as [IndexSeries, SeriesLoadState | undefined][]) {
          if (entry?.loading) {
            next[id] = { ...entry, loading: false };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      return;
    }

    const activeSet = new Set(availableSelected);
    for (const id of [...retryTimersRef.current.keys()]) {
      if (!activeSet.has(id)) cancelAutoRetry(id);
    }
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
    for (const id of Object.keys(liveAccumRef.current) as IndexSeries[]) {
      if (!activeSet.has(id)) delete liveAccumRef.current[id];
    }

    for (const id of availableSelected) {
      const symbol = INDEX_SERIES_META[id].symbol;
      if (symbol === null) continue;
      const existing = loadsRef.current[id];
      const seq = retrySeq[id] ?? 0;
      const lastSeq = fetchedSeqRef.current[id];
      const inFlight = controllersRef.current.has(id) || retryTimersRef.current.has(id);
      const settled = existing !== undefined && !existing.loading && (existing.pages !== null || existing.error !== null);
      if ((settled || inFlight) && lastSeq === seq) continue;

      controllersRef.current.get(id)?.abort();
      const timer = retryTimersRef.current.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      retryTimersRef.current.delete(id);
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
          delete autoRetriesRef.current[id];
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
          const attempt = autoRetriesRef.current[id] ?? 0;
          if (shouldRetry(attempt, error)) {
            autoRetriesRef.current[id] = attempt + 1;
            retryTimersRef.current.set(id, window.setTimeout(() => {
              retryTimersRef.current.delete(id);
              setRetrySeq((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
            }, retryDelay(attempt, error)));
            return;
          }
          delete autoRetriesRef.current[id];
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
  }, [visible, availableSelected, retrySeq, cancelAutoRetry]);

  useEffect(() => {
    if (!visible || activeSymbols.length === 0) return;
    const release = quoteBook.lease(activeSymbols);

    let rafId = 0;
    let dirty = false;

    const flush = () => {
      rafId = 0;
      if (!dirty) return;
      dirty = false;
      setLiveBuckets({ ...liveAccumRef.current });
    };

    const scheduleFlush = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(flush);
    };

    const record = (id: IndexSeries, sym: SymbolCode) => {
      const prev = liveAccumRef.current[id];
      const next = accumulateLiveQuote(prev, quoteBook.get(sym).quote);
      if (next !== prev) {
        liveAccumRef.current[id] = next;
        dirty = true;
        scheduleFlush();
      }
    };

    const unsubs = availableSelected.flatMap((id) => {
      const sym = INDEX_SERIES_META[id].symbol;
      if (sym === null) return [];
      return [quoteBook.subscribe(sym, () => record(id, sym))];
    });
    for (const id of availableSelected) {
      const sym = INDEX_SERIES_META[id].symbol;
      if (sym !== null) record(id, sym);
    }

    return () => {
      release();
      for (const unsub of unsubs) unsub();
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [visible, availableSelected, activeSymbols]);

  const series = useMemo(() => {
    const map: Partial<Record<IndexSeries, SeriesRuntime>> = {};
    for (const id of availableSelected) {
      const load = loads[id];
      const data = load?.pages ? buildIntradaySeries(load.pages.minute, load.pages.daily, liveBuckets[id] ?? null) : null;
      map[id] = {
        id,
        loading: load ? load.loading : true,
        error: load?.error ?? null,
        data,
      };
    }
    return map;
  }, [availableSelected, loads, liveBuckets]);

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

  const waitingInitial = visible && availableSelected.length > 0 && !anyLoaded && anyLoading;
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

  return {
    series,
    anyLoaded,
    initialLoading: waitingInitial && skeletonReady,
    allFailed,
    firstError,
    priorDayLabel,
    retrySeries,
    retryAll,
  };
}
