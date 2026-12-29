import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { Quote } from "../../api/generated/Quote";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { SIDE_LABEL } from "../../lib/orderSide";
import { isMarketOpen } from "../../lib/time";
import { formatPercent, formatPrice, MINUS } from "../../lib/format";
import type { TickRule } from "../../lib/tick";
import { DEFAULT_TRADING_HOURS, formatClockMinute, isAfterMarketUnsupported, sessionSchedule, type TradingHours } from "../../lib/marketSession";
import { liveTradedQuoteOf, type WatchQuote } from "../../stores/quoteBook";
import { formatShares, formatWon } from "../market-window/format";
import { secondOfDay } from "../../feed/tradeTape";
import type { Position, ReplayHolding, SideFillSummary, UnknownPositionReason } from "../../journal/replayFills";
import { type LadderFillSummary, snapToTick } from "../replay-fills/rowFills";
import { bookPriceOf, groupKey, type PriceGroup } from "./orderRules";
import type { PendingWrite } from "./pendingWrites";
import type { HeldNow } from "../replay-fills/useReplayFills";
import { sellableQuantity } from "./orderCheck";
import type { AccountBalanceState } from "./useAccountBalance";

export type ProfitUnit = "won" | "percent";

const NO_HOLDINGS: readonly TradingHolding[] = [];

export const holdingsForFunding = (balance: TradingBalance | null, funding: OrderFunding): readonly TradingHolding[] =>
  funding === "credit" ? (balance?.creditHoldings ?? NO_HOLDINGS) : (balance?.holdings ?? NO_HOLDINGS);

export const holdingOf = (holdings: readonly TradingHolding[], code: string): TradingHolding | null => holdings.find((h) => h.code === code && h.quantity > 0) ?? null;

const profitRateChangeCenti = (holding: TradingHolding, profitChange: number): number => {
  const cost = holding.averagePrice * holding.quantity;
  return cost > 0 ? Math.round((profitChange * 10_000) / cost) : 0;
};

export function atLivePrice(holding: TradingHolding | null, lastPrice: number | null): TradingHolding | null {
  if (holding === null || lastPrice === null || lastPrice === holding.currentPrice) return holding;
  const profitChange = (lastPrice - holding.currentPrice) * holding.quantity;
  return {
    ...holding,
    currentPrice: lastPrice,
    evaluationProfit: holding.evaluationProfit + profitChange,
    profitRateCenti: holding.profitRateCenti === null ? null : holding.profitRateCenti + profitRateChangeCenti(holding, profitChange),
  };
}

export function liveWatchQuote(watch: WatchQuote): Quote | null {
  return liveTradedQuoteOf(watch) ?? null;
}

export function atWatchQuote(holding: TradingHolding, watch: WatchQuote): TradingHolding {
  const quote = liveWatchQuote(watch);
  return atLivePrice(holding, quote === null ? null : quote.price) ?? holding;
}

export function profitTone(profit: number): "up" | "down" | undefined {
  return profit > 0 ? "up" : profit < 0 ? "down" : undefined;
}

export function percentTone(pct: number | null): "up" | "down" | undefined {
  return pct === null ? undefined : profitTone(Math.round(pct * 100));
}

export function percentText(pct: number | null): string {
  return pct === null ? "-" : formatPercent(pct);
}

export function signedWonText(won: number): string {
  return `${won > 0 ? "+" : won < 0 ? MINUS : ""}${Math.abs(won).toLocaleString("ko-KR")}원`;
}

export interface ProfitDisplay {
  readonly current: string;
  readonly alternate: string;
}

export interface ProfitFigures {
  readonly won: number;
  readonly rateCenti: number | null;
}

function profitFiguresText({ won, rateCenti }: ProfitFigures, unit: ProfitUnit): string {
  if (unit === "percent") return rateCenti === null ? "-" : formatPercent(rateCenti / 100);
  return signedWonText(won);
}

export function profitText(holding: TradingHolding | null, unit: ProfitUnit): string {
  if (holding === null) return "-";
  return profitFiguresText({ won: holding.evaluationProfit, rateCenti: holding.profitRateCenti }, unit);
}

const WON_PER_MAN = 10_000;
const WON_PER_EOK = 100_000_000;

export function shortBuyableText(won: number): string {
  if (won < WON_PER_MAN) return formatWon(won);
  if (won < WON_PER_EOK) return `${Math.floor(won / WON_PER_MAN).toLocaleString("ko-KR")}만`;
  return `${(Math.floor(won / (WON_PER_EOK / 100)) / 100).toLocaleString("ko-KR")}억`;
}

export function shortProfitText(won: number): string {
  const size = Math.abs(won);
  if (size < WON_PER_MAN) return signedWonText(won);
  const sign = won > 0 ? "+" : MINUS;
  if (size < WON_PER_EOK) return `${sign}${(Math.floor(size / (WON_PER_MAN / 10)) / 10).toLocaleString("ko-KR")}만`;
  return `${sign}${(Math.floor(size / (WON_PER_EOK / 100)) / 100).toLocaleString("ko-KR")}억`;
}

export const toggledUnit = (unit: ProfitUnit): ProfitUnit => (unit === "won" ? "percent" : "won");

export const profitDisplay = (holding: TradingHolding | null, unit: ProfitUnit): ProfitDisplay => ({
  current: profitText(holding, unit),
  alternate: profitText(holding, toggledUnit(unit)),
});

export function profitFiguresAt(position: Position, price: number | null): ProfitFigures | null {
  if (price === null) return null;
  const won = Math.round((price - position.averagePrice) * position.quantity);
  const cost = position.averagePrice * position.quantity;
  return { won, rateCenti: cost > 0 ? Math.round((won * 10_000) / cost) : null };
}

const figuresDisplay = (figures: ProfitFigures | null, unit: ProfitUnit): ProfitDisplay => ({
  current: figures === null ? "-" : profitFiguresText(figures, unit),
  alternate: figures === null ? "-" : profitFiguresText(figures, toggledUnit(unit)),
});

export type HoldingView =
  | { readonly kind: "live" }
  | { readonly kind: "now_during_replay" }
  | { readonly kind: "then"; readonly holding: ReplayHolding | null; readonly price: number | null; readonly fills: LadderFillSummary | null };

export type ThenView = Extract<HoldingView, { readonly kind: "then" }>;

export function sideFillSummaryText(side: OrderSide, summary: SideFillSummary): string {
  return `${SIDE_LABEL[side]} ${formatShares(summary.quantity)} · ${summary.count.toLocaleString("ko-KR")}건`;
}

export function fillSummaryTitle(summary: LadderFillSummary): string {
  const parts: string[] = [];
  if (summary.buy.count > 0) parts.push(sideFillSummaryText("buy", summary.buy));
  if (summary.sell.count > 0) parts.push(sideFillSummaryText("sell", summary.sell));
  const label = `당일 누적 체결 · ${parts.join(" / ")}`;
  return summary.note === null ? label : `${label} · ${summary.note}`;
}

export const THEN_UNKNOWN_TEXT = "당시 평단가를 알 수 없음";

export const THEN_LOADING_TITLE = "체결 이력을 받는 중";

export const UNKNOWN_REASON_TEXT: Readonly<Record<UnknownPositionReason, string>> = {
  balance_failed: "지금 보유 수량을 받지 못해 당시 평단가를 확정할 수 없습니다",
  history_cut: "조회할 수 있는 체결 이력이 모자라 당시 평단가를 확정할 수 없습니다",
  history_failed: "체결 이력을 받지 못해 당시 평단가를 확정할 수 없습니다",
  quantity_mismatch: "체결 이력과 지금 보유 수량이 맞지 않아 당시 평단가를 확정할 수 없습니다",
};

export interface HoldingCells {
  readonly quantity: string;
  readonly average: string;
  readonly profit: ProfitDisplay;
  readonly tone: "up" | "down" | undefined;
  readonly purchaseTitle: string | undefined;
  readonly statusTitle: string | undefined;
  readonly unknownText: string | null;
}

const NO_CELLS: HoldingCells = { quantity: "-", average: "-", profit: { current: "-", alternate: "-" }, tone: undefined, purchaseTitle: undefined, statusTitle: undefined, unknownText: null };

export function thenPosition(holding: ReplayHolding | null): Position | null {
  return holding !== null && holding.kind === "known" ? holding.position : null;
}

export function thenCells({ holding, price }: ThenView, unit: ProfitUnit): HoldingCells {
  if (holding === null) return NO_CELLS;
  if (holding.kind === "loading") return { ...NO_CELLS, statusTitle: THEN_LOADING_TITLE };
  if (holding.kind === "unknown") return { ...NO_CELLS, statusTitle: UNKNOWN_REASON_TEXT[holding.reason], unknownText: THEN_UNKNOWN_TEXT };
  const { position } = holding;
  if (position === null) return NO_CELLS;
  const figures = profitFiguresAt(position, price);
  return {
    quantity: formatShares(position.quantity),
    average: formatPrice(position.averagePrice, false),
    profit: figuresDisplay(figures, unit),
    tone: figures === null ? undefined : profitTone(figures.won),
    purchaseTitle: costTitle(position),
    statusTitle: undefined,
    unknownText: null,
  };
}

export function holdingCells(view: HoldingView, holding: TradingHolding | null, unit: ProfitUnit): HoldingCells {
  if (view.kind === "then") return thenCells(view, unit);
  if (holding === null) return NO_CELLS;
  return {
    quantity: formatShares(holding.quantity),
    average: formatPrice(holding.averagePrice, false),
    profit: profitDisplay(holding, unit),
    tone: profitTone(holding.evaluationProfit),
    purchaseTitle: costTitle(holding),
    statusTitle: undefined,
    unknownText: null,
  };
}

export function shownProfitWon(view: HoldingView, holding: TradingHolding | null): number | null {
  if (view.kind !== "then") return holding?.evaluationProfit ?? null;
  const position = thenPosition(view.holding);
  return position === null ? null : profitFiguresAt(position, view.price)?.won ?? null;
}

export const holdsNothing = (view: HoldingView, quantityNow: number | null): boolean =>
  view.kind === "then" ? view.holding?.kind === "known" && view.holding.position === null : quantityNow === 0;

export function quantityNowOf(balance: TradingBalance | null, code: string): number | null {
  if (balance === null) return null;
  let quantity = 0;
  for (const funding of ["cash", "credit"] as const) {
    for (const held of holdingsForFunding(balance, funding)) if (held.code === code) quantity += held.quantity;
  }
  return quantity;
}

export function heldNowOf({ data, isError, updatedAt }: Pick<AccountBalanceState, "data" | "isError" | "updatedAt">, readable: boolean, code: string): HeldNow {
  const quantity = quantityNowOf(data, code);
  if (quantity !== null) return { kind: "held", quantity, updatedAt };
  return { kind: isError || !readable ? "failed" : "loading" };
}

export const thenAveragePrice = (holding: ReplayHolding | null, rowPrices: readonly (number | null)[], rule: TickRule): number | null =>
  averageRowPrice(rowPrices, thenPosition(holding)?.averagePrice ?? null, rule);

const listedSellQuantity = (groups: ReadonlyMap<string, PriceGroup>, price: number): number => {
  const group = groups.get(groupKey("sell", price));
  return group !== undefined && group.orders.length > 0 ? group.quantity : 0;
};

const sendingSells = (writes: readonly PendingWrite[], code: string) =>
  writes.flatMap((write) => write.code === code && write.kind === "sending" && write.side === "sell" ? [write] : []);

const notYetListed = (groups: ReadonlyMap<string, PriceGroup>, write: { readonly price: number; readonly stopPrice?: number; readonly since: number; readonly listedWhenIn: number }, listedAt: number): boolean => {
  const listed = listedSellQuantity(groups, bookPriceOf(write));
  return listed > 0 && (listed < write.listedWhenIn || listedAt < write.since);
};

export const sellQuantityAtPrice = (groups: ReadonlyMap<string, PriceGroup>, writes: readonly PendingWrite[], code: string, price: number, listedAt: number, stop = false): number =>
  (groups.get(groupKey("sell", price))?.quantity ?? 0)
  + sendingSells(writes, code).reduce((sum, write) => sum + ((write.stopPrice !== undefined) === stop && bookPriceOf(write) === price && notYetListed(groups, write, listedAt) ? write.quantity : 0), 0);

export function sellOrderQuantity(groups: ReadonlyMap<string, PriceGroup>, writes: readonly PendingWrite[], code: string, listedAt: number, credit?: boolean): number {
  let quantity = 0;
  for (const group of groups.values()) {
    if (group.side !== "sell") continue;
    if (credit === undefined) quantity += group.quantity;
    else quantity += group.orders.reduce((sum, order) => sum + (order.credit === credit ? order.openQuantity : 0), 0);
  }
  for (const write of sendingSells(writes, code)) {
    if (credit !== undefined && (write.credit ?? false) !== credit) continue;
    const listed = listedSellQuantity(groups, bookPriceOf(write));
    if (listed === 0 ? credit !== undefined : notYetListed(groups, write, listedAt)) quantity += write.quantity;
  }
  return quantity;
}

export function sellableFill(holding: TradingHolding | null, sellOrdered: number): string | null {
  const remaining = sellableQuantity(holding, sellOrdered);
  return remaining > 0 ? String(remaining) : null;
}

export const costTitle = (holding: Pick<TradingHolding, "averagePrice" | "quantity"> | null): string | undefined =>
  holding === null ? undefined : formatWon(Math.round(holding.averagePrice * holding.quantity));

export function averageRowPrice(rowPrices: readonly (number | null)[], average: number | null, rule: TickRule): number | null {
  if (average === null || !(average > 0)) return null;
  const quoted = snapToTick(average, rule);
  return rowPrices.includes(quoted) ? quoted : null;
}

const AFTER_HOURS_END_SECOND = 20 * 3600;

export interface EtfOrEtnSymbol {
  readonly kind: SymbolKind;
  readonly nxtEnabled: boolean;
}

export function etfOrEtnAfterHoursText(hours: TradingHours = DEFAULT_TRADING_HOURS): string {
  return `ETF·ETN은 ${formatClockMinute(hours.closeMinute)} 뒤 거래되지 않습니다`;
}

export function isEtfOrEtnAfterHours(
  now: UnixSeconds,
  symbol: EtfOrEtnSymbol | null,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  if (!isMarketOpen(now) || !isAfterMarketUnsupported(symbol)) return false;
  const second = secondOfDay(now);
  return second >= sessionSchedule(hours).regularClose && second < AFTER_HOURS_END_SECOND;
}

export const formatFillTime = (time: string): string => (/^\d{6}$/.test(time) ? `${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}` : time);

