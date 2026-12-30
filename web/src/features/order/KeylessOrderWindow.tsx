import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { ladderRowHeightPx } from "../../layout/windows/orderSettings";
import { createValueStore } from "../../lib/valueStore";
import { supportedRoutes } from "../../orders/order/orderCapabilities";
import { useTradeSoundWatch } from "../../stores/tradeSound";
import { useQuoteLateSecs } from "../../feed/quoteLag";
import { useLadderDensity, useOrderSettings, useUiStore } from "../../stores/ui";
import { useWindowReplayActions } from "../book-replay/useWindowReplayActions";
import { useShownRejection } from "../market-window/feedStatus";
import { LadderFooter, TotalFigure } from "../market-window/LadderFooter";
import { ReplayNoneEmpty } from "../market-window/ReplayHead";
import { type InfoPager, useLadderMarket } from "../market-window/useLadderMarket";
import { useLadderView } from "../market-window/useLadderView";
import { EmptyState, ErrorState } from "../overlay/State";
import { useWaitingAlertPrices } from "../price-alerts/useWaitingAlerts";
import { LadderPriceMenu } from "../price-order/LadderPriceMenu";
import { useLadderPriceMenu } from "../price-order/useLadderPriceMenu";
import { WindowHeadSlot } from "../workspace/windowHeadSlot";
import { useWindowVisible } from "../workspace/windowVisibility";
import { KeyGate } from "./KeyGate";
import { type HoverCell, type LadderActions, OrderLadder } from "./OrderLadder";
import type { OrderAccountChoice } from "./orderAccount";
import type { PriceGroup } from "./orderRules";
import { OrderSettingsPopover } from "./OrderSettingsPopover";
import { OrderStatusBar } from "./OrderStatusBar";
import { useOrderDrag } from "./useOrderDrag";
import { useOrderRoute } from "./useOrderRoute";

const NUDGE_MS = 1_200;
const NO_ACCOUNT: OrderAccountChoice = { accounts: [], current: null, fallback: "none" };
const NO_ORDERS: ReadonlyMap<string, PriceGroup> = new Map();
const ignore = (): void => {};
const NO_ACTIONS: LadderActions = { place: ignore, cancelOne: ignore, cancelGroups: ignore };

function useNudge(): { readonly nudged: boolean; readonly nudge: () => void } {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (count === 0) return;
    const timer = setTimeout(() => setCount(0), NUDGE_MS);
    return () => clearTimeout(timer);
  }, [count]);
  const nudge = useCallback(() => setCount((previous) => previous + 1), []);
  return { nudged: count > 0, nudge };
}

const isOrderCell = (target: EventTarget): boolean => target instanceof Element && target.closest("[data-order-cell]") !== null;

export type OrderBlock = "key_missing" | "orders_off";

export const ORDERS_OFF_TEXT = "이 서버에서는 주문할 수 없습니다";

function OrdersOffNotice({ nudged }: { readonly nudged: boolean }) {
  return (
    <section aria-label={ORDERS_OFF_TEXT} data-testid="orders-off" className="od-key" data-nudged={nudged ? "" : undefined}>
      <span>{ORDERS_OFF_TEXT}</span>
    </section>
  );
}

export function KeylessOrderWindow({ id, code, infoPager, block }: { readonly id: WindowId; readonly code: SymbolCode; readonly infoPager: InfoPager; readonly block: OrderBlock }) {
  const windowVisible = useWindowVisible();
  const settings = useOrderSettings();
  const setSettings = useUiStore((s) => s.setOrderSettings);
  const market = useLadderMarket(code, infoPager, settings.skipSpreadGap, id);
  const { feed, replay, footer, symbolInfo } = market;
  useTradeSoundWatch(code, windowVisible && replay.kind === "live");
  const { body, expected } = useLadderView(market, { code, windowId: id, pager: infoPager, pickSource: "order" });
  const replayActions = useWindowReplayActions(code, id);
  const { venue, capabilities, mock } = useOrderRoute(NO_ACCOUNT);
  const rejection = useShownRejection(feed.rejected, market.feedClosed);
  const ladder = useRef<HTMLDivElement>(null);
  const drag = useOrderDrag(ladder, ignore, false);
  const hover = useMemo(() => createValueStore<HoverCell | null>(null), []);
  const { nudged, nudge } = useNudge();
  const lateSecs = useQuoteLateSecs(code);
  const density = useLadderDensity();
  const live = replay.kind === "live";
  const priceMenu = useLadderPriceMenu(live && !market.replayLocked);
  const alertPrices = useWaitingAlertPrices(code);

  return (
    <div className="od" data-testid="order-window" data-symbol={code} data-venue={venue} data-quote-venue={market.venue} data-keyless="" data-rate-hidden={settings.rate ? undefined : ""} data-ladder-density={density} data-replay={live ? undefined : replay.kind}>
      <WindowHeadSlot windowId={id} slot="tools">
        <OrderSettingsPopover settings={settings} venue={venue} routes={supportedRoutes(capabilities)} mock={mock} nxtNotTraded={venue === "nxt" && symbolInfo?.nxtEnabled === false} onChange={setSettings} />
      </WindowHeadSlot>
      {block === "key_missing" ? <KeyGate nudged={nudged} /> : <OrdersOffNotice nudged={nudged} />}
      <div className="bk-ladder od-ladder-wrap" data-state={body.kind === "past" || body.kind === "live" ? undefined : ""} onClick={(event) => { if (isOrderCell(event.target)) nudge(); }} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}>
        {body.kind === "replayNone" ? (
          <ReplayNoneEmpty replay={body.replay} actions={replayActions} />
        ) : body.kind === "past" || body.kind === "live" ? (
          <OrderLadder windowId={id} sessionScope={`${code}:${market.venue}`} lastPrice={live ? feed.lastPrice : null} lastPriceAt={live ? feed.lastPriceAt : null} rows={body.ladder.rows} previousClose={body.ladder.previousClose} groups={NO_ORDERS} writable={false} replaying={!live} previewQuantity={0} buying={null} checkPriced={null} hover={hover} averagePrice={null} dayPrices={body.ladder.dayPrices} limits={body.ladder.limits} divider={settings.divider} rateShown={settings.rate} rowHeightPx={ladderRowHeightPx(density)} ladder={ladder} drag={drag} expectedPrice={body.ladder.expectedPrice} viState={expected.viState} auctionState={expected.auctionState} rowSlots={body.ladder.rowSlots} actions={NO_ACTIONS} onPriceClick={body.ladder.onPriceClick} onPriceMenu={priceMenu.onPriceMenu} alertPrices={live ? alertPrices : undefined} />
        ) : body.failed ? (
          <ErrorState message="호가를 불러오지 못했습니다" retry={body.retry} />
        ) : (
          <EmptyState kind="waiting" title="호가를 기다리는 중입니다" />
        )}
      </div>
      {priceMenu.request !== null && <LadderPriceMenu key={priceMenu.request.seq} code={code} name={symbolInfo?.name ?? code} request={priceMenu.request} last={feed.lastPrice} onClose={priceMenu.close} />}
      <LadderFooter
        className="od-footer"
        testId="order-totals"
        view={footer.view}
        ask={footer.totals.ask}
        bid={footer.totals.bid}
        onToggle={footer.toggle}
        left={<TotalFigure testId="order-total-ask" side="ask" view={footer.view} value={footer.totals.ask} description={footer.totals.description} />}
        right={<TotalFigure testId="order-total-bid" side="bid" view={footer.view} value={footer.totals.bid} description={footer.totals.description} />}
      />
      <OrderStatusBar status={null} queued={0} blocked={false} rejection={rejection} lateSecs={lateSecs} replay={market.replayEnabled ? replay : null} closingNote={market.closingNote} onUndo={ignore} onReconcile={ignore} onDismiss={ignore} />
    </div>
  );
}
