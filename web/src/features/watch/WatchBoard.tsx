import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { moveRowInCell, rowExists, rowKey, type RowStep, WATCH_COLUMN_LABEL, type WatchExtraColumn, type WatchRowRef, type WatchSection, watchSections, WATCHLIST_TITLE } from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import { densitySpec } from "../../persist/density";
import { useLayoutStore } from "../../stores/layout";
import { quoteBook } from "../../stores/realtime";
import { useDensity, useUiStore } from "../../stores/ui";
import { listById, useWatchlistStore } from "../../stores/watchlist";
import type { ArrayShape } from "../array-picker/arrayShape";
import { isUnlinkedSender, revealElementInScroller } from "../list/listKeys";
import { LIST_COLUMN_GAP } from "../list/listRow";
import { ColHead } from "../ui/ColHead";
import { useWindowVisible } from "../workspace/windowVisibility";
import { columnTemplate, type WatchFit } from "./columns";
import { EmptyCell } from "./EmptyCell";
import { setCollapsed } from "./groupActions";
import { dropVacantMemo, eraseMemo, stepMemo, type WatchCellRef } from "./memoActions";
import { MemoEditor } from "./MemoEditor";
import { MemoRow } from "./MemoRow";
import { useEdgeScroll } from "./useEdgeScroll";
import { useMemoDrag } from "./useMemoDrag";
import { useWatchDrag } from "./useWatchDrag";
import { type WatchBoardMetrics, watchBoardMinSize } from "./watchBoardLayout";
import { WatchCell, type WatchCellHandle } from "./WatchCell";
import { WatchEmpty } from "./WatchEmpty";
import { assignWatchCell } from "./watchGridActions";
import { commitWatchRow, createActiveRowStore, createRowPreviewStore, createRowSelectionStore, nextWatchRowAfterRemoval, syncWatchActiveRows, useWatchKeys, watchActiveTarget, type WatchRowBoard, watchRowsOf } from "./watchKeys";
import type { CreateListRequest } from "./Watchlist";
import { WatchListPicker } from "./WatchListPicker";
import { removeWatchRow, WatchRow, WatchRowMenu, type WatchRowMenuState } from "./WatchRow";
import { WatchSpotMenu, type WatchSpotMenuState } from "./WatchSpotMenu";
import { type MemoHead, memoHeadsOf, type WatchSectionSlice } from "./watchVirtual";
import "./watch.css";

const GROUP_DROP_ACTIVE = "rounded-s bg-[color-mix(in_srgb,var(--accent)_7%,transparent)] shadow-[inset_0_0_0_1px_var(--accent)]";
const LIST_DROP_ACTIVE = "bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] shadow-[inset_0_0_0_2px_var(--accent)]";

const findRowLine = (board: HTMLElement | null, key: string): HTMLElement | undefined =>
  [...(board?.querySelectorAll<HTMLElement>("li[data-row]") ?? [])].find((line) => line.dataset.row === key);

const sliceStyle = ({ paddingTop, paddingBottom }: WatchSectionSlice) =>
  paddingTop > 0 || paddingBottom > 0 ? { paddingTop, paddingBottom } : undefined;

const isEmptyList = (list: Watchlist): boolean => list.symbols.length === 0 && list.groups.length === 1;

function ColumnLabels({ columns }: { columns: readonly WatchExtraColumn[] }) {
  return (
    <>
      <span />
      <span>종목</span>
      {columns.map((column) => <span key={column} data-align="end">{WATCH_COLUMN_LABEL[column]}</span>)}
      <span data-align="end">{WATCH_COLUMN_LABEL.price}</span>
    </>
  );
}

interface EditingMemo {
  readonly listId: string;
  readonly groupId: string;
}

interface OpenSpotMenu {
  readonly listId: string;
  readonly state: WatchSpotMenuState;
}

interface WatchBoardProps {
  readonly sender: WindowId;
  readonly lists: readonly Watchlist[];
  readonly slots: readonly (string | null)[];
  readonly cellLists: readonly (Watchlist | null)[];
  readonly shape: ArrayShape;
  readonly fit: WatchFit;
  readonly metrics: WatchBoardMetrics;
  readonly boardRef: RefObject<HTMLDivElement | null>;
  readonly probeRef: RefObject<HTMLDivElement | null>;
  readonly createRequest: CreateListRequest | null;
  readonly onRequestCreate: (cell: number) => void;
}

export function WatchBoard({ sender, lists, slots, cellLists, shape, fit, metrics, boardRef, probeRef, createRequest, onRequestCreate }: WatchBoardProps) {
  const queryClient = useQueryClient();
  const { shown: columns, withChange } = fit;
  const panelPrefix = useId();
  const cellCount = shape.cols * shape.rows;
  const framed = cellCount > 1;
  const knownIds = useMemo(() => lists.map((list) => list.id), [lists]);
  const [editing, setEditing] = useState<EditingMemo | null>(null);
  const collapsedGroups = useUiStore((s) => s.prefs.collapsedWatchGroups);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const windowVisible = useWindowVisible();
  const onScreen = windowVisible && desktop;
  const rowFontPx = densitySpec(useDensity()).rowFontPx;
  const template = useMemo(() => ({ gridTemplateColumns: columnTemplate({ shown: columns, withChange }, rowFontPx) }), [columns, withChange, rowFontPx]);

  const cells = useMemo<readonly (readonly WatchSection[])[]>(
    () => cellLists.map((list) => (list === null ? [] : watchSections(list))),
    [cellLists],
  );
  const collapsed = useMemo(() => {
    const headless = new Set(cells.flatMap((sections, index) => {
      const list = cellLists[index] ?? null;
      const editingId = editing !== null && list !== null && editing.listId === list.id ? editing.groupId : null;
      const heads = memoHeadsOf(sections, editingId);
      return sections.flatMap((section, at) => (heads[at] === "none" ? [section.group.id] : []));
    }));
    return collapsedGroups.filter((id) => !headless.has(id));
  }, [cells, cellLists, collapsedGroups, editing]);

  const cellRefOf = (cell: number, list: Watchlist): WatchCellRef => ({
    window: sender,
    cell,
    ids: list.groups.map((group) => group.id),
  });

  const rowBoard = useMemo<WatchRowBoard>(
    () => ({ cols: shape.cols, cells: cells.map((sections) => watchRowsOf(sections, collapsed)) }),
    [shape.cols, cells, collapsed],
  );
  const primedSymbols = useMemo(
    () => [...new Set(cellLists.flatMap((list) => list?.symbols ?? []))],
    [cellLists],
  );
  useEffect(() => (onScreen ? quoteBook.prime(primedSymbols) : undefined), [onScreen, primedSymbols]);

  const handles = useRef(new Map<number, WatchCellHandle>());
  const registerCell = useCallback((index: number, handle: WatchCellHandle | null) => {
    if (handle === null) handles.current.delete(index);
    else handles.current.set(index, handle);
  }, []);

  const revealCell = useCallback((index: number) => {
    const board = boardRef.current;
    const cell = board?.querySelector<HTMLElement>(`[data-watch-cell="${index}"]`);
    if (!framed || !board || !cell) return;
    const room = board.getBoundingClientRect();
    const at = cell.getBoundingClientRect();
    if (at.left < room.left) board.scrollLeft -= room.left - at.left;
    else if (at.right > room.left + board.clientWidth) board.scrollLeft += at.right - room.left - board.clientWidth;
    if (at.top < room.top) board.scrollTop -= room.top - at.top;
    else if (at.bottom > room.top + board.clientHeight) board.scrollTop += at.bottom - room.top - board.clientHeight;
  }, [boardRef, framed]);

  const revealRow = useCallback((key: string, focus: boolean) => {
    const cell = rowBoard.cells.findIndex((rows) => rows.some((row) => rowKey(row) === key));
    if (cell < 0) return;
    revealCell(cell);
    const settle = (): boolean => {
      const line = findRowLine(boardRef.current, key);
      const scroller = line?.closest<HTMLElement>("[data-watch-scroller]");
      if (!line || !scroller) return false;
      if (focus) line.querySelector<HTMLElement>("[data-main]")?.focus({ preventScroll: true });
      revealElementInScroller(scroller, line);
      return true;
    };
    if (!settle() && handles.current.get(cell)?.revealRow(key)) requestAnimationFrame(settle);
  }, [boardRef, rowBoard, revealCell]);
  const focusRowByKey = useCallback((key: string) => revealRow(key, true), [revealRow]);

  const [focusRow, setFocusRow] = useState<WatchRowRef | null>(null);
  useLayoutEffect(() => {
    if (focusRow === null) return;
    focusRowByKey(rowKey(focusRow));
    setFocusRow(null);
  }, [focusRow, focusRowByKey]);

  const [focusGroup, setFocusGroup] = useState<string | null>(null);
  useEffect(() => {
    if (focusGroup === null) return;
    const cell = cellLists.findIndex((list) => list?.groups.some((group) => group.id === focusGroup) ?? false);
    if (cell >= 0) revealCell(cell);
    boardRef.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(focusGroup)}"] [data-memo]`)?.focus();
    setFocusGroup(null);
  }, [boardRef, focusGroup, cellLists, revealCell]);

  const knownSymbols = useRef(new Map<string, readonly string[]>());
  useEffect(() => {
    const previous = knownSymbols.current;
    const next = new Map<string, readonly string[]>();
    let added: { readonly listId: string; readonly code: string } | null = null;
    for (const list of cellLists) {
      if (list === null) continue;
      next.set(list.id, list.symbols);
      const before = previous.get(list.id);
      if (before !== undefined && before !== list.symbols) {
        const last = list.symbols.filter((code) => !before.includes(code)).at(-1);
        if (last !== undefined) added = { listId: list.id, code: last };
      }
    }
    knownSymbols.current = next;
    if (added === null) return;
    const cell = cellLists.findIndex((list) => list?.id === added.listId);
    const row = cell < 0 ? undefined : rowBoard.cells[cell]?.find(({ code }) => code === added.code);
    if (row) revealRow(rowKey(row), false);
  }, [cellLists, rowBoard, revealRow]);

  const [menu, setMenu] = useState<WatchRowMenuState | null>(null);
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const pendingMenuCloseRef = useRef<WatchRowRef | null>(null);
  const menuList = menu === null ? undefined : listById(lists, menu.listId);
  const skipNextMenuFocusRef = useRef(false);
  useEffect(() => {
    if (menu !== null && (menuList === undefined || !rowExists(menuList, menu.row))) setMenu(null);
  }, [menu, menuList]);
  useEffect(() => {
    if (menu !== null || pendingMenuCloseRef.current === null) return;
    const closingRow = pendingMenuCloseRef.current;
    pendingMenuCloseRef.current = null;
    const board = boardRef.current;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active !== board) return;
    const rows = rowBoard.cells.flat();
    const next = rows.find((row) => rowKey(row) === rowKey(closingRow)) ?? rows.find((row) => row.code === closingRow.code);
    if (next) setFocusRow(next);
    else (board?.querySelector<HTMLElement>("[data-main]") ?? board)?.focus({ preventScroll: true });
  }, [boardRef, menu, rowBoard]);
  const openRowMenu = useCallback((listId: string, row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => {
    pendingMenuCloseRef.current = null;
    skipNextMenuFocusRef.current = false;
    menuFocusRef.current = trigger;
    setMenu({ listId, row, name, x, y });
  }, []);
  const closeRowMenu = useCallback((restoreFocus: boolean) => {
    if (skipNextMenuFocusRef.current) {
      skipNextMenuFocusRef.current = false;
      pendingMenuCloseRef.current = null;
    } else {
      pendingMenuCloseRef.current = restoreFocus && menu ? menu.row : null;
    }
    setMenu(null);
  }, [menu]);

  const [spotMenu, setSpotMenu] = useState<OpenSpotMenu | null>(null);
  const openFloorMenu = (cell: number, listId: string) => (e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    menuFocusRef.current = boardRef.current;
    setSpotMenu({ listId, state: { memoId: null, cell, x: e.clientX, y: e.clientY } });
  };

  const preview = useMemo(() => createRowPreviewStore(), []);
  const selection = useMemo(() => createRowSelectionStore(), []);
  const activeRow = useMemo(() => createActiveRowStore(watchActiveTarget(sender, preview.get(), selection.get())), []);
  useLayoutEffect(() => syncWatchActiveRows(activeRow, sender, preview, selection), [activeRow, sender, preview, selection]);
  useWatchKeys({ enabled: onScreen, sender, board: rowBoard, scroller: boardRef, preview, selection, focusRow: focusRowByKey });

  const latest = useRef({ lists, rowBoard });
  useLayoutEffect(() => {
    latest.current = { lists, rowBoard };
  });
  const moveRow = useCallback((listId: string, row: WatchRowRef, step: RowStep) => {
    const current = listById(latest.current.lists, listId);
    if (current === undefined) return;
    const moved = moveRowInCell(current, current.groups.map((group) => group.id), row, step);
    if (moved === null) return;
    useWatchlistStore.getState().editWithUndo(current.id, () => moved.list);
    if (moved.row.groupId !== row.groupId) setCollapsed(moved.row.groupId, false);
    setFocusRow(moved.row);
  }, []);
  const removeRow = useCallback((listId: string, row: WatchRowRef, name: string, wholeList = false) => {
    const { lists: currentLists, rowBoard: currentBoard } = latest.current;
    const current = listById(currentLists, listId);
    if (current === undefined) return;
    const next = nextWatchRowAfterRemoval(currentBoard, row, wholeList);
    const wasActive = activeRow.isActive(row.code, rowKey(row));
    if (!removeWatchRow(current, row, name, wholeList)) return;
    skipNextMenuFocusRef.current = true;
    pendingMenuCloseRef.current = null;
    preview.set(null);
    if (wasActive) {
      if (next !== null) commitWatchRow(sender, next, queryClient, selection);
      else if (isUnlinkedSender(useLayoutStore.getState().layout, sender)) selection.set(null);
    }
    if (next !== null) setFocusRow(next);
    else boardRef.current?.focus({ preventScroll: true });
  }, [activeRow, preview, sender, queryClient, selection, boardRef]);

  const editedList = editing === null ? undefined : listById(lists, editing.listId);
  const editedGroup = editing === null || editedList === undefined ? undefined : editedList.groups.find((group) => group.id === editing.groupId);
  const startEditing = (listId: string) => (groupId: string | null) => setEditing(groupId === null ? null : { listId, groupId });
  const closeEditor = () => {
    if (editing !== null && editedList !== undefined) {
      dropVacantMemo(editedList, editedList.groups.map((group) => group.id), editing.groupId);
    }
    setEditing(null);
  };

  const edge = useEdgeScroll();
  const edgeScroller = useRef<HTMLElement | null>(null);
  const drag = useWatchDrag({ cellLists, sender, edge, onFocusRow: setFocusRow });
  const memoDrag = useMemoDrag({ cellLists, collapsed, edge });

  const trackEdges = (e: React.DragEvent<HTMLDivElement>) => {
    if (!memoDrag.isActive() && !drag.carriesSymbol(e)) return;
    if (framed) edge.track(e.currentTarget, { x: e.clientX, y: e.clientY });
    const scroller = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-watch-scroller]") : null;
    if (edgeScroller.current !== null && edgeScroller.current !== scroller) edge.release(edgeScroller.current);
    edgeScroller.current = scroller;
    if (scroller !== null) edge.track(scroller, { y: e.clientY });
  };
  const leaveScroller = (e: React.DragEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    edge.release(e.currentTarget);
    drag.leaveScroller();
  };

  const renderRow = (list: Watchlist, code: string, groupId: string, index: number) => (
    <WatchRow
      key={rowKey({ code, groupId })}
      list={list}
      code={code}
      groupId={groupId}
      index={index}
      columns={columns}
      withChange={withChange}
      template={template}
      sender={sender}
      activeRow={activeRow}
      selection={selection}
      menuOpen={menu !== null && menu.listId === list.id && menu.row.code === code && menu.row.groupId === groupId}
      dropBefore={drag.isRowDropBefore(list.id, groupId, code) || memoDrag.isBeforeRow(list.id, groupId, code)}
      dragging={drag.dragged !== null && drag.dragged.listId === list.id && drag.dragged.row.code === code && drag.dragged.row.groupId === groupId}
      onMoveRow={moveRow}
      onRemoveRow={removeRow}
      onOpenMenu={openRowMenu}
      drag={drag.rowDrag}
    />
  );

  const renderSection = (cell: number, list: Watchlist, { group, symbols: codes }: WatchSection, slice: WatchSectionSlice, head: MemoHead) => {
    const rows = codes.slice(slice.start, slice.end).map((code, offset) => renderRow(list, code, group.id, slice.start + offset));
    const folded = collapsed.includes(group.id);
    const dropActive = drag.isSectionDropActive(list.id, group.id);
    const panelId = `${panelPrefix}-${list.id}-${group.id}`;
    const at = cellRefOf(cell, list);
    return (
      <div
        key={group.id}
        data-watch-group={group.id}
        data-symbol-drop-target={dropActive ? "group" : undefined}
        data-memo-drop-before={memoDrag.isBeforeMemo(list.id, group.id) || drag.isDropAboveMemo(list.id, group.id) ? "" : undefined}
        data-memo-dragging={memoDrag.dragged !== null && memoDrag.dragged.listId === list.id && memoDrag.dragged.groupId === group.id ? "" : undefined}
        className={`watch-group ${dropActive ? GROUP_DROP_ACTIVE : ""}`}
        {...drag.sectionDropProps(cell, list, group.id)}
      >
        {head !== "none" && (
          <MemoRow
            group={group}
            head={head}
            collapsed={folded}
            editing={editing !== null && editing.listId === list.id && editing.groupId === group.id}
            panelId={panelId}
            drop={drag.headDrop(list, group.id)}
            dragProps={memoDrag.rowProps(cell, list.id, group.id)}
            onEdit={() => setEditing({ listId: list.id, groupId: group.id })}
            onFold={(next) => setCollapsed(group.id, next)}
            onMenu={(x, y, trigger) => {
              menuFocusRef.current = trigger;
              setSpotMenu({ listId: list.id, state: { memoId: group.id, cell, x, y } });
            }}
            onRemove={() => eraseMemo(list, at, group)}
            onStep={(step) => {
              if (stepMemo(list, at, collapsed, group, step)) setFocusGroup(group.id);
            }}
          />
        )}
        {!folded && codes.length > 0 && <ul id={panelId} aria-label={group.name || list.name || WATCHLIST_TITLE} style={sliceStyle(slice)}>{rows}</ul>}
      </div>
    );
  };

  const renderFoot = (cell: number, list: Watchlist, sections: readonly WatchSection[]) => {
    const last = sections.at(-1);
    if (last === undefined) return null;
    const tailActive = drag.isTailDropActive(cell);
    return (
      <div
        data-watch-cell-tail=""
        data-symbol-drop-target={tailActive ? "cell-tail" : undefined}
        data-memo-drop-end={memoDrag.isOverEnd(cell) ? "" : undefined}
        className={`watch-cell-tail ${tailActive ? GROUP_DROP_ACTIVE : ""}`}
        onContextMenu={openFloorMenu(cell, list.id)}
        {...drag.tailDropProps(cell, list, last.group.id, last.symbols.length)}
      />
    );
  };

  const columnHead = columns.length === 0 ? null : (
    <ColHead
      data-list-head=""
      className="grid flex-none items-center overflow-hidden [scrollbar-gutter:stable]"
      style={{ ...template, columnGap: LIST_COLUMN_GAP }}
      aria-hidden="true"
    >
      <ColumnLabels columns={columns} />
    </ColHead>
  );
  const listDropActive = !framed && drag.isListDropActive();
  const min = watchBoardMinSize(shape, metrics);
  const spotList = spotMenu === null ? undefined : listById(lists, spotMenu.listId);
  const menuMemo = spotMenu?.state.memoId && spotList !== undefined
    ? (spotList.groups.find((group) => group.id === spotMenu.state.memoId) ?? null)
    : null;
  const menuCell = menu === null ? 0 : Math.max(0, cellLists.findIndex((list) => list?.id === menu.listId));

  return (
    <>
      <div
        ref={boardRef}
        tabIndex={-1}
        data-watch-drop-area=""
        data-framed={framed ? "" : undefined}
        data-symbol-drop-target={listDropActive ? "list" : undefined}
        role={framed ? "group" : undefined}
        aria-label={framed ? WATCHLIST_TITLE : undefined}
        className={`watch-board ${listDropActive ? LIST_DROP_ACTIVE : ""}`}
        onDragOverCapture={trackEdges}
        {...drag.areaDropProps(framed ? null : (cellLists[0] ?? null))}
      >
        <div
          className="watch-board-grid"
          style={{
            gridTemplateColumns: `repeat(${shape.cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${shape.rows}, minmax(0, 1fr))`,
            minWidth: min.width,
            minHeight: min.height,
          }}
        >
          {cellLists.map((cellList, cell) => {
            const sections = cells[cell] ?? [];
            const cellHead = framed ? (
              <div className="watch-cell-bar" data-watch-cell-head={cell}>
                <WatchListPicker
                  windowId={sender}
                  cellIndex={cell}
                  lists={lists}
                  slots={slots}
                  createToken={createRequest?.cell === cell ? createRequest.token : 0}
                />
                {cellList !== null && <span className="watch-cell-count">{cellList.symbols.length}</span>}
              </div>
            ) : null;
            const showEmptyList = cellList !== null && isEmptyList(cellList);
            const body = cellList === null ? (
              <EmptyCell
                lists={lists}
                slots={slots}
                cellCount={cellCount}
                onPick={(listId) => assignWatchCell(sender, cell, listId, knownIds)}
                onCreate={() => onRequestCreate(cell)}
              />
            ) : showEmptyList ? (
              <div
                data-watch-cell-tail=""
                data-symbol-drop-target={drag.isTailDropActive(cell) ? "cell-tail" : undefined}
                className={`flex min-h-full flex-1 flex-col ${drag.isTailDropActive(cell) ? GROUP_DROP_ACTIVE : ""}`}
                onContextMenu={openFloorMenu(cell, cellList.id)}
                {...drag.tailDropProps(cell, cellList, cellList.groups[0]!.id, 0)}
              >
                <WatchEmpty list={cellList} />
              </div>
            ) : undefined;
            return (
              <WatchCell
                key={cell}
                index={cell}
                framed={framed}
                cols={shape.cols}
                listName={cellList?.name ?? WATCHLIST_TITLE}
                sections={showEmptyList ? [] : sections}
                editing={editing !== null && cellList !== null && editing.listId === cellList.id ? editing.groupId : null}
                collapsed={collapsed}
                onScreen={onScreen}
                needsMicro={columns.length > 0}
                probe={cell === 0 ? probeRef : null}
                cellHead={cellHead}
                head={cellList !== null ? columnHead : null}
                foot={cellList !== null && !showEmptyList ? renderFoot(cell, cellList, sections) : null}
                body={body}
                register={registerCell}
                renderSection={(section, slice, memoHead) => (cellList === null ? null : renderSection(cell, cellList, section, slice, memoHead))}
                cellProps={cellList === null ? {} : memoDrag.cellProps(cell)}
                onScrollerDragLeave={leaveScroller}
                dropOver={memoDrag.isOverCell(cell)}
              />
            );
          })}
        </div>
      </div>
      {menu !== null && menuList !== undefined && (
        <WatchRowMenu
          list={menuList}
          menu={menu}
          at={cellRefOf(menuCell, menuList)}
          root={boardRef}
          focusTarget={menuFocusRef}
          onMoveRow={moveRow}
          onRemoveRow={removeRow}
          onEditMemo={startEditing(menuList.id)}
          onClose={closeRowMenu}
        />
      )}
      {spotMenu !== null && spotList !== undefined && (
        <WatchSpotMenu
          list={spotList}
          memo={menuMemo}
          at={cellRefOf(spotMenu.state.cell, spotList)}
          x={spotMenu.state.x}
          y={spotMenu.state.y}
          root={boardRef}
          focusTarget={menuFocusRef}
          onEdit={startEditing(spotList.id)}
          onClose={() => setSpotMenu(null)}
        />
      )}
      {editedGroup !== undefined && editedList !== undefined && (
        <MemoEditor
          key={`${editedList.id}-${editedGroup.id}`}
          listId={editedList.id}
          group={editedGroup}
          root={boardRef}
          onRemove={() => {
            const cell = Math.max(0, cellLists.findIndex((list) => list?.id === editedList.id));
            eraseMemo(editedList, cellRefOf(cell, editedList), editedGroup);
            setEditing(null);
          }}
          onClose={closeEditor}
        />
      )}
    </>
  );
}
