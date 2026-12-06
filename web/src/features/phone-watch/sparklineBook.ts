import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { PHONE_SPARKLINE_REFRESH_MS } from "../phone-ui";

export const PHONE_SPARKLINE_MAX_POINTS = 40;

export interface SparklineEntry {
  readonly values: readonly number[];
  readonly prevClose: number;
  readonly lastSampleAt: number;
}

export class PhoneSparklineBook {
  private readonly series = new Map<SymbolCode, SparklineEntry>();
  private readonly listeners = new Map<SymbolCode, Set<() => void>>();

  constructor(
    private readonly refreshMs = PHONE_SPARKLINE_REFRESH_MS,
    private readonly maxPoints = PHONE_SPARKLINE_MAX_POINTS,
  ) {}

  get(code: SymbolCode): SparklineEntry | undefined {
    return this.series.get(code);
  }

  subscribe(code: SymbolCode, listener: () => void): () => void {
    let bucket = this.listeners.get(code);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(code, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0 && this.listeners.get(code) === bucket) {
        this.listeners.delete(code);
      }
    };
  }

  record(code: SymbolCode, quote: Quote | undefined, nowMs = Date.now()): SparklineEntry | undefined {
    const existing = this.series.get(code);
    if (!quote || !Number.isFinite(quote.price)) return existing;
    const prevClose = Number.isFinite(quote.change) ? quote.price - quote.change : quote.price;

    if (!existing) {
      const seeded: SparklineEntry = {
        values: [prevClose, quote.price],
        prevClose,
        lastSampleAt: nowMs,
      };
      this.series.set(code, seeded);
      this.notify(code);
      return seeded;
    }

    if (nowMs - existing.lastSampleAt < this.refreshMs) {
      return existing;
    }

    const appended = [...existing.values, quote.price];
    const values = appended.length > this.maxPoints ? appended.slice(appended.length - this.maxPoints) : appended;
    const updated: SparklineEntry = {
      values,
      prevClose,
      lastSampleAt: nowMs,
    };
    this.series.set(code, updated);
    this.notify(code);
    return updated;
  }

  clear(): void {
    const codes = [...this.listeners.keys()];
    this.series.clear();
    for (const code of codes) this.notify(code);
  }

  private notify(code: SymbolCode): void {
    const bucket = this.listeners.get(code);
    if (bucket) for (const listener of bucket) listener();
  }
}

export const phoneSparklineBook = new PhoneSparklineBook();

export function usePhoneSparkline(code: SymbolCode, quote: Quote | undefined): SparklineEntry | undefined {
  const subscribe = useCallback(
    (listener: () => void) => phoneSparklineBook.subscribe(code, listener),
    [code],
  );
  const stored = useSyncExternalStore(
    subscribe,
    () => phoneSparklineBook.get(code),
    () => undefined,
  );

  useEffect(() => {
    phoneSparklineBook.record(code, quote);
  }, [code, quote]);

  const fallback = useMemo<SparklineEntry | undefined>(() => {
    if (stored !== undefined || !quote || !Number.isFinite(quote.price)) return undefined;
    const prevClose = Number.isFinite(quote.change) ? quote.price - quote.change : quote.price;
    return { values: [prevClose, quote.price], prevClose, lastSampleAt: 0 };
  }, [stored, quote]);

  return stored ?? fallback;
}
