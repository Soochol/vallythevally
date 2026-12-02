import type { BacktestExitReason } from "../../api/generated/BacktestExitReason";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { inMonth } from "./curves";

export type ReasonKey = BacktestExitReason | "open";

export const REASON_LABEL: Record<ReasonKey, string> = {
  signal: "신호",
  stop_loss: "손절",
  take_profit: "익절",
  trailing_stop: "트레일링",
  time_stop: "시간",
  rebalance: "리밸런싱",
  open: "보유 중",
};

const REASON_ORDER = Object.keys(REASON_LABEL) as ReasonKey[];

export const reasonOf = (trade: BacktestTrade): ReasonKey => trade.reason ?? "open";

export const reasonText = (trade: BacktestTrade) => (trade.reason ? (trade.label ?? REASON_LABEL[trade.reason]) : "—");

export const tradeKey = (trade: BacktestTrade) => `${trade.code}|${trade.entryDate}|${trade.exitDate ?? ""}|${trade.quantity}|${trade.exitPrice ?? ""}|${trade.reason ?? ""}`;

export type SortKey = "name" | "entry" | "exit" | "return" | "reason" | "held";

export interface TradeView {
  reason: ReasonKey | null;
  sort: SortKey;
  descending: boolean;
}

export const DEFAULT_VIEW: TradeView = { reason: null, sort: "entry", descending: true };

const FIRST_DESCENDING: Record<SortKey, boolean> = { name: false, entry: true, exit: true, return: true, reason: false, held: true };

export function sortedBy(view: TradeView, sort: SortKey): TradeView {
  return { ...view, sort, descending: view.sort === sort ? !view.descending : FIRST_DESCENDING[sort] };
}

type SortValue = string | number | null;

const SORT_VALUE: Record<SortKey, (trade: BacktestTrade) => SortValue> = {
  name: (t) => t.name || t.code,
  entry: (t) => t.entryDate,
  exit: (t) => t.exitDate,
  return: (t) => t.returnPct,
  reason: (t) => (t.reason ? reasonText(t) : null),
  held: (t) => t.barsHeld,
};

function compare(a: SortValue, b: SortValue): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "ko-KR");
}

export interface ReasonCount {
  key: ReasonKey;
  label: string;
  count: number;
}

export function reasonCounts(trades: readonly BacktestTrade[]): ReasonCount[] {
  const counts = new Map<ReasonKey, number>();
  for (const trade of trades) counts.set(reasonOf(trade), (counts.get(reasonOf(trade)) ?? 0) + 1);
  return REASON_ORDER.filter((key) => counts.has(key)).map((key) => ({ key, label: REASON_LABEL[key], count: counts.get(key)! }));
}

export function viewTrades(trades: readonly BacktestTrade[], month: string | null, view: TradeView): BacktestTrade[] {
  const read = SORT_VALUE[view.sort];
  const sign = view.descending ? -1 : 1;
  return trades
    .filter((trade) => inMonth(trade, month) && (view.reason === null || reasonOf(trade) === view.reason))
    .map((trade, order) => ({ trade, order, value: read(trade) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) return a.value === b.value ? a.order - b.order : a.value === null ? 1 : -1;
      return sign * compare(a.value, b.value) || a.order - b.order;
    })
    .map((row) => row.trade);
}

export function pageOf(trades: readonly BacktestTrade[], selected: BacktestTrade | null, perPage: number): number | null {
  if (!selected) return null;
  const key = tradeKey(selected);
  const at = trades.findIndex((trade) => tradeKey(trade) === key);
  return at < 0 ? null : Math.floor(at / perPage);
}
