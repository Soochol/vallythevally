import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { allWatchlistSymbols, dropRow, type DropTarget, moveRowInCell, rowExists, rowKey, type RowStep, type WatchRowRef, type WatchSection, watchSections, WATCHLIST_TITLE } from "../../lib/watchlist";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { watchMicroBook } from "../../stores/watchMicro";
import { listById, useWatchlists, useWatchlistStore } from "../../stores/watchlist";
import { watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import { type PhoneScreenProps, usePhoneShellStore } from "../phone-shell";
import { EmptyState, PHONE_DENSITY_HEIGHT, PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { setCollapsed } from "../watch/groupActions";
import { dropVacantMemo, eraseMemo, stepMemo, type WatchCellRef } from "../watch/memoActions";
import { MemoEditor } from "../watch/MemoEditor";
import { applyWatchPackToList } from "../watch/membershipActions";
import { WATCH_PACKS } from "../../lib/watchPacks";
import { useWatchWindowLease } from "../watch/watchLease";
import { WatchSpotMenu, type WatchSpotMenuState } from "../watch/WatchSpotMenu";
import { memoHeadsOf, sameSymbols, WATCH_FIRST_PAINT_HEIGHT, WATCH_PHONE_BLANK_HEIGHT, WATCH_PHONE_MEMO_HEIGHT } from "../watch/watchVirtual";
import {
  type PhoneWatchSortState,
  type PhoneWatchViewMode,
  planPhoneWatchList,
  planPhoneWatchTable,
  sortSectionSymbols,
  type WatchSortSnapshot,
} from "./model";
import { PhoneWatchHeader, putGroupForPhoneList } from "./PhoneWatchHeader";
import { PhoneWatchMapView } from "./PhoneWatchMapView";
import { PhoneWatchMemoRow } from "./PhoneWatchMemoRow";
import { PhoneWatchRow } from "./PhoneWatchRow";
import { PhoneWatchRowMenu, type PhoneWatchRowMenuState } from "./PhoneWatchRowMenu";
import { PhoneWatchTableView } from "./PhoneWatchTableView";
import { PhoneWatchToolbar } from "./PhoneWatchToolbar";
import "./phoneWatch.css";
import { ColHead } from "../ui/ColHead";
import { LONG_PRESS_MOVE_PX, useLongPress } from "./useLongPress";

export default function PhoneWatchScreen(props: PhoneScreenProps) {
  const { active, liveActive, scrollRef, symbol, onOpenStock, onOpenSearch } = props;
  const lists = useWatchlists();
  const watchListId = usePhoneShellStore((s) => s.watchListId);
  const list = (watchListId !== null ? listById(lists, watchListId) : undefined) ?? lists[0]!;
  const totalSymbolCount = useMemo(() => allWatchlistSymbols(lists).size, [lists]);
  const queryClient = useQueryClient();
  const density = usePhoneShellStore((s) => s.density);
  const rowHeight = PHONE_DENSITY_HEIGHT[density];
  const collapsedGroups = useUiStore((s) => s.prefs.collapsedWatchGroups);
  const offline = useBeforeConnect() !== null;
  const cap = useWatchlistSymbolCap();
  const panelPrefix = useId();

  const [viewMode, setViewMode] = useState<PhoneWatchViewMode>("list");
  const [sort, setSort] = useState<PhoneWatchSortState>({ key: "manual", direction: "asc" });
  const [editing, setEditing] = useState(false);
  const [editingMemo, setEditingMemo] = useState<string | null>(null);
  const [spotMenu, setSpotMenu] = useState<WatchSpotMenuState | null>(null);
  const [swipedRow, setSwipedRow] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<PhoneWatchRowMenuState | null>(null);
  const [focusRow, setFocusRow] = useState<WatchRowRef | null>(null);
  const [dragged, setDragged] = useState<WatchRowRef | null>(null);
  const [dropBeforeKey, setDropBeforeKey] = useState<string | null>(null);
  const [sortSnapshots, setSortSnapshots] = useState<ReadonlyMap<SymbolCode, WatchSortSnapshot>>(() => new Map());
  const [listViewport, setListViewport] = useState<{ top: number; height: number }>({
    top: 0,
    height: WATCH_FIRST_PAINT_HEIGHT,
  });
  const [tableViewport, setTableViewport] = useState<{ top: number; height: number }>({
    top: 0,
    height: WATCH_FIRST_PAINT_HEIGHT,
  });

  const listScrollerRef = useRef<HTMLDivElement>(null);
  const swipedRowRef = useRef<string | null>(null);
  swipedRowRef.current = swipedRow;
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const listRef = useRef(list);
  listRef.current = list;

  useEffect(() => {
    dragCleanupRef.current?.();
    setEditing(false);
    setEditingMemo(null);
    setSpotMenu(null);
    setSwipedRow(null);
    setRowMenu(null);
    setDragged(null);
    setDropBeforeKey(null);
  }, [list.id]);

  useEffect(() => {
    if (editing) setSwipedRow(null);
  }, [editing]);

  useEffect(() => {
    if (viewMode !== "list" && editing) setEditing(false);
  }, [viewMode, editing]);

  useEffect(() => {
    if (rowMenu && !rowExists(list, rowMenu.row)) {
      setRowMenu(null);
    }
  }, [list, rowMenu]);

  const baseSections = useMemo(() => watchSections(list), [list]);
  const heads = useMemo(() => memoHeadsOf(baseSections, editingMemo), [baseSections, editingMemo]);
  const collapsed = useMemo(
    () => collapsedGroups.filter((id) => heads[baseSections.findIndex((section) => section.group.id === id)] !== "none"),
    [collapsedGroups, heads, baseSections],
  );
  const at: WatchCellRef = { window: null, cell: 0, ids: baseSections.map((section) => section.group.id) };

  const collectSnapshots = useCallback((): ReadonlyMap<SymbolCode, WatchSortSnapshot> => {
    const next = new Map<SymbolCode, WatchSortSnapshot>();
    for (const code of list.symbols) {
      next.set(code, {
        name: queryClient.getQueryData<SymbolInfo>(["symbol", code])?.name,
        quote: quoteBook.get(code).quote,
        micro: watchMicroBook.get(code),
      });
    }
    return next;
  }, [list.symbols, queryClient]);

  useEffect(() => {
    if (sort.key === "manual" || list.symbols.length === 0) return;
    setSortSnapshots(collectSnapshots());
    let raf: number | null = null;
    const refresh = () => {
      if (raf !== null) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        setSortSnapshots(collectSnapshots());
      });
    };
    const unsubs: (() => void)[] = [];
    if (sort.key === "name") {
      unsubs.push(queryClient.getQueryCache().subscribe(refresh));
    } else if (sort.key === "program" || sort.key === "whale") {
      for (const code of list.symbols) unsubs.push(watchMicroBook.subscribe(code, refresh));
    } else {
      for (const code of list.symbols) unsubs.push(quoteBook.subscribe(code, refresh));
    }
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      for (const unsub of unsubs) unsub();
    };
  }, [sort.key, list.symbols, queryClient, collectSnapshots]);

  const snapshotOf = useCallback(
    (code: SymbolCode): WatchSortSnapshot =>
      sortSnapshots.get(code) ?? {
        name: queryClient.getQueryData<SymbolInfo>(["symbol", code])?.name,
        quote: quoteBook.get(code).quote,
        micro: watchMicroBook.get(code),
      },
    [sortSnapshots, queryClient],
  );

  const sortedSections = useMemo<readonly WatchSection[]>(() => {
    if (sort.key === "manual") return baseSections;
    return baseSections.map((section) => ({
      group: section.group,
      symbols: sortSectionSymbols(section.symbols, sort, snapshotOf),
    }));
  }, [baseSections, sort, snapshotOf]);

  const flatSymbols = useMemo<readonly SymbolCode[]>(() => {
    const seen = new Set<SymbolCode>();
    const ordered: SymbolCode[] = [];
    for (const section of baseSections) {
      for (const code of section.symbols) {
        if (!seen.has(code)) {
          seen.add(code);
          ordered.push(code);
        }
      }
    }
    return sort.key === "manual" ? ordered : sortSectionSymbols(ordered, sort, snapshotOf);
  }, [baseSections, sort, snapshotOf]);

  const measureListViewport = useCallback(() => {
    const box = listScrollerRef.current;
    if (!box) return;
    const rawTop = Math.max(0, box.scrollTop);
    const snappedTop = Math.floor(rawTop / rowHeight) * rowHeight;
    const height = box.clientHeight > 0 ? box.clientHeight : WATCH_FIRST_PAINT_HEIGHT;
    setListViewport((prev) => (prev.top === snappedTop && prev.height === height ? prev : { top: snappedTop, height }));
  }, [rowHeight]);

  const hasSymbols = list.symbols.length > 0;

  useLayoutEffect(() => {
    if (viewMode !== "list" || !hasSymbols) return;
    const box = listScrollerRef.current;
    if (!box) return;
    scrollRef.current = box;
    measureListViewport();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureListViewport);
    observer.observe(box);
    return () => observer.disconnect();
  }, [viewMode, hasSymbols, measureListViewport, scrollRef]);

  const handleTableScrollMetrics = useCallback(
    (scrollTop: number, viewportHeight: number) => {
      const snappedTop = Math.floor(Math.max(0, scrollTop) / rowHeight) * rowHeight;
      setTableViewport((prev) =>
        prev.top === snappedTop && prev.height === viewportHeight ? prev : { top: snappedTop, height: viewportHeight },
      );
    },
    [rowHeight],
  );

  const listPlan = useMemo(
    () =>
      planPhoneWatchList({
        sections: sortedSections,
        heads,
        collapsed,
        rowHeight,
        memoHeight: WATCH_PHONE_MEMO_HEIGHT,
        blankHeight: WATCH_PHONE_BLANK_HEIGHT,
        scrollTop: listViewport.top,
        viewportHeight: listViewport.height,
      }),
    [sortedSections, heads, collapsed, rowHeight, listViewport.top, listViewport.height],
  );

  const tablePlan = useMemo(
    () =>
      planPhoneWatchTable({
        totalCount: flatSymbols.length,
        rowHeight,
        scrollTop: tableViewport.top,
        viewportHeight: tableViewport.height,
      }),
    [flatSymbols.length, rowHeight, tableViewport.top, tableViewport.height],
  );

  const rawLeased = useMemo<readonly SymbolCode[]>(() => {
    if (list.symbols.length === 0) return [];
    if (viewMode === "list") return listPlan.leasedSymbols;
    if (viewMode === "table") return flatSymbols.slice(tablePlan.visibleStart, tablePlan.visibleEnd);
    return flatSymbols.slice(0, PHONE_MAX_QUOTE_SUBSCRIPTIONS);
  }, [list.symbols.length, viewMode, listPlan.leasedSymbols, flatSymbols, tablePlan.visibleStart, tablePlan.visibleEnd]);

  const stableLeasedRef = useRef<readonly SymbolCode[]>(rawLeased);
  if (!sameSymbols(stableLeasedRef.current, rawLeased)) {
    stableLeasedRef.current = rawLeased;
  }
  const leasedSymbols = stableLeasedRef.current;

  const renderedRowCount =
    list.symbols.length === 0
      ? 0
      : viewMode === "list"
        ? listPlan.renderedRowCount
        : viewMode === "table"
          ? tablePlan.renderedRowCount
          : Math.min(flatSymbols.length, PHONE_MAX_QUOTE_SUBSCRIPTIONS);

  const needsMicro = (viewMode === "list" && !editing) || viewMode === "table";

  useWatchWindowLease(liveActive, leasedSymbols, needsMicro);

  useEffect(() => {
    if (focusRow === null) return;
    const key = rowKey(focusRow);
    const button = listScrollerRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"] [data-main]`);
    button?.focus();
    setFocusRow(null);
  }, [focusRow, list]);

  const openRowMenu = useCallback(
    (row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => {
      menuFocusRef.current = trigger;
      setRowMenu({ row, name, x, y });
    },
    [],
  );

  const closeRowMenu = useCallback((restoreFocus: boolean) => {
    setRowMenu(null);
    if (restoreFocus) menuFocusRef.current?.focus();
  }, []);

  const moveRow = useCallback((row: WatchRowRef, step: RowStep) => {
    const current = listRef.current;
    const moved = moveRowInCell(current, current.groups.map((group) => group.id), row, step);
    if (moved === null) return;
    useWatchlistStore.getState().editWithUndo(current.id, () => moved.list);
    if (moved.row.groupId !== row.groupId) setCollapsed(moved.row.groupId, false);
    setFocusRow(moved.row);
  }, []);

  const openSpotMenu = (memoId: string | null, x: number, y: number, trigger: HTMLElement | null) => {
    menuFocusRef.current = trigger;
    setSpotMenu({ memoId, cell: 0, x, y });
  };
  const floorPress = useLongPress((x, y) => openSpotMenu(null, x, y, listScrollerRef.current));
  const groupOf = (id: string | null | undefined) => list.groups.find((group) => group.id === id) ?? null;
  const editedMemo = groupOf(editingMemo);
  const closeEditor = () => {
    if (editingMemo !== null) dropVacantMemo(list, at.ids, editingMemo);
    setEditingMemo(null);
  };

  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    dragCleanupRef.current?.();
  }, []);

  const startPointerDrag = useCallback((pointerId: number, initialY: number, row: WatchRowRef, onHoldRelease?: () => void) => {
    dragCleanupRef.current?.();
    setSwipedRow(null);
    setDragged(row);
    setDropBeforeKey(null);
    let raf: number | null = null;
    let lastY = initialY;
    let moved = false;
    let targetHit: { target: DropTarget; index: number | null } | null = null;

    const updateTarget = () => {
      raf = null;
      const box = listScrollerRef.current;
      if (!box) return;
      const items = box.querySelectorAll<HTMLLIElement>("li[data-row]");
      let hit: { target: DropTarget; index: number | null } | null = null;
      for (const item of items) {
        const rect = item.getBoundingClientRect();
        if (lastY >= rect.top && lastY <= rect.bottom) {
          const code = item.dataset.code;
          const groupId = item.dataset.groupId;
          const idx = Number(item.dataset.rowIndex);
          if (code && groupId) {
            hit = {
              target: { groupId, before: code },
              index: Number.isFinite(idx) ? idx : null,
            };
          }
          break;
        }
      }
      targetHit = hit;
      if (!hit || hit.target.before === null) {
        setDropBeforeKey(null);
        return;
      }
      const currentList = listRef.current;
      if (row.groupId !== hit.target.groupId && "refusal" in dropRow(currentList, row, hit.target, "move")) {
        setDropBeforeKey(null);
        return;
      }
      setDropBeforeKey(rowKey({ code: hit.target.before, groupId: hit.target.groupId }));
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      lastY = event.clientY;
      if (!moved && Math.abs(lastY - initialY) <= LONG_PRESS_MOVE_PX) return;
      moved = true;
      if (raf === null) raf = requestAnimationFrame(updateTarget);
    };

    const detach = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (raf !== null) {
        cancelAnimationFrame(raf);
        raf = null;
      }
      if (dragCleanupRef.current === detach) {
        dragCleanupRef.current = null;
      }
    };

    const finish = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      const hadPendingFrame = raf !== null;
      detach();
      if (hadPendingFrame && event.type === "pointerup") updateTarget();
      if (event.type === "pointerup" && targetHit !== null) {
        const currentList = listRef.current;
        const store = useWatchlistStore.getState();
        const { target, index: targetIndex } = targetHit;
        if (row.groupId === target.groupId) {
          if (targetIndex !== null) store.move(currentList.id, row, targetIndex);
        } else if ("list" in dropRow(currentList, row, target, "move")) {
          store.dropRow(currentList.id, row, target, "move");
          setCollapsed(target.groupId, false);
        }
      }
      setDragged(null);
      setDropBeforeKey(null);
      if (event.type === "pointerup" && !moved) onHoldRelease?.();
    };

    dragCleanupRef.current = detach;
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }, []);

  const openPutSearch = () => {
    useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId: putGroupForPhoneList(list) });
  };

  const canReorder = sort.key === "manual";

  const renderSectionRows = (section: WatchSection, start: number, end: number) => {
    const visibleCodes = section.symbols.slice(start, end);
    return visibleCodes.map((code, offset) => {
      const index = start + offset;
      const key = rowKey({ code, groupId: section.group.id });
      return (
        <PhoneWatchRow
          key={key}
          list={list}
          listSymbols={flatSymbols}
          code={code}
          groupId={section.group.id}
          index={index}
          rowHeight={rowHeight}
          density={density}
          activeSymbol={symbol}
          editing={editing}
          canReorder={canReorder}
          menuOpen={rowMenu !== null && rowMenu.row.code === code && rowMenu.row.groupId === section.group.id}
          swipeOpen={swipedRow === key}
          onSwipeOpen={setSwipedRow}
          dropBefore={dropBeforeKey === key}
          dragging={dragged !== null && dragged.code === code && dragged.groupId === section.group.id}
          onOpenStock={onOpenStock}
          onMoveRow={moveRow}
          onOpenMenu={openRowMenu}
          onPointerDragStart={startPointerDrag}
        />
      );
    });
  };

  const slicePadding = (paddingTop: number, paddingBottom: number) =>
    paddingTop > 0 || paddingBottom > 0 ? { paddingTop, paddingBottom } : undefined;

  const tableRows = useMemo(
    () => flatSymbols.slice(tablePlan.start, tablePlan.end),
    [flatSymbols, tablePlan.start, tablePlan.end],
  );

  return (
    <section
      aria-label={active ? "관심종목" : undefined}
      data-phone-screen="watch"
      data-watch-view={viewMode}
      data-rendered-rows={renderedRowCount}
      data-leased-count={liveActive ? leasedSymbols.length : 0}
      className="phone-shell-screen phone-watch-screen"
    >
      <PhoneWatchHeader
        list={list}
        lists={lists}
        totalSymbolCount={totalSymbolCount}
        editing={editing}
        onSelectList={(id) => usePhoneShellStore.getState().setWatchListId(id)}
        onToggleEditing={() => {
          setViewMode("list");
          setEditing((prev) => {
            if (!prev) setSort({ key: "manual", direction: "asc" });
            return !prev;
          });
        }}
        onOpenSearch={onOpenSearch}
      />

      <PhoneWatchToolbar
        viewMode={viewMode}
        onViewModeChange={(next) => {
          setViewMode(next);
          if (next !== "list") setSwipedRow(null);
        }}
        sort={sort}
        onSortChange={setSort}
      />

      {cap !== null && totalSymbolCount > cap && (
        <div role="status" data-testid="watchlist-over-cap" className="flex-none border-b border-line-subtle bg-[var(--warning-soft)] px-3 py-1 text-xs text-warning">
          {watchlistOverCapNotice(cap)}
        </div>
      )}

      {offline && <div className="phone-watch-offline">저장된 목록 · 시세 없음</div>}

      {list.symbols.length === 0 ? (
        <div ref={listScrollerRef} className="phone-watch-scroll">
          <EmptyState kind="none" title="관심종목이 없습니다">
            <p>관심 있는 종목을 담아 흐름을 한눈에 볼 수 있습니다</p>
            <button type="button" className="btn-primary phone-watch-empty-cta" onClick={openPutSearch}>
              종목 넣기
            </button>
            <div className="phone-watch-packs" role="group" aria-label="관심종목 묶음 넣기">
              {WATCH_PACKS.map((pack) => (
                <button
                  key={pack.id}
                  type="button"
                  data-watch-pack={pack.id}
                  className="phone-watch-pack-btn"
                  onClick={() => applyWatchPackToList(list.id, pack)}
                >
                  {`+ ${pack.name} ${pack.codes.length}`}
                </button>
              ))}
            </div>
          </EmptyState>
        </div>
      ) : viewMode === "table" ? (
        <PhoneWatchTableView
          rows={tableRows}
          allSymbols={flatSymbols}
          density={density}
          activeSymbol={symbol}
          sort={sort}
          paddingTop={tablePlan.paddingTop}
          paddingBottom={tablePlan.paddingBottom}
          scrollRef={scrollRef}
          onScrollMetrics={handleTableScrollMetrics}
          onSortChange={setSort}
          onOpenStock={onOpenStock}
        />
      ) : viewMode === "map" ? (
        <PhoneWatchMapView
          codes={flatSymbols}
          totalUniqueCount={flatSymbols.length}
          allSymbols={flatSymbols}
          scrollRef={scrollRef}
          onOpenStock={onOpenStock}
        />
      ) : (
        <>
          {!editing && (
            <ColHead data-surface="phone" aria-hidden="true" className="phone-watch-colhead">
              <span className="phone-watch-colhead-name">종목</span>
              <span className="phone-watch-colhead-spark">오늘</span>
              <span className="phone-watch-colhead-price">현재가 · 등락</span>
              <span className="phone-watch-colhead-consensus">합의</span>
            </ColHead>
          )}
          <div
            ref={listScrollerRef}
            tabIndex={-1}
            role={sortedSections.length > 1 ? "group" : undefined}
            aria-label={sortedSections.length > 1 ? WATCHLIST_TITLE : undefined}
            className="phone-watch-scroll"
            onScroll={() => {
              if (swipedRowRef.current !== null) setSwipedRow(null);
              measureListViewport();
            }}
          >
          {sortedSections.map((section, index) => {
            const { group } = section;
            const slice = listPlan.slices[index]!;
            const head = heads[index]!;
            const isCollapsed = collapsed.includes(group.id);
            const panelId = `${panelPrefix}-${group.id}`;
            return (
              <div key={group.id} data-watch-group={group.id} className="phone-watch-group">
                {head !== "none" && (
                  <PhoneWatchMemoRow
                    group={group}
                    head={head}
                    collapsed={isCollapsed}
                    editing={editingMemo === group.id}
                    panelId={panelId}
                    onEdit={() => setEditingMemo(group.id)}
                    onMenu={(x, y, trigger) => openSpotMenu(group.id, x, y, trigger)}
                    onRemove={() => eraseMemo(list, at, group)}
                    onStep={(step) => stepMemo(list, at, collapsed, group, step)}
                  />
                )}
                {!isCollapsed && section.symbols.length > 0 && (
                  <ul
                    id={panelId}
                    aria-label={group.name || WATCHLIST_TITLE}
                    style={slicePadding(slice.paddingTop, slice.paddingBottom)}
                  >
                    {renderSectionRows(section, slice.start, slice.end)}
                  </ul>
                )}
              </div>
            );
          })}
          <div
            data-watch-floor=""
            className="phone-watch-floor"
            onContextMenu={(event) => {
              event.preventDefault();
              openSpotMenu(null, event.clientX, event.clientY, listScrollerRef.current);
            }}
            {...floorPress}
          />
          </div>
        </>
      )}

      {rowMenu && (
        <PhoneWatchRowMenu
          list={list}
          listSymbols={flatSymbols}
          menu={rowMenu}
          at={at}
          canArrange={canReorder}
          root={listScrollerRef}
          focusTarget={menuFocusRef}
          onOpenStock={onOpenStock}
          onMoveRow={moveRow}
          onEditMemo={setEditingMemo}
          onClose={closeRowMenu}
        />
      )}
      {spotMenu && (
        <WatchSpotMenu
          list={list}
          memo={groupOf(spotMenu.memoId)}
          at={at}
          x={spotMenu.x}
          y={spotMenu.y}
          root={listScrollerRef}
          focusTarget={menuFocusRef}
          className="fixed"
          onEdit={setEditingMemo}
          onClose={() => setSpotMenu(null)}
        />
      )}
      {editedMemo && (
        <MemoEditor
          key={editedMemo.id}
          listId={list.id}
          group={editedMemo}
          root={listScrollerRef}
          onRemove={() => {
            eraseMemo(list, at, editedMemo);
            setEditingMemo(null);
          }}
          onClose={closeEditor}
        />
      )}
    </section>
  );
}
