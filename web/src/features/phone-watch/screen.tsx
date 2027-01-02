import { useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { allWatchlistSymbols, dropRow, type DropTarget, rowExists, rowKey, type RowStep, type WatchRowRef, type WatchSection, watchSections } from "../../lib/watchlist";
import { WATCH_PACKS } from "../../lib/watchPacks";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { watchMicroBook } from "../../stores/watchMicro";
import { resolveList, useWatchlists } from "../../stores/watchlist";
import { watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import {
  isPhoneWatchTabId,
  PhoneHeaderPortal,
  type PhoneScreenProps,
  type PhoneWatchTabId,
  usePhoneShellStore,
  usePhoneViews,
} from "../phone-shell";
import { EmptyState, PHONE_DENSITY_HEIGHT, PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { MemoEditor } from "../watch/MemoEditor";
import { useWatchlistUnread, WatchlistUnread } from "../watch/WatchlistUnread";
import { useWatchWindowLease } from "../watch/watchLease";
import { applyWatchPackToList, dropVacantMemo, dropWatchRow, eraseMemo, reorderWatchRow, stepMemo, stepWatchRow } from "../watch/watchlistEdits";
import { WatchSpotMenu, type WatchSpotMenuState } from "../watch/WatchSpotMenu";
import { memoHeadsOf, sameSymbols, WATCH_FIRST_PAINT_HEIGHT } from "../watch/watchVirtual";
import {
  type PhoneWatchSortState,
  planPhoneWatchTable,
  sortSectionSymbols,
  type WatchSortSnapshot,
} from "./model";
import { PhoneWatchCount } from "./PhoneWatchCount";
import { PhoneWatchHeaderActions, putGroupForPhoneList } from "./PhoneWatchHeader";
import { PhoneWatchMemoRow } from "./PhoneWatchMemoRow";
import { PhoneWatchRowMenu, type PhoneWatchRowMenuState } from "./PhoneWatchRowMenu";
import { type PhoneWatchItem, PhoneWatchTable, phoneWatchNameWidth } from "./PhoneWatchTable";
import { LONG_PRESS_MOVE_PX, useLongPress } from "./useLongPress";
import { type PressedRow, useRowPress } from "./useRowPress";
import "./phoneWatch.css";

const MANUAL_SORT: PhoneWatchSortState = { key: "manual", direction: "asc" };

export default function PhoneWatchScreen(props: PhoneScreenProps) {
  const { active, liveActive, scrollRef, symbol, section, onOpenStock, onSetSection } = props;
  const lists = useWatchlists();
  const watchListId = usePhoneShellStore((s) => s.watchListId);
  const activeTab = usePhoneShellStore((s) => s.watchTab);
  const setWatchTab = usePhoneShellStore((s) => s.setWatchTab);
  const list = resolveList(lists, watchListId);
  const totalSymbolCount = useMemo(() => allWatchlistSymbols(lists).size, [lists]);
  const queryClient = useQueryClient();
  const rowHeight = PHONE_DENSITY_HEIGHT.compact;
  const idBase = useId();
  const offline = useBeforeConnect() !== null;
  const unread = useWatchlistUnread();
  const cap = useWatchlistSymbolCap();
  usePhoneViews({
    label: "관심 목록",
    items: lists.map((candidate) => ({ id: candidate.id, label: candidate.name })),
    activeId: list.id,
    onSelect: (id) => usePhoneShellStore.getState().setWatchListId(id),
  });

  const [sort, setSort] = useState<PhoneWatchSortState>(MANUAL_SORT);
  const [editingMemo, setEditingMemo] = useState<string | null>(null);
  const [spotMenu, setSpotMenu] = useState<WatchSpotMenuState | null>(null);
  const [rowMenu, setRowMenu] = useState<PhoneWatchRowMenuState | null>(null);
  const [focusRow, setFocusRow] = useState<WatchRowRef | null>(null);
  const [dragged, setDragged] = useState<WatchRowRef | null>(null);
  const [dropBeforeKey, setDropBeforeKey] = useState<string | null>(null);
  const [sortSnapshots, setSortSnapshots] = useState<ReadonlyMap<SymbolCode, WatchSortSnapshot>>(() => new Map());
  const [listViewport, setListViewport] = useState<{ top: number; height: number }>({
    top: 0,
    height: WATCH_FIRST_PAINT_HEIGHT,
  });
  const [boxWidth, setBoxWidth] = useState(0);

  const listScrollerRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLDivElement>(null);
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const listRef = useRef(list);
  listRef.current = list;

  const editing = activeTab === "edit";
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
      setEditingMemo(null);
      setSpotMenu(null);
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
    setRowMenu(null);
    setDragged(null);
    setDropBeforeKey(null);
  }, [list.id]);

  useEffect(() => {
    if (rowMenu && !rowExists(list, rowMenu.row)) {
      setRowMenu(null);
    }
  }, [list, rowMenu]);

  const handleSelectTab = useCallback(
    (next: PhoneWatchTabId) => {
      if (next === "edit") {
        setSort(MANUAL_SORT);
      }
      setWatchTab(next);
      if (next !== "edit") {
        appliedSectionRef.current = next;
        onSetSection(next);
      }
    },
    [setWatchTab, onSetSection],
  );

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
    const rawTop = Math.max(0, box.scrollTop - (countRef.current?.offsetHeight ?? 0));
    const snappedTop = Math.floor(rawTop / rowHeight) * rowHeight;
    const height = box.clientHeight > 0 ? box.clientHeight : WATCH_FIRST_PAINT_HEIGHT;
    setListViewport((prev) => (prev.top === snappedTop && prev.height === height ? prev : { top: snappedTop, height }));
    setBoxWidth(box.clientWidth);
  }, [rowHeight]);

  const hasSymbols = list.symbols.length > 0;

  useLayoutEffect(() => {
    if (!hasSymbols) return;
    const box = listScrollerRef.current;
    if (!box) return;
    scrollRef.current = box;
    measureListViewport();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureListViewport);
    observer.observe(box);
    return () => observer.disconnect();
  }, [hasSymbols, measureListViewport, scrollRef]);

  const items = useMemo<readonly PhoneWatchItem[]>(() => {
    let position = 0;
    return sortedSections.flatMap(({ group, symbols }, at) => [
      ...(heads[at] === "none" ? [] : [{ kind: "memo", group } as const]),
      ...symbols.map((code) => ({ kind: "symbol", code, groupId: group.id, index: position++ }) as const),
    ]);
  }, [sortedSections, heads]);

  const plan = useMemo(
    () =>
      planPhoneWatchTable({
        totalCount: items.length,
        rowHeight,
        scrollTop: listViewport.top,
        viewportHeight: listViewport.height,
      }),
    [items.length, rowHeight, listViewport.top, listViewport.height],
  );
  const renderedItems = useMemo(() => items.slice(plan.start, plan.end), [items, plan.start, plan.end]);

  const rawLeased = useMemo<readonly SymbolCode[]>(() => {
    const visible = items.slice(plan.visibleStart, plan.visibleEnd).flatMap((item) => (item.kind === "symbol" ? [item.code] : []));
    return [...new Set(visible)].slice(0, PHONE_MAX_QUOTE_SUBSCRIPTIONS);
  }, [items, plan.visibleStart, plan.visibleEnd]);

  const stableLeasedRef = useRef<readonly SymbolCode[]>(rawLeased);
  if (!sameSymbols(stableLeasedRef.current, rawLeased)) {
    stableLeasedRef.current = rawLeased;
  }
  const leasedSymbols = stableLeasedRef.current;

  const renderedRowCount = renderedItems.filter((item) => item.kind === "symbol").length;

  useWatchWindowLease(liveActive, leasedSymbols, !editing);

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
      const items = box.querySelectorAll<HTMLTableRowElement>("tr[data-code]");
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

  const press = useRowPress({
    enabled: !editing,
    onHold: ({ row, name, main }: PressedRow, pointerId, x, y) => {
      const openMenu = () => {
        main.focus();
        openRowMenu(row, name, x, y, main);
      };
      if (canReorder) startPointerDrag(pointerId, y, row, name, openMenu);
      else openMenu();
    },
    onMenu: ({ row, name, main }: PressedRow, x, y) => {
      main.focus();
      openRowMenu(row, name, x, y, main);
    },
  });

  const renderMemo = useCallback(
    (group: WatchGroup) => (
      <div data-watch-group={group.id} className="phone-watch-memo-cell">
        <PhoneWatchMemoRow
          group={group}
          editing={editingMemo === group.id}
          onEdit={() => setEditingMemo(group.id)}
          onMenu={(x, y, trigger) => {
            menuFocusRef.current = trigger;
            setSpotMenu({ memoId: group.id, cell: 0, x, y });
          }}
          onRemove={() => eraseMemo(listRef.current, group)}
          onStep={(step) => stepMemo(listRef.current, group, step)}
        />
      </div>
    ),
    [editingMemo],
  );

  return (
    <section
      aria-label={active ? "관심종목" : undefined}
      data-phone-screen="watch"
      data-watch-view={activeTab}
      data-density="compact"
      data-rendered-rows={renderedRowCount}
      data-leased-count={liveActive ? leasedSymbols.length : 0}
      className="phone-shell-screen phone-watch-screen"
    >
      <PhoneHeaderPortal
        owner="watch"
        active={active}
        actions={
          <PhoneWatchHeaderActions
            editing={editing}
            onEdit={() => handleSelectTab("edit")}
            onEndEdit={() => handleSelectTab("list")}
            sort={effectiveSort}
            onSortChange={setSort}
            onOpenPutSearch={openPutSearch}
            totalSymbolCount={totalSymbolCount}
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
          {unread ? (
            <WatchlistUnread />
          ) : (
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
          )}
        </div>
      ) : (
        <div
          ref={listScrollerRef}
          tabIndex={-1}
          className="phone-watch-scroll"
          style={{ "--pw-box": boxWidth > 0 ? `${boxWidth}px` : "100%" } as CSSProperties}
          onScroll={measureListViewport}
          {...press}
        >
          {!editing && <PhoneWatchCount codes={list.symbols} liveActive={liveActive} boxRef={countRef} />}
          <PhoneWatchTable
            items={renderedItems}
            idBase={idBase}
            list={list}
            listSymbols={flatSymbols}
            activeSymbol={symbol}
            editing={editing}
            menuRowKey={rowMenu === null ? null : rowKey(rowMenu.row)}
            dropBeforeKey={dropBeforeKey}
            draggedKey={dragged === null ? null : rowKey(dragged)}
            nameWidth={phoneWatchNameWidth(boxWidth)}
            sort={effectiveSort}
            paddingTop={plan.paddingTop}
            paddingBottom={plan.paddingBottom}
            onSortChange={setSort}
            renderMemo={renderMemo}
            onOpenStock={onOpenStock}
            onMoveRow={moveRow}
            onOpenMenu={openRowMenu}
            onPointerDragStart={startPointerDrag}
          />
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
