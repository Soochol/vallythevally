import { type CSSProperties, useCallback, useSyncExternalStore } from "react";
import type { Quote } from "../../api/generated/Quote";
import { formatPercent, formatPrice } from "../../lib/format";
import { quoteBook } from "../../stores/realtime";
import type { SnapshotRow } from "./arrange";

const SHORT_PRICE_CHARS = "000,000".length;
const SHORT_RATE_CHARS = "+0.00%".length;

export interface RowNumbers {
  price: number | null;
  rate: number | null;
  expected: boolean;
}

export interface WidestNumbers {
  price: string;
  rate: string;
}

const digitsAsZero = (text: string) => text.replace(/\d/g, "0");

export function widestNumbers(rows: readonly RowNumbers[]): WidestNumbers | null {
  let highestPrice = 0;
  let furthestRate = 0;
  let anyExpected = false;
  for (const { price, rate, expected } of rows) {
    highestPrice = Math.max(highestPrice, price ?? 0);
    furthestRate = Math.max(furthestRate, Math.abs(rate ?? 0));
    anyExpected ||= expected;
  }
  const mark = anyExpected ? "*" : "";
  const price = digitsAsZero(formatPrice(highestPrice, false)) + mark;
  const rate = digitsAsZero(formatPercent(furthestRate)) + mark;
  return price.length > SHORT_PRICE_CHARS || rate.length > SHORT_RATE_CHARS ? { price, rate } : null;
}

export function rowNumbers(row: SnapshotRow, quote: Quote | undefined): RowNumbers {
  if (quote) return { price: quote.price, rate: quote.changeRate, expected: quote.source === "expected" };
  return { price: row.price, rate: row.changeRate, expected: false };
}

export function useNumberColumnStyle(rows: readonly SnapshotRow[]): CSSProperties | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = rows.map((row) => quoteBook.subscribe(row.code, listener));
      return () => stops.forEach((stop) => stop());
    },
    [rows],
  );
  const widest = useSyncExternalStore(subscribe, () => {
    const found = widestNumbers(rows.map((row) => rowNumbers(row, quoteBook.get(row.code).quote)));
    return found && `${found.price} ${found.rate}`;
  });
  if (widest === null) return undefined;
  const [price, rate] = widest.split(" ");
  return { "--hm-number-max": "max-content", "--hm-widest-price": `"${price}"`, "--hm-widest-rate": `"${rate}"` } as CSSProperties;
}
