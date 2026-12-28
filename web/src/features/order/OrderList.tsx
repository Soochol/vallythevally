import { type ReactNode, type RefObject, useRef } from "react";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { Popover } from "../../ui/Popover";
import { type Placement } from "../../ui/position";
import { ContextMenuHighlight, useDropMenu } from "../menu/contextMenu";
import { MenuGlyph } from "../menu/MenuGlyph";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";
import { isAmendableOrder, openOrderPriceText } from "./orderRules";
import { useListMenuKeys } from "./useListMenuKeys";
import type { OrderDrag } from "./useOrderDrag";

export type OrderListItem =
  | { kind: "note"; label: string }
  | { kind: "cancelRow"; order: TradingOpenOrder; disabled: boolean; title?: string; onBlockedDrag?: () => void; onSelect(): void };

interface OrderListHead {
  title: ReactNode;
  aside?: string;
}

interface OrderListFooter {
  hint?: string;
  label: string;
  disabled: boolean;
  title?: string;
  onSelect(): void;
}

interface Props {
  label: string;
  head: OrderListHead;
  items: readonly OrderListItem[];
  footer?: OrderListFooter;
  drag: OrderDrag;
  root: RefObject<HTMLElement | null>;
  placement?: Placement;
  contextMenu?: boolean;
  onClose: () => void;
}

export function OrderList({ label, head, items, footer, drag, root, placement, contextMenu = false, onClose }: Props) {
  const drop = useDropMenu(contextMenu);
  const lead = drop && <MenuGlyph name="close" />;
  const trigger = useRef<HTMLElement | null>(root.current?.tagName === "BUTTON" ? root.current : root.current?.querySelector<HTMLElement>("button") ?? null);
  const focusTarget = useRef<HTMLElement | null>(trigger.current);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = useListMenuKeys(buttons, onClose);

  buttons.current = [];
  const register = (el: HTMLButtonElement | null) => { buttons.current.push(el); };
  const pick = (select: () => void) => () => {
    select();
    onClose();
  };
  return (
    <Popover data-context-menu={drop ? "" : undefined} anchor={trigger} placement={placement} focusTarget={focusTarget} onClose={(reason) => { if (reason === "escape") drag.abort(); onClose(); }} role="menu" aria-label={label} onKeyDown={onKeyDown}
      className="od-list-menu z-40">
      <PopoverFrame
        head={head}
        footer={footer === undefined ? undefined : (
          <>
            <span className="od-hint">{footer.hint}</span>
            <TextButton ref={register} tone="danger" role="menuitem" disabled={footer.disabled} title={footer.disabled ? footer.title : undefined} onClick={pick(footer.onSelect)}>{footer.label}</TextButton>
          </>
        )}
      >
        {drop && <ContextMenuHighlight />}
        {items.map((item, i) => {
          if (item.kind === "note") return <p key={i} role="presentation" className="od-list-empty">{item.label}</p>;
          const cancelName = `${openOrderPriceText(item.order)} · ${item.order.openQuantity.toLocaleString("ko-KR")}`;
          const draggable = isAmendableOrder(item.order);
          return (
            <div key={i} role="presentation" className="od-list-row od-list-order" data-testid="order-list-row" data-disabled={item.disabled ? "" : undefined} title={item.disabled ? item.title : undefined}
              onPointerDown={(e) => {
                if (!draggable) return;
                if (!item.disabled) drag.begin({ source: { kind: "order", order: item.order }, origin: e.currentTarget.closest("[role=menu]")?.getBoundingClientRect() ?? null, onMoved: onClose }, e);
                else if (e.button === 0) item.onBlockedDrag?.();
              }}>
              {lead && <span className="pop-item-lead" aria-hidden="true">{lead}</span>}
              <span className="od-list-value">{openOrderPriceText(item.order)}</span>
              <span className="od-list-qty">{item.order.openQuantity.toLocaleString("ko-KR")}주</span>
              <TextButton ref={register} tone="cancel" role="menuitem" disabled={item.disabled} title={item.disabled ? item.title : undefined} aria-label={`${cancelName} 취소`} className="od-list-cancel" onClick={pick(item.onSelect)}>취소</TextButton>
            </div>
          );
        })}
      </PopoverFrame>
    </Popover>
  );
}
