import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { allWatchlistSymbols, dropRow, type DropTarget, rowExists, rowKey, type RowStep, type WatchRowRef, type WatchSection, watchSections, WATCHLIST_TITLE } from "../../lib/watchlist";
import { WATCH_PACKS } from "../../lib/watchPacks";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { watchMicroBook } from "../../stores/watchMicro";
import { resolveList, useWatchlists } from "../../stores/watchlist";
import { BookIcon, HeatmapIcon, ListIcon, PenIcon } from "../../ui/icons";
import { watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import {
  isPhoneWatchTabId,
  PhoneBottomBar,
  type PhoneBottomBarItems,
  PhoneHeaderPortal,
  type PhoneScreenProps,
  type PhoneWatchTabId,
  usePhoneShellStore,
} from "../phone-shell";
import { EmptyState, PHONE_DENSITY_HEIGHT, PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { MemoEditor } from "../watch/MemoEditor";
import { useWatchWindowLease } from "../watch/watchLease";
import { applyWatchPackToList, dropVacantMemo, dropWatchRow, eraseMemo, reorderWatchRow, stepMemo, stepWatchRow } from "../watch/watchlistEdits";
import { WatchSpotMenu, type WatchSpotMenuState } from "../watch/WatchSpotMenu";
import { memoHeadsOf, sameSymbols, WATCH_FIRST_PAINT_HEIGHT, WATCH_PHONE_BLANK_HEIGHT, WATCH_PHONE_MEMO_HEIGHT } from "../watch/watchVirtual";
import {
  type PhoneWatchSortState,
  planPhoneWatchList,
  planPhoneWatchTable,
  sortSectionSymbols,
  type WatchSortSnapshot,
} from "./model";
import { PhoneWatchHeaderActions, PhoneWatchListPicker, putGroupForPhoneList } from "./PhoneWatchHeader";
import { PhoneWatchMapView } from "./PhoneWatchMapView";
import { PhoneWatchMemoRow } from "./PhoneWatchMemoRow";
import { PhoneWatchPulse } from "./PhoneWatchPulse";
import { PhoneWatchRow } from "./PhoneWatchRow";
import { PhoneWatchRowMenu, type PhoneWatchRowMenuState } from "./PhoneWatchRowMenu";
import { PhoneWatchSettingsSheet } from "./PhoneWatchSettingsSheet";
import { PhoneWatchTableView } from "./PhoneWatchTableView";
import { LONG_PRESS_MOVE_PX, useLongPress } from "./useLongPress";
import "./phoneWatch.css";

const MANUAL_SORT: PhoneWatchSortState = { key: "manual", direction: "asc" };

const WATCH_BOTTOM_TABS = [
  { id: "list", label: "목록", icon: <ListIcon size={20} /> },
  { id: "table", label: "표", icon: <BookIcon size={20} /> },
  { id: "map", label: "지도", icon: <HeatmapIcon size={20} /> },
  { id: "edit", label: "편집", icon: <PenIcon size={20} /> },
] as const satisfies PhoneBottomBarItems<PhoneWatchTabId>;

export default function PhoneWatchScreen(props: PhoneScreenProps) {
  const { active, liveActive, scrollRef, symbol, section, onOpenStock, onSetSection } = props;
  const lists = useWatchlists();
  const watchListId = usePhoneShellStore((s) => s.watchListId);
  const activeTab = usePhoneShellStore((s) => s.watchTab);
  const setWatchTab = usePhoneShellStore((s) => s.setWatchTab);
  const list = resolveList(lists, watchListId);
  const totalSymbolCount = useMemo(() => allWatchlistSymbols(lists).size, [lists]);
  const queryClient = useQueryClient();
  const density = usePhoneShellStore((s) => s.density);
  const rowHeight = PHONE_DENSITY_HEIGHT[density];
  const offline = useBeforeConnect() !== null;
  const cap = useWatchlistSymbolCap();

  const [sort, setSort] = useState<PhoneWatchSortState>(MANUAL_SORT);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const pulseRef = useRef<HTMLElement>(null);
  const swipedRowRef = useRef<string | null>(null);
  swipedRowRef.current = swipedRow;
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const settingsButtonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef(list);
  listRef.current = list;

  const editing = activeTab === "edit";
  const isListTab = activeTab === "list" || editing;
  const effectiveSort = editing ? MANUAL_SORT : sort;

  const appliedSectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!active) {
      if (section !== appliedSectionRef.current) {
        appliedSectionRef.current = section;
      }
      return;
    }
    if (section === appliedSectionRef.current) return;
    appliedSectionRef.current = section;
    if (isPhoneWatchTabId(section)) {
      if (section === "edit") setSort(MANUAL_SORT);
      setWatchTab(section);
    }
  }, [active, section, setWatchTab]);

  const wasActiveRef = useRef(active);
  useEffect(() => {
    if (wasActiveRef.current && !active) {
      if (usePhoneShellStore.getState().watchTab === "edit") {
        usePhoneShellStore.getState().setWatchTab("list");
      }
      setSettingsOpen(false);
      setEditingMemo(null);
      setSpotMenu(null);
      setSwipedRow(null);
      setRowMenu(null);
      setDragged(null);
      setDropBeforeKey(null);
    }
    wasActiveRef.current = active;
  }, [active]);

  const prevListIdRef = useRef(list.id);
  useEffect(() => {
    if (prevListIdRef.current === list.id) return;
    prevListIdRef.current = list.id;
    dragCleanupRef.current?.();
    if (usePhoneShellStore.getState().watchTab === "edit") {
      usePhoneShellStore.getState().setWatchTab("list");
    }
    setEditingMemo(null);
    setSpotMenu(null);
    setSwipedRow(null);
    setRowMenu(null);
    setDragged(null);
    setDropBeforeKey(null);
  }, [list.id]);

  useEffect(() => {
    if (editing) {
      setSwipedRow(null);
      setSettingsOpen(false);
    }
  }, [editing]);

  useEffect(() => {
    if (rowMenu && !rowExists(list, rowMenu.row)) {
      setRowMenu(null);
    }
  }, [list, rowMenu]);

  const handleSelectTab = useCallback(
    (next: PhoneWatchTabId) => {
      if (next === "edit") {
        setSort(MANUAL_SORT);
        setSettingsOpen(false);
      }
      if (next !== "list") {
        setSwipedRow(null);
      }
      setWatchTab(next);
      if (next !== "edit") {
        appliedSectionRef.current = next;
        onSetSection(next);
      }
    },
    [setWatchTab, onSetSection],
  );

  const closeSettings = useCallback((restoreFocus: boolean) => {
    setSettingsOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => settingsButtonRef.current?.focus());
    }
  }, []);

  const baseSections = useMemo(() => watchSections(list), [list]);
  const heads = useMemo(() => memoHeadsOf(baseSections, editingMemo), [baseSections, editingMemo]);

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
    if (effectiveSort.key === "manual" || list.symbols.length === 0) return;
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
    if (effectiveSort.key === "name") {
      unsubs.push(queryClient.getQueryCache().subscribe(refresh));
    } else if (effectiveSort.key === "program" || effectiveSort.key === "whale") {
      for (const code of list.symbols) unsubs.push(watchMicroBook.subscribe(code, refresh));
    } else {
      for (const code of list.symbols) unsubs.push(quoteBook.subscribe(code, refresh));
    }
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      for (const unsub of unsubs) unsub();
    };
  }, [effectiveSort.key, list.symbols, queryClient, collectSnapshots]);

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
    if (effectiveSort.key === "manual") return baseSections;
    return baseSections.map((sec) => ({
      group: sec.group,
      symbols: sortSectionSymbols(sec.symbols, effectiveSort, snapshotOf),
    }));
  }, [baseSections, effectiveSort, snapshotOf]);

  const flatSymbols = useMemo<readonly SymbolCode[]>(() => {
    const seen = new Set<SymbolCode>();
    const ordered: SymbolCode[] = [];
    for (const sec of baseSections) {
      for (const code of sec.symbols) {
        if (!seen.has(code)) {
          seen.add(code);
          ordered.push(code);
        }
      }
    }
    return effectiveSort.key === "manual"
      ? ordered
      : sortSectionSymbols(ordered, effectiveSort, snapshotOf);
  }, [baseSections, effectiveSort, snapshotOf]);

  const measureListViewport = useCallback(() => {
    const box = listScrollerRef.current;
    if (!box) return;
    const rawTop = Math.max(0, box.scrollTop - (pulseRef.current?.offsetHeight ?? 0));
    const snappedTop = Math.floor(rawTop / rowHeight) * rowHeight;
    const height = box.clientHeight > 0 ? box.clientHeight : WATCH_FIRST_PAINT_HEIGHT;
    setListViewport((prev) => (prev.top === snappedTop && prev.height === height ? prev : { top: snappedTop, height }));
  }, [rowHeight]);

  const hasSymbols = list.symbols.length > 0;

  useLayoutEffect(() => {
    if (!isListTab || !hasSymbols) return;
    const box = listScrollerRef.current;
    if (!box) return;
    scrollRef.current = box;
    measureListViewport();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureListViewport);
    observer.observe(box);
    return () => observer.disconnect();
  }, [isListTab, hasSymbols, measureListViewport, scrollRef]);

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
        rowHeight,
        memoHeight: WATCH_PHONE_MEMO_HEIGHT,
        blankHeight: WATCH_PHONE_BLANK_HEIGHT,
        scrollTop: listViewport.top,
        viewportHeight: listViewport.height,
      }),
    [sortedSections, heads, rowHeight, listViewport.top, listViewport.height],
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
    if (isListTab) return listPlan.leasedSymbols;
    if (activeTab === "table") return flatSymbols.slice(tablePlan.visibleStart, tablePlan.visibleEnd);
    return flatSymbols.slice(0, PHONE_MAX_QUOTE_SUBSCRIPTIONS);
  }, [list.symbols.length, isListTab, activeTab, listPlan.leasedSymbols, flatSymbols, tablePlan.visibleStart, tablePlan.visibleEnd]);

  const stableLeasedRef = useRef<readonly SymbolCode[]>(rawLeased);
  if (!sameSymbols(stableLeasedRef.current, rawLeased)) {
    stableLeasedRef.current = rawLeased;
  }
  const leasedSymbols = stableLeasedRef.current;

  const renderedRowCount =
    list.symbols.length === 0
      ? 0
      : isListTab
        ? listPlan.renderedRowCount
        : activeTab === "table"
          ? tablePlan.renderedRowCount
          : Math.min(flatSymbols.length, PHONE_MAX_QUOTE_SUBSCRIPTIONS);

  const needsMicro = activeTab === "list" || activeTab === "table";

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
    const moved = stepWatchRow(listRef.current, row, step);
    if (moved !== null) setFocusRow(moved);
  }, []);

  const openSpotMenu = (memoId: string | null, x: number, y: number, trigger: HTMLElement | null) => {
    menuFocusRef.current = trigger;
    setSpotMenu({ memoId, cell: 0, x, y });
  };
  const floorPress = useLongPress((x, y) => openSpotMenu(null, x, y, listScrollerRef.current));
  const groupOf = (id: string | null | undefined) => list.groups.find((group) => group.id === id) ?? null;
  const editedMemo = groupOf(editingMemo);
  const closeEditor = () => {
    if (editingMemo !== null) dropVacantMemo(list, editingMemo);
    setEditingMemo(null);
  };

  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    dragCleanupRef.current?.();
  }, []);

  const startPointerDrag = useCallback((pointerId: number, initialY: number, row: WatchRowRef, name: string, onHoldRelease?: () => void) => {
    dragCleanupRef.current?.();
    setSwipedRow(null);
    setDragged(row);
    setDropBeforeKey(null);
    let raf: number | null = null;
    let lastY = initialY;
    let moved = false;
    let targetHit: DropTarget | null = null;

    const updateTarget = () => {
      raf = null;
      const box = listScrollerRef.current;
      if (!box) return;
      const items = box.querySelectorAll<HTMLLIElement>("li[data-row]");
      let hit: DropTarget | null = null;
      for (const item of items) {
        const rect = item.getBoundingClientRect();
        if (lastY >= rect.top && lastY <= rect.bottom) {
          const code = item.dataset.code;
          const groupId = item.dataset.groupId;
          if (code && groupId) {
            hit = { groupId, before: code };
          }
          break;
        }
      }
      targetHit = hit;
      if (!hit || hit.before === null) {
        setDropBeforeKey(null);
        return;
      }
      const currentList = listRef.current;
      if (row.groupId !== hit.groupId && "refusal" in dropRow(currentList, row, hit, "move")) {
        setDropBeforeKey(null);
        return;
      }
      setDropBeforeKey(rowKey({ code: hit.before, groupId: hit.groupId }));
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
        const listId = listRef.current.id;
        if (row.groupId === targetHit.groupId) {
          reorderWatchRow(listId, row, targetHit.before);
        } else {
          dropWatchRow(listId, row, listId, targetHit, "move", name);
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

  const openPutSearch = useCallback(() => {
    const current = listRef.current;
    useSelectionStore.getState().openSearch("watch", {
      listId: current.id,
      groupId: putGroupForPhoneList(current),
    });
  }, []);

  const canReorder = effectiveSort.key === "manual";

  const renderSectionRows = (sec: WatchSection, start: number, end: number) => {
    const visibleCodes = sec.symbols.slice(start, end);
    return visibleCodes.map((code, offset) => {
      const index = start + offset;
      const key = rowKey({ code, groupId: sec.group.id });
      return (
        <PhoneWatchRow
          key={key}
          list={list}
          listSymbols={flatSymbols}
          code={code}
          groupId={sec.group.id}
          index={index}
          rowHeight={rowHeight}
          activeSymbol={symbol}
          editing={editing}
          canReorder={canReorder}
          menuOpen={rowMenu !== null && rowMenu.row.code === code && rowMenu.row.groupId === sec.group.id}
          swipeOpen={swipedRow === key}
          onSwipeOpen={setSwipedRow}
          dropBefore={dropBeforeKey === key}
          dragging={dragged !== null && dragged.code === code && dragged.groupId === sec.group.id}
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
      data-watch-view={activeTab}
      data-density={density}
      data-rendered-rows={renderedRowCount}
      data-leased-count={liveActive ? leasedSymbols.length : 0}
      className="phone-shell-screen phone-watch-screen"
    >
      <PhoneHeaderPortal
        owner="watch"
        active={active}
        titleSlot={
          <PhoneWatchListPicker
            list={list}
            lists={lists}
            onSelectList={(id) => usePhoneShellStore.getState().setWatchListId(id)}
          />
        }
        actions={
          <PhoneWatchHeaderActions
            editing={editing}
            sort={effectiveSort}
            onSortChange={setSort}
            onOpenPutSearch={openPutSearch}
            settingsOpen={settingsOpen}
            settingsButtonRef={settingsButtonRef}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        }
      />

      {cap !== null && totalSymbolCount > cap && (
        <div role="status" data-testid="watchlist-over-cap" className="phone-watch-over-cap">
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
      ) : activeTab === "table" ? (
        <PhoneWatchTableView
          rows={tableRows}
          allSymbols={flatSymbols}
          density={density}
          activeSymbol={symbol}
          sort={effectiveSort}
          paddingTop={tablePlan.paddingTop}
          paddingBottom={tablePlan.paddingBottom}
          scrollRef={scrollRef}
          onScrollMetrics={handleTableScrollMetrics}
          onSortChange={setSort}
          onOpenStock={onOpenStock}
        />
      ) : activeTab === "map" ? (
        <PhoneWatchMapView
          codes={flatSymbols}
          totalUniqueCount={flatSymbols.length}
          allSymbols={flatSymbols}
          scrollRef={scrollRef}
          onOpenStock={onOpenStock}
        />
      ) : (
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
          {!editing && list.symbols.length > 1 && <PhoneWatchPulse codes={list.symbols} liveActive={liveActive} boxRef={pulseRef} />}
          {sortedSections.map((sec, index) => {
            const { group } = sec;
            const slice = listPlan.slices[index]!;
            const head = heads[index]!;
            return (
              <div key={group.id} data-watch-group={group.id} className="phone-watch-group">
                {head !== "none" && (
                  <PhoneWatchMemoRow
                    group={group}
                    head={head}
                    editing={editingMemo === group.id}
                    onEdit={() => setEditingMemo(group.id)}
                    onMenu={(x, y, trigger) => openSpotMenu(group.id, x, y, trigger)}
                    onRemove={() => eraseMemo(list, group)}
                    onStep={(step) => stepMemo(list, group, step)}
                  />
                )}
                {sec.symbols.length > 0 && (
                  <ul
                    aria-label={group.name || WATCHLIST_TITLE}
                    style={slicePadding(slice.paddingTop, slice.paddingBottom)}
                  >
                    {renderSectionRows(sec, slice.start, slice.end)}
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
      )}

      <PhoneBottomBar
        label="관심종목 하단 메뉴"
        items={WATCH_BOTTOM_TABS}
        activeId={activeTab}
        onSelect={handleSelectTab}
      />

      <PhoneWatchSettingsSheet
        open={settingsOpen}
        totalSymbolCount={totalSymbolCount}
        onClose={closeSettings}
      />

      {rowMenu && (
        <PhoneWatchRowMenu
          list={list}
          listSymbols={flatSymbols}
          menu={rowMenu}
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
            eraseMemo(list, editedMemo);
            setEditingMemo(null);
          }}
          onClose={closeEditor}
        />
      )}
    </section>
  );
}
