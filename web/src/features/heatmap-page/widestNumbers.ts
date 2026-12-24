import { type ShownPrice, shownPriceOf } from "../../lib/expectedQuote";
import { type CSSProperties, useCallback, useSyncExternalStore } from "react";
import { formatPercent, formatPrice } from "../../lib/format";
import { quoteBook } from "../../stores/realtime";
import type { SnapshotRow } from "./arrange";
import { useQuoteAheadOfBoard } from "./useLiveQuote";

const SHORT_PRICE_CHARS = "000,000".length;
const SHORT_RATE_CHARS = "+0.00%".length;

export interface WidestNumbers {
  price: string;
  rate: string;
}

const digitsAsZero = (text: string) => text.replace(/\d/g, "0");

export function widestNumbers(rows: readonly ShownPrice[]): WidestNumbers | null {
  let highestPrice = 0;
  let furthestRate = 0;
  let anyExpected = false;
  for (const { price, changeRate, expected } of rows) {
    highestPrice = Math.max(highestPrice, price ?? 0);
    furthestRate = Math.max(furthestRate, Math.abs(changeRate ?? 0));
    anyExpected ||= expected;
  }
  const mark = anyExpected ? "*" : "";
  const price = digitsAsZero(formatPrice(highestPrice, false)) + mark;
  const rate = digitsAsZero(formatPercent(furthestRate)) + mark;
  return price.length > SHORT_PRICE_CHARS || rate.length > SHORT_RATE_CHARS ? { price, rate } : null;
}

export function useNumberColumnStyle(rows: readonly SnapshotRow[]): CSSProperties | undefined {
  const quoteOf = useQuoteAheadOfBoard();
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = rows.map((row) => quoteBook.subscribe(row.code, listener));
      return () => stops.forEach((stop) => stop());
    },
    [rows],
  );
  const widest = useSyncExternalStore(subscribe, () => {
    const found = widestNumbers(rows.map((row) => shownPriceOf(quoteOf(row.code), row)));
    return found && `${found.price} ${found.rate}`;
  });
  if (widest === null) return undefined;
  const [price, rate] = widest.split(" ");
  return { "--hm-number-max": "max-content", "--hm-widest-price": `"${price}"`, "--hm-widest-rate": `"${rate}"` } as CSSProperties;
}
