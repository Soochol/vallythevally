import { memo, useRef, useState } from "react";
import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { useStoreValue } from "../../lib/valueStore";
import { formatShares } from "../market-window/format";
import { OrderList, type OrderListItem } from "./OrderList";
import { SIDE_LABEL } from "../../lib/orderSide";
import { afterHoursName } from "./afterHoursOrder";
import { isAmendableOrder, type PriceGroup, type PriceKey, sideTotal } from "./orderRules";
import type { OrderDrag } from "./useOrderDrag";

const COMPACT_FROM = 10_000;
const COMPACT_UNIT = 10_000;

const compactQuantity = (quantity: number): string =>
  quantity < COMPACT_FROM ? quantity.toLocaleString("ko-KR") : `${Number((quantity / COMPACT_UNIT).toFixed(1)).toLocaleString("ko-KR")}만`;

interface Actions {
  cancelOne(orderNo: string): void;
  cancelGroups(keys: readonly PriceKey[]): void;
}

export function OrderTotalCell({ side, groups, writable, actions, drag }: { side: OrderSide; groups: ReadonlyMap<string, PriceGroup>; writable: boolean; actions: Actions; drag: OrderDrag }) {
  const [open, setOpen] = useState(false);
  const dragging = useStoreValue(drag.views, (view) => view?.source.kind === "total" && view.source.side === side);
  const button = useRef<HTMLButtonElement>(null);
  const total = sideTotal(groups, side);
  const sideGroups = [...groups.values()].filter((group) => group.side === side).sort((a, b) => b.price - a.price);
  const items: OrderListItem[] = total.count === 0
    ? [{ kind: "note", label: "걸려 있는 주문이 없습니다" }]
    : sideGroups.flatMap((group) => group.orders.map((order): OrderListItem => ({
      kind: "cancelRow",
      order,
      disabled: !writable,
      onSelect: () => actions.cancelOne(order.orderNo),
    })));
  const head = {
    title: <><span className="od-list-side" data-side={side}>{SIDE_LABEL[side]}</span> 미체결</>,
    aside: total.count === 0 ? undefined : `${total.count}건 · ${formatShares(total.quantity)}`,
  };
  const footer = total.count === 0 ? undefined : { label: `${SIDE_LABEL[side]} 모두 취소`, disabled: !writable, onSelect: () => actions.cancelGroups(sideGroups) };
  return (
    <>
      <button ref={button} type="button" className="od-total" data-testid={`order-total-${side}`} data-side={side} data-empty={total.count === 0 ? "" : undefined} data-drag-disabled={writable ? undefined : ""}
        title={`${SIDE_LABEL[side]} 접수 ${formatShares(total.quantity)} ${total.count}건`} aria-label={`${SIDE_LABEL[side]} 접수 ${formatShares(total.quantity)} ${total.count}건`} aria-haspopup="menu" aria-expanded={open}
        data-dragging={dragging ? "" : undefined}
        onPointerDown={(e) => {
          if (total.count === 0) return;
          if (writable) drag.begin({ source: { kind: "total", side, groups: sideGroups }, origin: (e.currentTarget.closest(".od-footer, .od-totals") ?? e.currentTarget).getBoundingClientRect(), onMoved: () => setOpen(false) }, e);
        }}
        onClick={() => setOpen((was) => !was)}>
        {compactQuantity(total.quantity)} ({total.count})
      </button>
      {open && <OrderList label={`${SIDE_LABEL[side]} 접수 주문`} root={button} placement="top" drag={drag} head={head} items={items} footer={footer} onClose={() => setOpen(false)} />}
    </>
  );
}

const AFTER_HOURS_LOCKED_TEXT = "지금은 주문을 보낼 수 없습니다";

export interface AfterHoursCellProps {
  readonly side: OrderSide;
  readonly session: AfterHoursSession;
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly writable: boolean;
  readonly lockedTitle: string | null;
  readonly orderTitle: string;
  readonly cancelOrders: (orders: readonly TradingOpenOrder[]) => void;
  readonly cancelOne: (orderNo: string) => void;
  readonly onPlace: (side: OrderSide) => void;
  readonly drag: OrderDrag;
}

export function AfterHoursTotalCell({ side, session, groups, writable, lockedTitle, orderTitle, cancelOrders, cancelOne, onPlace, drag }: AfterHoursCellProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const orders = [...groups.values()].filter((group) => group.side === side).flatMap((group) => group.orders).filter((order) => order.afterHours === session);
  const total = { count: orders.length, quantity: orders.reduce((sum, order) => sum + order.openQuantity, 0) };
  const locked = lockedTitle !== null || !writable;
  const name = afterHoursName(session);
  const items: OrderListItem[] = orders.length === 0
    ? [{ kind: "note", label: "걸려 있는 주문이 없습니다" }]
    : orders.map((order): OrderListItem => ({ kind: "cancelRow", order, disabled: !writable, onSelect: () => cancelOne(order.orderNo) }));
  const head = {
    title: <><span className="od-list-side" data-side={side}>{SIDE_LABEL[side]}</span> {name} 미체결</>,
    aside: total.count === 0 ? undefined : `${total.count}건 · ${formatShares(total.quantity)}`,
  };
  const footer = orders.length === 0 ? undefined : { label: `${SIDE_LABEL[side]} 시간외 모두 취소`, disabled: !writable, onSelect: () => cancelOrders(orders) };
  const listHint = total.count > 0 || lockedTitle !== null ? " · 우클릭: 시간외 접수 목록" : "";
  const title = lockedTitle !== null ? `${lockedTitle}${listHint}` : writable ? orderTitle : AFTER_HOURS_LOCKED_TEXT;
  return (
    <>
      <button ref={button} type="button" className="od-total" data-testid={`order-total-${side}`} data-side={side} data-drag-disabled={orders.some(isAmendableOrder) ? undefined : ""} aria-haspopup="menu" aria-expanded={open}
        data-ah-order={locked ? undefined : ""} data-ah-closed={locked ? "" : undefined} aria-disabled={locked ? true : undefined}
        title={title} aria-label={title}
        onClick={() => { if (!locked) onPlace(side); }}
        onContextMenu={(e) => { e.preventDefault(); setOpen((was) => !was); }}>
        {SIDE_LABEL[side]}{total.count === 0 ? "" : ` ${compactQuantity(total.quantity)} (${total.count})`}
      </button>
      {open && <OrderList label={`${SIDE_LABEL[side]} ${name} 접수 주문`} root={button} placement="top" contextMenu drag={drag} head={head} items={items} footer={footer} onClose={() => setOpen(false)} />}
    </>
  );
}

export const OrderTotals = memo(function OrderTotals({ groups, writable, actions, drag }: { groups: ReadonlyMap<string, PriceGroup>; writable: boolean; actions: Actions; drag: OrderDrag }) {
  return (
    <div className="od-totals" data-testid="order-totals">
      <OrderTotalCell side="sell" groups={groups} writable={writable} actions={actions} drag={drag} />
      <OrderTotalCell side="buy" groups={groups} writable={writable} actions={actions} drag={drag} />
    </div>
  );
});
