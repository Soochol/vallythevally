import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { ChevronIcon } from "../../ui/icons";
import { NO_FIT_STEPS, useRowFit } from "../ui/useRowFit";
import { Figure, FigureButton, TextButton, WindowSummary } from "../ui/WindowRows";
import { formatWon } from "../market-window/format";
import { FundsPopover } from "./FundsPopover";
import { buyableName, cashMarginLimit, type CreditFundsState, FUNDING_LABEL } from "../../orders/order/funds";
import { fillSummaryTitle, holdingCells, type HoldingView, holdsNothing, type ProfitUnit, sellableFill, shortBuyableText, shortProfitText, shownProfitWon, sideFillSummaryText, THEN_UNKNOWN_TEXT } from "./holdingSummary";

interface HoldingProps {
  readonly holding: TradingHolding | null;
  readonly sellOrdered: number;
  readonly unit: ProfitUnit;
  readonly onUnit: () => void;
  readonly onFill: (input: string) => void;
  readonly view?: HoldingView;
  readonly labels?: "inline" | "tooltip";
  readonly quantityNow?: number | null;
  readonly trailing?: ReactNode;
}

const FIT_STEPS = ["account", "amount", "chevron", "profit", "tight", "average", "shrink"] as const;

const NOW_BADGE_TITLE = "복기 시각이 아니라 지금 계좌 값";

const THEN_BADGE_TITLE = "복기 시각의 값";

const LIVE_VIEW: HoldingView = { kind: "live" };

function NowTag() {
  return <span className="win-tag od-now-badge" data-tone="warning" data-testid="summary-now-badge" title={NOW_BADGE_TITLE}>지금</span>;
}

export const HoldingSummary = memo(function HoldingSummary({ holding, sellOrdered, unit, onUnit, onFill, view = LIVE_VIEW, labels = "inline", quantityNow = null, trailing }: HoldingProps) {
  const fill = sellableFill(holding, sellOrdered);
  const cells = holdingCells(view, holding, unit);
  const named = labels === "tooltip";
  const row = useRef<HTMLDivElement>(null);
  useRowFit(row, named ? FIT_STEPS : NO_FIT_STEPS);
  const profitWon = named && unit === "won" ? shownProfitWon(view, holding) : null;
  const nameTip = (name: string) => ({ title: cells.statusTitle ?? name, "data-hover-tooltip": "" });
  return (
    <WindowSummary ref={row} buttons data-labels={labels} className="od-summary" data-testid="order-summary">
      {view.kind === "now_during_replay" && <NowTag />}
      {view.kind === "then" && <span className="win-tag od-now-badge" data-tone="accent" data-testid="summary-then-badge" title={THEN_BADGE_TITLE}>당시</span>}
      {cells.unknownText !== null ? (
        <span className="od-then-unknown" data-testid="summary-then-unknown" title={cells.statusTitle}>
          <b data-short="평단 불명"><i>{THEN_UNKNOWN_TEXT}</i></b>
        </span>
      ) : named && holdsNothing(view, quantityNow) ? (
        <span className="od-no-holding" data-testid="summary-none">보유 없음</span>
      ) : named ? (
        <>
          <FigureButton data-private="" data-testid="summary-quantity" className="od-held" aria-label={`보유 ${cells.quantity}`} disabled={view.kind === "then" || fill === null} {...nameTip(cells.purchaseTitle === undefined ? "보유수량" : `보유수량 · ${cells.purchaseTitle}`)} onClick={() => view.kind !== "then" && fill && onFill(fill)}>
            {cells.quantity}
          </FigureButton>
          <Figure role="group" aria-label={`평균단가 ${cells.average}`} className="od-average" data-private="" data-testid="summary-average" {...nameTip("평균단가")}>
            {cells.average}
          </Figure>
          <FigureButton className="od-profit" data-private="" data-testid="summary-profit" tone={cells.tone} aria-label={`평가손익 ${cells.profit.current}`} {...nameTip("평가손익")} onClick={onUnit}>
            <span className="od-profit-value" data-alt={cells.profit.alternate} data-short={profitWon === null ? undefined : shortProfitText(profitWon)}><span>{cells.profit.current}</span></span>
          </FigureButton>
        </>
      ) : (
        <>
          <FigureButton label="수량" data-private="" data-testid="summary-quantity" className="od-held" disabled={view.kind === "then" || fill === null} title={cells.purchaseTitle ?? cells.statusTitle} data-hover-tooltip={cells.purchaseTitle !== undefined ? "" : undefined} onClick={() => view.kind !== "then" && fill && onFill(fill)}>
            {cells.quantity}
          </FigureButton>
          <Figure label="평단" className="od-average" data-private="" data-testid="summary-average" title={cells.statusTitle}>
            {cells.average}
          </Figure>
          <FigureButton className="od-profit" data-private="" data-testid="summary-profit" tone={cells.tone} title={cells.statusTitle} onClick={onUnit}>
            <span className="od-profit-value" data-alt={cells.profit.alternate} title={cells.profit.current}><span>{cells.profit.current}</span></span>
          </FigureButton>
        </>
      )}
      {view.kind === "then" && view.fills !== null && (
        <span className="win-figure od-then-fills" data-private="" data-testid="summary-then-fills" title={fillSummaryTitle(view.fills)}>
          <span className="win-figure-label">체결</span>
          {view.fills.buy.count > 0 && (
            <b className="win-figure-value" data-tone="up" data-testid="summary-then-fills-buy">
              {sideFillSummaryText("buy", view.fills.buy)}
            </b>
          )}
          {view.fills.sell.count > 0 && (
            <b className="win-figure-value" data-tone="down" data-testid="summary-then-fills-sell">
              {sideFillSummaryText("sell", view.fills.sell)}
            </b>
          )}
        </span>
      )}
      {trailing}
    </WindowSummary>
  );
});

interface BuyableProps {
  readonly account: string | null;
  readonly accountText: string;
  readonly balance: TradingBalance | null;
  readonly orderable: TradingOrderable | null;
  readonly funding: OrderFunding;
  readonly credit: CreditFundsState;
  readonly buyableProblem: string | null;
  readonly view?: HoldingView;
}

export const BuyableChip = memo(function BuyableChip({ account, accountText, balance, orderable, funding, credit, buyableProblem, view = LIVE_VIEW }: BuyableProps) {
  const [funds, setFunds] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const chip = opener.current;
    if (!funds || !chip) return;
    const observer = new ResizeObserver(() => {
      if (chip.getClientRects().length === 0) setFunds(false);
    });
    observer.observe(chip);
    return () => observer.disconnect();
  }, [funds]);
  const activeAmount = funding === "credit"
    ? (credit.kind === "ready" ? (credit.data.eligible ? credit.data.amount : 0) : null)
    : orderable === null
      ? null
      : funding === "cash"
        ? orderable.cashAmount
        : cashMarginLimit(orderable).amount;
  const shownFunding = orderable === null ? null : funding;
  return (
    <>
      <TextButton
        ref={opener}
        className="od-buyable-chip"
        data-private=""
        data-testid="summary-buyable"
        data-funding={shownFunding ?? undefined}
        data-unpaid={orderable !== null && orderable.unpaid > 0 ? orderable.unpaid : undefined}
        aria-label={buyableName(shownFunding)}
        expanded={funds}
        disabled={orderable === null}
        title={buyableProblem ?? buyableName(shownFunding)}
        onClick={() => setFunds((open) => !open)}
      >
        {view.kind === "then" && <NowTag />}
        {shownFunding !== null
          ? <span className="od-funding-tag" data-testid="order-funding" data-funding={shownFunding}>{FUNDING_LABEL[shownFunding]}</span>
          : <span className="od-kv-label">매수 가능</span>}
        {orderable !== null && orderable.unpaid > 0 && <i className="od-unpaid-dot" aria-label="미수금 있음" />}
        <b title={activeAmount === null ? undefined : formatWon(activeAmount)} data-short={activeAmount === null ? undefined : shortBuyableText(activeAmount)}><span>{activeAmount === null ? "-" : formatWon(activeAmount)}</span></b>
        <ChevronIcon size={12} />
      </TextButton>
      {funds && orderable !== null && <FundsPopover account={account} accountText={accountText} balance={balance} orderable={orderable} funding={funding} credit={credit} opener={opener} onClose={() => setFunds(false)} />}
    </>
  );
});
