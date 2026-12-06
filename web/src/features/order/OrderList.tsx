import { type RefObject, useRef } from "react";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { Popover } from "../overlay/Popover";
import { menuIndex, type Placement } from "../overlay/position";
import type { OrderDrag } from "./useOrderDrag";

export type OrderListItem =
  | { kind: "heading"; label: string }
  | { kind: "separator" }
  | { kind: "order"; label: string; order: TradingOpenOrder; disabled: boolean; title?: string; onBlockedDrag?: () => void; onSelect(): void }
  | { kind: "cancelRow"; label: string; order: TradingOpenOrder; disabled: boolean; title?: string; onBlockedDrag?: () => void; onSelect(): void }
  | { kind: "action"; label: string; danger?: boolean; disabled: boolean; title?: string; onSelect(): void };

interface Props {
  label: string;
  items: readonly OrderListItem[];
  drag: OrderDrag;
  root: RefObject<HTMLElement | null>;
  point?: { x: number; y: number };
  placement?: Placement;
  onClose: () => void;
}

const ITEM_CLASS = "group flex min-h-[var(--ctrl-row)] shrink-0 items-center gap-[var(--ctrl-gap)] rounded-m px-[var(--ctrl-pad-x)] text-left text-[var(--ctrl-fs-b)] hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)] disabled:hover:bg-transparent phone:h-[40px]";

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

export function OrderList({ label, items, drag, root, point, placement, onClose }: Props) {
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
  return (
    <Popover anchor={trigger} point={point} placement={placement} focusTarget={focusTarget} onClose={(reason) => { if (reason === "escape") drag.abort(); onClose(); }} role="menu" aria-label={label} onKeyDown={onKeyDown}
      className="z-40 flex min-w-[120px] flex-col whitespace-nowrap p-1">
      {items.map((item, i) => {
        if (item.kind === "separator") return <div key={i} role="separator" className="my-1 border-t border-line" />;
        if (item.kind === "heading") return <div key={i} role="presentation" className="px-[var(--ctrl-pad-x)] pb-0.5 pt-1 text-[var(--ctrl-fs-sub)] text-text-3">{item.label}</div>;
        const pick = (e: React.MouseEvent) => {
          if (e.detail > 0) suppressFollowingDblClick();
          item.onSelect();
          onClose();
        };
        if (item.kind === "action") {
          return <button key={i} ref={register} type="button" role="menuitem" disabled={item.disabled} title={item.disabled ? item.title : undefined} className={`${ITEM_CLASS} ${item.danger ? "text-danger" : ""}`} onClick={pick}>
            <span className="group-disabled:opacity-40">{item.label}</span>
          </button>;
        }
        if (item.kind === "cancelRow") {
          return <div key={i} role="presentation" className="od-list-row od-list-order" data-testid="order-list-row" data-disabled={item.disabled ? "" : undefined} title={item.disabled ? item.title : undefined}
            onPointerDown={(e) => {
              if (!item.disabled) drag.begin({ source: { kind: "order", order: item.order }, origin: e.currentTarget.closest("[role=menu]")?.getBoundingClientRect() ?? null, onMoved: onClose }, e);
              else if (e.button === 0) item.onBlockedDrag?.();
            }}>
            <span className="od-list-value">{item.label}</span>
            <button ref={register} type="button" role="menuitem" disabled={item.disabled} title={item.disabled ? item.title : undefined} aria-label={`${item.label} 취소`} className="od-list-cancel" onClick={pick}>취소</button>
          </div>;
        }
        return <button key={i} ref={register} type="button" role="menuitem" disabled={item.disabled} title={item.disabled ? item.title : undefined} className={`${ITEM_CLASS} od-list-order`} onClick={pick}
          onPointerDown={(e) => {
            if (!item.disabled) drag.begin({ source: { kind: "order", order: item.order }, origin: e.currentTarget.closest("[role=menu]")?.getBoundingClientRect() ?? null, onMoved: onClose }, e);
            else if (e.button === 0) item.onBlockedDrag?.();
          }}>
          <span className="group-disabled:opacity-40">{item.label}</span>
        </button>;
      })}
    </Popover>
  );
}
