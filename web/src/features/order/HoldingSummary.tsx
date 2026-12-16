import { memo, useEffect, useRef, useState } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { formatPrice } from "../../lib/format";
import { Badge } from "../ui/Badge";
import { formatQuantity, formatWon } from "../market-window/format";
import { FundsPopover } from "./FundsPopover";
import { buyableName, type CreditFundsState, FUNDING_LABEL } from "../../orders/order/funds";
import { ALL_SELLING_TEXT, costTitle, type HoldingCells, type HoldingView, type ProfitUnit, profitDisplay, profitTone, sellableFill, THEN_UNKNOWN_TEXT, thenCells } from "./holdingSummary";

interface Props {
  readonly id: string;
  readonly account: string | null;
  readonly accountText: string;
  readonly balance: TradingBalance | null;
  readonly holding: TradingHolding | null;
  readonly orderable: TradingOrderable | null;
  readonly funding: OrderFunding;
  readonly credit: CreditFundsState;
  readonly buyableProblem: string | null;
  readonly sellOrdered: number;
  readonly unit: ProfitUnit;
  readonly onUnit: () => void;
  readonly onFill: (input: string) => void;
  readonly view?: HoldingView;
}

const NOW_BADGE_TITLE = "복기 시각이 아니라 지금 계좌 값";

const THEN_BADGE_TITLE = "복기 시각의 값";

const LIVE_VIEW: HoldingView = { kind: "live" };

export const HoldingSummary = memo(function HoldingSummary({ id, account, accountText, balance, holding, orderable, funding, credit, buyableProblem, sellOrdered, unit, onUnit, onFill, view = LIVE_VIEW }: Props) {
  const fill = sellableFill(holding, sellOrdered);
  const allSelling = holding !== null && sellOrdered > 0 && fill === null;
  const [funds, setFunds] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const summary = root.current;
    if (!funds || !summary) return;
    const observer = new ResizeObserver(() => {
      if (summary.getClientRects().length === 0) setFunds(false);
    });
    observer.observe(summary);
    return () => observer.disconnect();
  }, [funds]);
  const activeAmount = funding === "cash"
    ? (orderable?.amount ?? null)
    : credit.kind === "ready"
      ? (credit.data.eligible ? credit.data.amount : 0)
      : null;
  const shownFunding = orderable === null ? null : funding;
  const cells: HoldingCells = view.kind === "then"
    ? thenCells(view, unit)
    : {
        quantity: holding === null ? "-" : formatQuantity(holding.quantity),
        average: holding === null ? "-" : formatPrice(holding.averagePrice, false),
        profit: profitDisplay(holding, unit),
        tone: holding === null ? undefined : profitTone(holding.evaluationProfit),
        title: allSelling ? ALL_SELLING_TEXT : costTitle(holding),
        unknownText: null,
      };
  const nowTag = (
    <Badge tone="warning" size="sm" className="od-now-badge"><span data-testid="summary-now-badge" title={NOW_BADGE_TITLE}>지금</span></Badge>
  );
  return (
    <div ref={root} id={id} className="od-summary" data-testid="order-summary">
      <div className="od-summary-holding">
        {view.kind === "now_during_replay" && nowTag}
        {view.kind === "then" && <Badge tone="accent" size="sm" className="od-now-badge"><span data-testid="summary-then-badge" title={THEN_BADGE_TITLE}>당시</span></Badge>}
        {cells.unknownText !== null ? (
          <span className="od-kv od-then-unknown" data-testid="summary-then-unknown" title={cells.title}>
            <b data-short="평단 불명"><i>{THEN_UNKNOWN_TEXT}</i></b>
          </span>
        ) : (
          <>
            <button type="button" className="od-kv od-held" data-testid="summary-quantity" disabled={view.kind === "then" || fill === null} title={cells.title} onClick={() => view.kind !== "then" && fill && onFill(fill)}>
              <span className="od-kv-label">보유</span>
              <b>{cells.quantity}</b>
            </button>
            <div className="od-kv od-average" data-testid="summary-average" title={view.kind === "then" ? cells.title : undefined}>
              <span className="od-kv-label">평단</span>
              <b title={cells.average === "-" ? undefined : cells.average}>{cells.average}</b>
            </div>
            <button type="button" className="od-kv" data-testid="summary-profit" data-tone={cells.tone} title={view.kind === "then" ? cells.title : undefined} onClick={onUnit}>
              <b className="od-profit-value" data-alt={cells.profit.alternate} title={cells.profit.current}><span>{cells.profit.current}</span></b>
            </button>
          </>
        )}
      </div>
      <button type="button" ref={opener} className="ui-chip od-buyable-chip" data-size="xs" data-testid="summary-buyable" data-funding={shownFunding ?? undefined} data-unpaid={orderable !== null && orderable.unpaid > 0 ? orderable.unpaid : undefined} aria-label={buyableName(shownFunding)} aria-expanded={funds} disabled={orderable === null} title={buyableProblem ?? buyableName(shownFunding)} onClick={() => setFunds((open) => !open)}>
        {view.kind === "then" && nowTag}
        {shownFunding !== null
          ? <span className="od-funding-tag" data-testid="order-funding" data-funding={shownFunding}>{FUNDING_LABEL[shownFunding]}</span>
          : <span className="od-kv-label">매수 가능</span>}
        {orderable !== null && orderable.unpaid > 0 && <i className="od-unpaid-dot" aria-label="미수금 있음" />}
        <b title={activeAmount === null ? undefined : formatWon(activeAmount)}>{activeAmount === null ? "-" : formatWon(activeAmount)}</b>
      </button>
      {funds && orderable !== null && <FundsPopover account={account} accountText={accountText} balance={balance} orderable={orderable} funding={funding} credit={credit} opener={opener} onClose={() => setFunds(false)} />}
    </div>
  );
});
