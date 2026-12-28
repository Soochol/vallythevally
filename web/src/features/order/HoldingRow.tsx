import { memo } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import { formatPrice, formatShares } from "../../lib/format";
import { FUNDING_LABEL } from "../../orders/order/funds";
import { SymbolMark } from "../list/SymbolMark";
import type { SymbolRowMenuOf } from "../watch/SymbolRowMenu";
import { formatQuantity } from "../market-window/format";
import { Badge } from "../ui/Badge";
import { holdingRowTitle, oppositeFunding, type ResolvedHolding } from "./holdingsList";
import { percentText, percentTone, profitText, profitTone, signedWonText } from "./holdingSummary";
import { type GoToSymbol, SymbolName } from "./SymbolName";

interface Props {
  readonly row: ResolvedHolding;
  readonly funding: OrderFunding;
  readonly current: boolean;
  readonly compact: boolean;
  readonly goTo: GoToSymbol;
  readonly rowMenuOf: SymbolRowMenuOf;
}

export const HoldingRow = memo(function HoldingRow({ row, funding, current, compact, goTo, rowMenuOf }: Props) {
  const { holding } = row;
  return (
    <li
      data-testid="account-holding"
      data-code={holding.code}
      data-current={current ? "" : undefined}
      title={holdingRowTitle(row, funding)}
      {...rowMenuOf({ code: holding.code, name: holding.name })}
    >
      {!compact && <SymbolMark code={holding.code} name={holding.name} size="result" />}
      <div className="od-h-main">
        <div className="od-h-title">
          {funding === "credit" && <Badge tone="danger" className="od-h-credit">신용</Badge>}
          <SymbolName code={holding.code} name={holding.name} title={holding.name} goTo={goTo} />
        </div>
        <div className="od-h-meta">
          <span className="od-h-qty">{formatShares(holding.quantity)}</span>
          <span className="od-h-avg">{` · ${formatPrice(holding.averagePrice, false)}`}</span>
          {row.counterpartQuantity !== null && (
            <span className="od-h-other">{` · ${FUNDING_LABEL[oppositeFunding(funding)]} ${formatQuantity(row.counterpartQuantity)}`}</span>
          )}
        </div>
      </div>
      <div className="od-h-price">
        <span className="od-h-px">{formatPrice(holding.currentPrice, false)}</span>
        <span className="od-h-rate" data-tone={percentTone(row.changeRate)}>
          {percentText(row.changeRate)}
        </span>
      </div>
      <div className="od-h-cost">
        <span className="od-h-buy">
          <span className="od-h-cost-label">매입 </span>
          <span data-testid="holding-purchase">{formatPrice(row.purchaseAmount, false)}</span>
        </span>
        <span className="od-h-eval">
          <span className="od-h-cost-label">평가 </span>
          <span data-testid="holding-evaluation">{formatPrice(row.evaluationAmount, false)}</span>
        </span>
      </div>
      <div className="od-h-pnl">
        <b className="od-h-profit" data-tone={profitTone(holding.evaluationProfit)}>
          {signedWonText(holding.evaluationProfit)}
        </b>
        <span className="od-h-rate" data-tone={holding.profitRateCenti === null ? undefined : profitTone(holding.profitRateCenti)}>
          {profitText(holding, "percent")}
        </span>
      </div>
    </li>
  );
});
