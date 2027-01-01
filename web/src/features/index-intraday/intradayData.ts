import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchBarsPage } from "../../api/bars";
import { retryDelay, shouldRetry } from "../../api/retry";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { IndexRange } from "../../api/generated/IndexRange";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import { quoteBook } from "../../stores/realtime";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useWindowVisible } from "../workspace/windowVisibility";
import {
  accumulateLiveQuote,
  buildFiveDaySeries,
  buildIntradaySeries,
  closesByDay,
  formatMonthDay,
  inSession,
  latestDays,
  type LiveMinuteBuckets,
  observationDay,
  type SeriesIntradayData,
} from "./percent";
import { DEFAULT_INDEX_RANGE, INDEX_SERIES_META, isIndexSeries } from "../../layout/windows/indexSeries";

export const STOCK_LINE = "stock";
export type LineId = IndexSeries | typeof STOCK_LINE;

interface Line {
  readonly id: LineId;
  readonly key: string;
  readonly symbol: SymbolCode;
  readonly venue: Venue | null;
}

type ByLine<T> = Readonly<Record<string, T | undefined>>;

const BAR_PERIOD: Readonly<Record<IndexRange, Period>> = { today: "1m", fiveDays: "5m" };

interface LoadedPages {
  readonly bars: BarsPage;
  readonly daily: BarsPage | null;
}

interface SeriesLoadState {
  readonly loading: boolean;
  readonly pages: LoadedPages | null;
  readonly error: string | null;
}

export interface SeriesRuntime {
  readonly id: LineId;
  readonly loading: boolean;
  readonly error: string | null;
  readonly data: SeriesIntradayData | null;
}

export interface IntradayFeedResult {
  readonly series: Readonly<Partial<Record<LineId, SeriesRuntime>>>;
  readonly days: readonly number[] | null;
  readonly anyLoaded: boolean;
  readonly initialLoading: boolean;
  readonly allFailed: boolean;
  readonly firstError: string | null;
  readonly priorDayLabel: string | null;
  retrySeries(id: LineId): void;
  retryAll(): void;
}

const SKELETON_DELAY_MS = 400;

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "자료를 받지 못했습니다";
}

function without<T>(map: ByLine<T>, active: ReadonlySet<string>): ByLine<T> {
  const kept = Object.entries(map).filter(([key]) => active.has(key));
  return kept.length === Object.keys(map).length ? map : Object.fromEntries(kept);
}

export function useIntradaySeries(
  selectedSeries: readonly IndexSeries[],
  stock: SymbolCode | null = null,
  range: IndexRange = DEFAULT_INDEX_RANGE,
): IntradayFeedResult {
  const selectedKey = selectedSeries
    .filter((id) => INDEX_SERIES_META[id].available && INDEX_SERIES_META[id].symbol !== null)
    .join(",");
  const lines = useMemo<readonly Line[]>(() => {
    const period = BAR_PERIOD[range];
    const indexes = selectedKey.split(",").filter(isIndexSeries).flatMap((id): Line[] => {
      const { symbol } = INDEX_SERIES_META[id];
      return symbol === null ? [] : [{ id, key: `${symbol}|${period}`, symbol, venue: null }];
    });
    return stock === null ? indexes : [...indexes, { id: STOCK_LINE, key: `${stock}|${period}`, symbol: stock, venue: "krx" }];
  }, [selectedKey, stock, range]);

  const visible = useWindowVisible();
  const [loads, setLoads] = useState<ByLine<SeriesLoadState>>({});
  const [retrySeq, setRetrySeq] = useState<ByLine<number>>({});
  const [liveBuckets, setLiveBuckets] = useState<ByLine<LiveMinuteBuckets>>({});
  const [skeletonReady, setSkeletonReady] = useState(false);

  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);

  const loadsRef = useRef(loads);
  loadsRef.current = loads;
  const liveAccumRef = useRef<Record<string, LiveMinuteBuckets | undefined>>({});
  const fetchedSeqRef = useRef<Record<string, number | undefined>>({});
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const retryTimersRef = useRef<Map<string, number>>(new Map());
  const autoRetriesRef = useRef<Record<string, number | undefined>>({});

  const cancelAutoRetry = useCallback((id: string) => {
    const timer = retryTimersRef.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    retryTimersRef.current.delete(id);
    delete autoRetriesRef.current[id];
  }, []);

  const retryLine = useCallback((key: string) => {
    setRetrySeq((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
  }, []);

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
      for (const key of [...retryTimersRef.current.keys()]) cancelAutoRetry(key);
      autoRetriesRef.current = {};
      fetchedSeqRef.current = {};
      setLoads((prev) => {
        let changed = false;
        const next: Record<string, SeriesLoadState | undefined> = { ...prev };
        for (const [key, entry] of Object.entries(prev)) {
          if (entry?.loading) {
            next[key] = { ...entry, loading: false };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      return;
    }

    const activeSet = new Set(lines.map((line) => line.key));
    for (const key of [...retryTimersRef.current.keys()]) {
      if (!activeSet.has(key)) cancelAutoRetry(key);
    }
    for (const [key, controller] of controllersRef.current) {
      if (!activeSet.has(key)) {
        controller.abort();
        controllersRef.current.delete(key);
      }
    }
    for (const key of Object.keys(fetchedSeqRef.current)) {
      if (!activeSet.has(key)) delete fetchedSeqRef.current[key];
    }
    for (const key of Object.keys(liveAccumRef.current)) {
      if (!activeSet.has(key)) delete liveAccumRef.current[key];
    }
    setLoads((prev) => without(prev, activeSet));
    setLiveBuckets((prev) => without(prev, activeSet));

    for (const { key, symbol, venue } of lines) {
      const existing = loadsRef.current[key];
      const seq = retrySeq[key] ?? 0;
      const lastSeq = fetchedSeqRef.current[key];
      const inFlight = controllersRef.current.has(key) || retryTimersRef.current.has(key);
      const settled = lastSeq !== undefined && existing !== undefined && !existing.loading && (existing.pages !== null || existing.error !== null);
      if ((settled || inFlight) && lastSeq === seq) continue;

      controllersRef.current.get(key)?.abort();
      const timer = retryTimersRef.current.get(key);
      if (timer !== undefined) window.clearTimeout(timer);
      retryTimersRef.current.delete(key);
      fetchedSeqRef.current[key] = seq;

      const controller = new AbortController();
      controllersRef.current.set(key, controller);
      setLoads((prev) => ({
        ...prev,
        [key]: {
          loading: true,
          pages: prev[key]?.pages ?? null,
          error: null,
        },
      }));

      void Promise.all([
        fetchBarsPage({ symbol, venue, period: BAR_PERIOD[range], limit: 500, ...(venue === null ? {} : { regularHours: true }) }, controller.signal),
        fetchBarsPage({ symbol, venue, period: "D", limit: 10 }, controller.signal),
      ]).then(
        ([bars, daily]) => {
          if (controllersRef.current.get(key) === controller) {
            controllersRef.current.delete(key);
          }
          if (controller.signal.aborted) return;
          delete autoRetriesRef.current[key];
          setLoads((prev) => ({
            ...prev,
            [key]: { loading: false, pages: { bars, daily }, error: null },
          }));
        },
        (error: unknown) => {
          if (controllersRef.current.get(key) === controller) {
            controllersRef.current.delete(key);
          }
          if (controller.signal.aborted) return;
          const attempt = autoRetriesRef.current[key] ?? 0;
          if (shouldRetry(attempt, error)) {
            autoRetriesRef.current[key] = attempt + 1;
            retryTimersRef.current.set(key, window.setTimeout(() => {
              retryTimersRef.current.delete(key);
              setRetrySeq((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
            }, retryDelay(attempt, error)));
            return;
          }
          delete autoRetriesRef.current[key];
          setLoads((prev) => ({
            ...prev,
            [key]: {
              loading: false,
              pages: prev[key]?.pages ?? null,
              error: errorText(error),
            },
          }));
        },
      );
    }
  }, [visible, lines, range, retrySeq, cancelAutoRetry]);

  useEffect(() => {
    if (!visible || lines.length === 0) return;
    const release = quoteBook.lease(lines.map((line) => line.symbol));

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

    const record = ({ id, key, symbol }: Line) => {
      const { quote } = quoteBook.get(symbol);
      if (id === STOCK_LINE && quote && !inSession(quote.t)) return;
      const prev = liveAccumRef.current[key];
      const next = accumulateLiveQuote(prev, quote);
      if (next !== prev) {
        if (range === "fiveDays" && prev && next && next.day > prev.day) retryLine(key);
        liveAccumRef.current[key] = next;
        dirty = true;
        scheduleFlush();
      }
    };

    const unsubs = lines.map((line) => quoteBook.subscribe(line.symbol, () => record(line)));
    for (const line of lines) record(line);

    return () => {
      release();
      for (const unsub of unsubs) unsub();
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [visible, lines, range, retryLine]);

  const { series, days } = useMemo(() => {
    const received = lines.flatMap((line) => {
      const pages = loads[line.key]?.pages;
      return pages ? [{ id: line.id, pages, live: liveBuckets[line.key] ?? null }] : [];
    });
    const data: Partial<Record<LineId, SeriesIntradayData | null>> = {};
    let days: readonly number[] | null = null;
    if (range === "fiveDays") {
      const closes = received.map(({ id, pages, live }) => ({ id, daily: pages.daily, byDay: closesByDay(pages.bars, live) }));
      const shownDays = latestDays(closes.map(({ byDay }) => byDay));
      for (const { id, daily, byDay } of closes) data[id] = buildFiveDaySeries(byDay, daily, shownDays);
      days = shownDays;
    } else {
      for (const { id, pages, live } of received) data[id] = buildIntradaySeries(pages.bars, pages.daily, live);
    }
    const map: Partial<Record<LineId, SeriesRuntime>> = {};
    for (const { id, key } of lines) {
      const load = loads[key];
      map[id] = { id, loading: load ? load.loading : true, error: load?.error ?? null, data: data[id] ?? null };
    }
    return { series: map, days };
  }, [lines, loads, liveBuckets, range]);

  const anyLoaded = useMemo(
    () => lines.some(({ id }) => series[id]?.data !== null && series[id]?.data !== undefined),
    [lines, series],
  );
  const anyLoading = useMemo(
    () => lines.some(({ id }) => series[id]?.loading === true),
    [lines, series],
  );
  const allFailed = useMemo(
    () => lines.length > 0 && !anyLoaded && !anyLoading && lines.every(({ id }) => series[id]?.error !== null),
    [lines, anyLoaded, anyLoading, series],
  );
  const firstError = useMemo(() => {
    for (const { id } of lines) {
      const err = series[id]?.error;
      if (err) return err;
    }
    return null;
  }, [lines, series]);

  const waitingInitial = visible && lines.length > 0 && !anyLoaded && anyLoading;
  useEffect(() => {
    if (!waitingInitial) {
      setSkeletonReady(false);
      return;
    }
    const timer = window.setTimeout(() => setSkeletonReady(true), SKELETON_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [waitingInitial]);

  const priorDayLabel = useMemo(() => {
    if (days !== null) return null;
    let maxDay = Number.NEGATIVE_INFINITY;
    for (const { id } of lines) {
      const d = series[id]?.data?.day;
      if (d !== undefined && d > maxDay) maxDay = d;
    }
    if (!Number.isFinite(maxDay)) return null;
    const todayObs = observationDay(serverNow(serverTimeOrigin));
    return maxDay < todayObs ? formatMonthDay(maxDay) : null;
  }, [lines, days, series, serverTimeOrigin]);

  const retrySeries = useCallback((id: LineId) => {
    const line = lines.find((candidate) => candidate.id === id);
    if (line) retryLine(line.key);
  }, [lines, retryLine]);

  const retryAll = useCallback(() => {
    setRetrySeq((prev) => {
      const next = { ...prev };
      for (const { key } of lines) {
        next[key] = (prev[key] ?? 0) + 1;
      }
      return next;
    });
  }, [lines]);

  return {
    series,
    days,
    anyLoaded,
    initialLoading: waitingInitial && skeletonReady,
    allFailed,
    firstError,
    priorDayLabel,
    retrySeries,
    retryAll,
  };
}
