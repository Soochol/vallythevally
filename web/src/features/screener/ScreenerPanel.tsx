import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { ScreenerFunnel } from "../../api/generated/ScreenerFunnel";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerSignal } from "../../api/generated/ScreenerSignal";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import type { ScreenerHistorySort } from "../../api/generated/ScreenerHistorySort";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useUpdateCommands } from "../../api/screener";
import type { WindowId } from "../../layout/kinds";
import { hasCustomConditions, screenHold } from "../../lib/customCondition";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import {
  firstMinutePeriod,
  hasMinuteConditions,
  hasQuoteRatioConditions,
  hasQuoteTotalsConditions,
  hasQuoteWallConditions,
  isUpdating,
  kstDateFromUnix,
  type RunBlock,
  runBlock,
  type ScreenerQuickPreset,
  showsUpdateBand,
} from "../../lib/screener";
import { isTypingTarget } from "../../lib/typingTarget";
import { activeListWindow, registerListWindow, touchWindow } from "../../stores/activeWindow";
import { useConditionLink } from "../../stores/conditionLink";
import { useCodeStage } from "../../stores/customIndicatorStage";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import {
  type PastRun,
  pastShownOf,
  pastShownResult,
  pastWindowKey,
  pastWindowOf,
  screenKey,
  type ScreenRun,
  searchOf,
  shownResult,
  useScreenerStore,
} from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { ChevronIcon, ClockIcon, SpinnerIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { draftMinuteBars, draftOf, setMinuteBars } from "../screen-dialog/screenForm";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { Segmented } from "../ui/Segmented";
import { useWindowHeadSlot, WindowHeadSlot, WindowHeadState } from "../workspace/windowHeadSlot";
import { useWindowVisible } from "../workspace/windowVisibility";
import { CHANGED, ChangedBadge } from "./ChangedBadge";
import {
  blocksFromRefusals,
  checkPastDraft,
  checkPastScreen,
  defaultPastRange,
  pastRowKey,
  sortPastRows,
  todayKstDate,
} from "./pastEligibility";
import { dayLineKey, levelOf, useDayLineStore } from "./dayLines";
import { DeferredConditionRows } from "./DeferredSentenceFields";
import { NearMisses } from "./NearMisses";
import { useActiveScreen } from "./offConditions";
import { groupsByDay } from "./pastDays";
import { useFunnel } from "./useFunnel";
import { PastPeriodBar } from "./PastPeriodBar";
import { type PastKeyboardFocusRequest, PastResults } from "./PastResultTable";
import type { PhoneScreenerViewProps } from "./PhoneScreenerView";
import { dropPendingOpen, type MinuteOpenSync, openResult, pendingResultCode } from "./resultActions";
import { type ResultTableDiff, useResultDiff } from "./resultDiff";
import { nextResult, resultKeyAction } from "./results";
import type { KeyboardFocusRequest } from "./ResultTable";
import { type ChosenScreen, FIX_INVALID, type ScreenEditing, type ScreenEntry } from "./screenEditing";
import { PastResultSortMenu, ResultSortMenu } from "./ResultSortMenu";
import { ResultSummary } from "./ResultSummary";
import { matchedColumnSpan, ScreenerColumnPicker } from "./ScreenerColumnPicker";
import { useResultColumns } from "./useResultColumns";
import { Results, type ScreenerTableSlotProps } from "./ScreenerResults";
import { NoScreen, StatusErrorBand, UpdateBand, writerNotice, WriterStatus } from "./ScreenerStatusBands";
import { EditConditionsButton, SentenceEditor } from "./SentenceEditor";
import { matchedColumnPx, matchedConditionTotal } from "./MatchedConditions";
import { useCustomContext, useScreenHold } from "./customContext";
import { useScreenEditing } from "./useScreenEditing";
import { useNewDataRerun } from "./useNewDataRerun";
import { useScreenerLive } from "./useScreenerLive";
import { STATUS_POLL_MS, useStoreStatus } from "./useScreenerStatusHooks";

const RAIL_POLL_MS = 10_000;
const NO_CONDITIONS: Screen["conditions"] = [];
const TODAY_SETTLE_MS = 250;
const PAST_SETTLE_MS = 450;

interface KeptResult {
  readonly screen: Screen;
  readonly result: ScreenerResult;
}

const passedLevel = (screen: Screen, symbol: SymbolCode, day: KstDate): number | undefined =>
  useDayLineStore.getState().lines[dayLineKey(symbol, day, levelOf(screen))]?.level ?? undefined;

const mountedWindows: WindowId[] = [];
let lastTouchedWindow: WindowId | null = null;
const ownsKeys = (id: WindowId | null) => {
  if (id === null) return true;
  const touched = lastTouchedWindow !== null && mountedWindows.includes(lastTouchedWindow);
  return (touched ? lastTouchedWindow : mountedWindows[0]) === id;
};
function useMountedWindow(id: WindowId | null) {
  useEffect(() => {
    if (id === null) return;
    mountedWindows.push(id);
    return () => {
      mountedWindows.splice(mountedWindows.indexOf(id), 1);
    };
  }, [id]);
}

const toast = (text: string) => useSelectionStore.getState().showToast(text);
const openDialog = (window: WindowId | null) => useSelectionStore.getState().openScreenEditor(window);
const createInDialog = (screenEditing: ScreenEditing, window: WindowId | null) => {
  screenEditing.create();
  openDialog(window);
};

function useWatchedSymbol(sender: WindowId | null): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => watchedSymbol(s.layout, sender, activeCell, s.groupSymbols));
}

function useEditorDock(id: WindowId | null) {
  const beside = useCodeStage((s) => id !== null && s.windowId === id);
  const [docked, setDocked] = useState(false);
  useEffect(() => setDocked(beside), [beside]);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return { beside, docked, slot, setSlot };
}

function useMenuToggle() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);
  return { open, toggle: () => setOpen((o) => !o), close, root, button };
}

export function ScreenerUpdatingMark() {
  const status = useStoreStatus(RAIL_POLL_MS).data;
  if (!isUpdating(status) && status?.writer?.state !== "updating") return null;
  return (
    <span className="text-text">
      <SpinnerIcon size={10} />
      <span className="sr-only">업데이트 중</span>
    </span>
  );
}

export interface ScreenerSurface {
  readonly selectedSymbol: SymbolCode | null;
  readonly fitColumns: boolean;
  readonly editingDraft?: boolean;
  readonly onOpenStock: (row: ScreenerRow, listSymbols: readonly SymbolCode[]) => void;
  readonly renderTable: (props: ScreenerTableSlotProps) => ReactNode;
  readonly renderPhoneView: (props: PhoneScreenerViewProps) => ReactNode;
}

export function ScreenerPanel({
  id,
  surface,
}: {
  id: WindowId | null;
  surface?: ScreenerSurface;
}) {
  const { editing: screenEditing, view, query: screens } = useScreenEditing(id);
  const desktopMedia = useMediaQuery(DESKTOP_QUERY);
  const desktop = surface === undefined && desktopMedia;
  const windowKey = pastWindowKey(id);
  const { chosen, offKeys } = useActiveScreen(view.chosen, windowKey);
  const screen = chosen?.screen ?? null;
  const run = chosen?.run ?? null;
  const statusQuery = useStoreStatus(STATUS_POLL_MS);
  const status = statusQuery.data;
  const block = status ? runBlock(status) : null;
  const pastWindow = useScreenerStore((s) => pastWindowOf(s.pastWindows, windowKey));
  const setWindowMode = useScreenerStore((s) => s.setWindowMode);
  const setPastRange = useScreenerStore((s) => s.setPastRange);
  const setPastSort = useScreenerStore((s) => s.setPastSort);
  const setPastSelected = useScreenerStore((s) => s.setPastSelected);
  const runHistory = useScreenerStore((s) => s.runHistory);
  const followPastDay = useScreenerStore((s) => s.followPastDay);
  const setFollowPastDay = useScreenerStore((s) => s.setFollowPastDay);
  const effectiveMode = surface !== undefined ? "today" : pastWindow.mode;
  const isPast = effectiveMode === "past";
  const { hold, stamp } = useScreenHold(screen);
  const broken = hold?.kind === "broken";
  const held = hold !== null;
  const maxPastDay = status?.lastDay ?? todayKstDate();
  const pastRange = useMemo(
    () => pastWindow.range ?? defaultPastRange(maxPastDay, "1y"),
    [pastWindow.range, maxPastDay],
  );
  const currentScreenKey = useMemo(() => (screen ? screenKey(screen) : null), [screen]);
  const [editing, setEditing] = useState(false);
  const pastEligibility = useMemo(
    () => (isPast && chosen ? checkPastDraft({ ...chosen.draft, conditions: chosen.draft.conditions.filter((line) => !offKeys.includes(line.key)) }) : null),
    [isPast, chosen, offKeys],
  );
  const pastRunForScreen = useMemo<PastRun>(() => {
    const { run: held } = pastWindow;
    if (held.kind === "idle" || currentScreenKey === null) return { kind: "idle" };
    if (held.stamp !== stamp) return { kind: "idle" };
    if (screenKey(held.screen) === currentScreenKey) return held;
    const keeps = held.screen.id === screen?.id && !editing && (pastEligibility?.blocks.length ?? 0) === 0;
    const shown = keeps ? pastShownOf(held) : null;
    return shown === null ? { kind: "idle" } : { ...searchOf(held), kind: "running", shown };
  }, [pastWindow, currentScreenKey, stamp, screen, editing, pastEligibility]);
  const pastResult = pastShownResult(pastRunForScreen);
  const pastRows = useMemo(
    () => (pastResult ? sortPastRows(pastResult.rows, pastWindow.sort) : []),
    [pastResult, pastWindow.sort],
  );
  const activePastBlocks = useMemo(() => {
    if (!isPast) return [];
    if (pastEligibility && pastEligibility.blocks.length > 0) return pastEligibility.blocks;
    if (pastRunForScreen.kind === "refused" && screen) return blocksFromRefusals(pastRunForScreen.refused, screen);
    return [];
  }, [isPast, pastEligibility, pastRunForScreen, screen]);
  const sort = useScreenerStore((s) => s.sort);
  const kept = useRef<KeptResult | null>(null);
  const ownResult = shownResult(run);
  if (screen && ownResult) kept.current = { screen, result: ownResult };
  const carried = desktop && ownResult === null && run?.kind !== "failed" && screen !== null && !editing && !held && block === null && kept.current?.screen.id === screen.id ? kept.current : null;
  const result = ownResult ?? carried?.result ?? null;
  const shownScreen = carried?.screen ?? screen;
  const shownRun: ScreenRun | null = carried ? { kind: "running", screen: carried.screen, key: screenKey(carried.screen), shown: { result: carried.result } } : run;
  const [liveSession, setLiveSession] = useState(0);
  const diffScopeKey = useMemo(
    () => (shownScreen ? `${liveSession}:${shownScreen.id}:${shownScreen.minuteBars ?? "confirmed"}:${JSON.stringify(shownScreen.conditions)}:${shownScreen.markets.join(",")}:${shownScreen.exclude.join(",")}:${shownScreen.orWithPrevious?.join(",") ?? ""}` : null),
    [liveSession, shownScreen],
  );
  const diffInputRows = result && !(result.rows.length === 0 && result.missingSummary > 0) ? result.rows : null;
  const resultDiff = useResultDiff({
    scopeKey: diffScopeKey,
    rows: diffInputRows,
    sort,
  });
  const rows = resultDiff.rows;
  const tableDiff: ResultTableDiff = useMemo(
    () => ({
      entries: resultDiff.entries,
      enteredCount: resultDiff.enteredCount,
      exitedCount: resultDiff.exitedCount,
      announcement: resultDiff.announcement,
    }),
    [resultDiff.entries, resultDiff.enteredCount, resultDiff.exitedCount, resultDiff.announcement],
  );
  const [onlyBothBuy, setOnlyBothBuy] = useState(false);
  const [localSelected, setLocalSelected] = useState<SymbolCode | null>(null);
  const screenId = screen?.id ?? null;
  const isDirty = chosen?.dirty ?? false;
  const cancelAutoRerun = useScreenerStore((s) => s.cancelAutoRerun);
  useEffect(() => {
    setOnlyBothBuy(false);
    setLocalSelected(null);
    setPastSelected(windowKey, null);
    cancelAutoRerun();
  }, [screenId, windowKey, setPastSelected, cancelAutoRerun]);
  const dialogOpen = useSelectionStore((s) => s.dialog?.kind === "screen");
  const dock = useEditorDock(id);
  useEffect(() => {
    if (dock.beside) setEditing(true);
  }, [dock.beside]);
  useEffect(() => useConditionLink.subscribe(({ shelved }, previous) => {
    if (shelved !== previous.shelved && shelved?.window === id && shelved.screen === screenId) setEditing(true);
  }), [id, screenId]);
  const linkedLine = useConditionLink((s) => s.link?.window === id && s.link.line !== null);
  const openedLineBeside = dock.beside && linkedLine;
  const searchOwed = useConditionLink((s) => id !== null && s.owedSearch?.window === id && s.owedSearch.screen === screenId);
  useEffect(() => {
    if (editing || isDirty) cancelAutoRerun();
  }, [editing, isDirty, cancelAutoRerun]);
  const filteredRows = useMemo(
    () => (onlyBothBuy ? rows.filter((row) => (row.programNetMillionWon ?? 0) > 0 && (row.whaleNetMillionWon ?? 0) > 0) : rows),
    [rows, onlyBothBuy],
  );
  const queryClient = useQueryClient();
  const unlinked = useLayoutStore((s) => id !== null && (s.layout.windows.find((w) => w.id === id)?.link ?? null) === null);
  const watched = useWatchedSymbol(id);
  const active = surface ? surface.selectedSymbol : unlinked ? localSelected : watched;
  const [keyboardFocus, setKeyboardFocus] = useState<KeyboardFocusRequest | null>(null);
  const [pastKeyboardFocus, setPastKeyboardFocus] = useState<PastKeyboardFocusRequest | null>(null);
  const pastSelectedKey = pastWindow.selected ? pastRowKey(pastWindow.selected) : null;
  const minuteSyncFor = useCallback((code: SymbolCode): MinuteOpenSync | undefined => {
    const matched = result?.rows.find((row) => row.symbol === code);
    const period = screen ? firstMinutePeriod(screen, matched?.matchedConditions) : null;
    if (!period || !screen) return undefined;
    const quoteTotalsShares = hasQuoteTotalsConditions(screen) || undefined;
    const quoteRatio = hasQuoteRatioConditions(screen) || undefined;
    const venue = hasQuoteWallConditions(screen) || quoteTotalsShares || quoteRatio ? "krx" : undefined;
    if (matched?.matchedAt !== undefined && result) {
      const matchedDay = kstDateFromUnix(matched.matchedAt);
      return { period, jumpDate: matchedDay < result.asOf ? matchedDay : null, venue, quoteTotalsShares, quoteRatio };
    }
    return { period, jumpDate: null, venue, quoteTotalsShares, quoteRatio };
  }, [screen, result]);
  const openOptionsFor = useCallback((code: SymbolCode) => {
    if (!result) return { minuteSync: minuteSyncFor(code) };
    const marked = result.rows.find((row) => row.symbol === code)?.signals;
    return { minuteSync: minuteSyncFor(code), signals: { list: marked ?? [], asOf: result.asOf, level: shownScreen ? passedLevel(shownScreen, code, result.asOf) : undefined } };
  }, [result, shownScreen, minuteSyncFor]);
  const onOpenStock = surface?.onOpenStock;
  const select = useCallback((code: SymbolCode) => {
    if (onOpenStock) {
      const clicked = filteredRows.find((row) => row.symbol === code);
      if (clicked) {
        onOpenStock(clicked, filteredRows.map((row) => row.symbol));
        return;
      }
    }
    if (unlinked) setLocalSelected(code);
    void openResult(queryClient, code, id, openOptionsFor(code));
  }, [onOpenStock, filteredRows, queryClient, id, unlinked, openOptionsFor]);
  const selectByKey = useCallback((code: SymbolCode) => {
    if (onOpenStock) {
      const target = filteredRows.find((row) => row.symbol === code);
      if (target) {
        onOpenStock(target, filteredRows.map((row) => row.symbol));
        return;
      }
    }
    if (unlinked) setLocalSelected(code);
    setKeyboardFocus((previous) => ({ code, seq: (previous?.seq ?? 0) + 1 }));
    void openResult(queryClient, code, id, openOptionsFor(code));
  }, [onOpenStock, filteredRows, queryClient, id, unlinked, openOptionsFor]);
  const openPastRow = useCallback((row: ScreenerHistoryRow) => {
    setPastSelected(windowKey, { symbol: row.symbol, day: row.day });
    const matched = pastRows.filter((held) => held.symbol === row.symbol).flatMap((held): readonly ScreenerSignal[] => held.signals ?? [{ name: "", period: "D", date: held.day }]);
    void openResult(queryClient, row.symbol, id, { pastDay: row.day, signals: { list: matched, asOf: row.day, level: screen ? passedLevel(screen, row.symbol, row.day) : undefined } });
  }, [windowKey, setPastSelected, queryClient, id, pastRows, screen]);
  const selectPastByKey = useCallback((row: ScreenerHistoryRow) => {
    const key = pastRowKey(row);
    setPastKeyboardFocus((previous) => ({ key, seq: (previous?.seq ?? 0) + 1 }));
    openPastRow(row);
  }, [openPastRow]);
  const { refresh: refreshStatus } = useUpdateCommands();
  const windowVisible = useWindowVisible();
  const live = useScreenerLive({
    screen: isPast ? null : screen,
    dirty: isDirty,
    status,
    onStatusRefresh: () => refreshStatus(),
    windowVisible: surface === undefined || windowVisible,
  });
  const { active: liveActive, stop: stopLive } = live;
  useEffect(() => {
    if (held && liveActive) stopLive();
  }, [held, liveActive, stopLive]);
  const startLive = useCallback((): boolean => {
    if (!chosen || chosen.saving) return false;
    if (!chosen.runnable.ok) {
      void screenEditing.run();
      if (desktop) setEditing(true);
      else toast(FIX_INVALID);
      return false;
    }
    if (!status || block !== null || held) return false;
    setLiveSession((n) => n + 1);
    live.start(chosen.screen);
    return true;
  }, [live, chosen, screenEditing, status, block, desktop, held]);
  const runPast = useCallback(() => {
    if (!chosen || chosen.saving) return;
    if (!chosen.runnable.ok) {
      void screenEditing.run();
      if (desktop) setEditing(true);
      else toast(FIX_INVALID);
      return;
    }
    if (held || checkPastScreen(chosen.screen).blocks.length > 0) return;
    void runHistory(windowKey, {
      screen: chosen.screen,
      from: pastRange.from,
      to: pastRange.to,
      sort: pastWindow.sort,
    });
  }, [chosen, screenEditing, desktop, held, runHistory, windowKey, pastRange.from, pastRange.to, pastWindow.sort]);
  const [runRequested, setRunRequested] = useState(false);
  const livePolling = live.phase.kind === "polling";
  useEffect(() => {
    if (!livePolling) setRunRequested(false);
  }, [livePolling]);
  const runNow = useCallback(() => {
    if (isPast) {
      runPast();
      return;
    }
    if (startLive()) setRunRequested(true);
  }, [isPast, runPast, startLive]);
  const searching = !held && (run?.kind === "running" || (runRequested && livePolling));
  const runBlocked = !status || block !== null;
  const followMinutePeriod = useScreenerStore((s) => s.followMinutePeriod);
  const setFollowMinutePeriod = useScreenerStore((s) => s.setFollowMinutePeriod);
  const minute = screen !== null && hasMinuteConditions(screen);
  const bothBuyKnown = rows.some((row) => row.programNetMillionWon !== undefined) && rows.some((row) => row.whaleNetMillionWon !== undefined);
  const toggleBothBuy = () => setOnlyBothBuy((on) => !on);
  const [customPeriodOpen, setCustomPeriodOpen] = useState(false);
  const customPeriodFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!isPast) setCustomPeriodOpen(false);
  }, [isPast]);
  const panel = useRef<HTMLElement>(null);
  const titleSlot = useWindowHeadSlot(id, "title");
  const openCustomPeriod = useCallback(() => {
    customPeriodFocus.current = (titleSlot ?? panel.current)?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null;
    setCustomPeriodOpen(true);
  }, [titleSlot]);
  const viewItems: MenuItem[] = isPast
    ? [
        { kind: "action", label: "기간 직접 고르기…", onSelect: openCustomPeriod },
        { kind: "check", label: "누르면 매칭일로 이동", checked: followPastDay, onSelect: () => setFollowPastDay(!followPastDay) },
      ]
    : [
        ...(minute ? [{ kind: "check", label: "주기 따라가기", checked: followMinutePeriod, onSelect: () => setFollowMinutePeriod(!followMinutePeriod) } satisfies MenuItem] : []),
        ...(bothBuyKnown || onlyBothBuy ? [{ kind: "check", label: "양매수만 보기", checked: onlyBothBuy, onSelect: toggleBothBuy } satisfies MenuItem] : []),
      ];
  const panelItems: MenuItem[] = viewItems.length > 0 ? [{ kind: "separator" }, ...viewItems] : [];
  const pairRows = surface?.renderTable === undefined;
  const matched = useMemo(() => (result ? matchedColumnSpan(rows, result.asOf, minute) : "day"), [result, rows, minute]);
  const columns = useResultColumns(panel, screen?.conditions ?? NO_CONDITIONS, { fitToWidth: surface ? surface.fitColumns : true, pairRows, matched, conditionColumnPx: screen ? matchedColumnPx(matchedConditionTotal(screen)) : 0 });
  const setSort = useScreenerStore((s) => s.setSort);
  const minuteResult = result?.minuteBasis !== undefined || minute;
  const summary = isPast
    ? <span className="min-w-1 flex-1" />
    : <ResultSummary result={broken ? null : result} status={status} diff={tableDiff} filtered={onlyBothBuy ? { shown: filteredRows.length, total: rows.length } : null} />;
  const handlePastSort = useCallback((next: ScreenerHistorySort) => {
    setPastSort(windowKey, next);
    if (!pastResult?.truncated || !chosen || chosen.saving || !chosen.runnable.ok) return;
    if (held || checkPastScreen(chosen.screen).blocks.length > 0) return;
    const from = pastRunForScreen.kind !== "idle" ? pastRunForScreen.from : pastRange.from;
    const to = pastRunForScreen.kind !== "idle" ? pastRunForScreen.to : pastRange.to;
    void runHistory(windowKey, {
      screen: chosen.screen,
      from,
      to,
      sort: next,
    });
  }, [setPastSort, windowKey, pastResult, chosen, held, pastRunForScreen, pastRange.from, pastRange.to, runHistory]);
  const allExtraColumns = [...columns.shown, ...columns.hidden];
  const tools = isPast
    ? screen && !broken && pastRows.length > 0 && <PastResultSortMenu sort={pastWindow.sort} onSort={handlePastSort} />
    : screen && !broken && rows.length > 0 && (
        <>
          {pairRows && <ResultSortMenu sort={sort} extra={allExtraColumns} minute={minuteResult} onSort={setSort} />}
          <ScreenerColumnPicker conditions={screen.conditions} hidden={columns.hidden} minute={minuteResult} pairRows={pairRows} />
        </>
      );
  const draftOpen = editing || dialogOpen || Boolean(surface?.editingDraft);
  const autoRunKey = !isPast && !held && chosen && chosen.runnable.ok && !chosen.saving && !runBlocked && !(draftOpen && isDirty && !openedLineBeside && !searchOwed) ? `${screenKey(chosen.screen)}\n${stamp}` : null;
  const autoRun = useRef(startLive);
  autoRun.current = startLive;
  useNewDataRerun({
    phase: live.phase.kind,
    result,
    minuteBars: screen?.minuteBars ?? "confirmed",
    ready: !isPast && autoRunKey !== null && !isUpdating(status),
    onRerun: () => { if (screen) live.start(screen); },
  });
  const follows = live.follows;
  const chosenScreen = useRef(screen);
  chosenScreen.current = screen;
  const typing = desktop && !editing && (isDirty || offKeys.length > 0);
  const settleMs = typing && kept.current?.screen.id === screenId ? TODAY_SETTLE_MS : 0;
  const settle = useRef(settleMs);
  settle.current = settleMs;
  useEffect(() => {
    if (isPast || autoRunKey === null || chosenScreen.current === null) return;
    const search = () => {
      if (chosenScreen.current === null || (!follows(chosenScreen.current) && !autoRun.current())) return;
      if (searchOwed) useConditionLink.setState({ owedSearch: null });
    };
    if (settle.current === 0 || searchOwed) return search();
    const timer = setTimeout(search, settle.current);
    return () => clearTimeout(timer);
  }, [isPast, autoRunKey, follows, searchOwed]);
  const pastReady = isPast && windowVisible && !searchOwed && !held && chosen !== null && !chosen.saving && chosen.runnable.ok && (status !== undefined || statusQuery.isError)
    && (pastEligibility?.blocks.length ?? 0) === 0 && !(draftOpen && isDirty && !openedLineBeside);
  const pastSearchKey = pastReady ? `${currentScreenKey}\n${stamp}\n${pastRange.from}\n${pastRange.to}` : null;
  const searchPast = useRef(runPast);
  searchPast.current = runPast;
  useEffect(() => {
    if (pastSearchKey === null) return;
    const { run: last } = pastWindowOf(useScreenerStore.getState().pastWindows, windowKey);
    if (last.kind !== "idle" && `${screenKey(last.screen)}\n${last.stamp}\n${last.from}\n${last.to}` === pastSearchKey) return;
    if (last.kind === "idle") return searchPast.current();
    const timer = setTimeout(() => searchPast.current(), PAST_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [pastSearchKey, windowKey]);
  useEffect(() => {
    if (!searchOwed || !isPast || held || !chosen || chosen.saving || !chosen.runnable.ok) return;
    useConditionLink.setState({ owedSearch: null });
    runPast();
  }, [searchOwed, isPast, held, chosen, runPast]);
  const [sought, setSought] = useState<SymbolCode | null>(null);
  useEffect(() => {
    if (sought === null || !isPast || pastRunForScreen.kind === "running" || pastRunForScreen.kind === "idle") return;
    setSought(null);
    const found = pastRows.find((row) => row.symbol === sought);
    if (found) selectPastByKey(found);
    else toast("이 기간에 걸린 날이 없습니다");
  }, [sought, isPast, pastRunForScreen, pastRows, selectPastByKey]);
  const pastRefused = useMemo(() => screen !== null && checkPastScreen(screen).blocks.length > 0, [screen]);
  const menuOf = useCallback((code: SymbolCode): readonly MenuItem[] => [
    { kind: "action", label: "이 종목이 걸린 날 보기", icon: <ClockIcon />, disabled: pastRefused, disabledReason: pastRefused ? "과거를 볼 수 없는 조건이 있습니다" : undefined, onSelect: () => { setWindowMode(windowKey, "past"); setSought(code); } },
  ], [pastRefused, setWindowMode, windowKey]);
  const { funnel, settling: funnelSettling } = useFunnel({
    screen,
    stamp,
    past: isPast ? pastRange : null,
    ready: desktop && windowVisible && !held && (isPast ? pastRunForScreen.kind === "done" : run?.kind === "done"),
    refreshing: live.active && live.phase.kind !== "closed",
  });
  const settling = funnelSettling || (isPast ? pastRunForScreen.kind === "running" : carried !== null);
  const nearFrom = useRef<{ readonly funnel: ScreenerFunnel; readonly screen: Screen } | null>(null);
  if (!isPast && funnel && screen && !settling) nearFrom.current = { funnel, screen };
  const near = !isPast && funnel !== null && nearFrom.current?.screen.id === screenId ? nearFrom.current : null;
  const createInPanel = () => {
    screenEditing.create();
    setEditing(true);
  };
  const createPreset = (preset: ScreenerQuickPreset) => {
    screenEditing.create();
    screenEditing.edit(() => draftOf({ id: "", ...preset.screen }));
    if (desktop) setEditing(true);
    else openDialog(id);
  };
  const createScreen = desktop ? createInPanel : () => createInDialog(screenEditing, id);
  useEffect(() => {
    if (id === null || !windowVisible || surface !== undefined) return;
    return registerListWindow(id, { fallback: true });
  }, [id, windowVisible, surface]);
  useMountedWindow(id);
  useResultKeys(
    {
      rows: broken ? [] : filteredRows,
      active,
      onSelect: selectByKey,
      onRun: runNow,
      past: isPast ? { rows: broken ? [] : pastRows, activeKey: pastSelectedKey, onSelect: selectPastByKey } : null,
    },
    () => ownsKeys(id),
    id,
    panel,
  );
  useEffect(() => dropPendingOpen, []);
  const copyMode = status?.writer !== undefined;
  const band = status !== undefined && !copyMode && showsUpdateBand(status);
  const notice = status?.writer ? writerNotice(status, status.writer) : null;
  const offline = useFeedBeforeConnect() !== null;
  const draftMinuteMode = chosen ? draftMinuteBars(chosen.draft) : "confirmed";
  const toggleMinuteMode = useCallback((mode: MinuteBarMode) => {
    screenEditing.edit((draft) => setMinuteBars(draft, mode));
  }, [screenEditing]);
  const periodBar = isPast && chosen ? (
    <PastPeriodBar
      range={pastRange}
      maxDay={maxPastDay}
      searching={pastRunForScreen.kind === "running"}
      customOpen={customPeriodOpen}
      customFocusTarget={customPeriodFocus}
      onCloseCustom={() => setCustomPeriodOpen(false)}
      onChange={(next) => setPastRange(windowKey, next)}
    />
  ) : null;
  const onPointerDownCapture = () => { lastTouchedWindow = id; };
  const onFocusCapture = () => { lastTouchedWindow = id; if (id !== null) touchWindow(id); };
  if (surface !== undefined) {
    return surface.renderPhoneView({
      panelRef: panel,
      screenEditing,
      screens,
      entries: view.entries,
      chosen,
      screen,
      run,
      result,
      searching,
      hold,
      livePhase: live.phase,
      rows,
      filteredRows,
      diff: tableDiff,
      onPurgeExited: resultDiff.purgeExited,
      onlyBothBuy,
      bothBuyKnown,
      onToggleBothBuy: toggleBothBuy,
      status,
      statusError: statusQuery.isError ? statusQuery.error.message : null,
      onRetryStatus: () => void statusQuery.refetch(),
      showUpdateBand: band,
      offline,
      block,
      runBlocked,
      draftMinuteMode,
      onMinuteModeChange: toggleMinuteMode,
      onRun: runNow,
      selected: active,
      onSelect: select,
      renderTable: surface.renderTable,
      fittedExtra: columns.shown,
      allExtraColumns,
      onPointerDownCapture,
      onFocusCapture,
    });
  }
  return (
    <aside ref={panel} aria-label="조건검색" data-chart-control data-mode={effectiveMode} className="flex min-h-0 min-w-0 flex-1 flex-col" onPointerDownCapture={onPointerDownCapture} onFocusCapture={onFocusCapture}>
      {id !== null && (
        <>
          <WindowHeadState windowId={id} text={isPast ? "과거" : "오늘"} />
          <WindowHeadSlot windowId={id} slot="tools">
            <Segmented
              mode="radio"
              size="sm"
              variant="plain"
              label="조건검색 기준"
              value={effectiveMode}
              onChange={(next) => setWindowMode(windowKey, next)}
              options={[
                { value: "today", label: "오늘" },
                { value: "past", label: "과거" },
              ]}
            />
          </WindowHeadSlot>
        </>
      )}
      {offline && status?.lastDay && <p className="flex-none border-b border-line-subtle px-3 py-1 text-xs text-text-3">저장된 일봉 {status.lastDay.slice(5).replace("-", "/")}까지 · 오늘 시세는 연결 뒤에 합칩니다</p>}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="max-h-[50%] flex-none overflow-y-auto">
          {statusQuery.isError && <StatusErrorBand message={statusQuery.error.message} onRetry={() => void statusQuery.refetch()} />}
          {!(chosen && desktop) && id !== null && <WindowHeadSlot windowId={id} slot="title"><span className="window-title">조건검색</span></WindowHeadSlot>}
          {!isPast && band && <UpdateBand status={status} />}
          {chosen && desktop ? (
            <SentenceEditor windowId={id} screenEditing={screenEditing} chosen={chosen} entries={view.entries} blocked={runBlocked} blockedHint={notice === null} pastMode={isPast} rows={(code) => <DeferredConditionRows key={chosen.source.id} windowKey={windowKey} screenId={chosen.source.id} draft={chosen.draft} offKeys={offKeys} funnel={funnel} total={isPast ? pastResult?.total ?? null : result?.rows.length ?? null} settling={settling} past={isPast} locked={chosen.saving} code={code} onChange={(change) => screenEditing.edit(change)} />} belowHead={periodBar} panelItems={panelItems} summary={summary} tools={tools} editing={editing} onEditingChange={setEditing} dock={dock.docked ? dock.slot : undefined} onRun={runNow} />
          ) : chosen ? (
            <ScreenHeader windowId={id} screenEditing={screenEditing} chosen={chosen} entries={view.entries} block={isPast ? null : block} belowHead={periodBar} panelItems={panelItems} summary={summary} tools={tools} />
          ) : desktop && id !== null ? (
            <h2 className="sr-only">조건검색</h2>
          ) : (
            <header className="flex h-[var(--win-head-h)] flex-none items-center gap-1 bg-[var(--strip-bg,var(--surface))] pl-3 pr-2 phone:hidden">
              <h2 className="text-b font-[500]">조건검색</h2>
            </header>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!isPast && status?.writer && notice && !result && (
            <p className="flex flex-none border-b border-line-subtle px-3 py-1">
              <WriterStatus state={status.writer.state} notice={notice} detailed />
            </p>
          )}
          {screen ? (
            isPast ? (
              <PastResults
                windowId={id}
                screen={screen}
                run={pastRunForScreen}
                hold={hold}
                rows={pastRows}
                blocks={activePastBlocks}
                selectedKey={pastSelectedKey}
                keyboardFocus={pastKeyboardFocus}
                grouped={desktop && groupsByDay(pastWindow.sort)}
                onSearch={runPast}
                onEdit={desktop ? () => setEditing(true) : () => openDialog(id)}
                onSelect={openPastRow}
              />
            ) : (
              <Results
                after={near && result && <NearMisses funnel={near.funnel} screen={near.screen} asOf={result.asOf} level={levelOf(near.screen)} selected={active} onSelect={select} menuOf={menuOf} />}
                menuOf={menuOf}
                hold={hold}
                windowId={id}
                fittedExtra={columns.shown}
                screen={shownScreen ?? screen}
                draftMinuteMode={draftMinuteMode}
                onMinuteModeChange={toggleMinuteMode}
                run={shownRun}
                searching={searching}
                livePhase={live.phase}
                rows={rows}
                filteredRows={filteredRows}
                diff={tableDiff}
                onPurgeExited={resultDiff.purgeExited}
                onToggleBothBuy={toggleBothBuy}
                status={status}
                block={block}
                onRun={runNow}
                onEdit={desktop ? () => setEditing(true) : () => openDialog(id)}
                selected={active}
                keyboardFocus={keyboardFocus}
                onSelect={select}
              />
            )
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <NoScreen query={screens} onCreate={createScreen} onPreset={createPreset} />
            </div>
          )}
        </div>
        {dock.docked && <div ref={dock.setSlot} className="sentence-editor-dock" />}
      </div>
    </aside>
  );
}

interface PastResultKeys {
  readonly rows: readonly ScreenerHistoryRow[];
  readonly activeKey: string | null;
  readonly onSelect: (row: ScreenerHistoryRow) => void;
}

interface ResultKeys {
  rows: readonly ScreenerRow[];
  active: SymbolCode | null;
  onSelect(code: SymbolCode): void;
  onRun(): void;
  past?: PastResultKeys | null;
  ownerId?: WindowId | null;
  ownsRun?: boolean;
}

function nextPastRow(rows: readonly ScreenerHistoryRow[], fromKey: string | null, step: -1 | 1): ScreenerHistoryRow | null {
  const at = fromKey === null ? -1 : rows.findIndex((row) => pastRowKey(row) === fromKey);
  const next = at < 0 ? (step === 1 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step));
  return next === at ? null : rows[next] ?? null;
}

export type ScreenerKeyEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented" | "target" | "preventDefault">;

export function handleResultKey(event: ScreenerKeyEvent, { rows, active, onSelect, onRun, past, ownerId, ownsRun }: ResultKeys) {
  if (useSelectionStore.getState().dialog || ownsChartKeyboard(event) || isTypingTarget(event.target)) return;
  const action = resultKeyAction(event);
  if (!action) return;
  if (action.kind === "run") {
    if (ownsRun === false) return;
    event.preventDefault();
    onRun();
    return;
  }
  const owner = activeListWindow();
  if (ownerId != null ? owner !== ownerId : owner !== null) return;
  if (past) {
    const next = nextPastRow(past.rows, past.activeKey, action.step);
    if (past.rows.length) event.preventDefault();
    if (next) past.onSelect(next);
    return;
  }
  const code = nextResult(rows, pendingResultCode() ?? active, action.step);
  if (rows.length) event.preventDefault();
  if (code) onSelect(code);
}

function useResultKeys({ rows, active, onSelect, onRun, past }: ResultKeys, owns: () => boolean, ownerId: WindowId | null, panel: { readonly current: HTMLElement | null }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (panel.current?.closest("[inert]") != null) return;
      handleResultKey(event, { rows, active, onSelect, onRun, past, ownerId, ownsRun: owns() });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, active, onSelect, onRun, past, ownerId, panel]);
}

interface HeaderProps {
  windowId: WindowId | null;
  screenEditing: ScreenEditing;
  chosen: ChosenScreen;
  entries: readonly ScreenEntry[];
  block: RunBlock | null;
  belowHead?: ReactNode;
  panelItems: readonly MenuItem[];
  summary: ReactNode;
  tools: ReactNode;
}

const BLOCK_HINT: Record<RunBlock, string> = {
  updating: "최근 관측일을 채우는 동안에는 실행할 수 없습니다",
  refetching: "수정 이력을 다시 받는 동안에는 실행할 수 없습니다",
  refetch_pending: "수정 이력을 먼저 확인해야 실행할 수 있습니다",
  missing_day: "자료가 모자라 실행할 수 없습니다",
  empty: "받은 자료가 없어 실행할 수 없습니다",
};

function ScreenHeader({ windowId, screenEditing, chosen, entries, block, belowHead, panelItems, summary, tools }: HeaderProps) {
  return (
    <header className="flex-none border-b border-line-subtle">
      <div className="flex items-center gap-1 px-3 py-2">
        <ScreenPicker windowId={windowId} screenEditing={screenEditing} entries={entries} chosen={chosen} panelItems={panelItems} />
        {chosen.dirty && <ChangedBadge />}
        {summary}
        <EditConditionsButton count={chosen.draft.conditions.length} onClick={() => openDialog(windowId)} />
        {tools}
      </div>
      {belowHead}
      {block && <p className="px-3 pb-2 text-xs leading-[1.4] text-warning">{BLOCK_HINT[block]}</p>}
    </header>
  );
}

function ScreenPicker({ windowId, screenEditing, entries, chosen, panelItems }: { windowId: WindowId | null; screenEditing: ScreenEditing; entries: readonly ScreenEntry[]; chosen: ChosenScreen; panelItems: readonly MenuItem[] }) {
  const menu = useMenuToggle();
  const name = chosen.title;
  const { shelf } = useCustomContext(entries.some((entry) => hasCustomConditions(entry.source)) ? "used" : "none");
  const items: MenuItem[] = [
    ...entries.map((entry): MenuItem => ({ kind: "radio", label: entry.title, hint: screenHold(entry.source, shelf)?.kind === "broken" ? "찾지 않음" : entry.dirty ? CHANGED : undefined, checked: entry.source.id === chosen.source.id, onSelect: () => { dropPendingOpen(); screenEditing.choose(entry.source.id); } })),
    { kind: "separator" },
    { kind: "action", label: "새 조건식…", onSelect: () => createInDialog(screenEditing, windowId) },
    ...panelItems,
  ];
  return (
    <div ref={menu.root} className="relative -ml-2 min-w-0">
      <button
        ref={menu.button}
        type="button"
        aria-label={`조건식: ${name}`}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
        className="flex min-w-0 max-w-full items-center gap-1 rounded-m px-2 py-1 hover:bg-raised phone:min-h-11"
      >
        <span className="truncate text-l font-[500]">{name}</span>
        <ChevronIcon />
      </button>
      {menu.open && (
        <Menu label="조건식 고르기" items={items} onClose={menu.close} root={menu.root} className="absolute left-0 top-[calc(100%+4px)] max-h-[60vh] min-w-[240px] overflow-auto" />
      )}
    </div>
  );
}
