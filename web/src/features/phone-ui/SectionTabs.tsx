import { type PointerEvent, type ReactNode, useRef } from "react";
import { panelDomId, tabDomId, type TabItem, Tabs } from "../ui/Tabs";

const SWIPE_MIN_X = 48;
const SWIPE_HORIZONTAL_RATIO = 1.4;

export function resolveSwipeTabIndex(
  currentIndex: number,
  disabled: readonly boolean[],
  dx: number,
  dy: number,
  threshold = SWIPE_MIN_X,
): number | null {
  if (Math.abs(dx) < threshold) return null;
  if (Math.abs(dx) <= Math.abs(dy) * SWIPE_HORIZONTAL_RATIO) return null;
  const step = dx < 0 ? 1 : -1;
  for (let next = currentIndex + step; next >= 0 && next < disabled.length; next += step) {
    if (!disabled[next]) return next;
  }
  return null;
}

function insideHorizontalScroller(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== boundary) {
    if (node.getAttribute("data-swipe-ignore") === "true") {
      return true;
    }
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX = getComputedStyle(node).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
    node = node.parentElement;
  }
  return false;
}

export interface SectionTabsProps<T extends string = string> {
  readonly label: string;
  readonly idPrefix: string;
  readonly items: readonly (Omit<TabItem, "id"> & { readonly id: T })[];
  readonly value: T;
  readonly onChange: (id: T) => void;
  readonly swipeable?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
  readonly panelClassName?: string;
}

export function SectionTabs<T extends string = string>({
  label,
  idPrefix,
  items,
  value,
  onChange,
  swipeable = true,
  children,
  className = "",
  panelClassName = "",
}: SectionTabsProps<T>) {
  const panelRef = useRef<HTMLDivElement>(null);
  const pointerStart = useRef<{ readonly id: number; readonly x: number; readonly y: number } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!swipeable || event.button > 0) return;
    if (insideHorizontalScroller(event.target, panelRef.current)) {
      pointerStart.current = null;
      return;
    }
    pointerStart.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = pointerStart.current;
    pointerStart.current = null;
    if (!swipeable || !start || start.id !== event.pointerId) return;
    const currentIndex = items.findIndex((item) => item.id === value);
    if (currentIndex < 0) return;
    const nextIndex = resolveSwipeTabIndex(
      currentIndex,
      items.map((item) => item.disabled === true),
      event.clientX - start.x,
      event.clientY - start.y,
    );
    if (nextIndex !== null) onChange(items[nextIndex]!.id);
  };

  const onPointerCancel = () => {
    pointerStart.current = null;
  };

  return (
    <div className={className ? `phone-section-tabs ${className}` : "phone-section-tabs"}>
      <Tabs
        label={label}
        idPrefix={idPrefix}
        items={items}
        value={value}
        onChange={(id) => {
          const matched = items.find((item) => item.id === id);
          if (matched) onChange(matched.id);
        }}
      />
      <div
        ref={panelRef}
        id={panelDomId(idPrefix, value)}
        role="tabpanel"
        aria-labelledby={tabDomId(idPrefix, value)}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        className={panelClassName ? `phone-section-panel ${panelClassName}` : "phone-section-panel"}
      >
        {children}
      </div>
    </div>
  );
}
