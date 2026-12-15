import type { WhaleEvent } from "../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../api/generated/WhaleStockSummary";
import type { WhaleFrame } from "../api/generated/contract/WhaleFrame";
import type { WhaleRow } from "../api/generated/contract/WhaleRow";
import type { WhaleSummaryRow } from "../api/generated/contract/WhaleSummaryRow";
import type { WhaleRoute } from "./marketSocket";
import type { HubFeed } from "./client";
import { WHALE_STREAM_SYMBOL } from "./frame";

export const WHALE_MAX_EVENTS = 2_000;
export const WHALE_RECENT_CAP = 1_000;
export const WHALE_LARGE_MIN_WON = 100_000_000;
export const WHALE_LARGE_CAP = 1_000;

export function legacyWhaleEvent(row: WhaleRow): WhaleEvent {
  return {
    id: row.id,
    at: row.at,
    symbol: row.code,
    side: row.side,
    price: row.price,
    quantity: row.quantity,
    amountWon: row.amountWon,
  };
}

export function legacyWhaleSummary(row: WhaleSummaryRow): WhaleStockSummary {
  return {
    symbol: row.code,
    buyCount: row.buyCount,
    sellCount: row.sellCount,
    buyWon: row.buyWon,
    sellWon: row.sellWon,
    netWon: row.buyWon - row.sellWon,
    maxBuyWon: row.maxBuyWon,
    maxSellWon: row.maxSellWon,
    lastPrice: row.lastPrice,
    lastAt: row.lastAt,
    tiers: row.tiers,
  };
}

function compareWhaleRowsDesc(a: WhaleRow, b: WhaleRow): number {
  return b.at - a.at || b.id - a.id;
}

export function capTieredWhaleRows(rows: readonly WhaleRow[]): WhaleRow[] {
  if (rows.length <= WHALE_MAX_EVENTS) return Array.from(rows);
  const recentEnd = Math.min(WHALE_RECENT_CAP, rows.length);
  const olderLarge: number[] = [];
  for (let i = recentEnd; i < rows.length; i++) {
    if (rows[i]!.amountWon >= WHALE_LARGE_MIN_WON) {
      olderLarge.push(i);
      if (olderLarge.length === WHALE_LARGE_CAP) break;
    }
  }
  const fillNeeded = Math.max(0, WHALE_MAX_EVENTS - recentEnd - olderLarge.length);
  const filler: number[] = [];
  if (fillNeeded > 0) {
    for (let i = recentEnd; i < rows.length; i++) {
      if (rows[i]!.amountWon < WHALE_LARGE_MIN_WON) {
        filler.push(i);
        if (filler.length === fillNeeded) break;
      }
    }
  }
  const out: WhaleRow[] = rows.slice(0, recentEnd);
  let largePos = 0;
  let fillPos = 0;
  while (largePos < olderLarge.length && fillPos < filler.length) {
    if (olderLarge[largePos]! < filler[fillPos]!) {
      out.push(rows[olderLarge[largePos]!]!);
      largePos += 1;
    } else {
      out.push(rows[filler[fillPos]!]!);
      fillPos += 1;
    }
  }
  while (largePos < olderLarge.length) {
    out.push(rows[olderLarge[largePos]!]!);
    largePos += 1;
  }
  while (fillPos < filler.length) {
    out.push(rows[filler[fillPos]!]!);
    fillPos += 1;
  }
  return out;
}

export function mergeWhaleFrame(cache: WhaleFrame | null, incoming: WhaleFrame): WhaleFrame {
  const byId = new Map<number, WhaleRow>();
  if (!incoming.reset && cache !== null) {
    for (const row of cache.events) byId.set(row.id, row);
  }
  for (const row of incoming.events) byId.set(row.id, row);
  const events = capTieredWhaleRows([...byId.values()].sort(compareWhaleRowsDesc));

  const byCode = new Map<string, WhaleSummaryRow>();
  if (!incoming.reset && cache !== null) {
    for (const summary of cache.summaries) byCode.set(summary.code, summary);
  }
  for (const summary of incoming.summaries) byCode.set(summary.code, summary);

  return {
    reset: true,
    watchedCount: incoming.watchedCount,
    events,
    summaries: [...byCode.values()],
  };
}

export function hubWhaleRoute(feed: Pick<HubFeed, "subscribe">): WhaleRoute {
  return {
    subscribe: (emit) => {
      let merged: WhaleFrame | null = null;
      return feed.subscribe({ channel: "whales", venue: "combined", symbol: WHALE_STREAM_SYMBOL }, (event) => {
        if (event.type === "rejected") {
          merged = null;
          emit({ type: "whale_unavailable", reason: "no_source" });
          return;
        }
        if (event.type === "link") {
          if (!event.live) emit({ type: "whale_unavailable", reason: "interrupted" });
          else emit({ type: "whale_restored" });
          return;
        }
        if (event.type !== "frame" || event.frame.body.channel !== "whales") return;
        const incoming = event.frame.body.data;
        const next = mergeWhaleFrame(merged, incoming);
        merged = next;
        if (incoming.reset) {
          emit({
            type: "whale_snapshot",
            events: next.events.map(legacyWhaleEvent),
            summaries: next.summaries.map(legacyWhaleSummary),
            watchedCount: next.watchedCount,
          });
          return;
        }
        if (incoming.events.length > 0) {
          const summaryByCode = new Map(next.summaries.map((row) => [row.code, row] as const));
          const eventCodes = new Set(incoming.events.map((row) => row.code));
          const allSummariesCovered = incoming.summaries.every((row) => eventCodes.has(row.code));
          const allEventsHaveSummary = incoming.events.every((row) => summaryByCode.has(row.code));
          if (allSummariesCovered && allEventsHaveSummary) {
            for (const row of incoming.events) {
              emit({
                type: "whale_tick",
                event: legacyWhaleEvent(row),
                summary: legacyWhaleSummary(summaryByCode.get(row.code)!),
                watchedCount: incoming.watchedCount,
              });
            }
            return;
          }
        }
        emit({
          type: "whale_snapshot",
          events: next.events.map(legacyWhaleEvent),
          summaries: next.summaries.map(legacyWhaleSummary),
          watchedCount: next.watchedCount,
        });
      });
    },
  };
}
