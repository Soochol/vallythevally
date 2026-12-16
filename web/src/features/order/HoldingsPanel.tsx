import { useCallback, useMemo, useState } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { formatWon } from "../../lib/format";
import { FUNDING_LABEL } from "../../orders/order/funds";
import type { WatchQuote } from "../../stores/quoteBook";
import { useWatchQuotes } from "../../stores/watchQuote";
import { ColHead, SortHead } from "../ui/ColHead";
import { HoldingRow } from "./HoldingRow";
import {
  counterpartQuantities,
  type HoldingsSortKey,
  type HoldingsSortTrigger,
  nextHoldingsSort,
  reconcileOrderedCodes,
  resolveHolding,
  sortedHoldingCodes,
  summarizeHoldings,
  summarizeOtherFunding,
} from "./holdingsList";
import { holdingsForFunding, percentText, percentTone, profitTone, signedWonText } from "./holdingSummary";
import type { GoToSymbol } from "./SymbolName";

interface Props {
  readonly balance: TradingBalance | null;
  readonly funding: OrderFunding;
  readonly symbolCode: SymbolCode;
  readonly activeHolding: TradingHolding | null;
  readonly goTo: GoToSymbol;
}

interface OrderState {
  readonly sort: HoldingsSortKey;
  readonly codes: readonly string[];
}

const EMPTY_WATCH: WatchQuote = { quote: undefined, limited: false, stale: false };

export function HoldingsPanel({ balance, funding, symbolCode, activeHolding, goTo }: Props) {
  const activeHoldings = holdingsForFunding(balance, funding);
  const codes = useMemo(() => activeHoldings.map((holding) => holding.code), [activeHoldings]);
  const watches = useWatchQuotes(codes);
  const counterparts = useMemo(() => counterpartQuantities(balance, funding), [balance, funding]);
  const resolvedRows = useMemo(
    () =>
      activeHoldings.map((holding) =>
        resolveHolding({
          holding,
          activeHolding,
          watch: watches.get(holding.code) ?? EMPTY_WATCH,
          counterpartQuantity: counterparts.get(holding.code) ?? null,
        }),
      ),
    [activeHoldings, activeHolding, watches, counterparts],
  );

  const [order, setOrder] = useState<OrderState>(() => ({
    sort: "evaluation",
    codes: sortedHoldingCodes(resolvedRows, "evaluation"),
  }));

  const reconciledCodes = reconcileOrderedCodes(order.codes, resolvedRows, order.sort);
  if (reconciledCodes !== order.codes) {
    setOrder({ sort: order.sort, codes: reconciledCodes });
  }

  const handleSort = useCallback(
    (trigger: HoldingsSortTrigger) => {
      const nextSort = nextHoldingsSort(order.sort, trigger);
      setOrder({
        sort: nextSort,
        codes: sortedHoldingCodes(resolvedRows, nextSort),
      });
    },
    [order.sort, resolvedRows],
  );

  const rowByCode = useMemo(() => new Map(resolvedRows.map((row) => [row.holding.code, row] as const)), [resolvedRows]);
  const orderedRows = useMemo(
    () => reconciledCodes.flatMap((code) => {
      const row = rowByCode.get(code);
      return row === undefined ? [] : [row];
    }),
    [reconciledCodes, rowByCode],
  );

  const totals = useMemo(() => summarizeHoldings(orderedRows), [orderedRows]);
  const otherFunding = useMemo(() => summarizeOtherFunding(balance, funding), [balance, funding]);

  return (
    <>
      {orderedRows.length > 0 ? (
        <>
          <div className="od-holdings-summary" data-testid="holdings-summary">
            <div className="od-holdings-summary-top">
              <b className="od-holdings-summary-profit" data-tone={profitTone(totals.totalProfit)} data-testid="holdings-total-profit">
                {signedWonText(totals.totalProfit)}
              </b>
              <span
                className="od-holdings-summary-rate"
                data-tone={percentTone(totals.totalReturnPct)}
                data-testid="holdings-total-rate"
              >
                {percentText(totals.totalReturnPct)}
              </span>
            </div>
            <div className="od-holdings-summary-sub">
              <span className="od-holdings-summary-item">
                <span className="od-holdings-summary-label">매입</span>
                <span className="od-holdings-summary-value" data-testid="holdings-total-purchase">{formatWon(totals.totalPurchase)}</span>
              </span>
              <span className="od-holdings-summary-item">
                <span className="od-holdings-summary-label">평가</span>
                <span className="od-holdings-summary-value" data-testid="holdings-total-evaluation">{formatWon(totals.totalEvaluation)}</span>
              </span>
            </div>
          </div>
          <ColHead className="od-rows-head" data-kind="holdings">
            <span>종목</span>
            <SortHead cell="span" align="end" direction={order.sort === "changeRate" ? "descending" : null} onSort={() => handleSort("changeRate")}>현재가</SortHead>
            <SortHead cell="span" align="end" direction={order.sort === "profit" ? "descending" : null} onSort={() => handleSort("profit")}>평가손익</SortHead>
          </ColHead>
          <ul className="od-rows" data-kind="holdings" data-testid="account-holdings">
            {orderedRows.map((row) => (
              <HoldingRow
                key={row.holding.code}
                row={row}
                funding={funding}
                current={row.holding.code === symbolCode}
                goTo={goTo}
              />
            ))}
          </ul>
        </>
      ) : (
        <p className="od-list-empty">보유종목이 없습니다</p>
      )}
      {otherFunding !== null && (
        <div className="od-holdings-other" data-testid="holdings-other-funding">
          {`${FUNDING_LABEL[otherFunding.funding]} ${otherFunding.count}종목 별도 · ${signedWonText(otherFunding.totalProfit)}`}
        </div>
      )}
    </>
  );
}
