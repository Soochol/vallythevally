import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useSymbolInfos, useSymbolInfosQuery, useSymbolSearch } from "../../api/queries";
import { screensQuery } from "../../api/screener";
import { compareRefusal } from "../../chart/settings";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { isStockCode, KIND_LABEL, MARKET_LABEL } from "../../lib/symbol";
import { allWatchlistSymbols, WATCHLIST_TITLE } from "../../lib/watchlist";
import { activeWindowId } from "../../stores/activeWindow";
import {
  chartWindows,
  isWindowLocked,
  useLayoutStore,
  windowName,
} from "../../stores/layout";
import { type SearchDialogState, useSelectionStore } from "../../stores/selection";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { useActionKeys, useUiStore } from "../../stores/ui";
import { resolveList, useWatchlists } from "../../stores/watchlist";
import { watchlistAtCapNotice, watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import { putWatchSymbol, putWatchSymbolAtEnd, removeSymbolFromAllWatchlists } from "../watch/watchlistEdits";
import { passVisitorGate } from "../../stores/visitorGate";
import { getWorkspaceSurface, useWorkspaceSurface } from "../surface/workspaceSurface";
import { pathOfPage } from "../page-rail/pages";
import { buildPhoneUrl } from "../phone-shell/routes";
import { screenEditingFor } from "../screener/useScreenEditing";
import { WINDOW_FAMILIES, WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import { addWindow, blockedReason, workspaceRoom } from "../workspace/manage";
import { WINDOW_KIND_ICONS } from "../workspace/windowKindIcons";
import { useSendSymbol } from "../pages/sendSymbol";
import { PutTargetPill } from "./PutTargetPill";
import { COMMAND_GROUPS, COMMAND_GROUP_LABEL, type CommandGroup, type SearchCommand, searchCommandsSnapshot, subscribeSearchCommands } from "../commands/registry";
import { ChevronIcon, CloseIcon, FunnelIcon, HeatmapIcon, Icon, ICON_PATHS, LockIcon, MarketIcon, SearchIcon, TradesIcon } from "../../ui/icons";
import { RateBadge, type ChangeDirection } from "../list/listRow";
import { CompanyMark } from "../list/SymbolMark";
import { formatPercent } from "../../lib/format";
import { Kbd } from "../ui/Kbd";
import { CommandFrame } from "../commands/CommandFrame";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { defaultSearchCommands } from "./commands";
import { keyParts } from "../hotkey-sheet/sheetRows";
import { highlight, normalizeQuery } from "./highlight";
import { firstSymbolRows, GROUP_LABEL, searchList, type SearchGroup } from "./searchList";
import { MARKET_FILTERS, SEARCH_FILTERS, matchesMarket, matchingCommands, type MarketFilter, searchMode } from "./searchMode";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectButton } from "../status/BeforeConnectCard";
import { SearchPreview } from "./SearchPreview";
import { WindowPreview } from "./WindowPreview";
import { useEtfSuggestions } from "./etfSuggestions";
import { WindowOption } from "./WindowOption";
import { familyWindowRows, isWindowArrowKey, looksForSymbol, matchingWindowRows, nextWindowOption, QUICK_WINDOW_KINDS, WINDOW_ROW_LABEL, type WindowRow } from "./windowRows";
import { useSearchQuotes } from "./useSearchQuotes";
import "./search-drop.css";
import { TapeCellSearchFooter } from "../tape-matrix/TapeCellSearchFooter";
import { TapeHeldCells } from "../tape-matrix/TapeHeldCells";
import { focusTapeCell, putFromTapeCellSearch } from "../tape-matrix/tapeCellSearch";

type ResultRow = { kind: "symbol"; info: SymbolInfo; group: SearchGroup } | { kind: "command"; command: SearchCommand; group: CommandGroup } | WindowRow;

const rowKeyOf = (row: ResultRow): string => row.kind === "symbol" ? `${row.group}-${row.info.code}` : row.kind === "command" ? row.command.id : `window-${row.windowKind}`;

const rowGroupLabel = (row: ResultRow): string => row.kind === "symbol" ? GROUP_LABEL[row.group] : row.kind === "command" ? COMMAND_GROUP_LABEL[row.group] : WINDOW_ROW_LABEL[row.group];

const isFamilyRow = (row: ResultRow | undefined): row is WindowRow => row?.kind === "window" && row.group !== "add-window";

const commandRowsOf = (commands: readonly SearchCommand[], query: string): ResultRow[] => {
  const matching = matchingCommands(commands, query);
  return COMMAND_GROUPS.flatMap((group) => matching.filter((command) => (command.group ?? "system") === group).map((command): ResultRow => ({ kind: "command", command, group })));
};

const directionOf = (rate: number): ChangeDirection => rate > 0 ? "up" : rate < 0 ? "down" : "flat";

const ROW_GRID = "grid min-h-[36px] cursor-pointer items-center gap-2 rounded-m px-3 text-b";
const PHONE_ROW_GRID = "grid min-h-12 cursor-pointer items-center gap-2 rounded-m px-3 text-m phone-land:min-h-[var(--touch-min)] phone-land:leading-tight";
const SYMBOL_COLUMNS = "grid-cols-[16px_var(--mark-result)_minmax(0,1fr)_56px_96px_72px]";
const PHONE_SYMBOL_COLUMNS = "grid-cols-[var(--mark-result)_minmax(0,1fr)_auto_var(--touch-min)]";
const COMMAND_COLUMNS = "grid-cols-[16px_minmax(0,1fr)_auto]";

export function SearchDialog() {
  const dialog = useSelectionStore((s) => s.dialog);
  return dialog?.kind === "search" ? <SearchDialogBody variant={dialog} /> : null;
}

const INLINE_VARIANT: SearchDialogState = { kind: "search", purpose: "page" };

export function InlineSearch({ idle }: { readonly idle: ReactNode }) {
  return <SearchDialogBody variant={INLINE_VARIANT} inline={{ idle }} />;
}

function SearchDialogBody({ variant, inline }: { variant: SearchDialogState; inline?: { readonly idle: ReactNode } }) {
  const tapeTarget = variant.purpose === "tape-cell" ? variant.target : null;
  const close = useSelectionStore((s) => s.closeDialog);
  const cellId = useSelectionStore((s) => s.activeCell);
  const putTarget = useSelectionStore((s) => s.putTarget);
  const lists = useWatchlists();
  const allSymbols = useMemo(() => allWatchlistSymbols(lists), [lists]);
  const allSymbolCodes = useMemo(() => [...allSymbols], [allSymbols]);
  const watchCap = useWatchlistSymbolCap();
  const watch = useSymbolInfos(allSymbolCodes);
  const { data: recent, isPending: recentPending } = useSymbolInfosQuery(useUiStore((s) => s.prefs.recentSymbols));
  const surface = useWorkspaceSurface();
  const desktopViewport = useMediaQuery(DESKTOP_QUERY);
  const desktop = inline === undefined && desktopViewport && surface.supportsWindowLayout;
  const registered = useSyncExternalStore(subscribeSearchCommands, searchCommandsSnapshot);
  const commands = [...defaultSearchCommands(useActionKeys(), { desktop }).filter((c) => !registered.some((r) => r.id === c.id)), ...registered];
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sendToLinkedChart = useSendSymbol();
  const [input, setInput] = useState("");
  const [market, setMarket] = useState<MarketFilter>("all");
  const [active, setActive] = useState<number | null>(null);
  const [browsingWindows, setBrowsingWindows] = useState(false);
  const layout = useLayoutStore((s) => s.layout);
  const layoutWindows = layout.windows;
  const lockedWindows = useLayoutStore((s) => s.lockedWindows);
  const activeWin = layoutWindows.find((w) => w.id === activeWindowId());
  const [unlockOnApply, setUnlockOnApply] = useState(false);
  const activeWinLocked = surface.supportsWindowLayout && activeWin !== undefined && isWindowLocked(activeWin, lockedWindows) && !unlockOnApply;
  const dismiss = () => {
    close();
    if (tapeTarget !== null) focusTapeCell(tapeTarget);
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const focusesOnOpen = inline === undefined;
  useEffect(() => {
    if (focusesOnOpen) inputRef.current?.focus();
  }, []);
  const pillRef = useRef<HTMLButtonElement>(null);
  const targetList = resolveList(lists, variant.purpose === "watch" ? putTarget?.listId : undefined);
  const hasAbove = variant.purpose === "watch" && putTarget !== null && putTarget.listId === targetList.id && putTarget.above !== undefined;
  const putAbove = hasAbove && targetList.groups.some((g) => g.id === putTarget.groupId) ? putTarget : null;
  const mode = tapeTarget !== null ? ({ kind: "symbols", query: normalizeQuery(input) } as const) : searchMode(input);
  const query = mode.query;
  const effectiveMarket: MarketFilter = !desktop && query === "" ? "all" : market;
  const filters = SEARCH_FILTERS[effectiveMarket];
  const beforeConnect = useBeforeConnect();
  const offersWindows = desktop && variant.purpose === "open";
  const offline = beforeConnect !== null && mode.kind === "symbols" && !browsingWindows;
  const showMarketFilters = mode.kind === "symbols" && (desktop || query !== "");
  const showPhoneShortcuts = inline === undefined && !desktop && mode.kind === "symbols" && query === "" && tapeTarget === null && variant.purpose !== "watch";
  const idle = inline !== undefined && mode.kind === "symbols" && query === "";
  const screensResult = useQuery({
    ...screensQuery,
    enabled: showPhoneShortcuts && beforeConnect === null,
    retry: false,
  });
  const firstScreen = Array.isArray(screensResult.data?.screens) ? screensResult.data.screens[0] : undefined;
  const search = useSymbolSearch(mode.kind === "symbols" && beforeConnect === null ? query : "", filters);
  const ids = useId();
  const browsingEtfs = desktop && mode.kind === "symbols" && query === "" && effectiveMarket === "etf" && !browsingWindows;
  const etfSuggestions = useEtfSuggestions(browsingEtfs && beforeConnect === null);
  const symbolList = searchList(query, { watch, recent }, search.data, filters, { recentFirst: !desktop });
  const mixesWindows = offersWindows && mode.kind === "symbols" && effectiveMarket === "all" && !browsingWindows;
  const matchedWindows = mixesWindows ? matchingWindowRows(query) : [];
  const windowsOnly = search.isError && matchedWindows.length > 0;
  const prefersSymbol = looksForSymbol(query, symbolList.rows.map(({ info }) => info));
  const listsOtherWindows = matchedWindows.length > 0 && symbolList.selectable && !search.isError && !prefersSymbol;
  const ownEtfs = browsingEtfs ? symbolList.rows.filter(({ info }) => matchesMarket(info, "etf")) : [];
  const suggestedEtfs = etfSuggestions.infos.filter(({ code }) => !ownEtfs.some(({ info }) => info.code === code));
  const showsFirstSymbols = desktop && mode.kind === "symbols" && query === "";
  const currentCode = variant.purpose === "open" || variant.purpose === "page" ? chartWindows(layout).find(({ id }) => id === cellId)?.symbol ?? null : null;
  const fitsTarget = (info: SymbolInfo) => tapeTarget === null || isStockCode(info.code);
  const firstSymbols = firstSymbolRows({ watch: recentPending ? [] : watch.filter(fitsTarget), recent: recent.filter(fitsTarget) }, currentCode);
  const symbolRows = showsFirstSymbols ? firstSymbols : symbolList.rows.filter(({ info }) => fitsTarget(info));
  const rows: ResultRow[] = idle ? [] : browsingEtfs ? [
    ...ownEtfs.map((row): ResultRow => ({ kind: "symbol", ...row })),
    ...suggestedEtfs.map((info): ResultRow => ({ kind: "symbol", info, group: "etf" })),
  ] : browsingWindows ? [...familyWindowRows()] : [
    ...matchedWindows,
    ...(mode.kind === "symbols" && !windowsOnly
      ? symbolRows
        .filter((row) => query !== "" || matchesMarket(row.info, effectiveMarket))
        .map((row): ResultRow => ({ kind: "symbol", ...row }))
      : []),
    ...(mode.kind === "commands" ? commandRowsOf(commands, query) : []),
    ...(listsOtherWindows ? familyWindowRows(matchedWindows) : []),
  ];
  const firstChoice = prefersSymbol ? Math.max(0, rows.findIndex((row) => row.kind === "symbol")) : 0;
  const selectable = mode.kind === "commands" || browsingWindows || (!offline && (symbolList.selectable || windowsOnly));
  const activeIndex = selectable ? Math.min(active ?? firstChoice, rows.length - 1) : -1;
  const selected = rows[activeIndex];
  const contents = rows.map(rowKeyOf).join("|");
  const { list, quotes, bySymbol } = useSearchQuotes(selectable && beforeConnect === null ? contents : "");
  const optionId = (i: number) => `${ids}-opt-${i}`;

  useEffect(() => setActive(null), [input, market, search.data, browsingWindows]);
  useEffect(() => {
    document.getElementById(`${ids}-opt-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, ids, contents]);

  const put = (info: SymbolInfo) => {
    if (putAbove === null) putWatchSymbolAtEnd(targetList, info);
    else putWatchSymbol(targetList, info, putAbove.groupId, putAbove.before, putAbove.above);
  };
  const toggleOrAdd = (info: SymbolInfo, toggle: boolean) => {
    if (!passVisitorGate("watchlist")) return;
    if (toggle && allSymbols.has(info.code)) {
      removeSymbolFromAllWatchlists(info);
    } else put(info);
  };
  const chooseSymbol = (info: SymbolInfo, action: "open" | "watch" | "toggleWatch" | "compare" | "page" | "tape-cell") => {
    queryClient.setQueryData(["symbol", info.code], info);
    const selection = useSelectionStore.getState();
    if (action === "tape-cell" && tapeTarget !== null) {
      const next = putFromTapeCellSearch(queryClient, tapeTarget, info);
      if (next === null) {
        close();
        focusTapeCell(tapeTarget);
        return;
      }
      selection.setTapeCellSearchTarget(next);
      resetInput();
      return;
    }
    if (action === "compare") {
      if (!getWorkspaceSurface().supportsCompare) {
        close();
        return;
      }
      const layout = useLayoutStore.getState();
      const cell = chartWindows(layout.layout).find((c) => c.id === cellId);
      const refusal = cell && compareRefusal(cell.chartSettings, info.code, cell.symbol);
      if (refusal) {
        selection.showToast(refusal === "full" ? "비교 종목은 3개까지입니다" : refusal === "main" ? "현재 종목은 비교에 추가할 수 없습니다" : "이미 비교에 있습니다");
        return;
      }
      layout.addCompare(cellId, info.code);
      selection.showToast(`비교에 추가했습니다: ${info.name}`);
    } else if (action === "watch" || action === "toggleWatch") {
      toggleOrAdd(info, action === "toggleWatch");
      if (variant.purpose === "watch") {
        inputRef.current?.focus();
        return;
      }
    } else if (action === "open" || action === "page") {
      if (getWorkspaceSurface().openStock(info)) {
        close();
        return;
      }
      if (variant.purpose === "page") {
        sendToLinkedChart(info);
      } else {
        const { notice } = useLayoutStore.getState().openSymbolFromSearch(
          activeWin?.id ?? null,
          cellId,
          info,
          { unlock: unlockOnApply },
        );
        if (notice) selection.showToast(notice);
      }
    }
    close();
  };
  const windowBlocked = (kind: WindowKind) => blockedReason(kind, layoutWindows);
  const chooseWindow = (kind: WindowKind, keepOpen: boolean) => {
    if (windowBlocked(kind)) return;
    if (!keepOpen) close();
    addWindow(kind, workspaceRoom());
    if (keepOpen) inputRef.current?.focus();
  };
  const browseWindows = (browsing: boolean) => {
    setBrowsingWindows(browsing);
    setMarket("all");
    if (browsing) setInput("");
    inputRef.current?.focus();
  };
  const choose = (row: ResultRow, modifiers = { ctrlKey: false, metaKey: false, shiftKey: false }) => {
    if (!selectable) return;
    if (row.kind === "window") return chooseWindow(row.windowKind, modifiers.shiftKey);
    if (row.kind === "symbol") {
      const action = variant.purpose === "tape-cell" ? "tape-cell"
        : (modifiers.ctrlKey || modifiers.metaKey) ? "toggleWatch"
        : modifiers.shiftKey && surface.supportsCompare ? "compare"
        : variant.purpose;
      return chooseSymbol(row.info, action);
    }
    close();
    try {
      void Promise.resolve(row.command.run({ cellId, queryClient, navigate })).catch((error: unknown) => useSelectionStore.getState().showToast(error instanceof Error ? error.message : "명령을 실행하지 못했습니다"));
    } catch (error) {
      useSelectionStore.getState().showToast(error instanceof Error ? error.message : "명령을 실행하지 못했습니다");
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (browsingWindows && isWindowArrowKey(e.key)) {
      e.preventDefault();
      const boxes = rows.flatMap((_, index) => document.getElementById(optionId(index))?.getBoundingClientRect() ?? []);
      setActive(nextWindowOption(boxes, activeIndex, e.key));
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (selectable && rows.length) setActive((activeIndex + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (selected) choose(selected, e);
    } else if (e.key === "Backspace" && browsingWindows && input === "") {
      e.preventDefault();
      browseWindows(false);
    } else if (e.key === "Tab" && !e.shiftKey && variant.purpose === "watch") {
      e.preventDefault();
      e.stopPropagation();
      pillRef.current?.focus();
    }
  };
  const resetInput = () => { setInput(""); inputRef.current?.focus(); };

  const commandMode = mode.kind === "commands";
  const bodyStatus = commandMode || offline ? null
    : search.isError && query !== "" ? "error"
    : rows.length === 0 && (!selectable || etfSuggestions.isPending || (showsFirstSymbols && recentPending)) ? "loading"
    : selectable && rows.length === 0 && !showPhoneShortcuts ? "empty"
    : null;
  const filteredEmpty = bodyStatus === "empty" && mode.kind === "symbols" && effectiveMarket !== "all";
  const firstWatchIndex = showPhoneShortcuts ? rows.findIndex((row) => row.kind === "symbol" && row.group === "watch") : -1;
  const phoneShortcuts = showPhoneShortcuts
    ? [
      { id: "market", label: "시장", icon: <MarketIcon size={16} />, onSelect: () => { close(); navigate(buildPhoneUrl({ kind: "screen", screen: "home", section: null })); } },
      { id: "heatmap", label: "히트맵", icon: <HeatmapIcon size={16} />, onSelect: () => { close(); navigate(pathOfPage("heatmap")); } },
      { id: "journal", label: "매매 복기", icon: <TradesIcon size={16} />, onSelect: () => { close(); navigate(pathOfPage("journal")); } },
      ...(firstScreen && firstScreen.name.trim() !== ""
        ? [{
          id: `screener-${firstScreen.id}`,
          label: firstScreen.name,
          icon: <FunnelIcon size={16} />,
          onSelect: () => {
            screenEditingFor(queryClient, null).choose(firstScreen.id);
            getWorkspaceSurface().openScreener();
            close();
          },
        }]
        : []),
    ]
    : [];
  const phoneShortcutsNode = showPhoneShortcuts ? (
    <li role="presentation" data-search-secondary="" className="pb-2">
      <div className="px-3 pb-1 pt-3 text-xs font-medium text-text-3">바로 가기</div>
      <div role="group" aria-label="바로 가기" className="flex flex-wrap gap-2 px-3">
        {phoneShortcuts.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={item.onSelect}
            className="inline-flex min-h-[var(--touch-min)] max-w-full items-center gap-2 rounded-round bg-raised px-3 text-b font-medium text-text hover:bg-hover"
          >
            <span className="flex-none text-text-2">{item.icon}</span>
            <span className="min-w-0 truncate">{item.label}</span>
          </button>
        ))}
      </div>
    </li>
  ) : null;
  const quickWindowsNode = mixesWindows && query === "" ? (
    <li role="presentation">
      <div className="px-3 pb-1 pt-3 text-xs font-medium text-text-3">창 더하기</div>
      <div role="group" aria-label="창 더하기" className="flex flex-wrap items-center gap-1 px-2 pb-1">
        {QUICK_WINDOW_KINDS.map((kind) => {
          const KindIcon = WINDOW_KIND_ICONS[kind];
          const blocked = windowBlocked(kind);
          return <button key={kind} type="button" disabled={blocked !== null} title={blocked ?? undefined} onClick={(e) => chooseWindow(kind, e.shiftKey)}
            className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-[var(--r-round)] bg-hover px-2 text-s text-text-2 transition-colors duration-[var(--dur)] enabled:hover:bg-[var(--accent)] enabled:hover:text-[var(--accent-ink)] disabled:text-[var(--text-off)] motion-reduce:transition-none"><KindIcon size={16} />{WINDOW_KINDS[kind].name}</button>;
        })}
        <button type="button" onClick={() => browseWindows(true)} className="ml-auto inline-flex h-8 items-center whitespace-nowrap px-2 text-s text-text-3 hover:text-text">모두 보기</button>
      </div>
    </li>
  ) : null;
  const familyRows = rows.flatMap((row, index) => isFamilyRow(row) ? [{ row, index }] : []);
  const openCountOf = (kind: WindowKind) => layoutWindows.filter((window) => window.kind === kind).length;
  const windowOption = (row: WindowRow, index: number) => <WindowOption key={row.windowKind} id={optionId(index)} kind={row.windowKind} query={query}
    selected={index === activeIndex} blocked={!selectable || windowBlocked(row.windowKind) !== null} openCount={openCountOf(row.windowKind)}
    onPoint={() => { if (selectable && index !== activeIndex) setActive(index); }} onChoose={(keepOpen) => { if (selectable) chooseWindow(row.windowKind, keepOpen); }} />;
  const hints = selected?.kind === "window"
    ? <><Hint keys={browsingWindows ? ["↑", "↓", "←", "→"] : ["↑", "↓"]}>고르기</Hint><Hint keys={["↵"]}>창 더하기</Hint><Hint keys={["Shift+↵"]}>더하고 계속</Hint>{browsingWindows && <Hint keys={["⌫"]}>종목 검색으로</Hint>}<Hint keys={["Esc"]}>닫기</Hint></>
    : commandMode
    ? <><Hint keys={["↵"]}>실행</Hint><Hint keys={["Esc"]}>닫기</Hint></>
    : variant.purpose === "watch"
      ? <><Hint keys={["↵"]}>넣기</Hint><Hint keys={["Tab"]}>넣을 곳</Hint><Hint keys={["Esc"]}>닫기</Hint></>
      : <><Hint keys={["↑", "↓"]}>고르기</Hint><Hint keys={["↵"]}>{variant.purpose === "page" ? "차트에 열기" : "열기"}</Hint><Hint keys={["☆", "Ctrl+↵"]} joiner="·">관심종목</Hint><Hint keys={["Shift+↵"]}>비교</Hint><Hint keys={[">"]}>명령</Hint><Hint keys={["Esc"]}>닫기</Hint></>;

  const inputNode = <input ref={inputRef} onKeyDown={onKeyDown} autoFocus={focusesOnOpen} value={input} onChange={(e) => { setInput(e.target.value); setBrowsingWindows(false); }}
    placeholder={offersWindows ? "종목 이름, 코드, 초성 · 창 이름" : desktop ? "종목 이름, 코드, 초성 · >로 명령" : "종목 이름, 코드, 초성"} aria-label="종목 검색" role="combobox"
    aria-expanded={!offline && rows.length > 0} aria-controls={offline || idle ? undefined : `${ids}-list`} aria-autocomplete="list"
    aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
    autoComplete="off" spellCheck={false} className={`min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-3 ${desktop ? "" : "h-11 min-h-[var(--touch-min)] text-l"}`} />;
  const marketFilterNode = showMarketFilters && <div role="group" aria-label="시장 필터" data-search-secondary="" className={`ui-seg ${desktop ? "max-md:w-full" : "w-full"}`} data-size="sm">
    {MARKET_FILTERS.map(({ value, label }) => <button key={value} type="button" aria-pressed={!browsingWindows && market === value} onClick={() => { if (browsingWindows) browseWindows(false); setMarket(value); }} className={`ui-seg-item text-xs ${desktop ? "max-md:flex-1" : "min-h-[var(--touch-min)] flex-1"}`}>{label}</button>)}
    {offersWindows && <button type="button" aria-pressed={browsingWindows} onClick={() => browseWindows(true)} className="ui-seg-item text-xs max-md:flex-1">창</button>}
  </div>;
  const offlineNode = <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
    <p className="text-b text-text">시세에 연결하면 검색할 수 있습니다</p>
    {beforeConnect && <BeforeConnectButton notice={beforeConnect} />}
  </div>;
  const resultsNode = <ul ref={list} id={`${ids}-list`} role="listbox" aria-label={browsingWindows ? "더할 창" : variant.purpose === "watch" ? "관심종목에 넣을 종목" : tapeTarget !== null ? "미니 그리드에 넣을 종목" : query === "" ? (desktop ? GROUP_LABEL[symbolRows[0]?.group ?? "recent"] : "최근 본 종목과 관심종목") : "검색 결과"}
    aria-busy={!selectable && !search.isError} className="min-w-0 flex-1 overflow-auto p-1">
    {matchedWindows.length > 0 && <li role="presentation" className="px-3 pb-3 pt-3"><WindowOptionGroup label={listsOtherWindows ? "찾은 창" : WINDOW_ROW_LABEL["add-window"]}>{matchedWindows.map((row, i) => windowOption(row, i))}</WindowOptionGroup></li>}
    {rows.map((row, i) => row.kind === "window" ? null : <Fragment key={rowKeyOf(row)}>
      {firstWatchIndex === i && phoneShortcutsNode}
      {row.group !== rows[i - 1]?.group && <li role="presentation" className="px-3 pb-1 pt-3 text-xs font-medium text-text-3 phone-land:pt-1">{rowGroupLabel(row)}</li>}
      <li id={optionId(i)} data-find-row="" role="option" aria-selected={i === activeIndex} aria-disabled={!selectable}
        data-symbol={row.kind === "symbol" && selectable ? row.info.code : undefined}
        onPointerMove={() => selectable && i !== activeIndex && setActive(i)} onClick={(e) => choose(row, e)}
        className={`group/row ${desktop ? ROW_GRID : PHONE_ROW_GRID} ${row.kind === "symbol" ? (desktop ? SYMBOL_COLUMNS : PHONE_SYMBOL_COLUMNS) : COMMAND_COLUMNS} aria-selected:bg-[color-mix(in_srgb,var(--accent)_9%,transparent)] aria-disabled:cursor-default aria-disabled:text-[var(--text-off)] aria-disabled:[&_*]:text-[var(--text-off)]`}>
        {row.kind === "symbol" ? (desktop ? <>
          <WatchStar included={allSymbols.has(row.info.code)} disabled={!selectable} addName={lists.length > 1 ? targetList.name : WATCHLIST_TITLE} removeName={WATCHLIST_TITLE} onToggle={() => toggleOrAdd(row.info, true)} />
          <span><CompanyMark code={row.info.code} name={row.info.name} size="result" /></span>
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate"><Marked text={row.info.name} query={query} strong /></span>
            <span className="flex-none whitespace-nowrap text-xs text-text-3"><Marked text={row.info.code} query={query} /></span>
            {tapeTarget !== null && <TapeHeldCells windowId={tapeTarget.windowId} code={row.info.code} />}
            {variant.purpose === "watch" && targetList.symbols.includes(row.info.code) && <span className="max-w-[9rem] flex-none truncate text-xs text-text-2">✓ {targetList.name}에 있음</span>}
          </span>
          <span data-cell="market" className="justify-self-start whitespace-nowrap rounded-s bg-raised px-1 text-xs text-text-2">{row.info.kind === "etf" || row.info.kind === "etn" ? KIND_LABEL[row.info.kind] : MARKET_LABEL[row.info.market]}</span>
          <QuoteCells quote={bySymbol.get(row.info.code)} />
        </> : <>
          <span><CompanyMark code={row.info.code} name={row.info.name} size="result" /></span>
          <span className="flex min-w-0 flex-col">
            <span className="min-w-0 truncate" data-symbol-name=""><Marked text={row.info.name} query={query} strong /></span>
            <span className="flex min-w-0 items-center gap-2">
              <span className="flex-none whitespace-nowrap text-xs text-text-3"><Marked text={row.info.code} query={query} /></span>
              {tapeTarget !== null && <TapeHeldCells windowId={tapeTarget.windowId} code={row.info.code} />}
              {variant.purpose === "watch" && targetList.symbols.includes(row.info.code) && <span className="min-w-0 truncate text-xs text-text-2">✓ {targetList.name}에 있음</span>}
            </span>
          </span>
          <PhoneQuoteCell quote={bySymbol.get(row.info.code)} showPrice={query === ""} />
          <PhoneWatchStar included={allSymbols.has(row.info.code)} disabled={!selectable} name={row.info.name} addName={lists.length > 1 ? targetList.name : WATCHLIST_TITLE} removeName={WATCHLIST_TITLE} onToggle={() => toggleOrAdd(row.info, true)} />
        </>) : <>
          <span className="text-text-3">{row.command.icon ? <row.command.icon size={16} /> : <ChevronIcon size={16} />}</span>
          <span className="min-w-0 truncate"><Marked text={row.command.label} query={query} /></span>
          {desktop && row.command.shortcut && <span className="flex items-center gap-0.5 text-text-3 phone:hidden [@media(hover:none)]:hidden">{keyParts(row.command.shortcut).map((part, index) => <Kbd key={index} variant="box">{part}</Kbd>)}</span>}
        </>}
      </li>
    </Fragment>)}
    {familyRows.length > 0 && <li role="presentation" data-find-windows="" className={`mx-3 py-3 ${browsingWindows ? "" : "border-t border-line"}`}>
      <ul role="presentation" className="space-y-4">
        {WINDOW_FAMILIES.map(({ id, label }) => {
          const members = familyRows.filter(({ row }) => row.group === `family-${id}`);
          return members.length > 0 && <li key={id} role="presentation"><WindowOptionGroup label={label}>{members.map(({ row, index }) => windowOption(row, index))}</WindowOptionGroup></li>;
        })}
      </ul>
    </li>}
    {bodyStatus === "empty" && showsFirstSymbols && !browsingEtfs && <li role="presentation"><EmptyState title="종목 이름이나 코드를 입력하세요" /></li>}
    {quickWindowsNode}
    {firstWatchIndex === -1 && phoneShortcutsNode}
    {bodyStatus === "error" && search.isError ? <li role="presentation"><ErrorState message={search.error.message} retry={() => void search.refetch()} /></li>
      : bodyStatus === "loading" ? <li role="presentation"><Skeleton label="종목 찾는 중" shape="row" /></li>
      : bodyStatus === "empty" && browsingEtfs ? <li role="presentation"><EmptyState title="ETF 이름이나 코드를 입력하세요" /></li>
      : filteredEmpty ? <li role="presentation"><EmptyState title="조건에 맞는 종목이 없습니다" action="전체에서 찾기" onAction={() => setMarket("all")}><span className="flex flex-col items-center gap-2">{MARKET_FILTERS.find((filter) => filter.value === market)?.label} 안에서는 찾지 못했습니다.<button type="button" className="btn" onClick={resetInput}>입력 지우기</button></span></EmptyState></li>
      : bodyStatus === "empty" && !showsFirstSymbols ? <li role="presentation"><EmptyState title="맞는 항목이 없습니다" action="입력 지우기" onAction={resetInput}>{tapeTarget !== null ? "종목 이름·코드·초성을 입력하세요." : offersWindows ? "종목 이름·코드·초성, 창 이름이나 > 명령을 입력하세요." : "종목 이름·코드·초성이나 > 명령을 입력하세요."}</EmptyState></li>
      : null}
    {quotes.isError && <li role="presentation"><ErrorState message="시세를 받지 못했습니다. 종목은 계속 열 수 있습니다." retry={() => void quotes.refetch()} /></li>}
  </ul>;

  if (inline !== undefined) return <>
    {marketFilterNode && <div className="phone-view-choice">{marketFilterNode}</div>}
    {idle ? inline.idle : offline ? offlineNode : resultsNode}
    <div className="phone-find-dock">
      <div className="phone-find-field">
        <label>
          <SearchIcon size={20} />
          {inputNode}
        </label>
        {input !== "" && <button type="button" aria-label="검색어 지우기" className="phone-find-clear" onMouseDown={(e) => e.preventDefault()} onClick={resetInput}><CloseIcon /></button>}
      </div>
    </div>
  </>;

  return <CommandFrame solid panelClassName={desktop ? "find-drop" : undefined} labelledBy={`${ids}-title`} onClose={dismiss} width="h-[min(640px,80dvh)] w-[min(840px,calc(100vw-32px))]">
    <div className="flex min-h-0 flex-1 flex-col" data-opens-chart="press">
      <h2 id={`${ids}-title`} className="sr-only">{variant.purpose === "watch" ? "관심종목에 넣을 종목 검색" : tapeTarget !== null ? "미니 그리드에 넣을 종목 검색" : "종목 검색"}</h2>
      {variant.purpose === "open" && mode.kind === "symbols" && activeWinLocked && activeWin && (
        <div role="status" className="flex flex-none items-center justify-between gap-2 bg-[var(--warning-soft)] px-4 py-1 text-xs text-warning" data-testid="search-lock-warning">
          <span className="inline-flex items-center gap-1"><LockIcon size={13} />활성 창({windowName(layoutWindows, activeWin)})은 종목 고정 상태입니다.</span>
          <button
            type="button"
            className="btn text-xs"
            onClick={() => {
              setUnlockOnApply(true);
              inputRef.current?.focus();
            }}
          >
            고정 해제 후 변경
          </button>
        </div>
      )}
      {variant.purpose === "watch" && watchCap !== null && allSymbols.size >= watchCap && (
        <div role="status" data-testid="search-watch-cap-notice" className="flex-none bg-[var(--warning-soft)] px-4 py-1 text-xs text-warning">
          {allSymbols.size > watchCap ? watchlistOverCapNotice(watchCap) : watchlistAtCapNotice(watchCap)}
        </div>
      )}
      <div className="find-head flex flex-none flex-wrap items-center gap-2 border-b border-line px-4 py-3 focus-within:border-line-strong phone:px-3 phone-land:py-1">
        <div className={desktop ? "find-field" : "contents"}>
        <label className="flex min-w-0 flex-1 items-center gap-2 text-l text-text-3">
          <SearchIcon size={20} />
          {inputNode}
        </label>
        {desktop && input !== "" && <button type="button" aria-label="검색어 지우기" title="지우기" className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={resetInput}><CloseIcon size={12} /></button>}
        </div>
        {desktop ? (
          <button type="button" aria-label="검색 닫기" className="icon-btn order-last" onClick={dismiss}><CloseIcon /></button>
        ) : (
          <button
            type="button"
            aria-label={input !== "" ? "지우기" : "닫기"}
            className="icon-btn h-11 w-11 min-h-[var(--touch-min)] min-w-[var(--touch-min)] flex-none"
            onClick={input !== "" ? resetInput : dismiss}
          >
            <CloseIcon />
          </button>
        )}
        {marketFilterNode}
      </div>
      {offline ? offlineNode : <div className="flex min-h-0 flex-1">
        {resultsNode}
        {desktop && (selected?.kind === "symbol" ? <SearchPreview key={selected.info.code} info={selected.info} quote={bySymbol.get(selected.info.code)} onOpenPage={close} />
          : selected?.kind === "window" ? <WindowPreview kind={selected.windowKind} openCount={openCountOf(selected.windowKind)} blocked={windowBlocked(selected.windowKind)} />
          : commandMode ? null
          : <aside className="w-[280px] flex-none space-y-3 border-l border-line p-4 text-text-2 phone:hidden"><h3 className="font-medium text-text">{tapeTarget !== null ? "종목 찾기" : offersWindows ? "종목·창·명령 찾기" : "종목·명령 찾기"}</h3><p className="text-s">종목을 고르면 현재가와 60일 추세를 볼 수 있습니다</p>{tapeTarget === null && <p className="text-xs text-text-3">&gt;로 시작하면 명령만 찾습니다</p>}</aside>)}
      </div>}
      {tapeTarget !== null ? <TapeCellSearchFooter target={tapeTarget} hints={(filled) => <><Hint keys={["↑", "↓"]}>고르기</Hint><Hint keys={["↵"]}>{filled ? "바꾸기" : "넣고 다음 빈 칸"}</Hint><Hint keys={["Esc"]}>닫기</Hint></>} onRetarget={(index) => { useSelectionStore.getState().setTapeCellSearchTarget(index); inputRef.current?.focus(); }} />
      : variant.purpose === "watch" && !commandMode ? <div className="find-foot flex flex-none items-center gap-3 border-t border-line px-4 py-2 text-xs text-text-3 phone:px-3">
        <PutTargetPill list={targetList} above={putAbove?.above} pillRef={pillRef} onBack={() => inputRef.current?.focus()} onType={(char) => { setInput((value) => value + char); inputRef.current?.focus(); }} />
        <span className="flex-1" />
        <div role="group" aria-label="키 안내" className="flex items-center gap-3 phone:hidden">{hints}</div>
      </div> : <div role="group" aria-label="키 안내" className="find-foot flex flex-none items-center gap-3 border-t border-line px-4 py-2 text-xs text-text-3 phone:hidden">{hints}</div>}
    </div>
  </CommandFrame>;
}

function WindowOptionGroup({ label, children }: { label: string; children: ReactNode }) {
  return <>
    <div aria-hidden="true" className="pb-2 text-xs font-medium text-text-3">{label}</div>
    <ul role="group" aria-label={label} className="flex flex-wrap gap-2">{children}</ul>
  </>;
}

function Hint({ keys, joiner = "", children }: { keys: readonly string[]; joiner?: string; children: string }) {
  return <span className="flex items-center gap-1 whitespace-nowrap">
    <span className="flex items-center gap-0.5">{keys.map((key, index) => <Fragment key={key}>{index > 0 && joiner && <span>{joiner}</span>}<Kbd variant="box">{key}</Kbd></Fragment>)}</span>
    {children}
  </span>;
}

function QuoteCells({ quote }: { quote: Quote | undefined }) {
  return <>
    <span aria-label="현재가" className="whitespace-nowrap text-right text-text">{quote ? quote.price.toLocaleString("ko-KR") : ""}</span>
    <span aria-label="등락률" className="min-w-0">
      {quote ? <RateBadge direction={directionOf(quote.changeRate)}>{formatPercent(quote.changeRate)}</RateBadge> : <span className="block px-1 py-0.5 text-right text-text-3">—</span>}
    </span>
  </>;
}

function Marked({ text, query, strong = false }: { text: string; query: string; strong?: boolean }) {
  const segments = highlight(text, query);
  const matched = segments.some((seg) => seg.match);
  const rest = matched ? "font-medium text-text-2" : strong ? "font-medium text-text" : "";
  return segments.map((seg, i) => seg.match ? <mark key={i} className="bg-transparent font-semibold text-text">{seg.text}</mark> : <span key={i} className={rest}>{seg.text}</span>);
}

function PhoneQuoteCell({ quote, showPrice = false }: { quote: Quote | undefined; showPrice?: boolean }) {
  return (
    <span className="flex min-w-0 flex-col items-end justify-self-end whitespace-nowrap">
      {showPrice && (
        <span aria-label="현재가" className="num text-b font-semibold text-text">
          {quote ? quote.price.toLocaleString("ko-KR") : "—"}
        </span>
      )}
      <span aria-label="등락률" className="min-w-0">
        {quote ? <RateBadge direction={directionOf(quote.changeRate)}>{formatPercent(quote.changeRate)}</RateBadge> : <span className="block px-1 py-0.5 text-right text-text-3">—</span>}
      </span>
    </span>
  );
}

function PhoneWatchStar({ included, disabled, name, addName, removeName, onToggle }: { included: boolean; disabled: boolean; name: string; addName: string; removeName: string; onToggle: () => void }) {
  const label = included ? `${name} ${removeName}에서 빼기` : `${name} ${addName}에 넣기`;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={included}
      disabled={disabled}
      onPointerMove={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      className={`group/star flex h-11 w-11 min-h-[var(--touch-min)] min-w-[var(--touch-min)] flex-none items-center justify-center justify-self-end rounded-s opacity-100 disabled:text-[var(--text-off)] ${included ? "text-warning" : "text-text-3"} ${disabled ? "" : "hover:bg-hover hover:text-warning"}`}
    >
      <Icon size={16} path={ICON_PATHS.star} fill={included ? "currentColor" : "none"} />
    </button>
  );
}

function WatchStar({ included, disabled, addName, removeName, onToggle }: { included: boolean; disabled: boolean; addName: string; removeName: string; onToggle: () => void }) {
  return <><span className="sr-only">{included ? "관심종목" : ""}</span><span aria-hidden="true" title={disabled ? undefined : `${included ? `${removeName}에서 빼기` : `${addName}에 넣기`} · Ctrl+↵`}
    onPointerMove={(e) => e.stopPropagation()} onMouseDown={(e) => e.preventDefault()}
    onClick={(e) => { e.stopPropagation(); if (!disabled) onToggle(); }}
    className={`group/star flex h-4 w-4 flex-none items-center justify-center rounded-s phone:h-11 phone:w-11 [@media(hover:none)]:h-11 [@media(hover:none)]:w-11 ${disabled ? "" : "hover:bg-hover"} ${included ? "text-warning" : "text-text-3 opacity-0 group-hover/row:opacity-100 group-aria-selected/row:opacity-100 phone:opacity-100 [@media(hover:none)]:opacity-100"} ${disabled ? "" : "hover:text-warning"}`}>
    <Icon size={14} path={ICON_PATHS.star} fill={included ? "currentColor" : "none"} />
  </span></>;
}
