import { useCallback, useMemo, useSyncExternalStore } from "react";
import { rateFromLast } from "../../chart/priceLink";
import type { AlertSide, PriceAlert } from "../../stores/priceAlerts";
import { quoteBook } from "../../stores/realtime";
import { currentPriceOf } from "../price-alerts/currentPrice";

const remainingPercent = (side: AlertSide, rate: number): number => (side === "up" ? rate : -rate);

export function remainingTo(alert: Pick<PriceAlert, "side" | "price">, last: number | null): number | null {
  const rate = rateFromLast(alert.price, last);
  return rate === null ? null : remainingPercent(alert.side, rate);
}

export function nearestFirst(alerts: readonly PriceAlert[], priceOf: (code: PriceAlert["code"]) => number | null): readonly PriceAlert[] {
  const distance = new Map(alerts.map((alert) => [alert.id, Math.max(0, remainingTo(alert, priceOf(alert.code)) ?? Number.POSITIVE_INFINITY)]));
  return [...alerts].sort((a, b) => {
    const left = distance.get(a.id)!;
    const right = distance.get(b.id)!;
    return left === right ? 0 : left - right;
  });
}

export function useNearestFirst(alerts: readonly PriceAlert[]): readonly PriceAlert[] {
  const codes = useMemo(() => [...new Set(alerts.map((alert) => alert.code))], [alerts]);
  const subscribe = useCallback((listener: () => void) => {
    const stops = codes.map((code) => quoteBook.subscribe(code, listener));
    return () => stops.forEach((stop) => stop());
  }, [codes]);
  const pricedCount = useSyncExternalStore(subscribe, () => codes.filter((code) => currentPriceOf(code) !== null).length);
  return useMemo(() => nearestFirst(alerts, currentPriceOf), [alerts, pricedCount]);
}
