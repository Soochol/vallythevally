import { memo } from "react";
import { direction, formatPrice } from "../../lib/format";
import { highlightTier } from "./highlight";
import { formatSecond, type TradeRow as TradeRowData } from "./tape";

const FRESH_MS = 900;

function priceColor(row: TradeRowData, previousClose: number | null): "up" | "down" | "flat" {
  if (previousClose !== null && previousClose > 0) return direction(row.price - previousClose);
  return row.side === "buy" ? "up" : row.side === "sell" ? "down" : "flat";
}

export const TradeRow = memo(function TradeRow({
  row,
  previousClose,
  tiersWon,
}: {
  row: TradeRowData;
  previousClose: number | null;
  tiersWon: readonly number[];
}) {
  const tier = highlightTier(row, tiersWon);
  const fresh = row.origin === "live" && Date.now() - row.receivedAt < FRESH_MS;
  return (
    <div role="row" className="tr-row" data-testid="trade-row" data-side={row.side} data-hl={tier > 0 ? tier : undefined} data-fresh={fresh ? "" : undefined} data-price={row.price}>
      <span role="cell" className="tr-time">{formatSecond(row.secondOfDay)}</span>
      <span role="cell" className="tr-price" data-dir={priceColor(row, previousClose)}>{formatPrice(row.price, false)}</span>
      <span role="cell" className="tr-qty">{formatPrice(row.quantity, false)}</span>
    </div>
  );
});
