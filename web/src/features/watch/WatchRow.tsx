import { memo, type RefObject, useCallback, useId, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import { MAX_STAGGERED_ROWS } from "../../lib/motion";
import { ariaShortcutsOf, matchWatchRowHotkey, shortcutOf } from "../../lib/hotkeys";
import { type RowStep, type WatchExtraColumn, type WatchRowRef, rowKey } from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import { chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { emptyDragImage, SYMBOL_DRAG_MIME, useSymbolDragStore } from "../../stores/symbolDrag";
import { currentActionKeys, useActionKeys } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { ArrowIcon, CloseIcon, PlusIcon } from "../../ui/icons";
import { symbolMenuHead } from "../list/symbolMenuHead";
import { addRowToCompare, symbolRowMenuItems } from "../list/symbolRowMenu";
import { LIST_PAIR_ROW_HEIGHT, PairCell, SymbolName, listRowFill } from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import { Menu, type MenuItem } from "../menu/Menu";
import { insertMemoAboveRow, searchAboveRow } from "./watchlistEdits";
import { watchRowTransferSubmenuItems } from "./WatchRowTransferMenu";
import { NameCell, QuoteCells, quoteCellIds } from "./QuoteCells";
import { type WatchMenuMark, type WatchRowHint } from "./watchMenuPreview";
import { ViOnsetMark } from "../ui/ViOnsetMark";
import { WatchViBadge } from "./WatchViBadge";
import type { ActiveRowStore, RowPreviewStore } from "./watchKeys";

export interface WatchRowMenuState {
  listId: string;
  row: WatchRowRef;
  name: string;
  x: number;
  y: number;
}

export interface RowDrag {
  start(listId: string, row: WatchRowRef): void;
  over(e: React.DragEvent, listId: string, row: WatchRowRef): void;
  drop(e: React.DragEvent, listId: string, row: WatchRowRef): void;
  end(): void;
}

interface RowProps {
  list: Watchlist;
  code: SymbolCode;
  groupId: string;
  index: number;
  columns: readonly WatchExtraColumn[];
  withChange: boolean;
  template: React.CSSProperties;
  sender: WindowId | null;
  activeRow: ActiveRowStore;
  selection: RowPreviewStore;
  menuOpen: boolean;
  hint: WatchRowHint | null;
  dropBefore: boolean;
  dragging: boolean;
  onMoveRow(listId: string, row: WatchRowRef, step: RowStep): void;
  onRemoveRow(listId: string, row: WatchRowRef, name: string, wholeList?: boolean): void;
  onInsertBlankAbove(listId: string, row: WatchRowRef): void;
  onOpenMenu(listId: string, row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null): void;
  drag: RowDrag;
}

const WATCH_ROW_ACTION_IDS = ["watchMoveUp", "watchMoveDown", "watchMoveTop", "watchBlankAbove", "watchCompare", "watchRemove"] as const;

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

function compareWatchSymbol(code: SymbolCode, name: string) {
  const cellId = useSelectionStore.getState().activeCell;
  addRowToCompare(cellId, chartWindow(useLayoutStore.getState().layout, cellId), code, name);
}

function WatchRowFrame({ list, code, groupId, index, columns, withChange, template, sender, activeRow, selection, menuOpen, hint, dropBefore, dragging, onMoveRow, onRemoveRow, onInsertBlankAbove, onOpenMenu, drag }: RowProps) {
  const row: WatchRowRef = { code, groupId };
  const key = rowKey(row);
  const active = useIsActiveRow(activeRow, code, key);
  const [entering] = useState(() => isEnteringFilledList(list.id, index));
  const button = useRef<HTMLButtonElement>(null);
  const infoQuery = useSymbolInfo(code);
  const info = infoQuery.data;
  const unknown = infoQuery.error instanceof ApiRequestError && infoQuery.error.code === "unknown_symbol";
  const name = info?.name ?? code;
  const ids = quoteCellIds(useId());
  const unknownId = `${ids.name}-unknown`;
  const keyShortcuts = `${ariaShortcutsOf(useActionKeys(), WATCH_ROW_ACTION_IDS)} Shift+F10`.trim();

  const open = () => {
    const layoutStore = useLayoutStore.getState();
    const senderWindow = sender === null ? undefined : layoutStore.layout.windows.find((w) => w.id === sender);
    if (senderWindow && senderWindow.link === null) selection.set(key);
    const cellId = useSelectionStore.getState().activeCell;
    const { notice } = layoutStore.sendSymbol(sender, cellId, info ?? { code });
    if (notice) useSelectionStore.getState().showToast(notice);
  };
  const remove = (wholeList = false) => onRemoveRow(list.id, row, name, wholeList);
  const compare = () => compareWatchSymbol(code, name);
  const context = (x: number, y: number, trigger: HTMLElement | null) => { trigger?.focus(); onOpenMenu(list.id, row, name, x, y, trigger); };

  const title = (
    <>
      <SymbolName id={ids.name} name={name} code={code} />
      <WatchViBadge id={ids.kvi} code={code} market="krx" />
      <WatchViBadge id={ids.nvi} code={code} market="nxt" />
    </>
  );

  return (
    <li
      data-code={code}
      data-row={rowKey(row)}
      data-group-id={groupId}
      data-row-index={index}
      data-active={active || undefined}
      data-leaving={hint === "leaving" ? "" : undefined}
      data-gap={hint !== null && hint !== "leaving" ? "" : undefined}
      data-enter={entering ? "" : undefined}
      style={entering ? { ["--enter-index" as string]: index } : undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "copyMove";
        e.dataTransfer.setData("text/plain", rowKey(row));
        e.dataTransfer.setData(SYMBOL_DRAG_MIME, JSON.stringify({ code, name, sourceWindow: sender }));
        if (typeof e.dataTransfer.setDragImage === "function") {
          e.dataTransfer.setDragImage(emptyDragImage(), 0, 0);
        }
        useSymbolDragStore.getState().start({ code, name, sourceWindow: sender });
        drag.start(list.id, row);
      }}
      onDragEnter={(e) => drag.over(e, list.id, row)}
      onDragOver={(e) => drag.over(e, list.id, row)}
      onDrop={(e) => drag.drop(e, list.id, row)}
      onDragEnd={() => {
        useSymbolDragStore.getState().end();
        drag.end();
      }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); context(e.clientX, e.clientY, button.current); }}
      className={`group relative ${listRowFill(active)} ${dragging ? "opacity-40" : ""} ${
        dropBefore ? "shadow-[inset_0_2px_0_var(--accent)]" : ""
      }`}
    >
      {hint !== null && hint !== "leaving" && <span className="watch-gap" data-testid="watch-gap" aria-hidden="true">{hint.gap}</span>}
      <ViOnsetMark code={code} />
      <button
        ref={button}
        type="button"
        data-main
        aria-current={active || undefined}
        aria-labelledby={unknown ? `${ids.name} ${unknownId}` : ids.labelledBy}
        aria-keyshortcuts={keyShortcuts}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            context(box.x, box.bottom, e.currentTarget);
            return;
          }
          const act = matchWatchRowHotkey(e, currentActionKeys());
          if (act === null) return;
          e.preventDefault();
          if (act === "moveUp") onMoveRow(list.id, row, -1);
          else if (act === "moveDown") onMoveRow(list.id, row, 1);
          else if (act === "moveTop") onMoveRow(list.id, row, "top");
          else if (act === "compare") compare();
          else if (e.repeat) return;
          else if (act === "remove") remove();
          else onInsertBlankAbove(list.id, row);
        }}
        style={template}
        className={`grid gap-x-2 ${LIST_PAIR_ROW_HEIGHT} w-full items-center px-[var(--win-pad-x)] text-left`}
      >
        <SymbolMark code={code} name={name} />
        <span className={`min-w-0 ${unknown ? "opacity-50" : ""}`}>
          {unknown ? <PairCell top={title} /> : <NameCell code={code} ids={ids}>{title}</NameCell>}
        </span>
        {unknown ? (
          <span id={unknownId} className="text-right text-row-sub text-text-3" style={{ gridColumn: `span ${columns.length + 1}` }}>
            찾을 수 없음
          </span>
        ) : (
          <QuoteCells code={code} columns={columns} withChange={withChange} ids={ids} />
        )}
      </button>
    </li>
  );
}

export const WatchRow = memo(WatchRowFrame);

interface WatchRowMenuProps {
  list: Watchlist;
  menu: WatchRowMenuState;
  root: RefObject<HTMLElement | null>;
  focusTarget: RefObject<HTMLElement | null>;
  onMoveRow: RowProps["onMoveRow"];
  onRemoveRow: RowProps["onRemoveRow"];
  onEditMemo(id: string | null): void;
  onMark(mark: WatchMenuMark | null): void;
  onClose(restoreFocus: boolean): void;
}

export function WatchRowMenu({ list, menu, root, focusTarget, onMoveRow, onRemoveRow, onEditMemo, onMark, onClose }: WatchRowMenuProps) {
  const { row, name } = menu;
  const multiMembership = list.groups.filter((g) => g.symbols.includes(row.code)).length > 1;
  const onTop = list.groups[0]?.id === row.groupId && list.groups[0].symbols[0] === row.code;
  const remove = (wholeList = false) => onRemoveRow(list.id, row, name, wholeList);
  const common = symbolRowMenuItems({ name, code: row.code });
  const keys = useActionKeys();
  const removeKey = shortcutOf(keys, "watchRemove");
  return (
    <Menu
      label={`${name} 행 동작`}
      root={root}
      focusTarget={focusTarget}
      style={{ left: menu.x, top: menu.y }}
      className="overflow-auto"
      contextHead={symbolMenuHead(row.code, name)}
      onMark={(mark) => onMark(mark as WatchMenuMark | null)}
      items={[
        common.heading,
        { kind: "action", label: "종목 추가", glyph: "plus", mark: "symbol", icon: <PlusIcon />, onSelect: () => searchAboveRow(list, row, name) },
        { kind: "action", label: "메모 추가", glyph: "noteAdd", mark: "memo", onSelect: () => onEditMemo(insertMemoAboveRow(list, row)) },
        { kind: "separator" },
        { kind: "action", label: "맨 위로", glyph: "toTop", mark: "top", icon: <ArrowIcon dir="up" />, hint: shortcutOf(keys, "watchMoveTop"), disabled: onTop, onSelect: () => onMoveRow(list.id, row, "top") },
        ...watchRowTransferSubmenuItems({ fromListId: list.id, row, name }),
        common.copyCode,
        { kind: "separator" },
        ...(multiMembership ? [{ kind: "action", label: "여기서만 빼기", glyph: "close", mark: "removeHere", icon: <CloseIcon />, hint: removeKey, onSelect: () => remove() } satisfies MenuItem] : []),
        { kind: "action", label: "빼기", glyph: "close", mark: "remove", icon: <CloseIcon />, hint: multiMembership ? "모든 자리" : removeKey, danger: true, onSelect: () => remove(true) },
      ]}
      onClose={onClose}
    />
  );
}
