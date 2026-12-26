import { type KeyboardEvent, type RefObject, useCallback, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { nextTabIndex } from "./PhoneBottomBar";
import type { PhoneViews } from "./phoneViews";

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
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const activeIndex = items.findIndex((item) => item.id === activeId);

  const tabs = useCallback(
    () => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []),
    [],
  );

  const place = useCallback((left: number, width: number) => {
    const pill = pillRef.current;
    if (!pill) return;
    pill.style.transform = `translateX(${left}px)`;
    pill.style.width = `${width}px`;
  }, []);

  const settle = useCallback(() => {
    const pill = pillRef.current;
    if (pill) delete pill.dataset.dragging;
    const tab = tabs()[activeIndex];
    place(tab?.offsetLeft ?? 0, tab?.offsetWidth ?? 0);
  }, [activeIndex, place, tabs]);

  useImperativeHandle(
    handleRef,
    () => ({
      drag: (fraction) => {
        const pill = pillRef.current;
        const all = tabs();
        const from = all[activeIndex];
        const to = fraction === null ? undefined : all[activeIndex + Math.sign(fraction)];
        if (fraction === null || !pill || !from) {
          settle();
          return;
        }
        pill.dataset.dragging = "true";
        const share = to ? Math.min(1, Math.abs(fraction)) : 0;
        const target = to ?? from;
        place(
          from.offsetLeft + (target.offsetLeft - from.offsetLeft) * share,
          from.offsetWidth + (target.offsetWidth - from.offsetWidth) * share,
        );
      },
    }),
    [activeIndex, place, settle, tabs],
  );

  const itemsKey = items.map((item) => `${item.id}:${item.label}`).join("|");
  useLayoutEffect(() => {
    settle();
    const list = listRef.current;
    const tab = tabs()[activeIndex];
    if (!list || !tab) return;
    list.scrollTo?.({ left: tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2 });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(settle);
    observer.observe(tab);
    return () => observer.disconnect();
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
      <span ref={pillRef} className="phone-view-pill" aria-hidden="true" />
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
