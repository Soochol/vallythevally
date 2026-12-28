import { type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { Menu, type MenuItem } from "../menu/Menu";
import { ChevronIcon } from "../../ui/icons";
import { SlidingPlate } from "../overlay/PagePlate";
import { rovingTarget } from "./roving";

export interface TabItem { id: string; label: ReactNode; count?: number; disabled?: boolean; ariaLabel?: string }

export const tabDomId = (prefix: string, id: string): string => `${prefix}-tab-${id}`;
export const panelDomId = (prefix: string, id: string): string => `${prefix}-panel-${id}`;

export const MAX_VISIBLE_TABS = 5;
export const MORE_TABS_LABEL = "더 보기";

export function splitTabs<T extends { id: string }>(items: readonly T[], value: string): { shown: readonly T[]; hidden: readonly T[] } {
  if (items.length <= MAX_VISIBLE_TABS) return { shown: items, hidden: [] };
  const selected = items.findIndex((item) => item.id === value);
  const shown = selected < MAX_VISIBLE_TABS ? items.slice(0, MAX_VISIBLE_TABS) : [...items.slice(0, MAX_VISIBLE_TABS - 1), items[selected]!];
  return { shown, hidden: items.filter((item) => !shown.includes(item)) };
}

interface Props {
  label: string;
  idPrefix: string;
  items: readonly TabItem[];
  value: string;
  onChange(id: string): void;
  className?: string;
}

export function Tabs({ label, idPrefix, items, value, onChange, className = "" }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLSpanElement>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const awaitingFocus = useRef<string | null>(null);
  const { shown, hidden } = splitTabs(items, value);
  const entry = items.some((item) => item.id === value && !item.disabled) ? value : items.find((item) => !item.disabled)?.id;
  const tabElement = (id: string): HTMLElement | undefined =>
    Array.from(list.current?.children ?? []).find((child): child is HTMLElement => child.id === tabDomId(idPrefix, id));
  useLayoutEffect(() => {
    if (awaitingFocus.current === null) return;
    const target = tabElement(awaitingFocus.current);
    if (!target) return;
    awaitingFocus.current = null;
    target.focus();
  });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const current = items.findIndex((item) => tabElement(item.id) === document.activeElement);
    const target = rovingTarget(items.map((item) => item.disabled === true), current, event.key);
    if (target === null || event.key === "ArrowUp" || event.key === "ArrowDown") return;
    event.preventDefault();
    const { id } = items[target]!;
    const element = tabElement(id);
    if (element) element.focus();
    else awaitingFocus.current = id;
    onChange(id);
  };
  const tabs = shown.map((item) => (
    <button
      key={item.id}
      id={tabDomId(idPrefix, item.id)}
      type="button"
      role="tab"
      aria-selected={item.id === value}
      aria-controls={panelDomId(idPrefix, item.id)}
      aria-label={item.ariaLabel}
      tabIndex={item.id === entry ? 0 : -1}
      disabled={item.disabled}
      onClick={() => onChange(item.id)}
    >
      {item.label}
      {item.count !== undefined && <span>{item.count}</span>}
    </button>
  ));
  if (hidden.length === 0) {
    return <div ref={list} role="tablist" aria-label={label} className={`ui-tabs ${className}`} onKeyDown={onKeyDown}><SlidingPlate />{tabs}</div>;
  }
  const menuItems: MenuItem[] = hidden.map((item) => ({
    kind: "radio",
    label: typeof item.label === "string" ? item.label : (item.ariaLabel ?? item.id),
    value: item.id,
    hint: item.count === undefined ? undefined : String(item.count),
    disabled: item.disabled,
    checked: false,
    onSelect: () => onChange(item.id),
  }));
  return (
    <>
      <div className={`ui-tabs ${className}`}>
        <div ref={list} role="tablist" aria-label={label} className="ui-tabs-list" onKeyDown={onKeyDown}>{tabs}</div>
        <span ref={more} className="ui-tabs-more">
          <button type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen(!open)}>
            {MORE_TABS_LABEL}
            <ChevronIcon />
          </button>
        </span>
      </div>
      {open && <Menu id={menuId} label={`${label} ${MORE_TABS_LABEL}`} root={more} items={menuItems} onClose={() => setOpen(false)} />}
    </>
  );
}
