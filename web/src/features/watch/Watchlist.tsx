import { EmptyState } from "../overlay/State";
import { confirmAction } from "../overlay/Confirm";
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import {
  dropRow,
  type DropHow,
  type DropTarget,
  rowKey,
  type WatchRowRef,
  isMicroWatchColumn,
  MAX_WATCH_GROUPS,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  nameProblem,
  nextGroupName,
  nextListName,
  WATCH_COLUMN_LABEL,
  WATCH_COLUMNS,
  type WatchColumn,
  type WatchSection,
  watchSections,
} from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import { densitySpec, listRowHeightPx } from "../../persist/density";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { hasDraggedSymbol, readDraggedSymbol, useSymbolDragStore } from "../../stores/symbolDrag";
import { useDensity, useUiStore } from "../../stores/ui";
import { watchMicroBook } from "../../stores/watchMicro";
import { chooseWatchlist, useWatchlistStore, useWindowWatchlist } from "../../stores/watchlist";
import { useWindowVisible } from "../workspace/windowVisibility";
import { ChevronIcon, CloseIcon, CopyIcon, PlusIcon } from "../icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { Kbd } from "../ui/Kbd";
import { ListHead } from "../list/ListHead";
import { columnTemplate, fitColumnsAt, type WatchVariant } from "./columns";
import { GroupHead, type HeadDrop, REFUSAL_NOTE, UngroupedHead } from "./GroupHead";
import { type GroupNaming, setCollapsed, startGroup } from "./groupActions";
import { removalUndo } from "./removalUndo";
import { WatchColumnPicker } from "./WatchColumnPicker";
import { type RowDrag, WatchRow } from "./WatchRow";
import { createActiveRowStore, createRowPreviewStore, createRowSelectionStore, syncWatchActiveRows, useWatchKeys, watchActiveTarget } from "./watchKeys";
import {
  findWatchRowTop,
  planWatchVirtual,
  sameSymbols,
  WATCH_FIRST_PAINT_HEIGHT,
  WATCH_GROUP_GAP,
  WATCH_GROUP_HEAD_HEIGHT,
  WATCH_PHONE_GROUP_HEAD_HEIGHT,
  WATCH_PHONE_ROW_HEIGHT,
  type WatchSectionSlice,
  type WatchViewport,
} from "./watchVirtual";
import { NARROW_HIDDEN } from "../list/NarrowHidden";
import { useFitted } from "../list/useFitted";
import { useBeforeConnect } from "../status/beforeConnect";

const COPY_KEY_IS_OPTION = /Mac|iPhone|iPad/.test(navigator.platform);
const copyKeyHeld = (e: React.DragEvent) => (COPY_KEY_IS_OPTION ? e.altKey : e.ctrlKey);
const GROUPED_INDENT = 20;
const NO_COLUMNS: readonly WatchColumn[] = [];

const NEW_GROUP_SLOT = "flex h-[34px] w-full items-center gap-1.5 rounded-m px-2.5 text-s text-text-2 hover:bg-[var(--hover)] hover:text-text disabled:cursor-not-allowed disabled:text-text-3 disabled:hover:bg-transparent disabled:hover:text-text-3 phone:h-11";
const NEW_GROUP_SLOT_REST = "border border-dashed border-[var(--line-strong)]";
const NEW_GROUP_SLOT_OVER = "border border-[var(--accent)] bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent";
const NEW_GROUP_SLOT_VERB: Record<"move" | "copy" | "add", string> = { move: "옮김", copy: "복사", add: "추가" };

const GROUP_SPACING = "[&:not(:first-child)]:mt-1.5";
const GROUP_DROP_ACTIVE = "rounded-s bg-[color-mix(in_srgb,var(--accent)_7%,transparent)] shadow-[inset_0_0_0_1px_var(--accent)]";
const LIST_DROP_ACTIVE = "bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] shadow-[inset_0_0_0_2px_var(--accent)]";

type ExternalHover =
  | { kind: "section"; groupId: string | null; before: SymbolCode | null }
  | { kind: "new-group" };

function sameExternalHover(a: ExternalHover | null, b: ExternalHover): boolean {
  if (a === null || a.kind !== b.kind) return false;
  return a.kind === "new-group" || (b.kind === "section" && a.groupId === b.groupId && a.before === b.before);
}

export function WatchPanel({ id }: { id: WindowId }) {
  const [naming, onNaming] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const chosen = useUiStore((s) => s.prefs.watchColumns);
  const rowFontPx = densitySpec(useDensity()).rowFontPx;
  const fit = useMemo(() => fitColumnsAt(rowFontPx), [rowFontPx]);
  const { shown: columns, hidden } = useFitted(scroller, chosen, fit);
  return (
    <aside aria-label="관심종목" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WatchHead window={id} hidden={hidden} onNaming={onNaming} />
      <WatchList variant="desktop" sender={id} editing={false} naming={naming} onNaming={onNaming} columns={columns} scrollerRef={scroller} />
    </aside>
  );
}

export function PhoneWatch() {
  const shown = useSelectionStore((s) => s.phoneTab === "watch");
  const [editing, setEditing] = useState(false);
  const chosen = useUiStore((s) => s.prefs.watchColumns);
  const [naming, onNaming] = useState<string | null>(null);
  if (!shown) return null;
  return (
    <section aria-label="관심종목" className="fixed inset-x-0 bottom-[calc(var(--phone-tabs-h)+var(--safe-bottom))] top-[var(--safe-top)] z-30 hidden flex-col bg-bg pl-[var(--safe-left)] pr-[var(--safe-right)] phone:flex phone-land:bottom-0 phone-land:left-[calc(var(--phone-tabs-h)+var(--safe-left))] phone-land:pb-[var(--safe-bottom)] phone-land:pl-0">
      <WatchHead window={null} hidden={NO_COLUMNS} onNaming={onNaming}>
        <button type="button" className="tb-btn h-11 min-w-11 justify-center text-s" aria-pressed={editing} onClick={() => setEditing(!editing)}>
          {editing ? "완료" : "편집"}
        </button>
      </WatchHead>
      <WatchList variant="phone" sender={null} editing={editing} naming={naming} onNaming={onNaming} columns={editing ? NO_COLUMNS : chosen} />
    </section>
  );
}

type Naming = { kind: "create" } | { kind: "rename"; id: string };

function putGroupIn(list: Watchlist): string | null {
  const target = useSelectionStore.getState().putTarget;
  return target?.listId === list.id ? target.groupId : null;
}

function WatchHead({ window, hidden, children, onNaming }: { window: WindowId | null; hidden: readonly WatchColumn[]; children?: React.ReactNode; onNaming: GroupNaming["onNaming"] }) {
  const list = useWindowWatchlist(window);
  const openSearch = useSelectionStore((s) => s.openSearch);
  const [naming, setNaming] = useState<Naming | null>(null);
  const offline = useBeforeConnect() !== null;
  return (
    <div className="flex h-[var(--win-head-h)] flex-none items-center gap-1 border-b border-line pl-1.5 pr-1 phone:h-[52px]">
      <h2 className="sr-only">관심종목</h2>
      {naming ? (
        <NameInput window={window} naming={naming} onDone={() => setNaming(null)} />
      ) : (
        <>
          <ListMenu window={window} list={list} hidden={hidden} onName={setNaming} onNaming={onNaming} />
          <span className="flex-none text-s text-text-3">{list.symbols.length}종목</span>
          {offline && <span className="min-w-0 shrink-[8] truncate border-l border-line pl-2 text-xs text-text-3">저장된 목록 · 시세 없음</span>}
          <span className="flex-1" />
          <WatchColumnPicker hidden={hidden} />
          <button
            type="button"
            className="inline-flex h-7 flex-none items-center gap-1 rounded-m pl-1.5 pr-[9px] text-s font-[600] text-text shadow-[inset_0_0_0_1px_var(--line-strong)] hover:bg-[var(--hover)] hover:shadow-[inset_0_0_0_1px_var(--accent)] phone:h-11 phone:pl-[9px] phone:pr-3"
            title={`${list.name}에 넣기 (종목 검색)`}
            aria-label="관심종목에 넣기"
            aria-haspopup="dialog"
            onClick={() => openSearch("watch", { listId: list.id, groupId: putGroupIn(list) })}
          >
            <span className="text-accent"><PlusIcon size={14} /></span>
            종목
          </button>
          {children}
        </>
      )}
    </div>
  );
}

function ListMenu({ window, list, hidden, onName, onNaming }: { window: WindowId | null; list: Watchlist; hidden: readonly WatchColumn[]; onName(n: Naming): void; onNaming: GroupNaming["onNaming"] }) {
  const lists = useWatchlistStore((s) => s.lists);
  const columns = useUiStore((s) => s.prefs.watchColumns);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);

  const removeActive = async () => {
    if (!await confirmAction(`${list.name} 목록과 그 안의 ${list.symbols.length}종목을 지웁니다. 되돌릴 수 없습니다`, { action: "목록 지우기", danger: true })) return;
    const i = lists.findIndex((l) => l.id === list.id);
    const next = lists[i - 1] ?? lists[i + 1];
    useWatchlistStore.getState().removeList(list.id);
    if (next) chooseWatchlist(window, next.id);
  };
  const ui = useUiStore.getState();
  const items: MenuItem[] = [
    { kind: "heading", label: "목록" },
    ...lists.map((l): MenuItem => ({ kind: "radio", label: l.name, hint: `${l.symbols.length}`, checked: l.id === list.id, onSelect: () => chooseWatchlist(window, l.id) })),
    { kind: "separator" },
    { kind: "action", label: "새 그룹", icon: <PlusIcon />, disabled: list.groups.length >= MAX_WATCH_GROUPS, onSelect: () => startGroup(list, onNaming) },
    { kind: "action", label: "새 목록", icon: <PlusIcon />, disabled: lists.length >= MAX_WATCHLISTS, onSelect: () => onName({ kind: "create" }) },
    { kind: "action", label: "이름 바꾸기", onSelect: () => onName({ kind: "rename", id: list.id }) },
    { kind: "action", label: "복제", icon: <CopyIcon />, disabled: lists.length >= MAX_WATCHLISTS, onSelect: () => {
      const id = crypto.randomUUID();
      useWatchlistStore.getState().duplicate(list.id, id);
      chooseWatchlist(window, id);
    } },
    { kind: "separator" },
    { kind: "heading", label: "열" },
    ...WATCH_COLUMNS.map((c): MenuItem => ({ kind: "check", label: WATCH_COLUMN_LABEL[c], checked: columns.includes(c), hint: hidden.includes(c) ? NARROW_HIDDEN : undefined, onSelect: () => ui.toggleWatchColumn(c) })),
    { kind: "separator" },
    { kind: "action", label: "목록 지우기", danger: true, disabled: lists.length <= 1, onSelect: removeActive },
  ];
  return (
    <div ref={root} className="relative min-w-0">
      <button
        ref={button}
        type="button"
        className="tb-btn h-7 min-w-0 max-w-full gap-1 px-1.5 phone:h-11 phone:min-w-11"
        title="관심종목 목록과 열"
        aria-label={`관심종목 목록: ${list.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="truncate text-m font-[600]">{list.name}</span>
        <ChevronIcon />
      </button>
      {open && <Menu label="관심종목 목록" items={items} onClose={close} root={root} className="absolute left-0 top-[calc(100%+4px)] max-h-[70vh] overflow-auto" />}
    </div>
  );
}

function NameInput({ window, naming, onDone }: { window: WindowId | null; naming: Naming; onDone(): void }) {
  const lists = useWatchlistStore((s) => s.lists);
  const self = naming.kind === "rename" ? naming.id : null;
  const [value, setValue] = useState(() => (naming.kind === "rename" ? (lists.find((l) => l.id === naming.id)?.name ?? "") : nextListName(lists)));
  const input = useRef<HTMLInputElement>(null);
  const problemId = useId();
  const problem = nameProblem(lists, value, self);
  useEffect(() => input.current?.select(), []);

  const commit = () => {
    if (problem !== null) return;
    const name = value.trim();
    if (naming.kind === "rename") useWatchlistStore.getState().rename(naming.id, name);
    else {
      const id = crypto.randomUUID();
      useWatchlistStore.getState().create(id, name);
      chooseWatchlist(window, id);
    }
    onDone();
  };
  return (
    <form
      className="relative flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        commit();
      }}
    >
      <input
        ref={input}
        aria-label={naming.kind === "create" ? "새 목록 이름" : "목록 이름"}
        aria-invalid={problem !== null}
        aria-describedby={problem ? problemId : undefined}
        maxLength={MAX_WATCHLIST_NAME}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          onDone();
        }}
        className="h-7 min-w-0 flex-1 rounded-s border border-line bg-surface px-2 text-m outline-none focus:border-accent aria-invalid:border-danger phone:h-11 phone:text-l"
      />
      <button type="submit" className="tb-btn h-7 text-s phone:h-11 phone:min-w-11" disabled={problem !== null}>
        {naming.kind === "create" ? "만들기" : "바꾸기"}
      </button>
      <button type="button" className="icon-btn phone:h-11 phone:w-11" aria-label="취소" onClick={onDone}>
        <CloseIcon />
      </button>
      {problem && (
        <p id={problemId} role="alert" className="absolute left-0 top-[calc(100%+6px)] z-40 rounded-s border border-line bg-surface px-2 py-1 text-s text-danger shadow-dialog">
          {problem}
        </p>
      )}
    </form>
  );
}


interface WatchListProps extends GroupNaming {
  variant: WatchVariant;
  sender: WindowId | null;
  editing: boolean;
  columns: readonly WatchColumn[];
  scrollerRef?: RefObject<HTMLDivElement | null>;
}

interface DragState {
  list: Watchlist;
  dragged: WatchRowRef | null;
  hover: { target: DropTarget; how: DropHow } | null;
  hoverOver(e: React.DragEvent, target: DropTarget): void;
  dropOn(e: React.DragEvent, target: DropTarget, sameSectionIndex: number | null): void;
  start(row: WatchRowRef): void;
  end(): void;
}

function WatchList({ variant, sender, editing, naming, onNaming, columns, scrollerRef }: WatchListProps) {
  const list = useWindowWatchlist(sender);
  const panelPrefix = useId();
  const symbols = list.symbols;
  const collapsed = useUiStore((s) => s.prefs.collapsedWatchGroups);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const windowVisible = useWindowVisible();
  const onScreen = windowVisible && (variant === "desktop" ? desktop : !desktop);
  const [hover, setHover] = useState<{ target: DropTarget; how: DropHow } | null>(null);
  const [dragged, setDragged] = useState<WatchRowRef | null>(null);
  const draggedRef = useRef<WatchRowRef | null>(null);
  const [slotHover, setSlotHover] = useState<"move" | "copy" | null>(null);
  const [externalHover, setExternalHover] = useState<ExternalHover | null>(null);
  const externalPayload = useSymbolDragStore((s) => (s.payload !== null && s.payload.sourceWindow !== sender ? s.payload : null));
  const hadExternalPayload = useRef(false);
  useEffect(() => {
    if (externalPayload !== null) {
      hadExternalPayload.current = true;
    } else if (hadExternalPayload.current) {
      hadExternalPayload.current = false;
      setExternalHover(null);
    }
  }, [externalPayload]);
  const [swipedRow, setSwipedRow] = useState<string | null>(null);
  const swipedRowRef = useRef<string | null>(null);
  swipedRowRef.current = swipedRow;
  useEffect(() => {
    if (editing) setSwipedRow(null);
  }, [editing]);
  const localScroller = useRef<HTMLDivElement>(null);
  const scroller = scrollerRef ?? localScroller;
  const [focusRow, setFocusRow] = useState<WatchRowRef | null>(null);
  const preview = useMemo(() => createRowPreviewStore(), []);
  const selection = useMemo(() => createRowSelectionStore(), []);
  const activePreview = variant === "desktop" ? preview : null;
  const activeRow = useMemo(() => createActiveRowStore(watchActiveTarget(sender, activePreview?.get() ?? null, selection.get())), []);
  useLayoutEffect(() => syncWatchActiveRows(activeRow, sender, activePreview, selection), [activeRow, sender, activePreview, selection]);
  const sections = useMemo(() => watchSections(list), [list]);
  const primedSymbols = useMemo(() => sections.flatMap((section) => section.symbols), [sections]);
  const grouped = list.groups.length > 0;

  const density = useDensity();
  const desktopRowHeight = listRowHeightPx(density);
  const rowFontPx = densitySpec(density).rowFontPx;
  const template = useMemo(() => ({ gridTemplateColumns: columnTemplate(variant, columns, rowFontPx) }), [variant, columns, rowFontPx]);

  const [viewport, setViewport] = useState<WatchViewport>(() => ({
    top: 0,
    height: WATCH_FIRST_PAINT_HEIGHT,
    rowHeight: variant === "phone" ? WATCH_PHONE_ROW_HEIGHT : desktopRowHeight,
    headHeight: variant === "phone" ? WATCH_PHONE_GROUP_HEAD_HEIGHT : WATCH_GROUP_HEAD_HEIGHT,
    groupGap: WATCH_GROUP_GAP,
  }));

  const measureViewport = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const rowHeight = variant === "phone"
      ? WATCH_PHONE_ROW_HEIGHT
      : parseFloat(getComputedStyle(element).getPropertyValue("--row-h")) || desktopRowHeight;
    const headHeight = variant === "phone" ? WATCH_PHONE_GROUP_HEAD_HEIGHT : WATCH_GROUP_HEAD_HEIGHT;
    const top = Math.floor(Math.max(0, element.scrollTop) / rowHeight) * rowHeight;
    const height = element.clientHeight > 0 ? element.clientHeight : WATCH_FIRST_PAINT_HEIGHT;
    setViewport((prev) =>
      prev.top === top && prev.height === height && prev.rowHeight === rowHeight && prev.headHeight === headHeight
        ? prev
        : { top, height, rowHeight, headHeight, groupGap: WATCH_GROUP_GAP },
    );
  }, [variant, desktopRowHeight]);

  useLayoutEffect(() => {
    measureViewport();
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureViewport);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measureViewport]);

  const virtualPlan = useMemo(
    () => planWatchVirtual(sections, grouped, collapsed, viewport),
    [sections, grouped, collapsed, viewport],
  );
  const stableLeasedRef = useRef(virtualPlan.leasedSymbols);
  if (!sameSymbols(stableLeasedRef.current, virtualPlan.leasedSymbols)) {
    stableLeasedRef.current = virtualPlan.leasedSymbols;
  }
  const leasedSymbols = stableLeasedRef.current;

  const revealOffscreen = useCallback((targetKey: string): boolean => {
    const box = scroller.current;
    if (!box) return false;
    const top = findWatchRowTop(sections, grouped, collapsed, targetKey, viewport);
    if (top === null) return false;
    const bottom = top + viewport.rowHeight;
    if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, bottom - box.clientHeight);
    else if (top < box.scrollTop) box.scrollTop = top;
    measureViewport();
    return true;
  }, [sections, grouped, collapsed, viewport, measureViewport]);

  const needsMicro = columns.some(isMicroWatchColumn);

  useWatchKeys({ enabled: variant === "desktop" && sender !== null && onScreen, sender, list, collapsed, scroller, preview, selection, revealOffscreen });
  useEffect(() => (onScreen ? quoteBook.prime(primedSymbols) : undefined), [onScreen, primedSymbols]);
  useEffect(() => (onScreen ? quoteBook.lease(leasedSymbols) : undefined), [onScreen, leasedSymbols]);
  useEffect(() => (onScreen && needsMicro ? watchMicroBook.lease(leasedSymbols) : undefined), [onScreen, needsMicro, leasedSymbols]);

  useEffect(() => {
    if (focusRow === null) return;
    const key = rowKey(focusRow);
    const button = scroller.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"] [data-main]`);
    if (button) {
      button.focus();
      setFocusRow(null);
      return;
    }
    if (revealOffscreen(key)) {
      requestAnimationFrame(() => {
        scroller.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"] [data-main]`)?.focus();
      });
    }
    setFocusRow(null);
  }, [focusRow, list, revealOffscreen]);

  const knownSymbols = useRef({ listId: list.id, symbols });
  useEffect(() => {
    const known = knownSymbols.current;
    knownSymbols.current = { listId: list.id, symbols };
    const box = scroller.current;
    if (!box || known.listId !== list.id) return;
    const added = symbols.filter((code) => !known.symbols.includes(code));
    if (added.length === 0) return;
    const lastAdded = added[added.length - 1]!;
    const line = box.querySelector<HTMLElement>(`li[data-code="${CSS.escape(lastAdded)}"]`);
    if (line) {
      const room = box.getBoundingClientRect();
      const at = line.getBoundingClientRect();
      if (at.bottom > room.bottom) box.scrollTop += at.bottom - room.bottom;
      else if (at.top < room.top) box.scrollTop -= room.top - at.top;
      return;
    }
    const targetSection = sections.find((section) => section.symbols.includes(lastAdded));
    if (targetSection) revealOffscreen(rowKey({ code: lastAdded, groupId: targetSection.group?.id ?? null }));
  }, [list.id, symbols, sections, revealOffscreen]);

  const startDrag = (row: WatchRowRef) => {
    draggedRef.current = row;
    setDragged(row);
    setExternalHover(null);
  };
  const endDrag = () => {
    draggedRef.current = null;
    setDragged(null);
    setHover(null);
    setSlotHover(null);
    setExternalHover(null);
  };
  const isExternalSymbolDrag = (e: React.DragEvent): boolean =>
    variant === "desktop" && draggedRef.current === null && dragged === null && hasDraggedSymbol(e.dataTransfer);
  const hoverExternal = (e: React.DragEvent, next: ExternalHover) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (useSymbolDragStore.getState().target !== null) useSymbolDragStore.getState().setTarget(null);
    setExternalHover((now) => (sameExternalHover(now, next) ? now : next));
  };
  const dropExternal = (e: React.DragEvent, groupId: string | null, before: SymbolCode | null) => {
    const payload = readDraggedSymbol(e.dataTransfer);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    const targetGroup = groupId === null ? null : list.groups.find((g) => g.id === groupId) ?? null;
    if (groupId !== null && targetGroup === null) {
      setExternalHover(null);
      useSymbolDragStore.getState().end();
      return;
    }
    const targetName = targetGroup ? targetGroup.name : list.name;
    const { outcome, undo } = useWatchlistStore.getState().put(list.id, payload.code, groupId, before);
    if (outcome === "added" || outcome === "joined") {
      if (groupId !== null) setCollapsed(groupId, false);
      useSelectionStore.getState().showToast(`${payload.name} · ${targetName}에 넣었습니다`, removalUndo(undo) ?? undefined);
    } else if (outcome === "already") {
      useSelectionStore.getState().showToast(`이미 ${targetName}에 있습니다`);
    }
    setExternalHover(null);
    useSymbolDragStore.getState().end();
  };
  const dropExternalNewGroup = (e: React.DragEvent) => {
    const payload = readDraggedSymbol(e.dataTransfer);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    if (!slotFull) {
      const id = crypto.randomUUID();
      useWatchlistStore.getState().addToNewGroup(list.id, payload.code, id, nextGroupName(list));
      onNaming(id);
    }
    setExternalHover(null);
    useSymbolDragStore.getState().end();
  };
  const howFor = (e: React.DragEvent, target: DropTarget): "move" | "copy" => (dragged?.groupId != null && target.groupId !== null && dragged.groupId !== target.groupId && copyKeyHeld(e) ? "copy" : "move");
  const hoverOver = (e: React.DragEvent, target: DropTarget) => {
    if (isExternalSymbolDrag(e)) {
      hoverExternal(e, { kind: "section", groupId: target.groupId, before: target.before });
      return;
    }
    if (dragged === null) return;
    setSlotHover(null);
    const how = howFor(e, target);
    const refused = dragged.groupId !== target.groupId && "refusal" in dropRow(list, dragged, target, how);
    if (refused) e.dataTransfer.dropEffect = "none";
    else if (dragged.groupId !== target.groupId || target.before !== null) {
      e.preventDefault();
      e.dataTransfer.dropEffect = how;
    } else {
      setHover(null);
      return;
    }
    setHover((now) => (now !== null && now.how === how && now.target.groupId === target.groupId && now.target.before === target.before ? now : { target, how }));
  };
  const dropOn = (e: React.DragEvent, target: DropTarget, sameSectionIndex: number | null) => {
    if (isExternalSymbolDrag(e)) {
      dropExternal(e, target.groupId, target.before);
      return;
    }
    e.preventDefault();
    const store = useWatchlistStore.getState();
    if (dragged !== null && dragged.groupId === target.groupId) {
      if (sameSectionIndex !== null) store.move(list.id, dragged, sameSectionIndex);
    } else if (dragged !== null) {
      const how = howFor(e, target);
      if ("list" in dropRow(list, dragged, target, how)) {
        store.dropRow(list.id, dragged, target, how);
        if (target.groupId !== null) setCollapsed(target.groupId, false);
        setFocusRow({ code: dragged.code, groupId: target.groupId });
      }
    }
    endDrag();
  };
  const pointerStart = (e: React.PointerEvent<HTMLButtonElement>, row: WatchRowRef) => {
    if (e.button > 0) return;
    e.preventDefault();
    setSwipedRow(null);
    startDrag(row);
    const pointerId = e.pointerId;
    let raf: number | null = null;
    let lastY = e.clientY;
    let targetRef: { target: DropTarget; index: number | null } | null = null;

    const updateTarget = () => {
      raf = null;
      const box = scroller.current;
      if (!box) return;
      const items = box.querySelectorAll<HTMLLIElement>("li[data-row]");
      let hit: { target: DropTarget; index: number | null } | null = null;
      for (const item of items) {
        const rect = item.getBoundingClientRect();
        if (lastY >= rect.top && lastY <= rect.bottom) {
          const code = item.dataset.code;
          const rawGroup = item.dataset.groupId ?? "";
          const groupId = rawGroup === "" ? null : rawGroup;
          const idx = Number(item.dataset.rowIndex);
          if (code) {
            hit = {
              target: { groupId, before: code },
              index: Number.isFinite(idx) ? idx : null,
            };
          }
          break;
        }
      }
      targetRef = hit;
      if (!hit) {
        setHover(null);
        return;
      }
      const currentList = latest.current.list;
      if (row.groupId !== hit.target.groupId && "refusal" in dropRow(currentList, row, hit.target, "move")) {
        setHover(null);
        return;
      }
      setHover((now) =>
        now !== null && now.how === "move" && now.target.groupId === hit.target.groupId && now.target.before === hit.target.before
          ? now
          : { target: hit.target, how: "move" },
      );
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastY = ev.clientY;
      if (raf === null) raf = requestAnimationFrame(updateTarget);
    };

    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (raf !== null) {
        cancelAnimationFrame(raf);
        if (ev.type === "pointerup") updateTarget();
      }
      if (ev.type === "pointerup" && targetRef !== null) {
        const currentList = latest.current.list;
        const store = useWatchlistStore.getState();
        const { target, index: targetIndex } = targetRef;
        if (row.groupId === target.groupId) {
          if (targetIndex !== null) store.move(currentList.id, row, targetIndex);
        } else if ("list" in dropRow(currentList, row, target, "move")) {
          store.dropRow(currentList.id, row, target, "move");
          if (target.groupId !== null) setCollapsed(target.groupId, false);
        }
      }
      endDrag();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };
  const latest = useRef<DragState & { pointerStart(e: React.PointerEvent<HTMLButtonElement>, row: WatchRowRef): void }>(null as unknown as DragState & { pointerStart(e: React.PointerEvent<HTMLButtonElement>, row: WatchRowRef): void });
  useLayoutEffect(() => {
    latest.current = { list, dragged, hover, hoverOver, dropOn, start: startDrag, end: endDrag, pointerStart };
  });
  const rowDrag = useMemo<RowDrag>(() => ({
    start: (row) => latest.current.start(row),
    over: (e, row) => latest.current.hoverOver(e, { groupId: row.groupId, before: row.code }),
    drop: (e, row, index) => latest.current.dropOn(e, { groupId: row.groupId, before: row.code }, index),
    end: () => latest.current.end(),
    pointerStart: (e, row) => latest.current.pointerStart(e, row),
  }), []);
  const slotFull = list.groups.length >= MAX_WATCH_GROUPS;
  const slotHowFor = (e: React.DragEvent): "move" | "copy" => (dragged?.groupId != null && copyKeyHeld(e) ? "copy" : "move");
  const newGroupSlot: NewGroupSlotProps | null = symbols.length === 0 ? null : {
    full: slotFull,
    desktop: variant === "desktop",
    over: slotFull ? null : dragged !== null ? slotHover : externalHover?.kind === "new-group" ? "add" : null,
    create: () => startGroup(list, onNaming),
    dragOver: (e) => {
      if (isExternalSymbolDrag(e)) {
        e.stopPropagation();
        if (slotFull) {
          e.dataTransfer.dropEffect = "none";
          setExternalHover(null);
          return;
        }
        hoverExternal(e, { kind: "new-group" });
        return;
      }
      if (dragged === null) return;
      setHover(null);
      if (slotFull) {
        e.dataTransfer.dropEffect = "none";
        return;
      }
      e.preventDefault();
      const how = slotHowFor(e);
      e.dataTransfer.dropEffect = how;
      setSlotHover(how);
    },
    dragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setSlotHover(null);
        setExternalHover((now) => (now?.kind === "new-group" ? null : now));
      }
    },
    drop: (e) => {
      if (isExternalSymbolDrag(e)) {
        dropExternalNewGroup(e);
        return;
      }
      e.preventDefault();
      if (dragged !== null && !slotFull) {
        if (slotHowFor(e) === "copy") startGroup(list, onNaming, [dragged.code]);
        else {
          const id = crypto.randomUUID();
          useWatchlistStore.getState().moveToNewGroup(list.id, dragged, id, nextGroupName(list));
          onNaming(id);
        }
      }
      endDrag();
    },
  };
  const hoverVerdict = hover === null || dragged === null ? null : dropRow(list, dragged, hover.target, hover.how);
  const externalAlreadyIn = (groupId: string | null): boolean => {
    if (externalPayload === null) return false;
    return groupId === null
      ? list.symbols.includes(externalPayload.code)
      : list.groups.some((g) => g.id === groupId && g.symbols.includes(externalPayload.code));
  };
  const headDrop = (groupId: string | null): HeadDrop => {
    const externalHere = externalHover?.kind === "section" && externalHover.groupId === groupId;
    if (externalHere) {
      const already = externalAlreadyIn(groupId);
      return {
        state: "accept",
        note: already ? "이미 있음" : "추가",
        noteTone: already ? "muted" : "accent",
        over: (e) => hoverOver(e, { groupId, before: null }),
        leave: () => {},
        drop: (e) => dropOn(e, { groupId, before: null }, null),
      };
    }
    const mine = hover !== null && hover.target.groupId === groupId && hoverVerdict !== null && dragged?.groupId !== groupId ? hover : null;
    const refusal = mine !== null && hoverVerdict !== null && "refusal" in hoverVerdict ? hoverVerdict.refusal : null;
    const accepts = mine !== null && refusal === null && (mine.target.before === null || groupId === null);
    return {
      state: refusal !== null ? "refuse" : accepts ? "accept" : "idle",
      note: refusal === null ? null : REFUSAL_NOTE[refusal] ?? null,
      over: (e) => hoverOver(e, { groupId, before: null }),
      leave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover((now) => (now !== null && now.target.groupId === groupId ? null : now));
      },
      drop: (e) => dropOn(e, { groupId, before: null }, null),
    };
  };
  const rows = (section: WatchSection, slice: WatchSectionSlice) => {
    const sectionId = section.group?.id ?? null;
    const sameSection = dragged !== null && dragged.groupId === sectionId;
    const externalAlready = externalAlreadyIn(sectionId);
    const visibleCodes = section.symbols.slice(slice.start, slice.end);
    return visibleCodes.map((code, offset) => {
      const i = slice.start + offset;
      const here = hover !== null && hover.target.groupId === sectionId && hover.target.before === code;
      const joins = here && sectionId !== null && hoverVerdict !== null && "list" in hoverVerdict;
      const externalJoins = !externalAlready && externalHover?.kind === "section" && externalHover.groupId === sectionId && externalHover.before === code;
      const key = rowKey({ code, groupId: sectionId });
      return (
        <WatchRow
          key={key}
          list={list}
          code={code}
          groupId={sectionId}
          index={i}
          last={i === section.symbols.length - 1}
          columns={columns}
          template={template}
          variant={variant}
          sender={sender}
          activeRow={activeRow}
          selection={selection}
          editing={editing}
          swipeOpen={swipedRow === key}
          onSwipeOpen={setSwipedRow}
          dropBefore={sameSection ? here : joins || externalJoins}
          dragging={dragged !== null && dragged.code === code && dragged.groupId === sectionId}
          onMoved={setFocusRow}
          onNaming={onNaming}
          drag={rowDrag}
        />
      );
    });
  };
  const sliceStyle = (slice: WatchSectionSlice) =>
    slice.paddingTop > 0 || slice.paddingBottom > 0
      ? { paddingTop: slice.paddingTop, paddingBottom: slice.paddingBottom }
      : undefined;
  const leave = (e: React.DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setHover(null);
  const hasUngroupedSection = grouped && sections.some((section) => section.group === null && section.symbols.length > 0);
  const listDropActive = externalHover?.kind === "section" && externalHover.groupId === null && !hasUngroupedSection;
  const scrollClass = "relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]";
  const putSymbols = () => useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId: putGroupIn(list) });

  return (
    <>
      <ListHead template={template} className="overflow-hidden [scrollbar-gutter:stable] phone:px-4" indent={grouped && variant === "desktop" ? GROUPED_INDENT : undefined} title="끌거나 Alt+↑↓로 순서를 바꿉니다">
        <span>종목</span>
        {columns.map((c) => (
          <span key={c} className="text-right">
            {WATCH_COLUMN_LABEL[c]}
          </span>
        ))}
      </ListHead>
      <div
        data-watch-drop-area=""
        data-symbol-drop-target={listDropActive ? "list" : undefined}
        className={`flex min-h-0 flex-1 flex-col ${listDropActive ? LIST_DROP_ACTIVE : ""}`}
        onDragOver={(e) => {
          if (isExternalSymbolDrag(e)) hoverExternal(e, { kind: "section", groupId: null, before: null });
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setHover(null);
            setExternalHover(null);
          }
        }}
        onDrop={(e) => {
          if (isExternalSymbolDrag(e)) dropExternal(e, null, null);
        }}
      >
        {symbols.length === 0 && (
          <EmptyState title={`${list.name}에 종목이 없습니다`}>
            <p>
              <Kbd>/</Kbd> 또는 <Kbd>Ctrl</Kbd> <Kbd>K</Kbd>로 종목을 찾을 수 있습니다
            </p>
            <button type="button" className="btn-primary mt-3" onClick={putSymbols}>종목 넣기</button>
          </EmptyState>
        )}
        <div
          ref={scroller}
          role={grouped ? "group" : undefined}
          aria-label={grouped ? list.name : undefined}
          className={scrollClass}
          onScroll={() => {
            if (swipedRowRef.current !== null) setSwipedRow(null);
            measureViewport();
          }}
          onDragLeave={leave}
        >
          {!grouped ? (
            <ul aria-label={list.name} style={sliceStyle(virtualPlan.slices[0]!)}>{rows(sections[0]!, virtualPlan.slices[0]!)}</ul>
          ) : (
            sections.map(({ group, symbols: codes }, i) => {
              const slice = virtualPlan.slices[i]!;
              if (group) {
                const groupDropActive = externalHover?.kind === "section" && externalHover.groupId === group.id;
                return (
                  <div
                    key={group.id}
                    data-watch-group={group.id}
                    data-symbol-drop-target={groupDropActive ? "group" : undefined}
                    className={`${GROUP_SPACING} ${groupDropActive ? GROUP_DROP_ACTIVE : ""}`}
                    onDragOver={(e) => {
                      if (isExternalSymbolDrag(e)) hoverExternal(e, { kind: "section", groupId: group.id, before: null });
                    }}
                    onDrop={(e) => {
                      if (isExternalSymbolDrag(e)) dropExternal(e, group.id, null);
                    }}
                  >
                    <GroupHead list={list} group={group} collapsed={collapsed.includes(group.id)} naming={naming === group.id} onNaming={onNaming} drop={headDrop(group.id)} panelId={`${panelPrefix}-${group.id}`} />
                    {!collapsed.includes(group.id) && codes.length > 0 && <ul id={`${panelPrefix}-${group.id}`} aria-label={group.name} style={sliceStyle(slice)}>{rows(sections[i]!, slice)}</ul>}
                  </div>
                );
              }
              if (codes.length === 0) return false;
              const ungroupedDropActive = externalHover?.kind === "section" && externalHover.groupId === null;
              return (
                <div
                  key="ungrouped"
                  data-watch-ungrouped=""
                  data-symbol-drop-target={ungroupedDropActive ? "ungrouped" : undefined}
                  className={`${GROUP_SPACING} ${ungroupedDropActive ? GROUP_DROP_ACTIVE : ""}`}
                  onDragOver={(e) => {
                    if (isExternalSymbolDrag(e)) hoverExternal(e, { kind: "section", groupId: null, before: null });
                  }}
                  onDrop={(e) => {
                    if (isExternalSymbolDrag(e)) dropExternal(e, null, null);
                  }}
                >
                  <UngroupedHead count={codes.length} drop={headDrop(null)} />
                  <ul aria-label="그룹 없음" style={sliceStyle(slice)}>{rows(sections[i]!, slice)}</ul>
                </div>
              );
            })
          )}
          {newGroupSlot && <NewGroupSlot {...newGroupSlot} />}
        </div>
      </div>
    </>
  );
}

interface NewGroupSlotProps {
  full: boolean;
  desktop: boolean;
  over: "move" | "copy" | "add" | null;
  create(): void;
  dragOver(e: React.DragEvent): void;
  dragLeave(e: React.DragEvent): void;
  drop(e: React.DragEvent): void;
}

function NewGroupSlot({ full, desktop, over, create, dragOver, dragLeave, drop }: NewGroupSlotProps) {
  const limit = `그룹은 ${MAX_WATCH_GROUPS}개까지입니다`;
  return (
    <div className="px-2.5 pb-3 pt-2.5" onDragOver={desktop ? dragOver : undefined} onDragLeave={desktop ? dragLeave : undefined} onDrop={desktop ? drop : undefined}>
      <button
        type="button"
        className={`${NEW_GROUP_SLOT} ${over === null ? NEW_GROUP_SLOT_REST : NEW_GROUP_SLOT_OVER}`}
        aria-label="새 그룹"
        title={full ? limit : undefined}
        disabled={full}
        onClick={create}
      >
        <PlusIcon size={14} />
        <span className="min-w-0 truncate">{full ? limit : over === null ? "새 그룹" : `여기 놓으면 새 그룹으로 ${NEW_GROUP_SLOT_VERB[over]}`}</span>
        {desktop && !full && over === null && <span className="ml-auto flex-none text-xs text-text-3">종목을 끌어 놓아도 됩니다</span>}
      </button>
    </div>
  );
}

