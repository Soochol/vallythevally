import { useCallback, useMemo, useRef, useState } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { formatWon } from "../../lib/format";
import { FUNDING_LABEL } from "../../orders/order/funds";
import type { WatchQuote } from "../../stores/quoteBook";
import { useWatchQuotes } from "../../stores/watchQuote";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { ColHead, SortHead } from "../ui/ColHead";
import { useSymbolRowMenu } from "../watch/SymbolRowMenu";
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
  readonly compact: boolean;
  readonly goTo: GoToSymbol;
}

interface OrderState {
  readonly sort: HoldingsSortKey;
  readonly codes: readonly string[];
}

const EMPTY_WATCH: WatchQuote = { quote: undefined, limited: false, stale: false };

export function HoldingsPanel({ balance, funding, symbolCode, activeHolding, compact, goTo }: Props) {
  const activeHoldings = holdingsForFunding(balance, funding);
  const list = useRef<HTMLUListElement>(null);
  const { rowMenuOf, rowMenu } = useSymbolRowMenu(list);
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

  const purchase = <>매입 <span data-testid="holdings-total-purchase">{formatWon(totals.totalPurchase)}</span></>;
  const evaluation = <>평가 <span data-testid="holdings-total-evaluation">{formatWon(totals.totalEvaluation)}</span></>;
  const aside = compact ? <>{purchase} · {evaluation}</> : `${orderedRows.length}종목`;
  const footer = otherFunding === null ? undefined : (
    <span className="od-holdings-other" data-testid="holdings-other-funding">
      {`${FUNDING_LABEL[otherFunding.funding]} ${otherFunding.count}종목 별도 · ${signedWonText(otherFunding.totalProfit)}`}
    </span>
  );

  return (
    <PopoverFrame head={{ title: "보유종목", aside: orderedRows.length === 0 ? undefined : aside }} footer={footer}>
      {orderedRows.length > 0 ? (
        <>
          <p className="od-holdings-summary" data-testid="holdings-summary">
            <b className="od-holdings-summary-profit" data-tone={profitTone(totals.totalProfit)} data-testid="holdings-total-profit">
              {signedWonText(totals.totalProfit)}
            </b>
            <span className="od-holdings-summary-rate" data-tone={percentTone(totals.totalReturnPct)} data-testid="holdings-total-rate">
              {percentText(totals.totalReturnPct)}
            </span>
          </p>
          {!compact && <p className="od-list-legend"><span>{purchase}</span><span>{evaluation}</span></p>}
          <ColHead className="od-rows-head" data-kind="holdings">
            <span>종목 · 수량 · 평단</span>
            <SortHead cell="span" align="end" direction={order.sort === "changeRate" ? "descending" : null} onSort={() => handleSort("changeRate")}>현재가</SortHead>
            <span className="od-h-head-cost" data-align="end">매입 · 평가</span>
            <SortHead cell="span" align="end" direction={order.sort === "profit" ? "descending" : null} onSort={() => handleSort("profit")}>평가손익</SortHead>
          </ColHead>
          <ul ref={list} className="od-rows" data-kind="holdings" data-testid="account-holdings">
            {orderedRows.map((row) => (
              <HoldingRow
                key={row.holding.code}
                row={row}
                funding={funding}
                compact={compact}
                current={row.holding.code === symbolCode}
                goTo={goTo}
                rowMenuOf={rowMenuOf}
              />
            ))}
          </ul>
          {rowMenu}
        </>
      ) : (
        <p className="od-list-empty">보유종목이 없습니다</p>
      )}
    </PopoverFrame>
  );
}
