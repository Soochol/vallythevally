import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type AlertRing, isWaiting, type PriceAlert, reaches, type RungAlert } from "../../stores/priceAlerts";

export const TRAIL_LENGTH = 40;

export interface AlertWatcherDeps {
  readonly subscribeTrades: (code: SymbolCode, onTrades: (trades: readonly FeedTrade[]) => void) => () => void;
  readonly claim: (id: string, ring: Omit<AlertRing, "seen">) => Promise<RungAlert | null>;
  readonly onRing: (alert: RungAlert, trail: readonly number[]) => void;
}

export interface AlertWatcher {
  sync(alerts: readonly PriceAlert[]): void;
  dispose(): void;
}

interface Watched {
  readonly stop: () => void;
  trail: readonly number[];
}

export function createAlertWatcher(deps: AlertWatcherDeps): AlertWatcher {
  const watched = new Map<SymbolCode, Watched>();
  const claiming = new Set<string>();
  let waiting: readonly PriceAlert[] = [];

  const claim = async (alert: PriceAlert, trade: FeedTrade): Promise<void> => {
    if (claiming.has(alert.id)) return;
    claiming.add(alert.id);
    try {
      const rung = await deps.claim(alert.id, { atMs: trade.t * 1_000, price: trade.price });
      if (rung !== null) deps.onRing(rung, watched.get(alert.code)?.trail ?? [trade.price]);
    } finally {
      claiming.delete(alert.id);
    }
  };

  const onTrades = (code: SymbolCode, received: readonly FeedTrade[]): void => {
    const trades = received.filter((trade) => trade.price > 0).sort((a, b) => a.t - b.t);
    const entry = watched.get(code);
    if (trades.length === 0 || entry === undefined) return;
    entry.trail = [...entry.trail, ...trades.map((trade) => trade.price)].slice(-TRAIL_LENGTH);
    for (const alert of waiting) {
      if (alert.code !== code) continue;
      const hit = trades.find((trade) => trade.t * 1_000 >= alert.armedAtMs && reaches(alert, trade.price));
      if (hit !== undefined) void claim(alert, hit);
    }
  };

  const release = (code: SymbolCode, entry: Watched): void => {
    watched.delete(code);
    entry.stop();
  };

  return {
    sync(alerts): void {
      waiting = alerts.filter(isWaiting);
      const codes = new Set(waiting.map((alert) => alert.code));
      for (const [code, entry] of [...watched]) {
        if (!codes.has(code)) release(code, entry);
      }
      for (const code of codes) {
        if (watched.has(code)) continue;
        let stop: (() => void) | null = null;
        watched.set(code, { stop: () => stop?.(), trail: [] });
        stop = deps.subscribeTrades(code, (trades) => onTrades(code, trades));
      }
    },
    dispose(): void {
      for (const [code, entry] of [...watched]) release(code, entry);
      waiting = [];
    },
  };
}
