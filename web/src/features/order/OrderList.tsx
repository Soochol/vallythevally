import { type ReactNode, type RefObject, useRef } from "react";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { formatPrice } from "../../lib/format";
import { Popover } from "../../ui/Popover";
import { menuIndex, type Placement } from "../../ui/position";
import { PopItem, PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";
import type { OrderDrag } from "./useOrderDrag";

export type OrderListItem =
  | { kind: "note"; label: string }
  | { kind: "order"; label: string; order: TradingOpenOrder; disabled: boolean; title?: string; onBlockedDrag?: () => void; onSelect(): void }
  | { kind: "cancelRow"; order: TradingOpenOrder; disabled: boolean; title?: string; onBlockedDrag?: () => void; onSelect(): void }
  | { kind: "action"; label: ReactNode; meta?: string; disabled: boolean; title?: string; onSelect(): void };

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
  point?: { x: number; y: number };
  placement?: Placement;
  onClose: () => void;
}

let clearDblClickGuard: (() => void) | null = null;

function suppressFollowingDblClick(): void {
  clearDblClickGuard?.();
  const block = (e: MouseEvent) => {
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  const releaseOnFreshDown = (e: MouseEvent) => {
    if (e.detail <= 1) clear();
  };
  const clear = () => {
    window.removeEventListener("dblclick", block, true);
    window.removeEventListener("mousedown", releaseOnFreshDown, true);
    window.removeEventListener("blur", clear);
    window.removeEventListener("pagehide", clear);
    if (clearDblClickGuard === clear) clearDblClickGuard = null;
  };
  clearDblClickGuard = clear;
  window.addEventListener("dblclick", block, true);
  window.addEventListener("mousedown", releaseOnFreshDown, true);
  window.addEventListener("blur", clear);
  window.addEventListener("pagehide", clear);
}

export function OrderList({ label, head, items, footer, drag, root, point, placement, onClose }: Props) {
  const trigger = useRef<HTMLElement | null>(point ? null : root.current?.tagName === "BUTTON" ? root.current : root.current?.querySelector<HTMLElement>("button") ?? null);
  const focusTarget = useRef<HTMLElement | null>(point ? (document.activeElement instanceof HTMLElement ? document.activeElement : null) : trigger.current);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const typed = useRef({ text: "", at: 0 });

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    const all = buttons.current.filter((b): b is HTMLButtonElement => b !== null && !b.disabled);
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      all[menuIndex(all.map((b) => b.textContent ?? ""), all.findIndex((el) => el === document.activeElement), e.key)]?.focus();
    } else if (e.key === "Tab") onClose();
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && e.key !== " ") {
      e.preventDefault();
      const now = Date.now();
      typed.current = { text: now - typed.current.at < 600 ? typed.current.text + e.key : e.key, at: now };
      all[menuIndex(all.map((b) => b.textContent?.trim() ?? ""), all.findIndex((el) => el === document.activeElement), e.key, typed.current.text)]?.focus();
    }
  };

  buttons.current = [];
  const register = (el: HTMLButtonElement | null) => { buttons.current.push(el); };
  const pick = (select: () => void) => (e: React.MouseEvent) => {
    if (e.detail > 0) suppressFollowingDblClick();
    select();
    onClose();
  };
  return (
    <Popover anchor={trigger} point={point} placement={placement} focusTarget={focusTarget} onClose={(reason) => { if (reason === "escape") drag.abort(); onClose(); }} role="menu" aria-label={label} onKeyDown={onKeyDown}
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
        {items.map((item, i) => {
          if (item.kind === "note") return <p key={i} role="presentation" className="od-list-empty">{item.label}</p>;
          if (item.kind === "action") {
            return (
              <PopItem key={i} ref={register} role="menuitem" disabled={item.disabled} title={item.disabled ? item.title : undefined} meta={item.meta} onClick={pick(item.onSelect)}>
                {item.label}
              </PopItem>
            );
          }
          if (item.kind === "order") {
            return (
              <PopItem key={i} ref={register} role="menuitem" className="od-list-order" disabled={item.disabled} title={item.disabled ? item.title : undefined} aria-label={`${item.label} 취소`} meta="취소" onClick={pick(item.onSelect)}
                onPointerDown={(e) => {
                  if (!item.disabled) drag.begin({ source: { kind: "order", order: item.order }, origin: e.currentTarget.closest("[role=menu]")?.getBoundingClientRect() ?? null, onMoved: onClose }, e);
                  else if (e.button === 0) item.onBlockedDrag?.();
                }}>
                {item.label}주
              </PopItem>
            );
          }
          const cancelName = `${formatPrice(item.order.price, false)}원 · ${item.order.openQuantity.toLocaleString("ko-KR")}`;
          return (
            <div key={i} role="presentation" className="od-list-row od-list-order" data-testid="order-list-row" data-disabled={item.disabled ? "" : undefined} title={item.disabled ? item.title : undefined}
              onPointerDown={(e) => {
                if (!item.disabled) drag.begin({ source: { kind: "order", order: item.order }, origin: e.currentTarget.closest("[role=menu]")?.getBoundingClientRect() ?? null, onMoved: onClose }, e);
                else if (e.button === 0) item.onBlockedDrag?.();
              }}>
              <span className="od-list-value">{formatPrice(item.order.price, false)}원</span>
              <span className="od-list-qty">{item.order.openQuantity.toLocaleString("ko-KR")}주</span>
              <TextButton ref={register} tone="cancel" role="menuitem" disabled={item.disabled} title={item.disabled ? item.title : undefined} aria-label={`${cancelName} 취소`} className="od-list-cancel" onClick={pick(item.onSelect)}>취소</TextButton>
            </div>
          );
        })}
      </PopoverFrame>
    </Popover>
  );
}
