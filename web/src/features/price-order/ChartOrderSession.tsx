import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import type { ChartController } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { tradingHoursForTime } from "../../lib/marketSession";
import type { ValueStore } from "../../lib/valueStore";
import { useOrderSettings } from "../../stores/ui";
import { useBookReplayOrderLock } from "../book-replay/useBookReplay";
import { etfOrEtnAfterHoursText, isEtfOrEtnAfterHours } from "../order/holdingSummary";
import { krxLastNow, useKrxLast } from "../order/krxLast";
import { OrderConfirm } from "../order/OrderConfirm";
import { checkContextOf } from "../order/orderCommand";
import { OrderStatusBar } from "../order/OrderStatusBar";
import { currentPriceOf } from "../price-alerts/currentPrice";
import { FUNDING_LABEL } from "../../orders/order/funds";
import { type OrderSessionAccount, type OrderSessionMarket, useOrderSession, useOrderSessionAccount } from "../order/useOrderSession";
import { useStopLimitGate } from "../order/useStopLimitGate";
import { useLiveGate } from "../workspace/windowVisibility";
import { chartOrderLines, draftQuantity, type PriceDraft, type PriceRequest, type SideView } from "./chartOrder";
import { OrderLines } from "./OrderLines";
import { buyingText, holdingText, NO_PANE_ACCOUNT, OrderPane } from "./OrderPane";
import { PricePopover } from "./PricePopover";
import { useChartQuote, type ChartQuote } from "./useChartQuote";

export interface ChartOrderProps {
  readonly cellId: WindowId;
  readonly code: SymbolCode;
  readonly name: string;
  readonly ctl: RefObject<ChartController | null>;
  readonly axisWidth: number;
  readonly request: PriceRequest | null;
  readonly plusRoot: RefObject<HTMLDivElement | null>;
  readonly previewTop: ValueStore<number | null>;
  readonly onClose: () => void;
}

export interface DraftState {
  readonly draft: PriceDraft | null;
  readonly edit: (patch: Partial<PriceDraft>) => void;
  readonly linesRoot: RefObject<HTMLDivElement | null>;
}

const FALLBACK_BLOCK_TEXT = "지금은 주문할 수 없습니다";

function chartMarket(code: SymbolCode, quote: ChartQuote, replayLocked: boolean, readKrxLast: () => number | null): OrderSessionMarket {
  return {
    feed: { lastPrice: quote.last, previousClose: null, receiving: true, rejected: null },
    lastPriceNow: () => currentPriceOf(code),
    krxLastNow: readKrxLast,
    liveQuotes: null,
    bounds: quote.bounds,
    replayLocked,
    symbolInfo: quote.info,
    replay: { kind: "live" },
    replayEnabled: false,
    closingNote: null,
    feedClosed: false,
  };
}

function useSessionBlock(account: OrderSessionAccount, writable: boolean, quote: ChartQuote): string | null {
  const now = useMarketSessionSeconds(useLiveGate(), true);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  if (!writable) return account.access.reason ?? FALLBACK_BLOCK_TEXT;
  const hours = tradingHoursForTime(now, tradingHours);
  return isEtfOrEtnAfterHours(now, quote.info ?? null, hours) ? etfOrEtnAfterHoursText(hours) : null;
}

export function ChartOrderSession({ cellId, code, name, ctl, axisWidth, request, plusRoot, previewTop, onClose, draft, edit, linesRoot }: ChartOrderProps & DraftState) {
  const account = useOrderSessionAccount(cellId, code);
  const gate = useStopLimitGate(account.route.capabilities);
  const quote = useChartQuote(code);
  const client = useQueryClient();
  const live = useLiveGate();
  const [stopHeld, setStopHeld] = useState(false);
  const replayLocked = useBookReplayOrderLock(code, cellId);
  const settings = useOrderSettings();
  const session = useOrderSession(account, {
    id: cellId,
    code,
    market: chartMarket(code, quote, replayLocked, () => krxLastNow(client, code)),
    entry: {
      quantity: draft === null ? 0 : draftQuantity(draft),
      buyRatio: settings.presetMode === "buy" ? draft?.buyRatio ?? null : null,
      onBuyRatioSpent: () => edit({ buyRatio: null }),
    },
  });
  const sessionBlock = useSessionBlock(account, session.writable, quote);
  const { data, commands, statusBar, holding, accountRef, accountText, funding } = session;
  const krxLast = useKrxLast(code, live && (request !== null || stopHeld || commands.confirm?.stop === true));
  const lines = useMemo(() => chartOrderLines(data.groups, data.stopGroups), [data.groups, data.stopGroups]);
  const [orderedHere, setOrderedHere] = useState(false);
  const place = ({ side, reach }: SideView) => {
    if (reach === null) return;
    setOrderedHere(true);
    commands.placeOnReach(side, reach);
    onClose();
  };
  const hasStatus = orderedHere && (statusBar.status !== null || statusBar.queued > 0 || statusBar.blocked || statusBar.dataProblem?.kind === "failed");

  return (
    <>
      <OrderLines
        ctl={ctl}
        root={linesRoot}
        symbol={code}
        kind={quote.info?.kind ?? null}
        axisWidth={axisWidth}
        previewTop={previewTop}
        preview={request === null || draft === null ? null : draft.price}
        lines={lines}
        last={quote.last}
        rule={quote.rule}
        bounds={quote.bounds}
        writable={session.writable && !replayLocked}
        onPreview={(price) => edit({ price })}
        onMove={(grabbed, to) => {
          setOrderedHere(true);
          commands.moveOrders(grabbed.orders, to, quote.rule, quote.bounds);
        }}
        onCancel={(group) => {
          setOrderedHere(true);
          const [first, ...rest] = group.orders;
          if (first !== undefined && rest.length === 0) commands.cancelOne(first.orderNo);
          else commands.cancelGroups([group]);
        }}
        onDragOrder={onClose}
        onStopHeld={setStopHeld}
      />
      {request !== null && draft !== null && (
        <PricePopover key={request.seq} cellId={cellId} code={code} name={name} request={request} draft={draft} quote={quote} linesRoot={linesRoot} plusRoot={plusRoot} onPrice={(price) => edit({ price })} onClose={onClose}>
          <OrderPane
            cellId={cellId}
            code={code}
            draft={draft}
            edit={edit}
            quote={quote}
            krxLast={krxLast}
            gate={gate}
            replayLocked={replayLocked}
            account={accountRef === null ? { ...NO_PANE_ACCOUNT, aside: "" } : { present: true, text: `${accountText} · ${FUNDING_LABEL[funding]}`, aside: `${buyingText(data.capacity.buying?.amount ?? null)} · ${holdingText(holding)}` }}
            sessionBlock={sessionBlock}
            check={checkContextOf({ capacity: data.capacity, nxtNotTraded: session.nxtNotTraded, quotes: session.quotes })}
            checkPriced={session.checkPriced}
            hasHolding={holding !== null}
            onPlace={place}
          />
        </PricePopover>
      )}
      {hasStatus && (
        <div className="cpo-status phone:hidden" data-private="omit" data-chart-control>
          <OrderStatusBar {...statusBar} />
        </div>
      )}
      {commands.confirm !== null && <OrderConfirm request={commands.confirm} onClose={commands.clearConfirm} />}
    </>
  );
}
