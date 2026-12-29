import { SlidingPlate } from "../overlay/PagePlate";
import { type KeyboardEvent, type ReactNode, useRef } from "react";
import { panelDomId, tabDomId } from "../ui/Tabs";

export interface PhoneBottomBarItem<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly icon: ReactNode;
}

export type PhoneBottomBarItems<T extends string = string> =
  | readonly [PhoneBottomBarItem<T>, PhoneBottomBarItem<T>]
  | readonly [PhoneBottomBarItem<T>, PhoneBottomBarItem<T>, PhoneBottomBarItem<T>]
  | readonly [
      PhoneBottomBarItem<T>,
      PhoneBottomBarItem<T>,
      PhoneBottomBarItem<T>,
      PhoneBottomBarItem<T>,
    ]
  | readonly [
      PhoneBottomBarItem<T>,
      PhoneBottomBarItem<T>,
      PhoneBottomBarItem<T>,
      PhoneBottomBarItem<T>,
      PhoneBottomBarItem<T>,
    ];

export interface PhoneBottomBarProps<T extends string = string> {
  readonly label: string;
  readonly items: PhoneBottomBarItems<T>;
  readonly activeId: T;
  readonly onSelect: (id: T) => void;
  readonly idPrefix?: string;
  readonly className?: string;
}

export function nextTabIndex(count: number, current: number, key: string): number | null {
  if (key === "ArrowRight") return (current + 1) % count;
  if (key === "ArrowLeft") return (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export function PhoneBottomBar<T extends string = string>({
  label,
  items,
  activeId,
  onSelect,
  idPrefix,
  className,
}: PhoneBottomBarProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const entryId = items.some((item) => item.id === activeId) ? activeId : items[0].id;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    );
    const focusedIndex = buttons.findIndex((button) => button === document.activeElement);
    const currentIndex =
      focusedIndex >= 0
        ? focusedIndex
        : Math.max(0, items.findIndex((item) => item.id === activeId));
    const targetIndex = nextTabIndex(items.length, currentIndex, event.key);
    if (targetIndex === null) return;
    event.preventDefault();
    buttons[targetIndex]?.focus();
    const targetItem = items[targetIndex];
    if (targetItem) onSelect(targetItem.id);
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      data-testid="phone-bottom-bar"
      className={className ? `phone-bottom-bar ${className}` : "phone-bottom-bar"}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      onKeyDown={onKeyDown}
    >
      <SlidingPlate soft />
      {items.map((item) => {
        const selected = item.id === activeId;
        return (
          <button
            key={item.id}
            id={idPrefix ? tabDomId(idPrefix, item.id) : undefined}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={idPrefix ? panelDomId(idPrefix, item.id) : undefined}
            tabIndex={item.id === entryId ? 0 : -1}
            data-bottom-tab={item.id}
            className="phone-bottom-bar-tab"
            onClick={() => onSelect(item.id)}
          >
            <span className="phone-bottom-bar-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="phone-bottom-bar-label">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
