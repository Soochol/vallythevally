import { type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Popover } from "../../ui/Popover";
import { menuIndex, type Placement } from "../../ui/position";
import { CheckIcon } from "../../ui/icons";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Kbd } from "../ui/Kbd";
import { ContextMenuHighlight, useDropMenu } from "./contextMenu";
import { MenuGlyph, type MenuGlyphName } from "./MenuGlyph";
import { isGridDirection, nextGridCell } from "./menuGrid";
import { SubmenuEscape, type SubmenuSlot, useSubmenu } from "./submenu";

export type MenuSelectEvent = ReactMouseEvent<HTMLButtonElement>;

export type MenuItem =
  | { kind: "radio"; label: string; value?: string; icon?: ReactNode; glyph?: MenuGlyphName; hint?: string; shortcut?: string; disabled?: boolean; checked: boolean; onSelect(event?: MenuSelectEvent): void }
  | { kind: "check"; label: string; value?: string; icon?: ReactNode; glyph?: MenuGlyphName; hint?: string; shortcut?: string; disabled?: boolean; checked: boolean; onSelect(event?: MenuSelectEvent): void }
  | { kind: "action"; label: string; shownLabel?: ReactNode; rest?: boolean; icon?: ReactNode; glyph?: MenuGlyphName; meta?: ReactNode; hint?: string; shortcut?: string; title?: string; disabled?: boolean; disabledReason?: string; describedBy?: string; danger?: boolean; mark?: string; keepOpen?: boolean | ((event: MenuSelectEvent) => boolean); submenu?(slot: SubmenuSlot): ReactNode; onSelect(event?: MenuSelectEvent): void }
  | { kind: "heading"; label: string }
  | { kind: "group"; label: string; labelShown: boolean; items: readonly Focusable[] }
  | { kind: "choices"; label: string; labelShown?: boolean; glyph?: MenuGlyphName; options: readonly MenuChoice[] }
  | { kind: "separator" };

export interface MenuChoice {
  readonly label: string;
  readonly swatch?: string | null;
  readonly checked?: boolean;
  readonly mark?: string;
  readonly disabled?: boolean;
  readonly keepOpen?: boolean;
  onSelect(): void;
}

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
  if (item.kind === "choices") return nextKey(`choices:${item.label}`);
  const id = item.kind === "action" ? item.label : (item.value ?? item.label);
  return nextKey(`${item.kind}:${id}`);
}

export interface MenuFilter {
  label: string;
  placeholder: string;
  value: string;
  onChange(value: string): void;
}

export interface MenuFrame {
  readonly title: ReactNode;
  readonly aside?: ReactNode;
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
  minTop?: () => number;
  style?: React.CSSProperties;
  filter?: MenuFilter;
  columns?: number;
  header?: ReactNode;
  frame?: MenuFrame;
  contextHead?: MenuFrame | null;
  onMark?: (mark: string | null) => void;
  beside?: SubmenuSlot;
  children?: ReactNode;
}

function dispatchMenuClick(button: HTMLButtonElement | undefined, source: React.KeyboardEvent) {
  if (!button || button.disabled) return;
  button.dispatchEvent(new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    shiftKey: source.shiftKey,
    ctrlKey: source.ctrlKey,
    altKey: source.altKey,
    metaKey: source.metaKey,
  }));
}

export function Menu({ id, label, items, onClose, root, focusTarget: explicitFocusTarget, restoreFocus, className, placement, minTop, style, filter, columns, header, frame, contextHead, onMark, beside, children }: Props) {
  const point = typeof style?.left === "number" && typeof style?.top === "number" ? { x: style.left, y: style.top } : undefined;
  const drop = useDropMenu();
  const trigger = useRef<HTMLElement | null>(point ? null : root.current?.tagName === "BUTTON" ? root.current : root.current?.querySelector<HTMLElement>("[aria-expanded=true]") ?? root.current?.querySelector<HTMLElement>("button") ?? null);
  const fallbackFocusTarget = useRef<HTMLElement | null>(point
    ? (typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null)
    : trigger.current);
  const focusTarget = explicitFocusTarget ?? fallbackFocusTarget;
  const ownPanelRef = useRef<HTMLDivElement>(null);
  const panelRef = beside?.panelRef ?? ownPanelRef;
  const submenu = useSubmenu(panelRef, onClose);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const gridRows = useRef<(HTMLButtonElement | null)[][]>([]);
  const typed = useRef({ text: "", at: 0 });
  const gridCols = columns && columns > 1 ? Math.floor(columns) : 1;
  const isGrid = gridCols > 1;
  const focusable = () => buttons.current.filter((b): b is HTMLButtonElement => b !== null && !b.disabled);

  const afterKeepOpen = (clicked: HTMLButtonElement) => {
    queueMicrotask(() => {
      if (clicked.isConnected && !clicked.disabled) return;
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
    const submenuRow = !typing && i >= 0 && all[i]?.dataset.submenu !== undefined ? all[i] : undefined;
    if (submenuRow && ["ArrowRight", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      submenu.open(submenuRow, true);
    } else if (beside && !typing && e.key === "ArrowLeft") {
      e.preventDefault();
      beside.onBack();
    } else if (typing && e.key === "Enter") {
      e.preventDefault();
      dispatchMenuClick(all[0], e);
    } else if (!typing && !inExtraControl && e.key === "Enter" && e.shiftKey && i >= 0) {
      e.preventDefault();
      dispatchMenuClick(all[i], e);
    } else if (inExtraControl && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      (e.key === "ArrowDown" ? (filterInputRef.current ?? all[0]) : all.at(-1))?.focus();
    } else if (!inExtraControl && isGrid && isGridDirection(e.key) && !(typing && (e.key === "ArrowLeft" || e.key === "ArrowRight"))) {
      e.preventDefault();
      const enabledGrid = gridRows.current.map((row) => row.map((button) => (button !== null && !button.disabled ? button : null)));
      const active = i >= 0 ? all[i] ?? null : null;
      const step = nextGridCell(enabledGrid, active, e.key, { wrapVertical: !filter });
      if (step.kind === "cell") step.cell.focus();
      else if (step.kind === "before-start") filterInputRef.current?.focus();
    } else if (!inExtraControl && (["ArrowDown", "ArrowUp"].includes(e.key) || (!typing && ["Home", "End"].includes(e.key)))) {
      e.preventDefault();
      if (submenu.openLabel !== null) submenu.close("parent");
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
  gridRows.current = [];
  let nextFlatIndex = 0;
  let currentRunRow: (HTMLButtonElement | null)[] | null = null;
  let currentRunCol = 0;

  const registerTopLevel = (): ((el: HTMLButtonElement | null) => void) => {
    const flatIndex = nextFlatIndex++;
    if (!isGrid) {
      return (el) => {
        buttons.current[flatIndex] = el;
      };
    }
    if (!currentRunRow || currentRunCol >= gridCols) {
      currentRunRow = new Array<HTMLButtonElement | null>(gridCols).fill(null);
      gridRows.current.push(currentRunRow);
      currentRunCol = 0;
    }
    const targetRow = currentRunRow;
    const targetCol = currentRunCol++;
    return (el) => {
      buttons.current[flatIndex] = el;
      targetRow[targetCol] = el;
    };
  };

  const registerGroupEntry = (entryIndex: number, groupRowStart: number): ((el: HTMLButtonElement | null) => void) => {
    const flatIndex = nextFlatIndex++;
    if (!isGrid) {
      return (el) => {
        buttons.current[flatIndex] = el;
      };
    }
    const rowIndex = groupRowStart + Math.floor(entryIndex / gridCols);
    const colIndex = entryIndex % gridCols;
    let targetRow = gridRows.current[rowIndex];
    if (!targetRow) {
      targetRow = new Array<HTMLButtonElement | null>(gridCols).fill(null);
      gridRows.current[rowIndex] = targetRow;
    }
    const row = targetRow;
    return (el) => {
      buttons.current[flatIndex] = el;
      row[colIndex] = el;
    };
  };

  const framed = frame !== undefined;
  const head = frame ?? (drop ? contextHead ?? undefined : undefined);
  const shownItems = drop && contextHead !== undefined && items[0]?.kind === "heading" ? items.slice(1) : items;
  const hasLeadingIcon = drop || !framed && items.some((it) => it.kind === "action" ? it.icon !== undefined : it.kind === "group" ? it.items.some((g) => g.kind === "action" ? g.icon !== undefined : true) : it.kind === "radio" || it.kind === "check");
  const nextKey = makeKeyFactory();
  const renderedItems = shownItems.map((item) => {
    const key = itemKey(item, nextKey);
    if (item.kind === "separator") {
      currentRunRow = null;
      currentRunCol = 0;
      return <div key={key} role="separator" className={`ui-menu-separator ${isGrid ? "col-span-full" : ""}`} />;
    }
    if (item.kind === "heading") {
      currentRunRow = null;
      currentRunCol = 0;
      return (
        <div key={key} role="presentation" className={`ui-menu-heading ${isGrid ? "col-span-full" : ""}`}>
          {item.label}
        </div>
      );
    }
    if (item.kind === "choices") {
      const registers = item.options.map(() => registerTopLevel());
      return <MenuChoices key={key} item={item} glyphShown={drop && item.glyph !== undefined} onClose={onClose} onAfterKeepOpen={afterKeepOpen} registers={registers} />;
    }
    if (item.kind === "group") {
      currentRunRow = null;
      currentRunCol = 0;
      const groupRowStart = gridRows.current.length;
      const registers = item.items.map((_, index) => registerGroupEntry(index, groupRowStart));
      return <MenuGroup key={key} item={item} columns={gridCols} drop={drop} framed={framed} hasLeadingIcon={hasLeadingIcon} onClose={onClose} onAfterKeepOpen={afterKeepOpen} submenu={submenu} registers={registers} />;
    }
    return <MenuButton key={key} item={item} drop={drop} showIconSlot={framed && !drop ? item.kind === "action" && item.icon !== undefined : hasLeadingIcon} onClose={onClose} onAfterKeepOpen={afterKeepOpen} submenu={submenu} register={registerTopLevel()} />;
  });

  const openSubmenu = shownItems.find((item) => item.kind === "action" && item.submenu !== undefined && item.label === submenu.openLabel);

  const content = (
    <>
      {drop && <ContextMenuHighlight onMark={onMark} restKey={filter?.value} />}
      {header}
      {filter && <MenuFilterInput filter={filter} inputRef={filterInputRef} />}
      {isGrid ? (
        <div data-menu-grid="" className="grid gap-x-1" style={{ gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }}>
          {renderedItems}
        </div>
      ) : renderedItems}
      {children}
      {openSubmenu?.kind === "action" && <SubmenuEscape slot={submenu.slot} holds={submenu.holds} />}
      {openSubmenu?.kind === "action" && openSubmenu.submenu?.(submenu.slot)}
    </>
  );

  const panel = (
    <Popover
      data-context-menu={drop ? "" : undefined}
      id={id}
      panelRef={panelRef}
      anchor={trigger}
      point={point}
      placement={beside ? "right" : placement}
      anchorRect={beside?.anchorRect}
      isInside={submenu.holds}
      focus={beside ? false : undefined}
      dismiss={beside ? false : undefined}
      sharesParentEscape={beside !== undefined}
      minTop={minTop}
      focusTarget={focusTarget}
      restoreFocus={beside ? false : restoreFocus}
      onPointerOver={submenu.onPointerOver}
      onClose={() => onClose(true)}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ minWidth: style?.minWidth }}
      className={`ui-menu ${frame ? "ui-menu-framed " : ""}${className ?? ""}`}
    >
      <PopoverFrame head={head ? { title: head.title, aside: head.aside } : undefined}>{content}</PopoverFrame>
    </Popover>
  );
  return beside ? createPortal(panel, document.body) : panel;
}

function MenuFilterInput({ filter, inputRef }: { filter: MenuFilter; inputRef: RefObject<HTMLInputElement | null> }) {
  useEffect(() => inputRef.current?.focus(), [inputRef]);
  return <input ref={inputRef} data-menu-filter="" type="text" aria-label={filter.label} placeholder={filter.placeholder} value={filter.value} autoComplete="off" spellCheck={false}
    onChange={(e) => filter.onChange(e.target.value)}
    className="ui-menu-filter placeholder:text-text-3 focus:border-accent phone:h-11 phone:text-l" />;
}

function MenuGroup({ item, drop, columns, framed, hasLeadingIcon, onClose, onAfterKeepOpen, submenu, registers }: { item: Extract<MenuItem, { kind: "group" }>; drop: boolean; columns: number; framed: boolean; hasLeadingIcon: boolean; onClose: Props["onClose"]; onAfterKeepOpen(el: HTMLButtonElement): void; submenu: ReturnType<typeof useSubmenu>; registers: readonly ((el: HTMLButtonElement | null) => void)[] }) {
  const labelId = useId();
  const nextKey = makeKeyFactory();
  const isGrid = columns > 1;
  const entries = item.items.map((entry, index) => (
    <MenuButton key={itemKey(entry, nextKey)} item={entry} drop={drop} showIconSlot={framed && !drop ? entry.kind === "action" && entry.icon !== undefined : hasLeadingIcon} onClose={onClose} onAfterKeepOpen={onAfterKeepOpen} submenu={submenu} register={registers[index] ?? (() => {})} />
  ));
  return (
    <div role="group" className={`flex flex-col ${isGrid ? "col-span-full" : ""}`} {...(item.labelShown ? { "aria-labelledby": labelId } : { "aria-label": item.label })}>
      {item.labelShown && (
        <div id={labelId} data-menu-group-label="" className="ui-menu-heading">
          {item.label}
        </div>
      )}
      {isGrid ? (
        <div data-menu-grid="" className="grid gap-x-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {entries}
        </div>
      ) : entries}
    </div>
  );
}

function MenuChoices({ item, glyphShown, onClose, onAfterKeepOpen, registers }: { item: Extract<MenuItem, { kind: "choices" }>; glyphShown: boolean; onClose: Props["onClose"]; onAfterKeepOpen(el: HTMLButtonElement): void; registers: readonly ((el: HTMLButtonElement | null) => void)[] }) {
  return (
    <div role="group" aria-label={item.label} className="ui-menu-choices">
      {glyphShown && item.glyph && <span data-menu-icon="" className="grid w-4 place-items-center"><MenuGlyph name={item.glyph} /></span>}
      {item.labelShown !== false && <span className="ui-menu-choices-label" aria-hidden="true">{item.label}</span>}
      {item.options.map((option, index) => (
        <button
          key={option.label}
          ref={registers[index]}
          type="button"
          role={option.checked === undefined ? "menuitem" : "menuitemradio"}
          aria-checked={option.checked}
          aria-label={option.swatch === undefined ? `${item.label} ${option.label}` : option.label}
          title={option.swatch === undefined ? undefined : option.label}
          data-menu-item=""
          data-menu-mark={option.mark}
          data-swatch={option.swatch === undefined ? undefined : option.swatch === null ? "none" : "color"}
          disabled={option.disabled}
          className="ui-menu-choice"
          onClick={(event) => {
            const button = event.currentTarget;
            option.onSelect();
            if (option.keepOpen) onAfterKeepOpen(button);
            else onClose(true);
          }}
        >
          {option.swatch === undefined ? <span data-menu-label="">{option.label}</span> : <i style={option.swatch === null ? undefined : { background: option.swatch }} />}
        </button>
      ))}
    </div>
  );
}

function MenuButton({ item, drop, showIconSlot, onClose, onAfterKeepOpen, submenu, register }: { item: Focusable; drop: boolean; showIconSlot: boolean; onClose: Props["onClose"]; onAfterKeepOpen(el: HTMLButtonElement): void; submenu: ReturnType<typeof useSubmenu>; register(el: HTMLButtonElement | null): void }) {
  const checkable = item.kind !== "action";
  const glyph = drop ? item.glyph : undefined;
  const checked = checkable && item.checked;
  const labelId = useId();
  const reasonId = useId();
  const reason = item.kind === "action" && item.disabled ? item.disabledReason : undefined;
  const extraDescribedBy = item.kind === "action" ? item.describedBy : undefined;
  const describedBy = [reason ? reasonId : undefined, extraDescribedBy].filter((id): id is string => id !== undefined).join(" ") || undefined;
  const hasSubmenu = item.kind === "action" && item.submenu !== undefined && !item.disabled;
  const title = item.kind === "action" && item.title ? item.title : item.disabled && item.hint ? item.hint : undefined;
  return (
    <button
      ref={register}
      type="button"
      role={ROLE[item.kind]}
      data-menu-item=""
      data-submenu={hasSubmenu ? item.label : undefined}
      aria-haspopup={hasSubmenu ? "menu" : undefined}
      aria-expanded={hasSubmenu ? submenu.openLabel === item.label : undefined}
      data-menu-mark={item.kind === "action" ? item.mark : undefined}
      data-row-rest={item.kind === "action" && item.rest ? "" : undefined}
      data-danger={item.kind === "action" && item.danger ? "" : undefined}
      aria-checked={checkable ? item.checked : undefined}
      aria-labelledby={reason ? labelId : undefined}
      aria-describedby={describedBy}
      data-option-value={checkable ? item.value : undefined}
      title={title}
      disabled={item.disabled}
      className={`ui-menu-item group hover:bg-[var(--hover)] disabled:hover:bg-transparent aria-checked:text-text phone:min-h-11 ${item.kind === "action" && item.danger ? "text-danger" : ""}`}
      onClick={(e) => {
        if (hasSubmenu) {
          submenu.open(e.currentTarget, e.detail === 0);
          return;
        }
        const keepOpen = item.kind === "check"
          || (item.kind === "action" && (typeof item.keepOpen === "function" ? item.keepOpen(e) : Boolean(item.keepOpen)));
        const button = e.currentTarget;
        item.onSelect(e);
        if (keepOpen) onAfterKeepOpen(button);
        else onClose(true);
      }}
    >
      {showIconSlot && (
        <span data-menu-icon="" className="grid w-4 place-items-center">{glyph ? <MenuGlyph name={glyph} /> : item.kind === "action" ? item.icon : item.checked && <CheckIcon />}</span>
      )}
      {item.kind !== "action" && item.icon}
      <span data-menu-body="" className="flex min-w-0 flex-col py-0.5">
        <span id={labelId} data-menu-label="" className="truncate group-disabled:text-text-3">{item.kind === "action" && item.shownLabel || item.label}</span>
        {reason && <span id={reasonId} className="ui-menu-reason">{reason}</span>}
      </span>
      {item.kind === "action" && item.meta}
      {"hint" in item && item.hint && <span data-menu-hint="" className="ui-menu-hint">{item.hint}</span>}
      {item.shortcut && <Kbd className={"hint" in item && item.hint ? "" : "ml-auto"} aria-hidden="true">{item.shortcut}</Kbd>}
      {glyph && checked && <span data-menu-check=""><CheckIcon /></span>}
    </button>
  );
}
