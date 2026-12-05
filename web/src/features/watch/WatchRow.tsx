import { memo, type RefObject, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import { MAX_STAGGERED_ROWS } from "../../lib/motion";
import { MAX_WATCH_GROUPS, type Transfer, type WatchColumn, type WatchRowRef, rowKey } from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import { chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { emptyDragImage, SYMBOL_DRAG_MIME, useSymbolDragStore } from "../../stores/symbolDrag";
import { useWatchlistStore } from "../../stores/watchlist";
import { ArrowIcon, CloseIcon, CopyIcon, GripIcon, ListIcon, MoreIcon, PlusIcon } from "../icons";
import { addRowToCompare, symbolRowMenuItems } from "../list/symbolRowMenu";
import { LIST_ROW_HEIGHT, SymbolName, listRowFill } from "../list/listRow";
import { Menu, type MenuItem } from "../menu/Menu";
import { type GroupNaming, setCollapsed, startGroupByMove } from "./groupActions";
import { removeSymbolFromWatchlist } from "./membershipActions";
import { QuoteCells, quoteCellIds } from "./QuoteCells";
import { NotRealtimeBadge } from "../relay-limits/NotRealtimeBadge";
import { ViOnsetMark } from "../ui/ViOnsetMark";
import { WatchGroupPickerMenu } from "./WatchGroupPickerMenu";
import { WatchViBadge } from "./WatchViBadge";
import { removalUndo } from "./removalUndo";
import type { WatchVariant } from "./columns";
import type { ActiveRowStore, RowPreviewStore } from "./watchKeys";

export interface WatchRowMenuState {
  row: WatchRowRef;
  name: string;
  kind: "actions" | "transfer" | "group" | "addGroup";
  x: number;
  y: number;
}

export interface RowDrag {
  start(row: WatchRowRef): void;
  over(e: React.DragEvent, row: WatchRowRef): void;
  drop(e: React.DragEvent, row: WatchRowRef, index: number): void;
  end(): void;
  pointerStart?(e: React.PointerEvent<HTMLButtonElement>, row: WatchRowRef): void;
}

interface RowProps {
  list: Watchlist;
  code: SymbolCode;
  groupId: string;
  index: number;
  columns: readonly WatchColumn[];
  template: React.CSSProperties;
  variant: WatchVariant;
  sender: WindowId | null;
  activeRow: ActiveRowStore;
  selection: RowPreviewStore;
  editing: boolean;
  menuOpen: boolean;
  swipeOpen: boolean;
  onSwipeOpen(key: string | null): void;
  dropBefore: boolean;
  dragging: boolean;
  onMoved(row: WatchRowRef): void;
  onOpenMenu(row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null): void;
  drag: RowDrag;
}

function useIsActiveRow(activeRow: ActiveRowStore, code: SymbolCode, key: string): boolean {
  const subscribe = useCallback((listener: () => void) => activeRow.subscribe(code, key, listener), [activeRow, code, key]);
  return useSyncExternalStore(subscribe, () => activeRow.isActive(code, key));
}

const LIST_FILL_WINDOW_MS = 600;
const listFilledAt = new Map<string, number>();

useWatchlistStore.subscribe((state, before) => {
  if (state.loadedRevision !== before.loadedRevision) return;
  for (const list of state.lists) {
    const earlier = before.lists.find((candidate) => candidate.id === list.id);
    if (earlier && earlier.symbols.length === 0 && list.symbols.length > 0) listFilledAt.set(list.id, performance.now());
  }
});

const isEnteringFilledList = (listId: string, index: number): boolean =>
  index < MAX_STAGGERED_ROWS && performance.now() - (listFilledAt.get(listId) ?? Number.NEGATIVE_INFINITY) < LIST_FILL_WINDOW_MS;

const SWIPE_REVEAL_WIDTH = 80;
const SWIPE_START_PX = 8;
const SWIPE_SNAP_PX = 40;

function moveWatchRowBy(listId: string, row: WatchRowRef, step: -1 | 1, onMoved: (row: WatchRowRef) => void) {
  useWatchlistStore.getState().moveBy(listId, row, step);
  onMoved(row);
}

function moveWatchRowToTop(listId: string, row: WatchRowRef, onMoved: (row: WatchRowRef) => void) {
  useWatchlistStore.getState().move(listId, row, 0);
  onMoved(row);
}

function compareWatchSymbol(code: SymbolCode, name: string) {
  const cellId = useSelectionStore.getState().activeCell;
  addRowToCompare(cellId, chartWindow(useLayoutStore.getState().layout, cellId), code, name);
}

function removeWatchRow(list: Watchlist, row: WatchRowRef, name: string, wholeList = false) {
  if (wholeList) {
    removeSymbolFromWatchlist(list.id, row.code, name);
    return;
  }
  const undo = removalUndo(useWatchlistStore.getState().removeRowWithUndo(list.id, row));
  if (!undo) return;
  const updated = useWatchlistStore.getState().lists.find((l) => l.id === list.id);
  const stillInGroup = updated?.groups.some((g) => g.symbols.includes(row.code)) ?? false;
  const groupName = list.groups.find((g) => g.id === row.groupId)?.name ?? list.name;
  useSelectionStore.getState().showToast(
    stillInGroup ? `${groupName}에서 뺐습니다: ${name}` : `관심종목에서 뺐습니다: ${name}`,
    undo,
  );
}

interface SwipeGesture {
  id: number;
  startX: number;
  startY: number;
  base: number;
  axis: "x" | "y" | null;
  offset: number;
  raf: number | null;
}

function WatchRowFrame({ list, code, groupId, index, columns, template, variant, sender, activeRow, selection, editing, menuOpen, swipeOpen, onSwipeOpen, dropBefore, dragging, onMoved, onOpenMenu, drag }: RowProps) {
  const row: WatchRowRef = { code, groupId };
  const key = rowKey(row);
  const active = useIsActiveRow(activeRow, code, key);
  const [entering] = useState(() => isEnteringFilledList(list.id, index));
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const swipeRef = useRef<SwipeGesture | null>(null);
  const suppressClickRef = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const infoQuery = useSymbolInfo(code);
  const info = infoQuery.data;
  const unknown = infoQuery.error instanceof ApiRequestError && infoQuery.error.code === "unknown_symbol";
  const name = info?.name ?? code;
  const ids = quoteCellIds(useId(), columns);
  const unknownId = `${ids.name}-unknown`;
  const grouped = list.groups.length > 1;

  useEffect(() => {
    if (editing) setDragOffset(null);
  }, [editing]);

  useEffect(() => () => {
    if (swipeRef.current?.raf != null) cancelAnimationFrame(swipeRef.current.raf);
  }, []);

  const swipeOffset = variant === "phone" && !editing ? (dragOffset ?? (swipeOpen ? SWIPE_REVEAL_WIDTH : 0)) : 0;
  const showSwipeRemove = variant === "phone" && !editing && swipeOffset > 0;

  const onSwipeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (variant !== "phone" || editing || e.button > 0) return;
    suppressClickRef.current = false;
    if (swipeRef.current?.raf != null) cancelAnimationFrame(swipeRef.current.raf);
    const base = swipeOpen ? SWIPE_REVEAL_WIDTH : 0;
    swipeRef.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, base, axis: null, offset: base, raf: null };
  };

  const onSwipeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = swipeRef.current;
    if (!state || state.id !== e.pointerId) return;
    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;
    if (state.axis === null) {
      if (Math.abs(dx) > SWIPE_START_PX && Math.abs(dx) > Math.abs(dy)) {
        if (dx > 0 && state.base === 0) {
          state.axis = "y";
          return;
        }
        state.axis = "x";
        suppressClickRef.current = true;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
      } else if (Math.abs(dy) > SWIPE_START_PX) {
        state.axis = "y";
        return;
      } else {
        return;
      }
    }
    if (state.axis !== "x") return;
    const next = Math.max(0, Math.min(SWIPE_REVEAL_WIDTH, state.base - dx));
    state.offset = next;
    if (state.raf === null) {
      state.raf = requestAnimationFrame(() => {
        state.raf = null;
        setDragOffset(state.offset);
      });
    }
  };

  const finishSwipe = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const state = swipeRef.current;
    if (!state || state.id !== e.pointerId) return;
    if (state.raf !== null) cancelAnimationFrame(state.raf);
    swipeRef.current = null;
    if (state.axis === "x") {
      if (!cancelled) onSwipeOpen(state.offset >= SWIPE_SNAP_PX ? key : null);
      setDragOffset(null);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
    }
  };

  const open = () => {
    const layoutStore = useLayoutStore.getState();
    const senderWindow = sender === null ? undefined : layoutStore.layout.windows.find((w) => w.id === sender);
    if (senderWindow && senderWindow.link === null) selection.set(key);
    const cellId = useSelectionStore.getState().activeCell;
    const { notice } = layoutStore.sendSymbol(sender, cellId, info ?? { code });
    if (notice) useSelectionStore.getState().showToast(notice);
    if (variant === "phone") useSelectionStore.getState().setPhoneTab("chart");
  };
  const move = (step: -1 | 1) => moveWatchRowBy(list.id, row, step, onMoved);
  const remove = (wholeList = false) => removeWatchRow(list, row, name, wholeList);
  const top = () => moveWatchRowToTop(list.id, row, onMoved);
  const compare = () => compareWatchSymbol(code, name);
  const context = (x: number, y: number, trigger: HTMLElement | null) => { trigger?.focus(); onOpenMenu(row, name, x, y, trigger); };
  const focusNeighbor = (button: HTMLButtonElement, step: -1 | 1) => {
    const all = Array.from(button.closest("aside, section")?.querySelectorAll<HTMLElement>("[data-main]") ?? []);
    all[all.indexOf(button) + step]?.focus();
  };

  const mainButton = (
    <button
      ref={button}
      type="button"
      data-main
      aria-current={active || undefined}
      aria-labelledby={unknown ? `${ids.name} ${unknownId}` : ids.labelledBy}
      aria-keyshortcuts={variant === "desktop" ? "Alt+ArrowUp Alt+ArrowDown Alt+Home Shift+Enter Delete Shift+F10" : "Alt+ArrowUp Alt+ArrowDown Delete Shift+F10"}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={() => {
        if (editing) return;
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        if (swipeOpen) {
          onSwipeOpen(null);
          return;
        }
        open();
      }}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          context(box.x, box.bottom, e.currentTarget);
          return;
        }
        if (e.key === "Delete") { e.preventDefault(); remove(); return; }
        if (variant === "desktop") {
          if (e.shiftKey && e.key === "Enter") { e.preventDefault(); compare(); return; }
          if (e.altKey && e.key === "Home") { e.preventDefault(); top(); return; }
        }
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
        const step = e.key === "ArrowUp" ? -1 : 1;
        if (e.altKey) {
          e.preventDefault();
          move(step);
        } else if (variant === "phone") {
          e.preventDefault();
          focusNeighbor(e.currentTarget, step);
        }
      }}
      style={template}
      className={`grid gap-x-2 ${LIST_ROW_HEIGHT} w-full items-center ${grouped ? "pl-5" : "pl-3"} pr-3 text-left outline-none phone:h-auto phone:min-h-[56px] phone:px-4 phone:py-2 ${
        editing ? "phone:pr-[104px]" : ""
      }`}
    >
      <span className={`flex min-w-0 items-center gap-1 ${unknown ? "opacity-50" : ""}`}>
        <SymbolName id={ids.name} name={name} code={code} />
        <WatchViBadge id={ids.kvi} code={code} market="krx" />
        <WatchViBadge id={ids.nvi} code={code} market="nxt" />
        <NotRealtimeBadge code={code} />
      </span>
      {unknown ? (
        <span id={unknownId} className={columns.length > 0 ? "text-right text-row-sub text-text-3" : "sr-only"} style={columns.length > 0 ? { gridColumn: `span ${columns.length}` } : undefined}>
          찾을 수 없음
        </span>
      ) : (
        <QuoteCells code={code} columns={columns} ids={ids} />
      )}
    </button>
  );

  return (
    <li
      data-code={code}
      data-row={rowKey(row)}
      data-group-id={groupId}
      data-row-index={index}
      data-active={active || undefined}
      data-swiped={swipeOpen || undefined}
      data-enter={entering ? "" : undefined}
      style={entering ? { ["--enter-index" as string]: index } : undefined}
      draggable={variant === "desktop"}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "copyMove";
        e.dataTransfer.setData("text/plain", rowKey(row));
        e.dataTransfer.setData(SYMBOL_DRAG_MIME, JSON.stringify({ code, name, sourceWindow: sender }));
        if (typeof e.dataTransfer.setDragImage === "function") {
          e.dataTransfer.setDragImage(emptyDragImage(), 0, 0);
        }
        useSymbolDragStore.getState().start({ code, name, sourceWindow: sender });
        drag.start(row);
      }}
      onDragOver={(e) => drag.over(e, row)}
      onDrop={(e) => drag.drop(e, row, index)}
      onDragEnd={() => {
        useSymbolDragStore.getState().end();
        drag.end();
      }}
      onContextMenu={variant === "desktop" ? (e) => { e.preventDefault(); context(e.clientX, e.clientY, button.current); } : undefined}
      className={`group relative ${variant === "phone" ? "overflow-x-clip" : listRowFill(active)} ${dragging ? "opacity-40" : ""} ${
        dropBefore ? "shadow-[inset_0_2px_0_var(--accent)]" : index > 0 ? "shadow-[inset_0_1px_0_var(--line-subtle)]" : ""
      }`}
    >
      <ViOnsetMark code={code} />
      {variant === "desktop" ? mainButton : (
        <>
          {showSwipeRemove && (
            <button
              type="button"
              data-swipe-remove
              className="absolute inset-y-0 right-0 flex w-20 items-center justify-center bg-danger text-row-sub font-[600] text-[var(--on-data)]"
              aria-label={`${name} 빼기`}
              onClick={() => {
                onSwipeOpen(null);
                remove();
              }}
            >
              빼기
            </button>
          )}
          <div
            data-swipe-surface
            onPointerDown={onSwipeDown}
            onPointerMove={onSwipeMove}
            onPointerUp={(e) => finishSwipe(e, false)}
            onPointerCancel={(e) => finishSwipe(e, true)}
            style={swipeOffset > 0 ? { transform: `translateX(${-swipeOffset}px)` } : undefined}
            className={`relative bg-bg ${listRowFill(active)} ${editing ? "" : "touch-pan-y"} ${
              dragOffset === null ? "transition-transform duration-[var(--dur)] ease-[var(--ease)] motion-reduce:transition-none" : ""
            }`}
          >
            {mainButton}
          </div>
        </>
      )}
      {variant === "phone" && editing && (
        <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
          <button
            type="button"
            className="icon-btn h-11 w-11"
            aria-label={`${name} 행 동작`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              onOpenMenu(row, name, box.right, box.bottom, e.currentTarget);
            }}
          >
            <MoreIcon />
          </button>
          <button
            type="button"
            data-watch-drag-handle
            className="icon-btn h-11 w-11 cursor-grab touch-none active:cursor-grabbing"
            aria-label={`${name} 순서 끌기`}
            aria-keyshortcuts="ArrowUp ArrowDown"
            onPointerDown={(e) => drag.pointerStart?.(e, row)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
              e.preventDefault();
              move(e.key === "ArrowUp" ? -1 : 1);
            }}
          >
            <GripIcon size={18} />
          </button>
        </div>
      )}
    </li>
  );
}

export const WatchRow = memo(WatchRowFrame);

interface WatchRowMenuProps {
  list: Watchlist;
  menu: WatchRowMenuState;
  variant: WatchVariant;
  sender: WindowId | null;
  selection: RowPreviewStore;
  root: RefObject<HTMLElement | null>;
  focusTarget: RefObject<HTMLElement | null>;
  onMoved(row: WatchRowRef): void;
  onNaming: GroupNaming["onNaming"];
  onChangeKind(kind: WatchRowMenuState["kind"]): void;
  onClose(restoreFocus: boolean): void;
}

export function WatchRowMenu({ list, menu, variant, sender, selection, root, focusTarget, onMoved, onNaming, onChangeKind, onClose }: WatchRowMenuProps) {
  const { row, name } = menu;
  const { code } = row;
  const key = rowKey(row);
  const info = useSymbolInfo(code).data;
  const lists = useWatchlistStore((s) => s.lists);
  const others = lists.filter((l) => l.id !== list.id);
  const [transferTarget, setTransferTarget] = useState<{ listId: string; how: Transfer } | null>(null);
  useEffect(() => {
    if (menu.kind !== "transfer") setTransferTarget(null);
  }, [menu.kind]);

  if (menu.kind === "addGroup") {
    const canGoBack = list.symbols.includes(code);
    return (
      <WatchGroupPickerMenu
        key="addGroup"
        code={code}
        name={name}
        label={`${name} 그룹에 추가`}
        initialListId={list.id}
        root={root}
        focusTarget={focusTarget}
        style={{ left: menu.x, top: menu.y }}
        onBack={canGoBack ? () => onChangeKind("actions") : undefined}
        onClose={onClose}
      />
    );
  }

  const section = list.groups.find((g) => g.id === row.groupId)?.symbols ?? [];
  const index = section.indexOf(code);
  const last = index < 0 || index === section.length - 1;
  const grouped = list.groups.length > 1;
  const multiMembership = list.groups.filter((g) => g.symbols.includes(code)).length > 1;
  const openInCell = () => {
    const layoutStore = useLayoutStore.getState();
    const senderWindow = sender === null ? undefined : layoutStore.layout.windows.find((w) => w.id === sender);
    const cellId = useSelectionStore.getState().activeCell;
    const { notice } = senderWindow && senderWindow.link === null
      ? layoutStore.setSymbol(cellId, info ?? { code })
      : layoutStore.sendSymbol(sender, cellId, info ?? { code });
    if (senderWindow && senderWindow.link === null) selection.set(key);
    if (notice) useSelectionStore.getState().showToast(notice);
    if (variant === "phone") useSelectionStore.getState().setPhoneTab("chart");
  };
  const compare = () => compareWatchSymbol(code, name);
  const move = (step: -1 | 1) => moveWatchRowBy(list.id, row, step, onMoved);
  const top = () => moveWatchRowToTop(list.id, row, onMoved);
  const remove = (wholeList = false) => removeWatchRow(list, row, name, wholeList);
  const actionItems = (): MenuItem[] => {
    const common = symbolRowMenuItems({ name, code, onOpen: openInCell, onCompare: compare });
    return [
      common.heading,
      common.open,
      common.compare,
      { kind: "separator" },
      { kind: "action", label: "맨 위로", icon: <ArrowIcon dir="up" />, hint: "Alt+Home", disabled: index <= 0, onSelect: top },
      ...(variant === "phone" ? [
        { kind: "action", label: "위로 옮기기", icon: <ArrowIcon dir="up" />, disabled: index <= 0, onSelect: () => move(-1) } satisfies MenuItem,
        { kind: "action", label: "아래로 옮기기", icon: <ArrowIcon dir="down" />, disabled: last, onSelect: () => move(1) } satisfies MenuItem,
      ] : []),
      { kind: "action", label: "그룹에 추가", icon: <PlusIcon />, keepOpen: true, onSelect: () => onChangeKind("addGroup") },
      { kind: "action", label: "그룹으로 옮기기", icon: <ListIcon />, keepOpen: true, onSelect: () => onChangeKind("group") },
      { kind: "action", label: "다른 목록에 복사", icon: <CopyIcon />, disabled: others.length === 0, keepOpen: true, onSelect: () => onChangeKind("transfer") },
      common.copyCode,
      { kind: "separator" },
      ...(grouped ? [{ kind: "action", label: "이 그룹에서 빼기", icon: <CloseIcon />, hint: multiMembership ? "Del" : "Del · 마지막 소속", onSelect: () => remove() } satisfies MenuItem] : []),
      { kind: "action", label: "관심종목에서 빼기", icon: <CloseIcon />, hint: grouped ? (multiMembership ? "모든 그룹" : undefined) : "Del", danger: true, onSelect: () => remove(true) },
    ];
  };

  const transferList = menu.kind === "transfer" && transferTarget !== null ? others.find((l) => l.id === transferTarget.listId) : undefined;
  const transferPick = transferList !== undefined && transferTarget !== null ? { list: transferList, how: transferTarget.how } : null;

  return (
    <Menu
      key={transferPick ? `transfer-${transferPick.list.id}-${transferPick.how}` : menu.kind}
      label={transferPick ? `${name} ${transferPick.list.name} 그룹 선택` : `${name} ${MENU_LABEL[menu.kind]}`}
      root={root}
      focusTarget={focusTarget}
      style={{ left: menu.x, top: menu.y }}
      className="overflow-auto"
      items={
        menu.kind === "actions"
          ? actionItems()
          : menu.kind === "group"
            ? groupItems(list, row, onNaming, onMoved)
            : transferPick
              ? transferGroupItems(list, transferPick.list, row, name, transferPick.how, () => setTransferTarget(null))
              : transferItems(list, row, name, others, (listId, how) => setTransferTarget({ listId, how }))
      }
      onClose={onClose}
    />
  );
}

const MENU_LABEL = { actions: "행 동작", group: "그룹으로 옮기기", transfer: "다른 목록으로" } as const;

function groupItems(list: Watchlist, row: WatchRowRef, onNaming: GroupNaming["onNaming"], onMoved: RowProps["onMoved"]): MenuItem[] {
  const assign = (group: string) => {
    const store = useWatchlistStore.getState();
    store.dropRow(list.id, row, { groupId: group, before: null }, "move-merging");
    setCollapsed(group, false);
    onMoved({ code: row.code, groupId: group });
  };
  return [
    { kind: "heading", label: "그룹으로 옮기기" },
    ...list.groups.map((g): MenuItem => ({ kind: "radio", label: g.name, value: g.id, checked: g.id === row.groupId, onSelect: () => assign(g.id) })),
    { kind: "separator" },
    { kind: "action", label: "새 그룹…", icon: <PlusIcon />, disabled: list.groups.length >= MAX_WATCH_GROUPS, onSelect: () => {
      startGroupByMove(list, onNaming, row);
    } },
  ];
}

function transferItems(
  list: Watchlist,
  row: WatchRowRef,
  name: string,
  others: readonly Watchlist[],
  pickGroup: (listId: string, how: Transfer) => void,
): MenuItem[] {
  const { code } = row;
  const send = (to: Watchlist, how: Transfer) => {
    const { showToast } = useSelectionStore.getState();
    if (to.symbols.includes(code) && how === "copy") return showToast(`${name}은 이미 ${to.name}에 있습니다`);
    useWatchlistStore.getState().transfer(list.id, to.id, row, how);
    showToast(`${how === "move" ? "옮겼습니다" : "복사했습니다"}: ${name} → ${to.name}`);
  };
  const itemFor = (to: Watchlist, how: Transfer): MenuItem =>
    to.groups.length > 1
      ? { kind: "action", label: to.name, hint: `${to.groups.length}개 그룹`, keepOpen: true, onSelect: () => pickGroup(to.id, how) }
      : { kind: "action", label: to.name, onSelect: () => send(to, how) };
  return [
    { kind: "heading", label: "다른 목록으로 옮기기" },
    ...others.map((l) => itemFor(l, "move")),
    { kind: "separator" },
    { kind: "heading", label: "다른 목록에 복사" },
    ...others.map((l) => itemFor(l, "copy")),
  ];
}

function transferGroupItems(
  list: Watchlist,
  to: Watchlist,
  row: WatchRowRef,
  name: string,
  how: Transfer,
  onBack: () => void,
): MenuItem[] {
  const { code } = row;
  const verb = how === "move" ? "옮겼습니다" : "복사했습니다";
  const sendToGroup = (groupId: string, groupName: string) => {
    const { showToast } = useSelectionStore.getState();
    const target = to.groups.find((g) => g.id === groupId);
    if (target?.symbols.includes(code) && how === "copy") {
      showToast(`${name}은 이미 ${to.name} · ${groupName}에 있습니다`);
      return;
    }
    useWatchlistStore.getState().transfer(list.id, to.id, row, how, groupId);
    showToast(`${verb}: ${name} → ${to.name} · ${groupName}`);
  };
  return [
    { kind: "action", label: "뒤로", keepOpen: true, onSelect: onBack },
    { kind: "separator" },
    { kind: "heading", label: `${to.name} · ${how === "move" ? "옮길 그룹" : "복사할 그룹"}` },
    ...to.groups.map((g): MenuItem => {
      const present = g.symbols.includes(code);
      return {
        kind: "action",
        label: g.name,
        hint: present ? "이미 있음" : `${g.symbols.length}`,
        onSelect: () => sendToGroup(g.id, g.name),
      };
    }),
  ];
}
