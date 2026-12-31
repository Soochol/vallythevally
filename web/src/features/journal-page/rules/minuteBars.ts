import { ApiRequestError } from "../../../api/http";
import { fetchBarsPage, fetchJumpPage } from "../../../api/bars";
import { withReadRetry } from "../../../api/retry";
import type { BarsPage } from "../../../api/generated/BarsPage";
import type { Venue } from "../../../api/generated/Venue";
import { toJournalBars } from "../journalBars";
import type { JournalBar, JournalTrade } from "../journalTypes";
import { minuteStamp } from "./ruleEngine";

export const MAX_BAR_GROUPS = 120;
export const BAR_PAGE_LIMIT = 1000;
export const MAX_BAR_PAGES = 3;
export const BAR_CONCURRENCY = 2;

export interface BarRequest {
  readonly key: string;
  readonly code: string;
  readonly venue: Venue;
  readonly exitDay: string;
  readonly from: number;
  readonly to: number;
}

export interface BarPlan {
  readonly requests: readonly BarRequest[];
  readonly cappedTradeCount: number;
}

export const PATH_BEFORE_MINUTES = 10;
export const PATH_AFTER_MINUTES = 30;

export const barKeyOf = (trade: JournalTrade): string => `${trade.code}|${trade.venue}|${trade.exitDay}`;

export function barSpanOf(trade: JournalTrade): { readonly from: number; readonly to: number } {
  const entry = minuteStamp(trade.entryDay, trade.entryMin);
  return { from: entry - PATH_BEFORE_MINUTES, to: Math.max(entry + PATH_AFTER_MINUTES, minuteStamp(trade.exitDay, trade.exitMin)) };
}

export function planBarRequests(trades: readonly JournalTrade[], maxGroups: number = MAX_BAR_GROUPS): BarPlan {
  const groups = new Map<string, BarRequest & { count: number }>();
  for (const trade of trades) {
    const key = barKeyOf(trade);
    const { from, to } = barSpanOf(trade);
    const held = groups.get(key);
    groups.set(key, {
      key,
      code: trade.code,
      venue: trade.venue,
      exitDay: trade.exitDay,
      from: held === undefined ? from : Math.min(held.from, from),
      to: held === undefined ? to : Math.max(held.to, to),
      count: (held?.count ?? 0) + 1,
    });
  }
  const newestFirst = [...groups.values()].sort((a, b) => b.exitDay.localeCompare(a.exitDay) || a.key.localeCompare(b.key));
  return {
    requests: newestFirst.slice(0, maxGroups).map(({ count: _count, ...request }) => request),
    cappedTradeCount: newestFirst.slice(maxGroups).reduce((sum, group) => sum + group.count, 0),
  };
}

export interface BarPorts {
  readonly latest: typeof fetchBarsPage;
  readonly jump: typeof fetchJumpPage;
}

const PORTS: BarPorts = { latest: fetchBarsPage, jump: fetchJumpPage };

const KST_OFFSET_SECONDS = 9 * 60 * 60;

const cursorAfter = (stamp: number): number => (stamp + 1) * 60 - KST_OFFSET_SECONDS;

const firstStamp = (bars: readonly JournalBar[]) => (bars[0] === undefined ? null : minuteStamp(bars[0].day, bars[0].minutes));

export async function fetchTradeBars(
  request: BarRequest,
  today: string,
  signal: AbortSignal,
  ports: BarPorts = PORTS,
): Promise<readonly JournalBar[]> {
  const query = { symbol: request.code, venue: request.venue, period: "1m" as const, limit: BAR_PAGE_LIMIT };
  const past = request.exitDay < today;
  const read = (before?: number) =>
    withReadRetry<Pick<BarsPage, "bars" | "nextBefore">>(
      (attempt) => {
        const page = before === undefined ? query : { ...query, before };
        return past ? ports.jump({ ...page, date: request.exitDay }, attempt) : ports.latest(page, attempt);
      },
      signal,
    );
  let page = await read(past ? cursorAfter(request.to) : undefined);
  let bars = toJournalBars(page.bars);
  for (let count = 1; count < MAX_BAR_PAGES; count += 1) {
    const oldest = firstStamp(bars);
    if (oldest === null || oldest <= request.from || page.nextBefore === null) break;
    page = await read(page.nextBefore);
    bars = [...toJournalBars(page.bars), ...bars];
  }
  return bars;
}

const UNAVAILABLE_CODES = new Set<ApiRequestError["code"]>(["bad_request", "not_found", "unknown_symbol"]);

export function barsUnavailable(error: unknown): boolean {
  return error instanceof ApiRequestError && UNAVAILABLE_CODES.has(error.code);
}

export async function runBarQueue(
  requests: readonly BarRequest[],
  load: (request: BarRequest) => Promise<void>,
  signal: AbortSignal,
  concurrency: number = BAR_CONCURRENCY,
): Promise<void> {
  let next = 0;
  let failure: { readonly error: unknown } | null = null;
  const worker = async () => {
    while (failure === null && !signal.aborted && next < requests.length) {
      const request = requests[next]!;
      next += 1;
      try {
        await load(request);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, requests.length) }, worker));
  const failed = failure as { readonly error: unknown } | null;
  if (failed !== null && !signal.aborted) throw failed.error;
}
