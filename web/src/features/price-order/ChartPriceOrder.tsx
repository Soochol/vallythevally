import { useEffect, useRef, useState } from "react";
import { useKeyPresenceStore, accountNeedsReconnect } from "../../stores/keyPresence";
import { useKiwoomOnlyLink } from "../../stores/kiwoomLink";
import { useUiStore } from "../../stores/ui";
import { useBookReplayOrderLock } from "../book-replay/useBookReplay";
import { useOrderKeyMissing } from "../order/KeyGate";
import { checkOrder, type OrderEntry } from "../order/orderCheck";
import { useOrderWindowAccount } from "../order/useOrderAccount";
import { orderAccessOf, useOpenOrders } from "../order/useOrderData";
import { ordersRuntime } from "../../orders/start";
import type { StopLimitGate } from "../order/priceReach";
import { ChartOrderSession, type ChartOrderProps, type DraftState } from "./ChartOrderSession";
import { isChartOrder, openDraft, type PriceDraft, startingQuantity } from "./chartOrder";
import { OrderLines } from "./OrderLines";
import { NO_PANE_ACCOUNT, OrderPane } from "./OrderPane";
import { PricePopover } from "./PricePopover";
import { useChartQuote } from "./useChartQuote";
import "./priceOrder.css";

const NO_CHECK = { buying: null, sellable: null, nxtNotTraded: false };
const UNGATED: StopLimitGate = { kind: "open" };
const checkWithoutAccount = (entry: OrderEntry) => checkOrder(entry, NO_CHECK);
const ignore = (): void => {};

function useDraft(request: ChartOrderProps["request"], code: string): DraftState {
  const linesRoot = useRef<HTMLDivElement>(null);
  const fresh = () => {
    if (request === null) return null;
    const { orderEntries, orderSettings } = useUiStore.getState().prefs;
    return openDraft(request, startingQuantity(orderEntries, code, orderSettings.keepLastEntry));
  };
  const [draft, setDraft] = useState<PriceDraft | null>(fresh);
  if (request !== null && draft?.seq !== request.seq) setDraft(fresh());
  const edit = (patch: Partial<PriceDraft>) => setDraft((current) => (current === null ? null : { ...current, ...patch }));
  return { draft, edit, linesRoot };
}

function OpenOrderWatch({ code, onFound }: { readonly code: string; readonly onFound: () => void }) {
  const choice = useOrderWindowAccount();
  const link = useKiwoomOnlyLink();
  const accountRef = choice.current?.ref ?? null;
  const needsReconnect = useKeyPresenceStore((state) => accountNeedsReconnect(state, accountRef));
  const { data } = useOpenOrders(accountRef, orderAccessOf(choice, link, undefined, needsReconnect).open);
  const found = data?.orders.some((order) => isChartOrder(order, code)) ?? false;
  useEffect(() => {
    if (found) onFound();
  }, [found, onFound]);
  return null;
}

function AccountlessOrder({ cellId, code, name, ctl, axisWidth, request, plusRoot, previewTop, onClose, draft, edit, linesRoot }: ChartOrderProps & DraftState) {
  const quote = useChartQuote(code);
  const replayLocked = useBookReplayOrderLock(code, cellId);
  if (request === null || draft === null) return null;
  return (
    <>
      <OrderLines cellId={cellId} ctl={ctl} root={linesRoot} symbol={code} kind={quote.info?.kind ?? null} axisWidth={axisWidth} previewTop={previewTop} preview={draft.price} lines={[]} last={quote.last} rule={quote.rule} bounds={quote.bounds} writable={false} onPreview={(price) => edit({ price })} onMove={ignore} onCancel={ignore} onDragOrder={onClose} onStopHeld={ignore} />
      <PricePopover key={request.seq} cellId={cellId} code={code} name={name} request={request} draft={draft} quote={quote} linesRoot={linesRoot} plusRoot={plusRoot} onPrice={(price) => edit({ price })} onClose={onClose}>
        <OrderPane cellId={cellId} code={code} draft={draft} edit={edit} quote={quote} krxLast={null} gate={UNGATED} replayLocked={replayLocked} account={NO_PANE_ACCOUNT} sessionBlock={null} check={NO_CHECK} checkPriced={checkWithoutAccount} hasHolding={false} onPlace={ignore} />
      </PricePopover>
    </>
  );
}

export function ChartPriceOrder(props: ChartOrderProps) {
  const keyMissing = useOrderKeyMissing();
  const accountless = keyMissing || ordersRuntime() === null;
  const state = useDraft(props.request, props.code);
  const [attached, setAttached] = useState(false);
  if (!accountless && !attached && props.request !== null) setAttached(true);
  if (accountless) return props.request === null ? null : <AccountlessOrder {...props} {...state} />;
  if (!attached) return <OpenOrderWatch code={props.code} onFound={() => setAttached(true)} />;
  return <ChartOrderSession {...props} {...state} />;
}
