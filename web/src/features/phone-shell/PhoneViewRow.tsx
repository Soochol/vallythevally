import { SlidingPlate } from "../overlay/PagePlate";
import { type KeyboardEvent, type RefObject, useCallback, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { nextTabIndex } from "./PhoneBottomBar";
import type { PhoneViews } from "./phoneViews";

const LIT_SHARE = "--phone-view-lit";

export interface PhoneViewRowHandle {
  drag(fraction: number | null): void;
}

export function PhoneViewRow({
  label,
  items,
  activeId,
  onSelect,
  handleRef,
}: PhoneViews & { readonly handleRef?: RefObject<PhoneViewRowHandle | null> }) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeIndex = items.findIndex((item) => item.id === activeId);

  const tabs = useCallback(
    () => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []),
    [],
  );

  const settle = useCallback(() => {
    delete listRef.current?.dataset.dragging;
    for (const tab of tabs()) tab.style.removeProperty(LIT_SHARE);
  }, [tabs]);

  useImperativeHandle(
    handleRef,
    () => ({
      drag: (fraction) => {
        const list = listRef.current;
        if (fraction === null || !list) {
          settle();
          return;
        }
        const all = tabs();
        const nextIndex = activeIndex + Math.sign(fraction);
        const share = nextIndex !== activeIndex && all[nextIndex] ? Math.min(1, Math.abs(fraction)) : 0;
        list.dataset.dragging = "true";
        all.forEach((tab, index) => {
          if (index === activeIndex) tab.style.setProperty(LIT_SHARE, `${(1 - share) * 100}%`);
          else if (index === nextIndex) tab.style.setProperty(LIT_SHARE, `${share * 100}%`);
          else tab.style.removeProperty(LIT_SHARE);
        });
      },
    }),
    [activeIndex, settle, tabs],
  );

  const itemsKey = items.map((item) => `${item.id}:${item.label}`).join("|");
  useLayoutEffect(() => {
    settle();
    const list = listRef.current;
    const tab = tabs()[activeIndex];
    if (!list || !tab) return;
    list.scrollTo?.({ left: tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2 });
  }, [activeIndex, itemsKey, settle, tabs]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = tabs();
    const focused = all.findIndex((tab) => tab === document.activeElement);
    const target = nextTabIndex(items.length, focused >= 0 ? focused : Math.max(0, activeIndex), event.key);
    if (target === null) return;
    event.preventDefault();
    all[target]?.focus();
    const item = items[target];
    if (item) onSelect(item.id);
  };

  return (
    <div ref={listRef} role="tablist" aria-label={label} className="phone-view-row" data-testid="phone-view-row" onKeyDown={onKeyDown}>
      <SlidingPlate soft />
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={item.id === activeId}
          tabIndex={index === Math.max(0, activeIndex) ? 0 : -1}
          className="phone-view-tab"
          data-view-tab={item.id}
          onClick={() => onSelect(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
