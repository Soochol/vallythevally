import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isWaiting, usePriceAlertsStore } from "../../stores/priceAlerts";

export function useWaitingAlertPrices(code: SymbolCode): ReadonlySet<number> {
  const alerts = usePriceAlertsStore((s) => s.alerts);
  return useMemo(() => new Set(alerts.filter((alert) => alert.code === code && isWaiting(alert)).map((alert) => alert.price)), [alerts, code]);
}

export function useWaitingAlertId(code: SymbolCode, price: number): string | null {
  return usePriceAlertsStore((s) => s.alerts.find((alert) => alert.code === code && alert.price === price && isWaiting(alert))?.id ?? null);
}
