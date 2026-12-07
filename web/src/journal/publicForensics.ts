import type { QueryClient } from "@tanstack/react-query";
import { fetchBarsPage, fetchJumpPage } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { MicroEvent } from "../api/generated/MicroEvent";
import type { ProgramSeriesPoint } from "../api/generated/ProgramSeriesPoint";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { SymbolKind } from "../api/generated/SymbolKind";
import type { TradingExecution } from "../api/generated/TradingExecution";
import { ApiRequestError, getJson } from "../api/http";
import { fetchMicroEvents } from "../api/microEvents";
import { fetchProgramSeries } from "../api/microSeries";
import { browserForensicsClient, type ForensicsClient } from "./forensicsClient";
import type {
  ForensicsBarInput,
  ForensicsDayInput,
  ForensicsMicroEventInput,
  ForensicsProgramRowInput,
  ForensicsSymbolSeriesInput,
} from "./forensicsProtocol";

const MARKET_CONCURRENCY = 4;
const MARKET_STALE_MS = 10 * 60 * 1000;
const DAY_SECS = 86_400;
const KST_OFFSET_MS = 9 * 3_600_000;
const BARS_PAGE_LIMIT = 1000;
const MAX_BARS_PAGES = 8;

export interface SymbolMarketFetcher {
  fetchBars(code: string, isoDate: string, signal?: AbortSignal): Promise<readonly Bar[]>;
  fetchProgram(code: string, fromSec: number, toSec: number, signal?: AbortSignal): Promise<readonly ProgramSeriesPoint[]>;
  fetchMicro(code: string, compactDate: string, signal?: AbortSignal): Promise<readonly MicroEvent[]>;
  fetchSymbolKind?(code: string, signal?: AbortSignal): Promise<SymbolKind | undefined>;
}

export interface PublicForensicsDeps {
  readonly fetcher: SymbolMarketFetcher;
  readonly client: ForensicsClient;
  readonly queryClient?: QueryClient;
}

export function compactKstDate(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 8);
}

export function isoKstDate(raw: string): string {
  const compact = compactKstDate(raw);
  if (!/^\d{8}$/.test(compact)) return "";
  return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
}

function currentKstIso(): string {
  return new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function kstDayBoundsSec(compactDate: string): readonly [number, number] | null {
  if (!/^\d{8}$/.test(compactDate)) return null;
  const iso = `${compactDate.slice(0, 4)}-${compactDate.slice(4, 6)}-${compactDate.slice(6, 8)}`;
  const startMs = Date.parse(`${iso}T00:00:00+09:00`);
  if (!Number.isFinite(startMs)) return null;
  const startSec = Math.floor(startMs / 1000);
  return [startSec, startSec + DAY_SECS];
}

export function normalizeForensicsBars(bars: readonly Bar[], startSec: number, endSec: number): ForensicsBarInput[] {
  return bars
    .filter(
      (bar) =>
        Number.isFinite(bar.t) &&
        Number.isFinite(bar.o) &&
        Number.isFinite(bar.h) &&
        Number.isFinite(bar.l) &&
        Number.isFinite(bar.c) &&
        Number.isFinite(bar.v) &&
        bar.t >= startSec &&
        bar.t < endSec,
    )
    .map((bar) => ({
      t: bar.t,
      open: bar.o,
      high: bar.h,
      low: bar.l,
      close: bar.c,
      volume: bar.v,
    }))
    .sort((a, b) => a.t - b.t);
}

export function normalizeProgramRows(points: readonly ProgramSeriesPoint[], startSec: number, endSec: number): ForensicsProgramRowInput[] {
  const ordered = points
    .filter(
      (point) =>
        Number.isFinite(point.t) &&
        Number.isFinite(point.netBuyAmountMillionWon) &&
        point.t >= startSec &&
        point.t < endSec,
    )
    .slice()
    .sort((a, b) => a.t - b.t);
  let prev = 0;
  return ordered.map((point, index) => {
    const net = Math.round(point.netBuyAmountMillionWon);
    const delta = index === 0 ? 0 : net - prev;
    prev = net;
    return {
      recvMs: point.t * 1000,
      secs: point.t - startSec,
      netBuyAmountMillionWon: net,
      netBuyAmountChangeMillionWon: delta,
    };
  });
}

export function normalizeMicroEvents(events: readonly MicroEvent[]): ForensicsMicroEventInput[] {
  const out: ForensicsMicroEventInput[] = [];
  for (const event of events) {
    if (event.kind !== "spoof_cancel" && event.kind !== "iceberg_absorb") continue;
    if (event.side !== "bid" && event.side !== "ask") continue;
    out.push({
      recvMs: event.recvMs,
      kind: event.kind,
      side: event.side,
      ratioBps: event.ratioBps,
    });
  }
  return out;
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await run(items[index]!);
      }
    }),
  );
  return results;
}

async function cachedRead<T>(
  queryClient: QueryClient | undefined,
  queryKey: readonly unknown[],
  fn: (signal?: AbortSignal) => Promise<T>,
  fallback: T,
  signal?: AbortSignal,
): Promise<T> {
  const run = async (innerSignal?: AbortSignal): Promise<T> => {
    try {
      return await fn(innerSignal);
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "not_found") {
        return fallback;
      }
      throw error;
    }
  };
  try {
    if (queryClient === undefined) return await run(signal);
    return await queryClient.fetchQuery({
      queryKey,
      queryFn: ({ signal: querySignal }) => run(querySignal),
      staleTime: MARKET_STALE_MS,
      retry: false,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return fallback;
  }
}

async function collectDayBars(
  startSec: number,
  loadPage: (before: number | undefined) => Promise<{ readonly bars: readonly Bar[]; readonly current?: Bar | null; readonly nextBefore: number | null }>,
): Promise<Bar[]> {
  const byTime = new Map<number, Bar>();
  let before: number | undefined;
  for (let pageIndex = 0; pageIndex < MAX_BARS_PAGES; pageIndex += 1) {
    const page = await loadPage(before);
    for (const bar of page.bars) byTime.set(bar.t, bar);
    if (page.current !== undefined && page.current !== null) byTime.set(page.current.t, page.current);
    const oldest = page.bars.reduce<number | null>((min, bar) => (min === null || bar.t < min ? bar.t : min), null);
    if (page.nextBefore === null || page.nextBefore === before) break;
    if (oldest !== null && oldest < startSec) break;
    before = page.nextBefore;
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

export function createDefaultMarketFetcher(todayKst: () => string = currentKstIso): SymbolMarketFetcher {
  return {
    async fetchBars(code, isoDate, signal) {
      const compact = compactKstDate(isoDate);
      const bounds = kstDayBoundsSec(compact);
      const startSec = bounds?.[0] ?? 0;
      const loadLatest = () =>
        collectDayBars(startSec, (before) =>
          fetchBarsPage({ symbol: code, venue: "combined", period: "1m", limit: BARS_PAGE_LIMIT, before }, signal),
        );
      if (isoDate >= todayKst()) {
        return loadLatest();
      }
      try {
        return await collectDayBars(startSec, (before) =>
          fetchJumpPage({ symbol: code, venue: "combined", period: "1m", date: isoDate, limit: BARS_PAGE_LIMIT, before }, signal),
        );
      } catch (error) {
        if (error instanceof ApiRequestError && error.code === "bad_request") {
          return loadLatest();
        }
        throw error;
      }
    },
    async fetchProgram(code, fromSec, toSec, signal) {
      const page = await fetchProgramSeries(code, "1m", { from: fromSec, to: toSec }, signal);
      return page.points;
    },
    async fetchMicro(code, compactDate, signal) {
      const page = await fetchMicroEvents(code, compactDate, signal);
      return page.events;
    },
    async fetchSymbolKind(code, signal) {
      const info = await getJson<SymbolInfo>(`/api/symbols/${encodeURIComponent(code)}`, signal);
      return info.kind;
    },
  };
}

export async function gatherForensicsDayInput(
  deps: Pick<PublicForensicsDeps, "fetcher" | "queryClient">,
  accountRef: string | null,
  rawDate: string,
  executions: readonly TradingExecution[],
  signal?: AbortSignal,
): Promise<ForensicsDayInput> {
  const date = compactKstDate(rawDate);
  const isoDate = isoKstDate(date);
  const bounds = kstDayBoundsSec(date);
  const fills = executions.map((ex) => ({
    orderNo: ex.orderNo,
    code: ex.code,
    name: ex.name,
    side: ex.side,
    quantity: ex.quantity,
    price: ex.price,
    time: ex.time,
  }));

  if (bounds === null || isoDate === "" || fills.length === 0) {
    return { date, account: accountRef, fills, symbols: {} };
  }

  const [startSec, endSec] = bounds;
  const uniqueCodes = [...new Set(fills.map((fill) => fill.code))];

  const seriesList = await mapConcurrent(uniqueCodes, MARKET_CONCURRENCY, async (code) => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const kindFetcher = deps.fetcher.fetchSymbolKind;
    const [rawBars, rawProgram, rawMicro, kind] = await Promise.all([
      cachedRead(
        deps.queryClient,
        ["journal", "public-market", "bars", code, isoDate],
        (s) => deps.fetcher.fetchBars(code, isoDate, s),
        [],
        signal,
      ),
      cachedRead(
        deps.queryClient,
        ["journal", "public-market", "program", code, date],
        (s) => deps.fetcher.fetchProgram(code, startSec, endSec, s),
        [],
        signal,
      ),
      cachedRead(
        deps.queryClient,
        ["journal", "public-market", "micro", code, date],
        (s) => deps.fetcher.fetchMicro(code, date, s),
        [],
        signal,
      ),
      kindFetcher !== undefined
        ? cachedRead(
            deps.queryClient,
            ["journal", "public-market", "symbol-kind", code],
            (s) => kindFetcher(code, s),
            undefined,
            signal,
          )
        : Promise.resolve(undefined),
    ]);
    const series: ForensicsSymbolSeriesInput = {
      ...(kind !== undefined ? { kind } : {}),
      bars: normalizeForensicsBars(rawBars, startSec, endSec),
      program: normalizeProgramRows(rawProgram, startSec, endSec),
      microEvents: normalizeMicroEvents(rawMicro),
    };
    return [code, series] as const;
  });

  const symbols: Record<string, ForensicsSymbolSeriesInput> = {};
  for (const [code, series] of seriesList) {
    symbols[code] = series;
  }

  return { date, account: accountRef, fills, symbols };
}

export async function computePublicExecutionForensicsWith(
  deps: PublicForensicsDeps,
  accountRef: string | null,
  rawDate: string | undefined,
  executions: readonly TradingExecution[],
  signal?: AbortSignal,
): Promise<ExecutionForensics> {
  const date = rawDate !== undefined ? compactKstDate(rawDate) : "";
  if (date === "" || executions.length === 0) {
    return { date, account: accountRef, items: [] };
  }
  const input = await gatherForensicsDayInput(deps, accountRef, date, executions, signal);
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  return deps.client.compute(input, signal);
}

export function computePublicExecutionForensics(
  accountRef: string | null,
  date: string | undefined,
  executions: readonly TradingExecution[],
  queryClient?: QueryClient,
  signal?: AbortSignal,
): Promise<ExecutionForensics> {
  return computePublicExecutionForensicsWith(
    {
      fetcher: createDefaultMarketFetcher(),
      client: browserForensicsClient(),
      queryClient,
    },
    accountRef,
    date,
    executions,
    signal,
  );
}
