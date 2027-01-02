import type { ReactNode } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type SavedPrice, shownPriceOf } from "../../lib/expectedQuote";
import { direction as directionOf, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { DIRECTION_TEXT } from "../list/listRow";
import { ExpectedMark } from "./PhoneStockRow";
import type { PhoneDirection } from "./types";

export const PHONE_COLUMN_WIDTH = { price: 72, rate: 70, amount: 84 } as const;

export function MissingValue() {
  return (
    <span aria-hidden="true" className="text-text-3">
      —
    </span>
  );
}

export function TableValue({ text, direction }: { readonly text: string | null; readonly direction?: PhoneDirection | null }) {
  if (text === null) return <MissingValue />;
  const tone = direction === undefined || direction === null ? "text-text-2" : DIRECTION_TEXT[direction];
  return (
    <span className={tone} data-direction={direction ?? undefined}>
      {text}
    </span>
  );
}

export function PercentValue({ value }: { readonly value: number | null | undefined }): ReactNode {
  if (value === null || value === undefined || !Number.isFinite(value)) return <MissingValue />;
  return <TableValue text={formatPercent(value)} direction={directionOf(Math.round(value * 100) / 100)} />;
}

export interface StockCellProps {
  readonly code: SymbolCode;
  readonly quote?: Quote | null;
  readonly saved?: SavedPrice;
}

export function StockPriceCell({ code, quote, saved }: StockCellProps) {
  const { price, expected } = shownPriceOf(quote, saved);
  if (price === null || !Number.isFinite(price)) return <MissingValue />;
  return (
    <span className="font-[500] text-text" data-stock-price="">
      {formatPrice(price, isIndexCode(code))}
      {expected && <ExpectedMark />}
    </span>
  );
}

export function StockRateCell({ quote, saved }: Omit<StockCellProps, "code">) {
  return <PercentValue value={shownPriceOf(quote, saved).changeRate} />;
}
