import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { rowExists, rowKey, WATCH_COLUMN_LABEL, type WatchExtraColumn, type WatchRowRef, type WatchSection, watchSections, WATCHLIST_TITLE } from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import type { WatchPlacement } from "../../layout/windows/watchGrid";
import { densitySpec } from "../../persist/density";
import { quoteBook } from "../../stores/realtime";
import { useDensity, useUiStore } from "../../stores/ui";
import type { ArrayShape } from "../array-picker/arrayShape";
import { revealElementInScroller } from "../list/listKeys";
import { LIST_COLUMN_GAP } from "../list/listRow";
import { ColHead } from "../ui/ColHead";
import { useWindowVisible } from "../workspace/windowVisibility";
import { columnTemplate, type WatchFit } from "./columns";
import { GroupHead } from "./GroupHead";
import type { GroupNaming } from "./groupActions";
import { EmptyCell, NewGroupSlot } from "./NewGroupSlot";
import { useEdgeScroll } from "./useEdgeScroll";
import { useGroupDrag } from "./useGroupDrag";
import { useWatchDrag } from "./useWatchDrag";
import { type WatchBoardMetrics, watchBoardMinSize } from "./watchBoardLayout";
import { WatchCell, type WatchCellHandle } from "./WatchCell";
import { WatchEmpty } from "./WatchEmpty";
import { hideWatchGroup, moveWatchGroup, placeNewWatchGroup, shiftWatchGroup } from "./watchGridActions";
import { createActiveRowStore, createRowPreviewStore, createRowSelectionStore, syncWatchActiveRows, useWatchKeys, watchActiveTarget, type WatchRowBoard, watchRowsOf } from "./watchKeys";
import { WatchRow, WatchRowMenu, type WatchRowMenuState } from "./WatchRow";
import type { WatchSectionSlice } from "./watchVirtual";
import "./watch.css";

const NO_COLLAPSED: readonly string[] = [];
const GROUP_SPACING = "[&:not(:first-child)]:mt-[calc(var(--s1)+var(--s0))]";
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

interface WatchBoardProps extends GroupNaming {
  readonly sender: WindowId;
  readonly list: Watchlist;
  readonly shape: ArrayShape;
  readonly placement: WatchPlacement;
  readonly fit: WatchFit;
  readonly metrics: WatchBoardMetrics;
  readonly boardRef: RefObject<HTMLDivElement | null>;
  readonly probeRef: RefObject<HTMLDivElement | null>;
}

export function WatchBoard({ sender, list, shape, placement, naming, onNaming, fit, metrics, boardRef, probeRef }: WatchBoardProps) {
  const { shown: columns, withChange } = fit;
  const panelPrefix = useId();
  const symbols = list.symbols;
  const cellCount = shape.cols * shape.rows;
  const framed = cellCount > 1;
  const grouped = framed || list.groups.length > 1;
  const collapsed = useUiStore((s) => s.prefs.collapsedWatchGroups);
  const effectiveCollapsed = grouped ? collapsed : NO_COLLAPSED;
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
  const rowBoard = useMemo<WatchRowBoard>(
    () => ({ cols: shape.cols, cells: cells.map((sections) => watchRowsOf(sections, effectiveCollapsed)) }),
    [shape.cols, cells, effectiveCollapsed],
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
  useEffect(() => {
    if (focusRow === null) return;
    focusRowByKey(rowKey(focusRow));
    setFocusRow(null);
  }, [focusRow, focusRowByKey]);

  const [focusGroup, setFocusGroup] = useState<string | null>(null);
  useEffect(() => {
    if (focusGroup === null) return;
    const cell = cellGroupIds.findIndex((ids) => ids.includes(focusGroup));
    if (cell >= 0) revealCell(cell);
    boardRef.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(focusGroup)}"] [data-group-toggle]`)?.focus();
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
  useEffect(() => {
    if (menu && menu.kind !== "addGroup" && !rowExists(list, menu.row)) setMenu(null);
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
    menuFocusRef.current = trigger;
    setMenu({ row, name, kind: "actions", x, y });
  }, []);
  const closeRowMenu = useCallback((restoreFocus: boolean) => {
    pendingMenuCloseRef.current = restoreFocus && menu ? menu.row : null;
    setMenu(null);
  }, [menu]);
  const changeMenuKind = (kind: WatchRowMenuState["kind"]) => setMenu((current) => {
    if (!current) return null;
    if (kind === "actions" && !rowExists(list, current.row)) {
      const fallbackGroup = list.groups.find((g) => g.symbols.includes(current.row.code));
      return fallbackGroup ? { ...current, row: { code: current.row.code, groupId: fallbackGroup.id }, kind } : null;
    }
    return { ...current, kind };
  });

  const preview = useMemo(() => createRowPreviewStore(), []);
  const selection = useMemo(() => createRowSelectionStore(), []);
  const activeRow = useMemo(() => createActiveRowStore(watchActiveTarget(sender, preview.get(), selection.get())), []);
  useLayoutEffect(() => syncWatchActiveRows(activeRow, sender, preview, selection), [activeRow, sender, preview, selection]);
  useWatchKeys({ enabled: onScreen, sender, board: rowBoard, scroller: boardRef, preview, selection, focusRow: focusRowByKey });

  const namingIn = (cell: number | null): GroupNaming["onNaming"] => (id) => {
    if (id !== null) placeNewWatchGroup(sender, list.id, id, cell);
    onNaming(id);
  };
  const edge = useEdgeScroll();
  const edgeScroller = useRef<HTMLElement | null>(null);
  const drag = useWatchDrag({ list, cells: cellGroupIds, sender, edge, namingIn, onFocusRow: setFocusRow });
  const groupDrag = useGroupDrag({ sender, list, cells: cellGroupIds, edge });

  const trackEdges = (e: React.DragEvent<HTMLDivElement>) => {
    if (!groupDrag.isActive() && !drag.carriesSymbol(e)) return;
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
      dropBefore={drag.isRowDropBefore(groupId, code)}
      dragging={drag.dragged !== null && drag.dragged.code === code && drag.dragged.groupId === groupId}
      onMoved={setFocusRow}
      onOpenMenu={openRowMenu}
      drag={drag.rowDrag}
    />
  );

  const renderSection = (cell: number, { group, symbols: codes }: WatchSection, slice: WatchSectionSlice) => {
    const rows = codes.slice(slice.start, slice.end).map((code, offset) => renderRow(code, group.id, slice.start + offset));
    if (!grouped) return <ul key={group.id} aria-label={WATCHLIST_TITLE} style={sliceStyle(slice)}>{rows}</ul>;
    const groupCollapsed = effectiveCollapsed.includes(group.id);
    const dropActive = drag.isSectionDropActive(group.id);
    const panelId = `${panelPrefix}-${group.id}`;
    return (
      <div
        key={group.id}
        data-watch-group={group.id}
        data-symbol-drop-target={dropActive ? "group" : undefined}
        data-group-drop-before={groupDrag.isDropBefore(group.id) ? "" : undefined}
        data-group-dragging={groupDrag.dragged === group.id ? "" : undefined}
        className={`watch-group ${GROUP_SPACING} ${dropActive ? GROUP_DROP_ACTIVE : ""}`}
        {...drag.sectionDropProps(group.id)}
      >
        <GroupHead
          list={list}
          group={group}
          collapsed={groupCollapsed}
          naming={naming === group.id}
          onNaming={onNaming}
          drop={drag.headDrop(group.id)}
          dragProps={groupDrag.headProps(group.id)}
          place={{
            cols: shape.cols,
            cells: cellGroupIds,
            cell,
            moveTo: (to) => {
              moveWatchGroup(sender, list, group, to, null);
              setFocusGroup(group.id);
            },
            shift: (step) => {
              shiftWatchGroup(sender, list, group, step);
              setFocusGroup(group.id);
            },
            hide: placement.flat().length > 1 ? () => hideWatchGroup(sender, list, group) : null,
          }}
          panelId={panelId}
        />
        {!groupCollapsed && codes.length > 0 && <ul id={panelId} aria-label={group.name} style={sliceStyle(slice)}>{rows}</ul>}
      </div>
    );
  };

  const renderFoot = (cell: number, sections: readonly WatchSection[]) => {
    const last = sections.at(-1);
    if (last === undefined) return <EmptyCell {...drag.newGroupSlot(cell)} cellNumber={cell + 1} />;
    if (!framed) return symbols.length > 0 ? <NewGroupSlot {...drag.newGroupSlot(cell)} /> : null;
    const tailActive = drag.isTailDropActive(cell);
    return (
      <div
        data-watch-cell-tail=""
        data-symbol-drop-target={tailActive ? "cell-tail" : undefined}
        className={`min-h-[var(--s3)] flex-1 ${tailActive ? GROUP_DROP_ACTIVE : ""}`}
        {...drag.tailDropProps(cell, last.group.id, last.symbols.length)}
      />
    );
  };

  const groupHint = (groupId: string): string | undefined => {
    const cell = cellGroupIds.findIndex((ids) => ids.includes(groupId));
    if (cell < 0) return "가려짐";
    return framed ? `칸 ${cell + 1}` : undefined;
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
  const listDropActive = !framed && drag.isListDropActive(grouped);
  const min = watchBoardMinSize(shape, metrics);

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
              grouped={grouped}
              collapsed={effectiveCollapsed}
              onScreen={onScreen}
              needsMicro={columns.length > 0}
              probe={cell === 0 ? probeRef : null}
              head={sections.length > 0 ? head : null}
              foot={renderFoot(cell, sections)}
              register={registerCell}
              renderSection={(section, slice) => renderSection(cell, section, slice)}
              cellProps={groupDrag.cellProps(cell)}
              onScrollerDragLeave={leaveScroller}
              dropOver={groupDrag.isOverCell(cell)}
            />
          ))}
        </div>
      </div>
      {menu && (
        <WatchRowMenu
          list={list}
          menu={menu}
          root={boardRef}
          focusTarget={menuFocusRef}
          groupHint={groupHint}
          onMoved={setFocusRow}
          onNaming={namingIn(null)}
          onChangeKind={changeMenuKind}
          onClose={closeRowMenu}
        />
      )}
    </>
  );
}
