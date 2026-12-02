import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef } from "react";
import { Popover } from "../overlay/Popover";
import { menuIndex, type Placement } from "../overlay/position";
import { CheckIcon } from "../icons";
import { Kbd } from "../ui/Kbd";

export type MenuItem =
  | { kind: "radio"; label: string; value?: string; icon?: ReactNode; hint?: string; shortcut?: string; disabled?: boolean; checked: boolean; onSelect(): void }
  | { kind: "check"; label: string; value?: string; icon?: ReactNode; hint?: string; shortcut?: string; disabled?: boolean; checked: boolean; onSelect(): void }
  | { kind: "action"; label: string; icon?: ReactNode; hint?: string; shortcut?: string; disabled?: boolean; disabledReason?: string; danger?: boolean; keepOpen?: boolean; onSelect(): void }
  | { kind: "heading"; label: string }
  | { kind: "group"; label: string; labelShown: boolean; items: readonly Focusable[] }
  | { kind: "separator" };

type Focusable = Extract<MenuItem, { kind: "radio" | "check" | "action" }>;

const ROLE = { radio: "menuitemradio", check: "menuitemcheckbox", action: "menuitem" } as const;
const HEADER_FOCUSABLE = "button:not(:disabled), input:not(:disabled), [tabindex='0']";

export interface MenuFilter {
  label: string;
  placeholder: string;
  value: string;
  onChange(value: string): void;
}

interface Props {
  id?: string;
  label: string;
  items: readonly MenuItem[];
  onClose: (restoreFocus: boolean) => void;
  root: RefObject<HTMLElement | null>;
  focusTarget?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
  className?: string;
  placement?: Placement;
  style?: React.CSSProperties;
  filter?: MenuFilter;
  header?: ReactNode;
  children?: ReactNode;
}

export function Menu({ id, label, items, onClose, root, focusTarget: explicitFocusTarget, restoreFocus, className, placement, style, filter, header, children }: Props) {
  const point = typeof style?.left === "number" && typeof style?.top === "number" ? { x: style.left, y: style.top } : undefined;
  const trigger = useRef<HTMLElement | null>(point ? null : root.current?.tagName === "BUTTON" ? root.current : root.current?.querySelector<HTMLElement>("[aria-expanded=true]") ?? root.current?.querySelector<HTMLElement>("button") ?? null);
  const fallbackFocusTarget = useRef<HTMLElement | null>(point
    ? (typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null)
    : trigger.current);
  const focusTarget = explicitFocusTarget ?? fallbackFocusTarget;
  const headerRef = useRef<HTMLDivElement>(null);
  const childrenRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const keepOpenPending = useRef<string | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const typed = useRef({ text: "", at: 0 });
  const focusable = () => buttons.current.filter((b): b is HTMLButtonElement => b !== null && !b.disabled);

  useLayoutEffect(() => {
    const clickedLabel = keepOpenPending.current;
    if (clickedLabel === null) return;
    keepOpenPending.current = null;
    const menuEl = filterInputRef.current?.closest("[role=menu]")
      ?? headerRef.current?.closest("[role=menu]")
      ?? buttons.current.find((b) => b !== null)?.closest("[role=menu]");
    const active = document.activeElement;
    if (active instanceof HTMLElement && menuEl?.contains(active) && active.dataset.menuLabel === clickedLabel) return;
    (filterInputRef.current ?? focusable()[0] ?? (menuEl instanceof HTMLElement ? menuEl : null))?.focus();
  });

  const onKeepOpen = (itemLabel: string) => {
    keepOpenPending.current = itemLabel;
  };

  const tabStops = (): HTMLElement[] => {
    const headerStops = headerRef.current
      ? [...headerRef.current.querySelectorAll<HTMLElement>(HEADER_FOCUSABLE)].filter((el) => el.tabIndex >= 0)
      : [];
    const filterStop = filterInputRef.current ? [filterInputRef.current] : [];
    const all = focusable();
    const activeMenuButton = all.find((b) => b === document.activeElement) ?? all[0];
    const itemStop = activeMenuButton ? [activeMenuButton] : [];
    const childStops = childrenRef.current
      ? [...childrenRef.current.querySelectorAll<HTMLElement>(HEADER_FOCUSABLE)].filter((el) => el.tabIndex >= 0)
      : [];
    return [...headerStops, ...filterStop, ...itemStop, ...childStops];
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = focusable();
    const i = all.findIndex((el) => el === document.activeElement);
    const typing = e.target instanceof HTMLInputElement;
    const inHeader = headerRef.current !== null && e.target instanceof Node && headerRef.current.contains(e.target);
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (typing && e.key === "Enter") {
      e.preventDefault();
      all[0]?.click();
    } else if (inHeader && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      (e.key === "ArrowDown" ? (filterInputRef.current ?? all[0]) : all.at(-1))?.focus();
    } else if (!inHeader && (["ArrowDown", "ArrowUp"].includes(e.key) || (!typing && ["Home", "End"].includes(e.key)))) {
      e.preventDefault();
      all[menuIndex(all.map((b) => b.textContent ?? ""), i, typing && i < 0 && e.key === "ArrowUp" ? "End" : e.key)]?.focus();
    } else if (e.key === "Tab") {
      if (header) {
        e.preventDefault();
        const stops = tabStops();
        if (stops.length === 0) return;
        const current = stops.findIndex((el) => el === document.activeElement);
        const delta = e.shiftKey ? -1 : 1;
        const next = current < 0 ? (e.shiftKey ? stops.length - 1 : 0) : (current + delta + stops.length) % stops.length;
        stops[next]?.focus();
      } else if (!children || e.shiftKey || document.activeElement !== all.at(-1)) {
        onClose(true);
      }
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && e.key !== " " && !typing) {
      e.preventDefault();
      if (filter) {
        filter.onChange(filter.value + e.key);
        filterInputRef.current?.focus();
        return;
      }
      const now = Date.now();
      typed.current = { text: now - typed.current.at < 600 ? typed.current.text + e.key : e.key, at: now };
      all[menuIndex(all.map((b) => b.textContent?.trim() ?? ""), i, e.key, typed.current.text)]?.focus();
    }

  };

  buttons.current = [];
  return (
    <Popover
      id={id}
      anchor={trigger}
      point={point}
      placement={placement}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      onClose={() => onClose(true)}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ minWidth: style?.minWidth }}
      className={`flex min-w-[120px] flex-col whitespace-nowrap p-1 ${className ?? ""}`}
    >
      {header && <div ref={headerRef} className="flex flex-none flex-col">{header}</div>}
      {filter && <MenuFilterInput filter={filter} inputRef={filterInputRef} />}
      {items.map((item, i) => {
        if (item.kind === "separator") return <div key={i} role="separator" className="my-1 border-t border-line" />;
        if (item.kind === "heading") {
          return (
            <div key={i} role="presentation" className="px-2 pb-0.5 pt-1 text-xs text-text-3">
              {item.label}
            </div>
          );
        }
        const register = (el: HTMLButtonElement | null) => buttons.current.push(el);
        if (item.kind === "group") return <MenuGroup key={i} item={item} onClose={onClose} onKeepOpen={onKeepOpen} register={register} />;
        return <MenuButton key={i} item={item} onClose={onClose} onKeepOpen={onKeepOpen} register={register} />;
      })}
      {children && <div ref={childrenRef}>{children}</div>}
    </Popover>
  );
}

function MenuFilterInput({ filter, inputRef }: { filter: MenuFilter; inputRef: RefObject<HTMLInputElement | null> }) {
  useEffect(() => inputRef.current?.focus(), [inputRef]);
  return <input ref={inputRef} type="text" aria-label={filter.label} placeholder={filter.placeholder} value={filter.value} autoComplete="off" spellCheck={false}
    onChange={(e) => filter.onChange(e.target.value)}
    className="mb-1 h-8 flex-none rounded-m border border-line bg-transparent px-2 text-s text-text outline-none placeholder:text-text-3 focus:border-accent phone:h-11 phone:text-l" />;
}

function MenuGroup({ item, onClose, onKeepOpen, register }: { item: Extract<MenuItem, { kind: "group" }>; onClose: Props["onClose"]; onKeepOpen(label: string): void; register(el: HTMLButtonElement | null): void }) {
  const labelId = useId();
  return (
    <div role="group" className="flex flex-col" {...(item.labelShown ? { "aria-labelledby": labelId } : { "aria-label": item.label })}>
      {item.labelShown && (
        <div id={labelId} className="px-2 pb-0.5 pt-1 text-xs text-text-3">
          {item.label}
        </div>
      )}
      {item.items.map((entry, i) => (
        <MenuButton key={i} item={entry} onClose={onClose} onKeepOpen={onKeepOpen} register={register} />
      ))}
    </div>
  );
}

function MenuButton({ item, onClose, onKeepOpen, register }: { item: Focusable; onClose: Props["onClose"]; onKeepOpen(label: string): void; register(el: HTMLButtonElement | null): void }) {
  const checkable = item.kind !== "action";
  const labelId = useId();
  const reasonId = useId();
  const reason = item.kind === "action" && item.disabled ? item.disabledReason : undefined;
  return (
    <button
      ref={register}
      type="button"
      role={ROLE[item.kind]}
      aria-checked={checkable ? item.checked : undefined}
      aria-labelledby={reason ? labelId : undefined}
      aria-describedby={reason ? reasonId : undefined}
      data-option-value={checkable ? item.value : undefined}
      data-menu-label={item.label}
      title={item.disabled && item.hint ? item.hint : undefined}
      disabled={item.disabled}
      className={`group flex min-h-8 shrink-0 items-center gap-2 rounded-m px-2 text-left hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)] disabled:hover:bg-transparent aria-checked:text-accent phone:min-h-11 ${item.kind === "action" && item.danger ? "text-danger" : ""}`}
      onClick={() => {
        const keepOpen = item.kind === "check" || (item.kind === "action" && item.keepOpen);
        if (keepOpen) onKeepOpen(item.label);
        item.onSelect();
        if (!keepOpen) onClose(true);
      }}
    >
      <span className="grid w-4 place-items-center">{item.kind === "action" ? item.icon : item.checked && <CheckIcon />}</span>
      {item.kind !== "action" && item.icon}
      <span className="flex min-w-0 flex-col py-1">
        <span id={labelId} className="truncate group-disabled:text-text-3">{item.label}</span>
        {reason && <span id={reasonId} className="whitespace-normal text-xs text-text-2">{reason}</span>}
      </span>
      {"hint" in item && item.hint && <span className="ml-auto pl-4 text-xs text-text-2">{item.hint}</span>}
      {item.shortcut && <Kbd className={"hint" in item && item.hint ? "" : "ml-auto"} aria-hidden="true">{item.shortcut}</Kbd>}
    </button>
  );
}
