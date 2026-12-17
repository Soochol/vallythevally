import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { moveRowInCell, rowExists, rowKey, type RowStep, WATCH_COLUMN_LABEL, type WatchExtraColumn, type WatchRowRef, type WatchSection, watchSections, WATCHLIST_TITLE } from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import type { WatchPlacement } from "../../layout/windows/watchGrid";
import { densitySpec } from "../../persist/density";
import { useLayoutStore } from "../../stores/layout";
import { quoteBook } from "../../stores/realtime";
import { useDensity, useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import type { ArrayShape } from "../array-picker/arrayShape";
import { isUnlinkedSender, revealElementInScroller } from "../list/listKeys";
import { LIST_COLUMN_GAP } from "../list/listRow";
import { ColHead } from "../ui/ColHead";
import { useWindowVisible } from "../workspace/windowVisibility";
import { columnTemplate, type WatchFit } from "./columns";
import { CellMap } from "./CellMap";
import { EmptyCell } from "./EmptyCell";
import { setCollapsed } from "./groupActions";
import { dropVacantMemo, eraseMemo, searchAtEnd, stepMemo, type WatchCellRef } from "./memoActions";
import { MemoEditor } from "./MemoEditor";
import { MemoRow } from "./MemoRow";
import { useEdgeScroll } from "./useEdgeScroll";
import { useMemoDrag } from "./useMemoDrag";
import { useWatchDrag } from "./useWatchDrag";
import { type WatchBoardMetrics, watchBoardMinSize } from "./watchBoardLayout";
import { WatchCell, type WatchCellHandle } from "./WatchCell";
import { WatchEmpty } from "./WatchEmpty";
import { hideWatchGroup, moveWatchGroup, placeNewWatchGroup } from "./watchGridActions";
import { commitWatchRow, createActiveRowStore, createRowPreviewStore, createRowSelectionStore, nextWatchRowAfterRemoval, syncWatchActiveRows, useWatchKeys, watchActiveTarget, type WatchRowBoard, watchRowsOf } from "./watchKeys";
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

interface WatchBoardProps {
  readonly sender: WindowId;
  readonly list: Watchlist;
  readonly shape: ArrayShape;
  readonly placement: WatchPlacement;
  readonly fit: WatchFit;
  readonly metrics: WatchBoardMetrics;
  readonly boardRef: RefObject<HTMLDivElement | null>;
  readonly probeRef: RefObject<HTMLDivElement | null>;
}

export function WatchBoard({ sender, list, shape, placement, fit, metrics, boardRef, probeRef }: WatchBoardProps) {
  const queryClient = useQueryClient();
  const { shown: columns, withChange } = fit;
  const panelPrefix = useId();
  const symbols = list.symbols;
  const cellCount = shape.cols * shape.rows;
  const framed = cellCount > 1;
  const [editing, setEditing] = useState<string | null>(null);
  const collapsedGroups = useUiStore((s) => s.prefs.collapsedWatchGroups);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const windowVisible = useWindowVisible();
  const onScreen = windowVisible && desktop;
  const rowFontPx = densitySpec(useDensity()).rowFontPx;
  const template = useMemo(() => ({ gridTemplateColumns: columnTemplate({ shown: columns, withChange }, rowFontPx) }), [columns, withChange, rowFontPx]);

  const cells = useMemo(() => {
    const sections = new Map(watchSections(list).map((section) => [section.group.id, section]));
    return placement.slice(0, cellCount).map((ids) => ids.flatMap((id) => sections.get(id) ?? []));
  }, [list, placement, cellCount]);
  const cellGroupIds = useMemo(() => cells.map((sections) => sections.map((section) => section.group.id)), [cells]);
  const collapsed = useMemo(() => {
    const headless = new Set(cells.flatMap((sections) => {
      const heads = memoHeadsOf(sections, editing);
      return sections.flatMap((section, index) => (heads[index] === "none" ? [section.group.id] : []));
    }));
    return collapsedGroups.filter((id) => !headless.has(id));
  }, [cells, collapsedGroups, editing]);
  const cellAt = (cell: number): WatchCellRef => ({ window: sender, cell, ids: cellGroupIds[cell] ?? [] });
  const cellOf = (groupId: string): WatchCellRef => cellAt(cellGroupIds.findIndex((ids) => ids.includes(groupId)));
  const rowBoard = useMemo<WatchRowBoard>(
    () => ({ cols: shape.cols, cells: cells.map((sections) => watchRowsOf(sections, collapsed)) }),
    [shape.cols, cells, collapsed],
  );
  const primedSymbols = useMemo(() => cells.flatMap((sections) => sections.flatMap((section) => section.symbols)), [cells]);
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
    const cell = cellGroupIds.findIndex((ids) => ids.includes(focusGroup));
    if (cell >= 0) revealCell(cell);
    boardRef.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(focusGroup)}"] [data-memo]`)?.focus();
    setFocusGroup(null);
  }, [boardRef, focusGroup, cellGroupIds, revealCell]);

  const knownSymbols = useRef({ listId: list.id, symbols });
  useEffect(() => {
    const known = knownSymbols.current;
    knownSymbols.current = { listId: list.id, symbols };
    if (known.listId !== list.id) return;
    const added = symbols.filter((code) => !known.symbols.includes(code)).at(-1);
    const row = added === undefined ? undefined : rowBoard.cells.flat().find(({ code }) => code === added);
    if (row) revealRow(rowKey(row), false);
  }, [list.id, symbols, rowBoard, revealRow]);

  const [menu, setMenu] = useState<WatchRowMenuState | null>(null);
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const pendingMenuCloseRef = useRef<WatchRowRef | null>(null);
  const skipNextMenuFocusRef = useRef(false);
  useEffect(() => {
    if (menu && !rowExists(list, menu.row)) setMenu(null);
  }, [list, menu]);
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
  const openRowMenu = useCallback((row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => {
    pendingMenuCloseRef.current = null;
    skipNextMenuFocusRef.current = false;
    menuFocusRef.current = trigger;
    setMenu({ row, name, x, y });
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
  const [spotMenu, setSpotMenu] = useState<WatchSpotMenuState | null>(null);
  const openFloorMenu = (cell: number) => (e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    menuFocusRef.current = boardRef.current;
    setSpotMenu({ memoId: null, cell, x: e.clientX, y: e.clientY });
  };

  const preview = useMemo(() => createRowPreviewStore(), []);
  const selection = useMemo(() => createRowSelectionStore(), []);
  const activeRow = useMemo(() => createActiveRowStore(watchActiveTarget(sender, preview.get(), selection.get())), []);
  useLayoutEffect(() => syncWatchActiveRows(activeRow, sender, preview, selection), [activeRow, sender, preview, selection]);
  useWatchKeys({ enabled: onScreen, sender, board: rowBoard, scroller: boardRef, preview, selection, focusRow: focusRowByKey });

  const latest = useRef({ list, cellOf, rowBoard });
  useLayoutEffect(() => {
    latest.current = { list, cellOf, rowBoard };
  });
  const moveRow = useCallback((row: WatchRowRef, step: RowStep) => {
    const { list: current, cellOf: cellOfGroup } = latest.current;
    const moved = moveRowInCell(current, cellOfGroup(row.groupId).ids, row, step);
    if (moved === null) return;
    useWatchlistStore.getState().editWithUndo(current.id, () => moved.list);
    if (moved.row.groupId !== row.groupId) setCollapsed(moved.row.groupId, false);
    setFocusRow(moved.row);
  }, []);
  const removeRow = useCallback((row: WatchRowRef, name: string, wholeList = false) => {
    const { list: current, rowBoard: currentBoard } = latest.current;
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

  const editedGroup = editing === null ? undefined : list.groups.find((group) => group.id === editing);
  const closeEditor = () => {
    if (editing !== null) dropVacantMemo(list, cellOf(editing).ids, editing);
    setEditing(null);
  };

  const edge = useEdgeScroll();
  const edgeScroller = useRef<HTMLElement | null>(null);
  const drag = useWatchDrag({ list, cells: cellGroupIds, sender, edge, placeNew: (id, cell) => placeNewWatchGroup(sender, list.id, id, cell), onFocusRow: setFocusRow });
  const memoDrag = useMemoDrag({ sender, list, cells: cellGroupIds, collapsed, edge });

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

  const renderRow = (code: string, groupId: string, index: number) => (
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
      menuOpen={menu !== null && menu.row.code === code && menu.row.groupId === groupId}
      dropBefore={drag.isRowDropBefore(groupId, code) || memoDrag.isBeforeRow(groupId, code)}
      dragging={drag.dragged !== null && drag.dragged.code === code && drag.dragged.groupId === groupId}
      onMoveRow={moveRow}
      onRemoveRow={removeRow}
      onOpenMenu={openRowMenu}
      drag={drag.rowDrag}
    />
  );

  const renderSection = (cell: number, { group, symbols: codes }: WatchSection, slice: WatchSectionSlice, head: MemoHead) => {
    const rows = codes.slice(slice.start, slice.end).map((code, offset) => renderRow(code, group.id, slice.start + offset));
    const folded = collapsed.includes(group.id);
    const dropActive = drag.isSectionDropActive(group.id);
    const panelId = `${panelPrefix}-${group.id}`;
    const at = cellAt(cell);
    return (
      <div
        key={group.id}
        data-watch-group={group.id}
        data-symbol-drop-target={dropActive ? "group" : undefined}
        data-memo-drop-before={memoDrag.isBeforeMemo(group.id) || drag.isDropAboveMemo(group.id) ? "" : undefined}
        data-memo-dragging={memoDrag.dragged === group.id ? "" : undefined}
        className={`watch-group ${dropActive ? GROUP_DROP_ACTIVE : ""}`}
        {...drag.sectionDropProps(group.id)}
      >
        {head !== "none" && (
          <MemoRow
            group={group}
            head={head}
            collapsed={folded}
            editing={editing === group.id}
            panelId={panelId}
            drop={drag.headDrop(group.id)}
            dragProps={memoDrag.rowProps(group.id)}
            onEdit={() => setEditing(group.id)}
            onFold={(next) => setCollapsed(group.id, next)}
            onMenu={(x, y, trigger) => {
              menuFocusRef.current = trigger;
              setSpotMenu({ memoId: group.id, cell, x, y });
            }}
            onRemove={() => eraseMemo(list, at, group)}
            onStep={(step) => {
              if (stepMemo(list, at, collapsed, group, step)) setFocusGroup(group.id);
            }}
          />
        )}
        {!folded && codes.length > 0 && <ul id={panelId} aria-label={group.name || WATCHLIST_TITLE} style={sliceStyle(slice)}>{rows}</ul>}
      </div>
    );
  };

  const renderFoot = (cell: number, sections: readonly WatchSection[]) => {
    const last = sections.at(-1);
    const openMenu = openFloorMenu(cell);
    if (last === undefined) {
      return <EmptyCell {...drag.emptySlot(cell)} cellNumber={cell + 1} onAdd={() => searchAtEnd(list, cellAt(cell))} onContextMenu={openMenu} />;
    }
    const tailActive = drag.isTailDropActive(cell);
    return (
      <div
        data-watch-cell-tail=""
        data-symbol-drop-target={tailActive ? "cell-tail" : undefined}
        data-memo-drop-end={memoDrag.isOverEnd(cell) ? "" : undefined}
        className={`watch-cell-tail ${tailActive ? GROUP_DROP_ACTIVE : ""}`}
        onContextMenu={openMenu}
        {...drag.tailDropProps(cell, last.group.id, last.symbols.length)}
      />
    );
  };

  const head = columns.length === 0 ? null : (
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
  const menuMemo = spotMenu?.memoId ? (list.groups.find((group) => group.id === spotMenu.memoId) ?? null) : null;

  return (
    <>
      {symbols.length === 0 && (!framed || list.groups.length === 1) && <WatchEmpty list={list} shownGroups={placement.flat()} />}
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
        {...drag.areaDropProps(framed ? null : (cellGroupIds[0]?.at(-1) ?? null))}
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
          {cells.map((sections, cell) => (
            <WatchCell
              key={cell}
              index={cell}
              framed={framed}
              cols={shape.cols}
              listName={WATCHLIST_TITLE}
              sections={sections}
              editing={editing}
              collapsed={collapsed}
              onScreen={onScreen}
              needsMicro={columns.length > 0}
              probe={cell === 0 ? probeRef : null}
              head={sections.length > 0 ? head : null}
              foot={renderFoot(cell, sections)}
              register={registerCell}
              renderSection={(section, slice, memoHead) => renderSection(cell, section, slice, memoHead)}
              cellProps={memoDrag.cellProps(cell)}
              onScrollerDragLeave={leaveScroller}
              dropOver={memoDrag.isOverCell(cell)}
            />
          ))}
        </div>
      </div>
      {menu && (
        <WatchRowMenu
          list={list}
          menu={menu}
          at={cellOf(menu.row.groupId)}
          root={boardRef}
          focusTarget={menuFocusRef}
          onMoveRow={moveRow}
          onRemoveRow={removeRow}
          onEditMemo={setEditing}
          onClose={closeRowMenu}
        />
      )}
      {spotMenu && (
        <WatchSpotMenu
          list={list}
          memo={menuMemo}
          at={cellAt(spotMenu.cell)}
          x={spotMenu.x}
          y={spotMenu.y}
          root={boardRef}
          focusTarget={menuFocusRef}
          header={menuMemo !== null && framed ? (
            <CellMap
              cols={shape.cols}
              cells={cellGroupIds}
              cell={spotMenu.cell}
              onPick={(cell) => {
                setSpotMenu(null);
                moveWatchGroup(sender, list, menuMemo, cell, null);
                setFocusGroup(menuMemo.id);
              }}
            />
          ) : undefined}
          onHide={menuMemo === null || placement.flat().length <= 1 ? null : () => hideWatchGroup(sender, list, menuMemo)}
          onEdit={setEditing}
          onClose={() => setSpotMenu(null)}
        />
      )}
      {editedGroup && (
        <MemoEditor
          key={editedGroup.id}
          listId={list.id}
          group={editedGroup}
          root={boardRef}
          onRemove={() => {
            eraseMemo(list, cellOf(editedGroup.id), editedGroup);
            setEditing(null);
          }}
          onClose={closeEditor}
        />
      )}
    </>
  );
}
