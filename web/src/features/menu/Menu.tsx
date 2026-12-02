import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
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
const EXTRA_CONTROL_SELECTOR = "button:not(:disabled):not([data-menu-item]), input:not(:disabled):not([data-menu-filter]), [tabindex='0']:not([data-menu-item])";

function makeKeyFactory() {
  const seen = new Map<string, number>();
  return (base: string) => {
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  };
}

function itemKey(item: MenuItem, nextKey: (base: string) => string): string {
  if (item.kind === "separator") return nextKey("sep");
  if (item.kind === "heading") return nextKey(`head:${item.label}`);
  if (item.kind === "group") return nextKey(`group:${item.label}`);
  const id = item.kind === "action" ? item.label : (item.value ?? item.label);
  return nextKey(`${item.kind}:${id}`);
}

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
  const panelRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const typed = useRef({ text: "", at: 0 });
  const focusable = () => buttons.current.filter((b): b is HTMLButtonElement => b !== null && !b.disabled);

  const afterKeepOpen = (clicked: HTMLButtonElement) => {
    queueMicrotask(() => {
      if (clicked.isConnected) return;
      const panel = panelRef.current;
      if (!panel) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && panel.contains(active)) return;
      (filterInputRef.current ?? focusable()[0] ?? panel).focus();
    });
  };

  const tabStops = (): { stops: HTMLElement[]; hasExtra: boolean } => {
    const panel = panelRef.current;
    if (!panel) return { stops: [], hasExtra: false };
    const extraSet = new Set(
      [...panel.querySelectorAll<HTMLElement>(EXTRA_CONTROL_SELECTOR)].filter((el) => el.tabIndex >= 0),
    );
    const all = focusable();
    const menuRep = all.find((b) => b === document.activeElement) ?? all[0] ?? null;
    const filterEl = filterInputRef.current;
    const ordered = [...panel.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), [tabindex='0']")]
      .filter((el) => el.tabIndex >= 0 && (extraSet.has(el) || el === filterEl || el === menuRep));
    return { stops: ordered, hasExtra: extraSet.size > 0 };
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = focusable();
    const i = all.findIndex((el) => el === document.activeElement);
    const typing = e.target instanceof HTMLInputElement;
    const inExtraControl = e.target instanceof HTMLElement && !typing && !e.target.hasAttribute("data-menu-item") && e.target !== panelRef.current;
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (typing && e.key === "Enter") {
      e.preventDefault();
      all[0]?.click();
    } else if (inExtraControl && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      (e.key === "ArrowDown" ? (filterInputRef.current ?? all[0]) : all.at(-1))?.focus();
    } else if (!inExtraControl && (["ArrowDown", "ArrowUp"].includes(e.key) || (!typing && ["Home", "End"].includes(e.key)))) {
      e.preventDefault();
      all[menuIndex(all.map((b) => b.textContent ?? ""), i, typing && i < 0 && e.key === "ArrowUp" ? "End" : e.key)]?.focus();
    } else if (e.key === "Tab") {
      const { stops, hasExtra } = tabStops();
      if (!hasExtra) {
        onClose(true);
        return;
      }
      e.preventDefault();
      if (stops.length === 0) return;
      const current = stops.findIndex((el) => el === document.activeElement);
      const delta = e.shiftKey ? -1 : 1;
      const next = current < 0 ? (e.shiftKey ? stops.length - 1 : 0) : (current + delta + stops.length) % stops.length;
      stops[next]?.focus();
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
  const nextKey = makeKeyFactory();
  return (
    <Popover
      id={id}
      panelRef={panelRef}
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
      {header}
      {filter && <MenuFilterInput filter={filter} inputRef={filterInputRef} />}
      {items.map((item) => {
        const key = itemKey(item, nextKey);
        if (item.kind === "separator") return <div key={key} role="separator" className="my-1 border-t border-line" />;
        if (item.kind === "heading") {
          return (
            <div key={key} role="presentation" className="px-2 pb-0.5 pt-1 text-xs text-text-3">
              {item.label}
            </div>
          );
        }
        const register = (el: HTMLButtonElement | null) => buttons.current.push(el);
        if (item.kind === "group") return <MenuGroup key={key} item={item} onClose={onClose} onAfterKeepOpen={afterKeepOpen} register={register} />;
        return <MenuButton key={key} item={item} onClose={onClose} onAfterKeepOpen={afterKeepOpen} register={register} />;
      })}
      {children}
    </Popover>
  );
}

function MenuFilterInput({ filter, inputRef }: { filter: MenuFilter; inputRef: RefObject<HTMLInputElement | null> }) {
  useEffect(() => inputRef.current?.focus(), [inputRef]);
  return <input ref={inputRef} data-menu-filter="" type="text" aria-label={filter.label} placeholder={filter.placeholder} value={filter.value} autoComplete="off" spellCheck={false}
    onChange={(e) => filter.onChange(e.target.value)}
    className="mb-1 h-8 flex-none rounded-m border border-line bg-transparent px-2 text-s text-text outline-none placeholder:text-text-3 focus:border-accent phone:h-11 phone:text-l" />;
}

function MenuGroup({ item, onClose, onAfterKeepOpen, register }: { item: Extract<MenuItem, { kind: "group" }>; onClose: Props["onClose"]; onAfterKeepOpen(el: HTMLButtonElement): void; register(el: HTMLButtonElement | null): void }) {
  const labelId = useId();
  const nextKey = makeKeyFactory();
  return (
    <div role="group" className="flex flex-col" {...(item.labelShown ? { "aria-labelledby": labelId } : { "aria-label": item.label })}>
      {item.labelShown && (
        <div id={labelId} className="px-2 pb-0.5 pt-1 text-xs text-text-3">
          {item.label}
        </div>
      )}
      {item.items.map((entry) => (
        <MenuButton key={itemKey(entry, nextKey)} item={entry} onClose={onClose} onAfterKeepOpen={onAfterKeepOpen} register={register} />
      ))}
    </div>
  );
}

function MenuButton({ item, onClose, onAfterKeepOpen, register }: { item: Focusable; onClose: Props["onClose"]; onAfterKeepOpen(el: HTMLButtonElement): void; register(el: HTMLButtonElement | null): void }) {
  const checkable = item.kind !== "action";
  const labelId = useId();
  const reasonId = useId();
  const reason = item.kind === "action" && item.disabled ? item.disabledReason : undefined;
  return (
    <button
      ref={register}
      type="button"
      role={ROLE[item.kind]}
      data-menu-item=""
      aria-checked={checkable ? item.checked : undefined}
      aria-labelledby={reason ? labelId : undefined}
      aria-describedby={reason ? reasonId : undefined}
      data-option-value={checkable ? item.value : undefined}
      title={item.disabled && item.hint ? item.hint : undefined}
      disabled={item.disabled}
      className={`group flex min-h-8 shrink-0 items-center gap-2 rounded-m px-2 text-left hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)] disabled:hover:bg-transparent aria-checked:text-accent phone:min-h-11 ${item.kind === "action" && item.danger ? "text-danger" : ""}`}
      onClick={(e) => {
        const keepOpen = item.kind === "check" || (item.kind === "action" && item.keepOpen);
        const button = e.currentTarget;
        item.onSelect();
        if (keepOpen) onAfterKeepOpen(button);
        else onClose(true);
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
