import type { QueryClient } from "@tanstack/react-query";
import { fetchJumpPage } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { MicroEvent } from "../api/generated/MicroEvent";
import type { ProgramSeriesPoint } from "../api/generated/ProgramSeriesPoint";
import type { TradingExecution } from "../api/generated/TradingExecution";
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

export interface SymbolMarketFetcher {
  fetchBars(code: string, date: string, signal?: AbortSignal): Promise<readonly Bar[]>;
  fetchProgram(code: string, fromSec: number, toSec: number, signal?: AbortSignal): Promise<readonly ProgramSeriesPoint[]>;
  fetchMicro(code: string, date: string, signal?: AbortSignal): Promise<readonly MicroEvent[]>;
}

export interface PublicForensicsDeps {
  readonly fetcher: SymbolMarketFetcher;
  readonly client: ForensicsClient;
  readonly queryClient?: QueryClient;
}

export function compactKstDate(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 8);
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
    .filter((bar) => bar.t >= startSec && bar.t < endSec)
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
    .filter((point) => point.t >= startSec && point.t < endSec)
    .slice()
    .sort((a, b) => a.t - b.t);
  let prev = 0;
  return ordered.map((point, index) => {
    const net = Math.round(point.netBuyAmountMillionWon);
    const delta = index === 0 ? net : net - prev;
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

function cachedRead<T>(
  queryClient: QueryClient | undefined,
  queryKey: readonly unknown[],
  fn: (signal?: AbortSignal) => Promise<T>,
  fallback: T,
  signal?: AbortSignal,
): Promise<T> {
  const safe = async (innerSignal?: AbortSignal): Promise<T> => {
    try {
      return await fn(innerSignal);
    } catch (error) {
      if (innerSignal?.aborted || signal?.aborted) throw error;
      return fallback;
    }
  };
  if (queryClient === undefined) return safe(signal);
  return queryClient.fetchQuery({
    queryKey,
    queryFn: ({ signal: querySignal }) => safe(querySignal),
    staleTime: MARKET_STALE_MS,
  });
}

function defaultMarketFetcher(): SymbolMarketFetcher {
  return {
    async fetchBars(code, date, signal) {
      const page = await fetchJumpPage({ symbol: code, venue: "combined", period: "1m", date }, signal);
      return page.bars;
    },
    async fetchProgram(code, fromSec, toSec, signal) {
      const page = await fetchProgramSeries(code, "1m", { from: fromSec, to: toSec }, signal);
      return page.points;
    },
    async fetchMicro(code, date, signal) {
      const page = await fetchMicroEvents(code, date, signal);
      return page.events;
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

  if (bounds === null || fills.length === 0) {
    return { date, account: accountRef, fills, symbols: {} };
  }

  const [startSec, endSec] = bounds;
  const uniqueCodes = [...new Set(fills.map((fill) => fill.code))];

  const seriesList = await mapConcurrent(uniqueCodes, MARKET_CONCURRENCY, async (code) => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const [rawBars, rawProgram, rawMicro] = await Promise.all([
      cachedRead(
        deps.queryClient,
        ["journal", "public-market", "bars", code, date],
        (s) => deps.fetcher.fetchBars(code, date, s),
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
    ]);
    const series: ForensicsSymbolSeriesInput = {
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
      fetcher: defaultMarketFetcher(),
      client: browserForensicsClient(),
      queryClient,
    },
    accountRef,
    date,
    executions,
    signal,
  );
}
