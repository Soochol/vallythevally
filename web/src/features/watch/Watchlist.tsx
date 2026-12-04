import { EmptyState } from "../overlay/State";
import { confirmAction } from "../overlay/Confirm";
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import {
  rowExists,
  rowKey,
  type WatchRowRef,
  isMicroWatchColumn,
  MAX_WATCH_GROUPS,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  nameProblem,
  nextListName,
  ungrouped,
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
import { useDensity, useUiStore } from "../../stores/ui";
import { chooseWatchlist, useWatchlistStore, useWindowWatchlist } from "../../stores/watchlist";
import { useWindowVisible } from "../workspace/windowVisibility";
import { ChevronIcon, CloseIcon, CopyIcon, PlusIcon } from "../icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { Kbd } from "../ui/Kbd";
import { LIST_HEAD, ListHead } from "../list/ListHead";
import { LIST_COLUMN_GAP } from "../list/listRow";
import { columnTemplate, type WatchVariant } from "./columns";
import { GroupHead, UngroupedHead } from "./GroupHead";
import { type GroupNaming, startGroup } from "./groupActions";
import { sendSymbolsToNewWatchGroup, sendSymbolsToWatchGroup } from "./membershipActions";
import { WATCH_PACKS } from "./packs";
import { WatchColumnPicker } from "./WatchColumnPicker";
import { WatchRow, WatchRowMenu, type WatchRowMenuState } from "./WatchRow";
import { type NewGroupSlotOver, type NewGroupSlotProps, useWatchDrag } from "./useWatchDrag";
import {
  type ColumnPlan,
  type FlowCell,
  flowColumnTailGroupId,
  planWatchColumns,
  planWatchFlow,
  WATCH_LEASE_CAP,
  type WatchColumnCount,
} from "./watchColumns";
import { createActiveRowStore, createRowPreviewStore, createRowSelectionStore, syncWatchActiveRows, useWatchKeys, watchActiveTarget } from "./watchKeys";
import { useWatchWindowLease } from "./watchLease";
import { setWindowWatchColumns, useWindowWatchView } from "./watchView";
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
import { useBeforeConnect } from "../status/beforeConnect";

const GROUPED_INDENT = 20;
const NO_COLUMNS: readonly WatchColumn[] = [];
const COLUMN_CHOICES: readonly { readonly value: WatchColumnCount; readonly label: string }[] = [
  { value: 1, label: "1열" },
  { value: 2, label: "2열" },
  { value: 3, label: "3열" },
  { value: 4, label: "4열" },
  { value: "auto", label: "자동" },
];

const NEW_GROUP_SLOT = "flex h-[34px] w-full items-center gap-1.5 rounded-m px-2.5 text-s text-text-2 hover:bg-[var(--hover)] hover:text-text disabled:cursor-not-allowed disabled:text-text-3 disabled:hover:bg-transparent disabled:hover:text-text-3 phone:h-11";
const NEW_GROUP_SLOT_REST = "border border-dashed border-[var(--line-strong)]";
const NEW_GROUP_SLOT_OVER = "border border-[var(--accent)] bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent";
const NEW_GROUP_SLOT_VERB: Record<NewGroupSlotOver, string> = { move: "옮김", copy: "복사", add: "추가" };

const GROUP_SPACING = "[&:not(:first-child)]:mt-1.5";
const GROUP_DROP_ACTIVE = "rounded-s bg-[color-mix(in_srgb,var(--accent)_7%,transparent)] shadow-[inset_0_0_0_1px_var(--accent)]";
const LIST_DROP_ACTIVE = "bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] shadow-[inset_0_0_0_2px_var(--accent)]";

function sameColumnList(a: readonly WatchColumn[], b: readonly WatchColumn[]): boolean {
  return a.length === b.length && a.every((col, index) => col === b[index]);
}

function sameColumnPlan(a: ColumnPlan, b: ColumnPlan): boolean {
  return a.count === b.count && a.narrowed === b.narrowed && sameColumnList(a.shown, b.shown) && sameColumnList(a.hidden, b.hidden);
}

function useWatchColumnPlan(
  ref: RefObject<HTMLElement | null>,
  choice: WatchColumnCount,
  chosen: readonly WatchColumn[],
  rowFontPx: number,
): ColumnPlan {
  const fallback = useMemo<ColumnPlan>(
    () => ({ count: 1, columnWidth: 0, narrowed: false, shown: chosen, hidden: NO_COLUMNS }),
    [chosen],
  );
  const [plan, setPlan] = useState<ColumnPlan | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => {
      const width = element.clientWidth;
      const next = width > 0
        ? planWatchColumns({ width, choice, chosen, rowFontPx, variant: "desktop" })
        : { count: 1, columnWidth: 0, narrowed: false, shown: chosen, hidden: NO_COLUMNS };
      setPlan((now) => (now !== null && sameColumnPlan(now, next) ? now : next));
    };
    const observer = new ResizeObserver(read);
    observer.observe(element);
    read();
    return () => observer.disconnect();
  }, [ref, choice, chosen, rowFontPx]);
  return plan ?? fallback;
}

export function WatchPanel({ id }: { id: WindowId }) {
  const [naming, onNaming] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const chosen = useUiStore((s) => s.prefs.watchColumns);
  const rowFontPx = densitySpec(useDensity()).rowFontPx;
  const view = useWindowWatchView(id);
  const columnPlan = useWatchColumnPlan(scroller, view.columns, chosen, rowFontPx);
  return (
    <aside aria-label="관심종목" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WatchHead window={id} hidden={columnPlan.hidden} columnPlan={columnPlan} onNaming={onNaming} />
      <WatchList variant="desktop" sender={id} editing={false} naming={naming} onNaming={onNaming} columns={columnPlan.shown} columnCount={columnPlan.count} scrollerRef={scroller} />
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
      <WatchList variant="phone" sender={null} editing={editing} naming={naming} onNaming={onNaming} columns={editing ? NO_COLUMNS : chosen} columnCount={1} />
    </section>
  );
}

type Naming = { kind: "create" } | { kind: "rename"; id: string };

function putGroupIn(list: Watchlist): string | null {
  const target = useSelectionStore.getState().putTarget;
  return target?.listId === list.id ? target.groupId : null;
}

function WatchHead({ window, hidden, columnPlan, children, onNaming }: { window: WindowId | null; hidden: readonly WatchColumn[]; columnPlan?: ColumnPlan; children?: React.ReactNode; onNaming: GroupNaming["onNaming"] }) {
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
          <ListMenu window={window} list={list} hidden={hidden} columnPlan={columnPlan} onName={setNaming} onNaming={onNaming} />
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

function ListMenu({ window, list, hidden, columnPlan, onName, onNaming }: { window: WindowId | null; list: Watchlist; hidden: readonly WatchColumn[]; columnPlan?: ColumnPlan; onName(n: Naming): void; onNaming: GroupNaming["onNaming"] }) {
  const lists = useWatchlistStore((s) => s.lists);
  const columns = useUiStore((s) => s.prefs.watchColumns);
  const view = useWindowWatchView(window);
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
  const layoutItems: MenuItem[] = window !== null && columnPlan !== undefined
    ? [
      { kind: "separator" },
      { kind: "heading", label: "배치" },
      ...COLUMN_CHOICES.map((option): MenuItem => ({
        kind: "radio",
        label: option.label,
        value: `cols:${option.value}`,
        checked: view.columns === option.value,
        hint: option.value === "auto"
          ? (view.columns === "auto" ? `지금 ${columnPlan.count}열` : undefined)
          : view.columns === option.value && columnPlan.narrowed
            ? `좁아서 ${columnPlan.count}열`
            : undefined,
        onSelect: () => setWindowWatchColumns(window, option.value),
      })),
    ]
    : [];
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
    ...layoutItems,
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
  columnCount: number;
  scrollerRef?: RefObject<HTMLDivElement | null>;
}

function WatchList({ variant, sender, editing, naming, onNaming, columns, columnCount, scrollerRef }: WatchListProps) {
  const isFlow = variant === "desktop" && columnCount > 1;
  const list = useWindowWatchlist(sender);
  const panelPrefix = useId();
  const symbols = list.symbols;
  const collapsed = useUiStore((s) => s.prefs.collapsedWatchGroups);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const windowVisible = useWindowVisible();
  const onScreen = windowVisible && (variant === "desktop" ? desktop : !desktop);
  const [swipedRow, setSwipedRow] = useState<string | null>(null);
  const swipedRowRef = useRef<string | null>(null);
  swipedRowRef.current = swipedRow;
  useEffect(() => {
    if (editing) setSwipedRow(null);
  }, [editing]);
  const localScroller = useRef<HTMLDivElement>(null);
  const scroller = scrollerRef ?? localScroller;
  const [focusRow, setFocusRow] = useState<WatchRowRef | null>(null);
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
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active !== scroller.current) return;
    const isExpandedRow = (row: WatchRowRef) => rowExists(list, row) && (row.groupId === null || !collapsed.includes(row.groupId));
    if (isExpandedRow(closingRow)) {
      setFocusRow(closingRow);
      return;
    }
    const visibleGroup = list.groups.find((g) => !collapsed.includes(g.id) && g.symbols.includes(closingRow.code));
    if (visibleGroup) {
      setFocusRow({ code: closingRow.code, groupId: visibleGroup.id });
    } else if (ungrouped(list).includes(closingRow.code)) {
      setFocusRow({ code: closingRow.code, groupId: null });
    } else {
      const first = scroller.current?.querySelector<HTMLElement>("[data-main]");
      (first ?? scroller.current)?.focus({ preventScroll: true });
    }
  }, [menu, list, collapsed, scroller]);
  const openRowMenu = useCallback((row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => {
    pendingMenuCloseRef.current = null;
    menuFocusRef.current = trigger;
    setMenu({ row, name, kind: "actions", x, y });
  }, []);
  const closeRowMenu = useCallback((restoreFocus: boolean) => {
    pendingMenuCloseRef.current = restoreFocus && menu ? menu.row : null;
    setMenu(null);
  }, [menu]);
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
    const rawTop = Math.max(0, element.scrollTop);
    const top = isFlow ? Math.round(rawTop) : Math.floor(rawTop / rowHeight) * rowHeight;
    const height = element.clientHeight > 0 ? element.clientHeight : WATCH_FIRST_PAINT_HEIGHT;
    setViewport((prev) =>
      prev.top === top && prev.height === height && prev.rowHeight === rowHeight && prev.headHeight === headHeight
        ? prev
        : { top, height, rowHeight, headHeight, groupGap: WATCH_GROUP_GAP },
    );
  }, [variant, desktopRowHeight, isFlow]);

  useLayoutEffect(() => {
    measureViewport();
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureViewport);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measureViewport]);

  const virtualPlan = useMemo(
    () => (isFlow ? null : planWatchVirtual(sections, grouped, collapsed, viewport)),
    [isFlow, sections, grouped, collapsed, viewport],
  );
  const flowPlan = useMemo(
    () => (isFlow
      ? planWatchFlow({
        sections,
        grouped,
        collapsed,
        columnCount,
        viewportHeight: viewport.height,
        rowHeight: viewport.rowHeight,
        scrollTop: viewport.top,
        leaseCap: WATCH_LEASE_CAP,
      })
      : null),
    [isFlow, sections, grouped, collapsed, columnCount, viewport.height, viewport.rowHeight, viewport.top],
  );
  const rawLeased = flowPlan !== null ? flowPlan.visibleSymbols : virtualPlan!.leasedSymbols;
  const stableLeasedRef = useRef(rawLeased);
  if (!sameSymbols(stableLeasedRef.current, rawLeased)) {
    stableLeasedRef.current = rawLeased;
  }
  const leasedSymbols = stableLeasedRef.current;

  const revealOffscreen = useCallback((targetKey: string): boolean => {
    const box = scroller.current;
    if (!box) return false;
    if (flowPlan !== null) {
      const coord = flowPlan.coord(targetKey);
      if (coord === null) return false;
      const pageTop = coord.page * flowPlan.pageHeight;
      const pageBottom = pageTop + flowPlan.pageHeight;
      if (pageBottom > box.scrollTop + box.clientHeight || pageTop < box.scrollTop) {
        box.scrollTop = pageTop;
        measureViewport();
      }
      return true;
    }
    const top = findWatchRowTop(sections, grouped, collapsed, targetKey, viewport);
    if (top === null) return false;
    const bottom = top + viewport.rowHeight;
    if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, bottom - box.clientHeight);
    else if (top < box.scrollTop) box.scrollTop = top;
    measureViewport();
    return true;
  }, [flowPlan, sections, grouped, collapsed, viewport, measureViewport]);

  const needsMicro = columns.some(isMicroWatchColumn);

  useWatchKeys({ enabled: variant === "desktop" && sender !== null && onScreen, sender, list, collapsed, scroller, preview, selection, flowPlan, revealOffscreen });
  useEffect(() => (onScreen ? quoteBook.prime(primedSymbols) : undefined), [onScreen, primedSymbols]);
  useWatchWindowLease(onScreen, leasedSymbols, needsMicro);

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
    if (flowPlan !== null) {
      const targetSection = sections.find((section) => section.symbols.includes(lastAdded));
      if (targetSection) revealOffscreen(rowKey({ code: lastAdded, groupId: targetSection.group?.id ?? null }));
      return;
    }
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
  }, [list.id, symbols, sections, flowPlan, revealOffscreen]);

  const clearSwipe = useCallback(() => setSwipedRow(null), []);
  const drag = useWatchDrag({ list, variant, sender, scroller, onNaming, onFocusRow: setFocusRow, onClearSwipe: clearSwipe });
  const renderWatchRow = (code: string, sectionId: string | null, index: number) => {
    const key = rowKey({ code, groupId: sectionId });
    return (
      <WatchRow
        key={key}
        list={list}
        code={code}
        groupId={sectionId}
        index={index}
        columns={columns}
        template={template}
        variant={variant}
        sender={sender}
        activeRow={activeRow}
        selection={selection}
        editing={editing}
        menuOpen={menu !== null && menu.row.code === code && menu.row.groupId === sectionId}
        swipeOpen={swipedRow === key}
        onSwipeOpen={setSwipedRow}
        dropBefore={drag.isRowDropBefore(sectionId, code)}
        dragging={drag.dragged !== null && drag.dragged.code === code && drag.dragged.groupId === sectionId}
        onMoved={setFocusRow}
        onOpenMenu={openRowMenu}
        drag={drag.rowDrag}
      />
    );
  };
  const rows = (section: WatchSection, slice: WatchSectionSlice) => {
    const sectionId = section.group?.id ?? null;
    const visibleCodes = section.symbols.slice(slice.start, slice.end);
    return visibleCodes.map((code, offset) => renderWatchRow(code, sectionId, slice.start + offset));
  };
  const renderFlowColumnCells = (cells: readonly FlowCell[], pageIndex: number, colIndex: number) => {
    const nodes: React.ReactNode[] = [];
    let i = 0;
    while (i < cells.length) {
      const cell = cells[i]!;
      if (cell.kind === "spacer") {
        nodes.push(<div key={`sp-${pageIndex}-${colIndex}-${i}`} aria-hidden="true" className="h-[var(--row-h)] flex-none" />);
        i += 1;
        continue;
      }
      if (cell.kind === "head") {
        const section = sections[cell.sectionIndex]!;
        if (section.group !== null) {
          nodes.push(
            <GroupHead
              key={`head-${section.group.id}`}
              list={list}
              group={section.group}
              collapsed={collapsed.includes(section.group.id)}
              naming={naming === section.group.id}
              onNaming={onNaming}
              drop={drag.headDrop(section.group.id)}
              panelId={`${panelPrefix}-${section.group.id}`}
              flow
            />,
          );
        } else {
          nodes.push(
            <UngroupedHead
              key="head-ungrouped"
              count={section.symbols.length}
              drop={drag.headDrop(null)}
              flow
            />,
          );
        }
        i += 1;
        continue;
      }
      const sectionIndex = cell.sectionIndex;
      const section = sections[sectionIndex]!;
      const run: Extract<FlowCell, { kind: "row" }>[] = [];
      while (i < cells.length) {
        const current = cells[i]!;
        if (current.kind !== "row" || current.sectionIndex !== sectionIndex) break;
        run.push(current);
        i += 1;
      }
      const firstIndex = run[0]!.index;
      nodes.push(
        <ul
          key={`run-${pageIndex}-${colIndex}-${sectionIndex}-${firstIndex}`}
          id={firstIndex === 0 && section.group ? `${panelPrefix}-${section.group.id}` : undefined}
          aria-label={section.group ? section.group.name : (grouped ? "그룹 없음" : list.name)}
          data-watch-group={section.group?.id}
          data-watch-ungrouped={grouped && section.group === null ? "" : undefined}
        >
          {run.map((rowCell) => renderWatchRow(rowCell.ref.code, rowCell.ref.groupId, rowCell.index))}
        </ul>,
      );
    }
    return nodes;
  };
  const sliceStyle = (slice: WatchSectionSlice) =>
    slice.paddingTop > 0 || slice.paddingBottom > 0
      ? { paddingTop: slice.paddingTop, paddingBottom: slice.paddingBottom }
      : undefined;
  const hasUngroupedSection = grouped && sections.some((section) => section.group === null && section.symbols.length > 0);
  const listDropActive = drag.isListDropActive(hasUngroupedSection);
  const scrollClass = "relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none [scrollbar-gutter:stable]";
  const flowScrollClass = `${scrollClass} ${drag.active ? "" : "snap-y snap-mandatory"}`;
  const putSymbols = () => useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId: putGroupIn(list) });
  const visiblePageSet = useMemo(() => new Set(flowPlan?.visiblePages ?? []), [flowPlan]);
  const sectionLengthFor = (groupId: string | null): number =>
    sections.find((section) => (section.group?.id ?? null) === groupId)?.symbols.length ?? 0;

  return (
    <>
      {isFlow ? (
        <div
          className="flex h-[var(--win-colhead-h)] flex-none overflow-hidden border-b border-line bg-bg [scrollbar-gutter:stable]"
          aria-hidden="true"
          title="끌거나 Alt+↑↓로 순서를 바꿉니다"
        >
          {Array.from({ length: columnCount }, (_, colIndex) => (
            <div
              key={colIndex}
              data-watch-column-head={colIndex}
              className={`grid min-w-0 flex-1 items-center px-3 ${LIST_HEAD} ${colIndex > 0 ? "border-l border-line" : ""}`}
              style={{ ...template, columnGap: LIST_COLUMN_GAP, paddingLeft: grouped ? GROUPED_INDENT : undefined }}
            >
              <span>종목</span>
              {columns.map((c) => (
                <span key={c} className="text-right">
                  {WATCH_COLUMN_LABEL[c]}
                </span>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <ListHead template={template} className="overflow-hidden [scrollbar-gutter:stable] phone:px-4" indent={grouped && variant === "desktop" ? GROUPED_INDENT : undefined} title="끌거나 Alt+↑↓로 순서를 바꿉니다">
          <span>종목</span>
          {columns.map((c) => (
            <span key={c} className="text-right">
              {WATCH_COLUMN_LABEL[c]}
            </span>
          ))}
        </ListHead>
      )}
      <div
        data-watch-drop-area=""
        data-watch-columns={isFlow ? columnCount : 1}
        data-symbol-drop-target={listDropActive ? "list" : undefined}
        className={`flex min-h-0 flex-1 flex-col ${listDropActive ? LIST_DROP_ACTIVE : ""}`}
        {...drag.areaDropProps}
      >
        {symbols.length === 0 && (
          <EmptyState title={`${list.name}에 종목이 없습니다`}>
            <p>
              <Kbd>/</Kbd> 또는 <Kbd>Ctrl</Kbd> <Kbd>K</Kbd>로 종목을 찾을 수 있습니다
            </p>
            <button type="button" className="btn-primary mt-3" onClick={putSymbols}>종목 넣기</button>
            <div className="mt-4 flex flex-wrap justify-center gap-1.5" role="group" aria-label="관심종목 묶음 넣기">
              {WATCH_PACKS.map((pack) => (
                <button
                  key={pack.id}
                  type="button"
                  data-watch-pack={pack.id}
                  className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-text-2 transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--hover)] hover:text-text"
                  onClick={() => {
                    const existing = list.groups.find((group) => group.name === pack.name);
                    if (existing) sendSymbolsToWatchGroup(list.id, existing.id, pack.codes);
                    else sendSymbolsToNewWatchGroup(list.id, pack.name, pack.codes);
                  }}
                >
                  + {pack.name} {pack.codes.length}
                </button>
              ))}
            </div>
          </EmptyState>
        )}
        <div
          ref={scroller}
          tabIndex={-1}
          role={grouped ? "group" : undefined}
          aria-label={grouped ? list.name : undefined}
          className={isFlow ? flowScrollClass : scrollClass}
          onScroll={() => {
            if (swipedRowRef.current !== null) setSwipedRow(null);
            measureViewport();
          }}
          onDragOverCapture={drag.scrollerDragOverCapture}
          onDragLeave={drag.scrollerDragLeave}
        >
          {flowPlan !== null ? (
            <>
              {flowPlan.renderPages[0]! > 0 && (
                <div aria-hidden="true" style={{ height: flowPlan.renderPages[0]! * flowPlan.pageHeight }} />
              )}
              {flowPlan.renderPages.map((pageIndex) => {
                const page = flowPlan.pages[pageIndex]!;
                const isVisiblePage = visiblePageSet.has(pageIndex);
                const isLastPage = pageIndex === flowPlan.pages.length - 1;
                return (
                  <div
                    key={pageIndex}
                    data-watch-page={pageIndex}
                    data-visible-page={isVisiblePage ? "true" : undefined}
                    style={{ height: flowPlan.pageHeight }}
                    className={`flex flex-none ${drag.active ? "" : "snap-start"} ${!isLastPage ? "border-b border-dashed border-line" : ""}`}
                  >
                    {page.columns.map((cells, colIndex) => {
                      const tailKey = `${pageIndex}:${colIndex}`;
                      const tailGroupId = flowColumnTailGroupId(flowPlan, pageIndex, colIndex, sections, grouped);
                      const tailActive = drag.isColumnTailDropActive(tailKey);
                      const showTail = isLastPage || cells.length < flowPlan.rowsPerColumn;
                      return (
                        <div
                          key={colIndex}
                          data-watch-column={isVisiblePage ? colIndex : undefined}
                          data-watch-flow-column={colIndex}
                          className={`flex min-w-0 flex-1 flex-col ${colIndex > 0 ? "border-l border-line" : ""}`}
                        >
                          {renderFlowColumnCells(cells, pageIndex, colIndex)}
                          {showTail && (
                            <div
                              data-watch-column-tail={tailGroupId ?? ""}
                              data-symbol-drop-target={tailActive ? "column-tail" : undefined}
                              className={`min-h-0 flex-1 ${tailActive ? GROUP_DROP_ACTIVE : ""}`}
                              {...drag.columnTailDropProps(tailKey, tailGroupId, sectionLengthFor(tailGroupId))}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
              {flowPlan.renderPages[flowPlan.renderPages.length - 1]! < flowPlan.pages.length - 1 && (
                <div
                  aria-hidden="true"
                  style={{ height: (flowPlan.pages.length - 1 - flowPlan.renderPages[flowPlan.renderPages.length - 1]!) * flowPlan.pageHeight }}
                />
              )}
            </>
          ) : (
            <div data-watch-column={0}>
              {!grouped ? (
                <ul aria-label={list.name} style={sliceStyle(virtualPlan!.slices[0]!)}>{rows(sections[0]!, virtualPlan!.slices[0]!)}</ul>
              ) : (
                sections.map(({ group, symbols: codes }, i) => {
                  const slice = virtualPlan!.slices[i]!;
                  if (group) {
                    const groupDropActive = drag.isSectionDropActive(group.id);
                    return (
                      <div
                        key={group.id}
                        data-watch-group={group.id}
                        data-symbol-drop-target={groupDropActive ? "group" : undefined}
                        className={`${GROUP_SPACING} ${groupDropActive ? GROUP_DROP_ACTIVE : ""}`}
                        {...drag.sectionDropProps(group.id)}
                      >
                        <GroupHead list={list} group={group} collapsed={collapsed.includes(group.id)} naming={naming === group.id} onNaming={onNaming} drop={drag.headDrop(group.id)} panelId={`${panelPrefix}-${group.id}`} />
                        {!collapsed.includes(group.id) && codes.length > 0 && <ul id={`${panelPrefix}-${group.id}`} aria-label={group.name} style={sliceStyle(slice)}>{rows(sections[i]!, slice)}</ul>}
                      </div>
                    );
                  }
                  if (codes.length === 0) return false;
                  const ungroupedDropActive = drag.isSectionDropActive(null);
                  return (
                    <div
                      key="ungrouped"
                      data-watch-ungrouped=""
                      data-symbol-drop-target={ungroupedDropActive ? "ungrouped" : undefined}
                      className={`${GROUP_SPACING} ${ungroupedDropActive ? GROUP_DROP_ACTIVE : ""}`}
                      {...drag.sectionDropProps(null)}
                    >
                      <UngroupedHead count={codes.length} drop={drag.headDrop(null)} />
                      <ul aria-label="그룹 없음" style={sliceStyle(slice)}>{rows(sections[i]!, slice)}</ul>
                    </div>
                  );
                })
              )}
            </div>
          )}
          {drag.newGroupSlot && <NewGroupSlot {...drag.newGroupSlot} />}
        </div>
      </div>
      {menu && (
        <WatchRowMenu
          list={list}
          menu={menu}
          variant={variant}
          sender={sender}
          selection={selection}
          root={scroller}
          focusTarget={menuFocusRef}
          onMoved={setFocusRow}
          onNaming={onNaming}
          onChangeKind={(kind) => setMenu((current) => {
            if (!current) return null;
            if (kind === "actions" && !rowExists(list, current.row)) {
              const fallbackGroup = list.groups.find((g) => g.symbols.includes(current.row.code));
              const nextRow: WatchRowRef = { code: current.row.code, groupId: fallbackGroup ? fallbackGroup.id : null };
              return rowExists(list, nextRow) ? { ...current, row: nextRow, kind } : null;
            }
            return { ...current, kind };
          })}
          onClose={closeRowMenu}
        />
      )}
    </>
  );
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

