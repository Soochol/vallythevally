import { type RefObject, useEffect, useRef } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { Popover } from "../../ui/Popover";
import type { Rect } from "../../ui/position";
import { CloseIcon } from "../../ui/icons";
import { ContextMenuHighlight } from "../menu/contextMenu";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { isAmendableOrder, isStopOrder, openOrderPriceText } from "./orderRules";
import { stopWord } from "./priceReach";
import { useListMenuKeys } from "./useListMenuKeys";
import type { OrderDrag } from "./useOrderDrag";

const ALL_MARK = "all";

interface Props {
  readonly side: OrderSide;
  readonly orders: readonly TradingOpenOrder[];
  readonly anchor: Rect;
  readonly disabled: boolean;
  readonly disabledTitle?: string;
  readonly drag: OrderDrag;
  readonly root: RefObject<HTMLElement | null>;
  readonly onBlockedDrag?: () => void;
  readonly onMark: (orderNos: ReadonlySet<string> | null) => void;
  readonly onCancelOne: (orderNo: string) => void;
  readonly onCancelAll: () => void;
  readonly onClose: () => void;
}

const sharesOf = (quantity: number): string => quantity.toLocaleString("ko-KR");

const cancelName = (order: TradingOpenOrder): string =>
  isStopOrder(order) ? `${openOrderPriceText(order)} · ${sharesOf(order.openQuantity)} 취소` : `${order.credit ? "신용 " : ""}${sharesOf(order.openQuantity)} 취소`;

const prefixOf = (order: TradingOpenOrder): string | null => (isStopOrder(order) ? stopWord(order.side) : order.credit ? "신용" : null);

export function ChipMenu({ side, orders, anchor, disabled, disabledTitle, drag, root, onBlockedDrag, onMark, onCancelOne, onCancelAll, onClose }: Props) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const opener = useRef<HTMLElement | null>(document.activeElement instanceof HTMLElement ? document.activeElement : root.current);
  const onKeyDown = useListMenuKeys(buttons, onClose);
  const empty = orders.length === 0;
  useEffect(() => {
    if (empty) onClose();
  }, [empty, onClose]);
  buttons.current = [];
  const register = (el: HTMLButtonElement | null) => { buttons.current.push(el); };
  const pick = (cancel: () => void) => () => {
    cancel();
    onClose();
  };
  const mixed = orders.some(isStopOrder) && !orders.every(isStopOrder);
  const title = disabled ? disabledTitle : undefined;
  if (empty) return null;
  return (
    <Popover data-context-menu="" anchorRect={() => anchor} placement={side === "buy" ? "bottom-end" : "bottom"} focusTarget={opener} role="menu" aria-label="주문 목록" className="od-pill-menu" data-align={side === "buy" ? "end" : undefined} data-single={orders.length === 1 ? "" : undefined}
      onKeyDown={onKeyDown} onClose={(reason) => { if (reason === "escape") drag.abort(); onClose(); }}>
      <PopoverFrame>
        <ContextMenuHighlight onMark={(mark) => onMark(mark === null ? null : new Set(mark === ALL_MARK ? orders.map((order) => order.orderNo) : [mark]))} />
        {orders.map((order) => {
          const prefix = mixed || order.credit ? prefixOf(order) : null;
          return (
            <button key={order.orderNo} ref={register} type="button" role="menuitem" className="od-pill-row od-list-order" data-menu-mark={order.orderNo} disabled={disabled} title={title} aria-label={cancelName(order)}
              onClick={pick(() => onCancelOne(order.orderNo))}
              onPointerDown={(e) => {
                if (!isAmendableOrder(order)) return;
                if (!disabled) drag.begin({ source: { kind: "order", order }, origin: e.currentTarget.closest("[role=menu]")?.getBoundingClientRect() ?? null, onMoved: onClose }, e);
                else if (e.button === 0) onBlockedDrag?.();
              }}>
              {prefix !== null && <small>{prefix}</small>}
              <b>{sharesOf(order.openQuantity)}</b>
              <small>주</small>
              <span className="od-pill-cancel"><CloseIcon size={12} /><span>취소</span></span>
            </button>
          );
        })}
        {orders.length > 1 && (
          <>
            <div role="separator" className="ui-menu-separator" />
            <button ref={register} type="button" role="menuitem" className="od-pill-row" data-all="" data-menu-mark={ALL_MARK} disabled={disabled} title={title} aria-label="이 가격 모두 취소" onClick={pick(onCancelAll)}>
              모두 취소<small>{sharesOf(orders.reduce((sum, order) => sum + order.openQuantity, 0))}주</small>
            </button>
          </>
        )}
      </PopoverFrame>
    </Popover>
  );
}
