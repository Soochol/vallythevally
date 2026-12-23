import type { ReactNode } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import { formatPrice, formatShares, formatWon } from "../../lib/format";
import { SIDE_LABEL } from "../../lib/orderSide";
import { SymbolMark } from "../list/SymbolMark";
import { formatQuantity } from "../market-window/format";
import { formatFillTime } from "./holdingSummary";
import { type GoToSymbol, SymbolName } from "./SymbolName";
import type { TradeTotals } from "./tradeTotals";

const SIDES: readonly OrderSide[] = ["buy", "sell"];
const HOUR_MINUTE_LENGTH = 5;

export function TradeSummary({ totals }: { readonly totals: TradeTotals }) {
  return (
    <div data-testid="trade-summary">
      <p className="od-list-total" data-testid="trade-total">{totals.amount === null ? "-" : formatWon(totals.amount)}</p>
      {totals.amount !== null && (
        <div className="od-side-bar" aria-hidden="true">
          {SIDES.filter((side) => totals[side].amount > 0).map((side) => <i key={side} data-side={side} style={{ flexGrow: totals[side].amount }} />)}
        </div>
      )}
      <p className="od-list-legend">
        {SIDES.map((side) => (
          <span key={side} data-testid={`trade-total-${side}`}>
            <b data-side={side}>{SIDE_LABEL[side]}</b>
            <span className="od-legend-count"> {totals[side].count}건</span>
            {" "}
            {formatWon(totals[side].amount)}
          </span>
        ))}
      </p>
    </div>
  );
}

interface TradeRowProps {
  readonly testId: string;
  readonly code: string;
  readonly name: string;
  readonly side: OrderSide;
  readonly sideText: string;
  readonly time: string;
  readonly quantity: number;
  readonly orderedQuantity?: number;
  readonly priceText: string;
  readonly amount: number | null;
  readonly current: boolean;
  readonly compact: boolean;
  readonly goTo: GoToSymbol;
  readonly action?: ReactNode;
}

export function TradeRow({ testId, code, name, side, sideText, time, quantity, orderedQuantity = quantity, priceText, amount, current, compact, goTo, action }: TradeRowProps) {
  const clock = formatFillTime(time);
  const filled = orderedQuantity - quantity;
  const quantityText = filled > 0 ? `${formatQuantity(quantity)} / ${formatShares(orderedQuantity)}` : formatShares(quantity);
  return (
    <li data-side={side} data-testid={testId} data-current={current ? "" : undefined}>
      {!compact && <SymbolMark code={code} name={name} size="result" />}
      <div className="od-t-main">
        <SymbolName code={code} name={name} title={name} goTo={goTo} />
        <span className="od-t-meta">
          <span className="od-side" data-side={side}>{sideText}</span>
          <span className="od-time">{clock.slice(0, HOUR_MINUTE_LENGTH)}<span className="od-time-seconds">{clock.slice(HOUR_MINUTE_LENGTH)}</span></span>
        </span>
      </div>
      <div className="od-t-quantity">
        <b>{quantityText}</b>
        {filled > 0 && (
          <span className="od-t-progress" role="img" aria-label={`${formatShares(filled)} 체결`}>
            <i style={{ width: `${(filled / orderedQuantity) * 100}%` }} />
          </span>
        )}
      </div>
      <div className="od-t-price">
        <b>{priceText}</b>
        <span className="od-t-amount">{amount === null ? "-" : formatPrice(amount, false)}</span>
        <span className="od-t-narrow-quantity">{quantityText}</span>
      </div>
      {action}
    </li>
  );
}
