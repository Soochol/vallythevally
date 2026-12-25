import { memo } from "react";
import { direction, formatPrice } from "../../lib/format";
import { isTradeHighlighted } from "../../layout/windows/tradeHighlight";
import { usePriceLinked } from "../market-window/PriceLinkScope";
import { formatSecond, type TradeRow as TradeRowData } from "../../feed/tradeTape";

const FRESH_MS = 900;

function priceColor(row: TradeRowData, previousClose: number | null): "up" | "down" | "flat" {
  if (previousClose !== null && previousClose > 0) return direction(row.price - previousClose);
  return row.side === "buy" ? "up" : row.side === "sell" ? "down" : "flat";
}

export const TradeRow = memo(function TradeRow({
  row,
  previousClose,
  thresholdWon,
}: {
  row: TradeRowData;
  previousClose: number | null;
  thresholdWon: number | null;
}) {
  const linked = usePriceLinked(row.price);
  const highlighted = isTradeHighlighted(row, thresholdWon);
  const fresh = row.origin === "live" && Date.now() - row.receivedAt < FRESH_MS;
  return (
    <div role="row" className="tr-row" data-testid="trade-row" data-side={row.side} data-hl={highlighted ? "" : undefined} data-fresh={fresh ? "" : undefined} data-price={row.price} data-linked={linked ? "" : undefined}>
      <span role="cell" className="tr-time">{formatSecond(row.secondOfDay)}</span>
      <span role="cell" className="tr-price" data-dir={priceColor(row, previousClose)}>{formatPrice(row.price, false)}</span>
      <span role="cell" className="tr-qty">{formatPrice(row.quantity, false)}</span>
    </div>
  );
});
