import { PANEL_MENU, SentenceEditor } from "./SentenceEditor";
import { useScreenEditing } from "./useScreenEditing";
import { CHANGED, ChangedBadge } from "./ChangedBadge";
import { type ChosenScreen, FIX_INVALID, type ScreenEditing, type ScreenEntry } from "./screenEditing";
import { confirmAction } from "../overlay/Confirm";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { RefetchStatus } from "../../api/generated/RefetchStatus";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useUpdateCommands } from "../../api/screener";
import { usePublicMode } from "../../public-mode/serverMode";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { SCREENER_REFRESH_TOOLTIP, useScreenerRefreshNeedsKiwoom } from "../status/marketFeed";
import { isTypingTarget } from "../../lib/typingTarget";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import {
  dayLabel,
  excludedText,
  firstMinutePeriod,
  formatKstHm,
  formatMismatchSample,
  formatPendingSample,
  hasCalendarConditions,
  hasMinuteConditions,
  hasPendingRefetch,
  hasQuoteTotalsConditions,
  hasQuoteWallConditions,
  isUpdating,
  kstDateFromUnix,
  MINUTE_SESSION_LABEL,
  minutePeriodBadge,
  nextMinuteConfirm,
  PERIOD_NAME,
  PHASE_LABEL,
  PHASE_NOTE,
  progressLabel,
  progressPercent,
  progressText,
  PUBLIC_UPDATE_TOOLTIP,
  quoteWatermarkBadge,
  type RunBlock,
  runBlock,
  SCREENER_QUICK_PRESETS,
  type ScreenerExtraColumn,
  type ScreenerQuickPreset,
  showsUpdateBand,
  todayConfirmed,
  updateBandKind,
} from "../../lib/screener";
import { draftMinuteBars, draftOf, setMinuteBars } from "../screen-dialog/screenForm";
import { listNameFrom, MAX_WATCHLISTS } from "../../lib/watchlist";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { activeListWindow } from "../../stores/activeWindow";
import { serverNow, useServerClock } from "../../stores/serverClock";
import type { WindowId } from "../../layout/kinds";
import { type Rerun, rerunReason, type ScreenRun, shownResult, useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { buildPhoneUrl, usePhoneShellStore } from "../phone-shell";
import { showUpdateCommandError, STATUS_POLL_MS, useAutoRetryClock, useStoreStatus, useUpdateRetry } from "./useScreenerStatusHooks";
import { ChevronIcon, CloseIcon, EmptyBoxIcon, InfoIcon, MoreIcon, PenIcon, PlusIcon, SearchIcon, SpinnerIcon, WarningIcon } from "../icons";
import { OVERLAY_GAP, placeOverlay } from "../overlay/position";
import { Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { Menu, type MenuItem } from "../menu/Menu";
import { ownsChartKeyboard } from "../overlay/topLayer";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { LiveControl, LiveStatusLine } from "./LiveControl";
import { type LivePhase, useScreenerLive } from "./useScreenerLive";
import {
  installScreenerEntrySoundPrimer,
  type EntryAlertPrefs,
  type EntryNotificationAccess,
  useEntryAlertPrefs,
  useEntryNotificationAccess,
} from "./entryAlert";
import { type ResultTableDiff, useResultDiff } from "./resultDiff";
import { type KeyboardFocusRequest, RESULT_KEYS_HINT, ResultTable } from "./ResultTable";
import { activeScreenerColumns, fitScreenerColumns, ScreenerColumnPicker } from "./ScreenerColumnPicker";
import { useFitted } from "../list/useFitted";
import { dropPendingOpen, type MinuteOpenSync, openResult, openResultInCell, pendingResultCode } from "./resultActions";
import { sendSymbolsToNewWatchlist } from "../watch/membershipActions";
import { WatchBulkGroupMenu } from "../watch/WatchGroupPickerMenu";
import { nextResult, resultKeyAction } from "./results";

const RAIL_POLL_MS = 10_000;
const BADGE_MAX = 999;
const FULL_RELOAD_CONFIRM =
  "모든 종목의 전체 이력을 처음부터 다시 받습니다. 2시간 가까이 걸릴 수 있고, 최근 관측일을 채우는 동안에는 실행할 수 없습니다. 받는 동안에도 차트는 그대로 쓸 수 있습니다.";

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
const count = (n: number) => n.toLocaleString("ko-KR");

function useWatchedSymbol(sender: WindowId | null): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => watchedSymbol(s.layout, sender, activeCell, s.groupSymbols));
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

export function ScreenerBadge({ id }: { id: WindowId | null }) {
  const status = useStoreStatus(RAIL_POLL_MS).data;
  const updating = isUpdating(status) || status?.writer?.state === "updating";
  const shown = shownResult(useScreenEditing(id).view.chosen?.run ?? null)?.rows.length;
  if (updating) {
    return (
      <span className="text-accent">
        <SpinnerIcon size={10} />
        <span className="sr-only">업데이트 중</span>
      </span>
    );
  }
  if (shown === undefined) return null;
  return (
    <Badge>
      <span className="sr-only">결과 </span>
      {shown > BADGE_MAX ? `${BADGE_MAX}+` : shown}
      <span className="sr-only">종목</span>
    </Badge>
  );
}

export function PhoneScreener() {
  const shown = useSelectionStore((s) => s.phoneTab === "screener");
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const navigate = useNavigate();
  const openStock = useCallback(
    (row: ScreenerRow, listSymbols: readonly SymbolCode[]) => {
      useSelectionStore.getState().closeDialog();
      usePhoneShellStore.getState().setSymbol(row.symbol);
      usePhoneShellStore.getState().setStockContext({
        listSymbols,
        previewName: row.name,
        previewPrice: row.close,
        previewChangeRate: row.changeRate ?? undefined,
      });
      useUiStore.getState().pushRecent(row.symbol);
      navigate(buildPhoneUrl({ kind: "stock", symbol: row.symbol, section: null }));
    },
    [navigate],
  );
  if (!shown || desktop) return null;
  return (
    <div className="fixed inset-x-0 bottom-[calc(var(--phone-tabs-h)+var(--safe-bottom))] top-[var(--safe-top)] z-30 flex flex-col bg-bg pl-[var(--safe-left)] pr-[var(--safe-right)] phone-land:bottom-0 phone-land:left-[calc(var(--phone-tabs-h)+var(--safe-left))] phone-land:pb-[var(--safe-bottom)] phone-land:pl-0">
      <ScreenerPanel id={null} phone onOpenStock={openStock} />
    </div>
  );
}

export function ScreenerPanel({
  id,
  phone = false,
  onOpenStock,
}: {
  id: WindowId | null;
  phone?: boolean;
  onOpenStock?: (row: ScreenerRow, listSymbols: readonly SymbolCode[]) => void;
}) {
  const { editing: screenEditing, view, query: screens } = useScreenEditing(id);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const { chosen } = view;
  const screen = chosen?.screen ?? null;
  const run = chosen?.run ?? null;
  const statusQuery = useStoreStatus(STATUS_POLL_MS);
  const status = statusQuery.data;
  const block = status ? runBlock(status) : null;
  const sort = useScreenerStore((s) => s.sort);
  const result = shownResult(run);
  const { prefs: alertPrefs, setBadge: setAlertBadge, setSound: setAlertSound, setBrowser: setAlertBrowser } = useEntryAlertPrefs();
  const { access: notificationAccess, requestPermission: requestNotificationPermission } = useEntryNotificationAccess();
  useEffect(() => installScreenerEntrySoundPrimer(() => alertPrefs.sound), [alertPrefs.sound]);
  const [liveSession, setLiveSession] = useState(0);
  const diffScopeKey = useMemo(
    () => (screen ? `${liveSession}:${screen.id}:${screen.minuteBars ?? "confirmed"}:${JSON.stringify(screen.conditions)}:${screen.markets.join(",")}:${screen.exclude.join(",")}` : null),
    [liveSession, screen],
  );
  const diffInputRows = result && !(result.rows.length === 0 && result.missingSummary > 0) ? result.rows : null;
  const resultDiff = useResultDiff({
    scopeKey: diffScopeKey,
    rows: diffInputRows,
    sort,
    screenId: screen?.id,
    screenName: screen?.name,
    alertPrefs,
  });
  const rows = resultDiff.rows;
  const tableDiff: ResultTableDiff = useMemo(
    () => ({
      entries: resultDiff.entries,
      enteredCount: resultDiff.enteredCount,
      exitedCount: resultDiff.exitedCount,
      announcement: resultDiff.announcement,
      showNewBadge: resultDiff.showNewBadge,
    }),
    [resultDiff.entries, resultDiff.enteredCount, resultDiff.exitedCount, resultDiff.announcement, resultDiff.showNewBadge],
  );
  const [filterText, setFilterText] = useState("");
  const [onlyRising, setOnlyRising] = useState(false);
  const [onlyBothBuy, setOnlyBothBuy] = useState(false);
  const [localSelected, setLocalSelected] = useState<SymbolCode | null>(null);
  const screenId = screen?.id ?? null;
  const isDirty = chosen?.dirty ?? false;
  const cancelAutoRerun = useScreenerStore((s) => s.cancelAutoRerun);
  useEffect(() => {
    setFilterText("");
    setOnlyRising(false);
    setOnlyBothBuy(false);
    setLocalSelected(null);
    cancelAutoRerun();
  }, [screenId, cancelAutoRerun]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (editing || isDirty) cancelAutoRerun();
  }, [editing, isDirty, cancelAutoRerun]);
  const filteredRows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q && !onlyRising && !onlyBothBuy) return rows;
    return rows.filter((row) => {
      if (q && !row.name.toLowerCase().includes(q) && !row.symbol.toLowerCase().includes(q)) return false;
      if (onlyRising && (row.changeRate === null || row.changeRate <= 0)) return false;
      if (onlyBothBuy && !((row.programNetMillionWon ?? 0) > 0 && (row.whaleNetMillionWon ?? 0) > 0)) return false;
      return true;
    });
  }, [rows, filterText, onlyRising, onlyBothBuy]);
  const activeFilteredRows = useMemo(
    () => (resultDiff.exitedCount === 0 ? filteredRows : filteredRows.filter((row) => resultDiff.entries.get(row.symbol)?.status.kind !== "exited")),
    [filteredRows, resultDiff.entries, resultDiff.exitedCount],
  );
  const alertMenuControl: EntryAlertMenuControl = {
    prefs: alertPrefs,
    notificationAccess,
    onToggleBadge: () => setAlertBadge(!alertPrefs.badge),
    onToggleSound: () => setAlertSound(!alertPrefs.sound),
    onToggleBrowser: () => {
      if (alertPrefs.browser) {
        setAlertBrowser(false);
        return;
      }
      void requestNotificationPermission().then((next) => {
        if (next === "granted") setAlertBrowser(true);
      });
    },
  };
  const queryClient = useQueryClient();
  const unlinked = useLayoutStore((s) => id !== null && (s.layout.windows.find((w) => w.id === id)?.link ?? null) === null);
  const watched = useWatchedSymbol(id);
  const phoneSymbol = usePhoneShellStore((s) => s.symbol);
  const active = phone ? phoneSymbol : unlinked ? localSelected : watched;
  const [keyboardFocus, setKeyboardFocus] = useState<KeyboardFocusRequest | null>(null);
  const minuteSyncFor = useCallback((code: SymbolCode): MinuteOpenSync | undefined => {
    const period = screen ? firstMinutePeriod(screen) : null;
    if (!period || !screen) return undefined;
    const quoteTotalsShares = hasQuoteTotalsConditions(screen) || undefined;
    const venue = hasQuoteWallConditions(screen) || quoteTotalsShares ? "krx" : undefined;
    const matched = result?.rows.find((row) => row.symbol === code);
    if (matched?.matchedAt !== undefined && result) {
      const matchedDay = kstDateFromUnix(matched.matchedAt);
      return { period, jumpDate: matchedDay < result.asOf ? matchedDay : null, venue, quoteTotalsShares };
    }
    return { period, jumpDate: null, venue, quoteTotalsShares };
  }, [screen, result]);
  const select = useCallback((code: SymbolCode) => {
    if (onOpenStock) {
      const clicked = filteredRows.find((row) => row.symbol === code);
      if (clicked) {
        onOpenStock(clicked, filteredRows.map((row) => row.symbol));
        return;
      }
    }
    if (unlinked) setLocalSelected(code);
    void openResult(queryClient, code, id, minuteSyncFor(code));
  }, [onOpenStock, filteredRows, queryClient, id, unlinked, minuteSyncFor]);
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
    void openResult(queryClient, code, id, minuteSyncFor(code));
  }, [onOpenStock, filteredRows, queryClient, id, unlinked, minuteSyncFor]);
  const openInCell = useCallback((code: SymbolCode) => {
    if (unlinked) setLocalSelected(code);
    void openResultInCell(queryClient, code, id, minuteSyncFor(code));
  }, [queryClient, id, unlinked, minuteSyncFor]);
  const { refresh: refreshStatus } = useUpdateCommands();
  const live = useScreenerLive({
    screen,
    dirty: isDirty,
    status,
    onStatusRefresh: () => refreshStatus(),
  });
  const startLive = useCallback(() => {
    if (!chosen || chosen.saving) return;
    if (!chosen.runnable.ok) {
      void screenEditing.run();
      if (desktop) setEditing(true);
      else toast(FIX_INVALID);
      return;
    }
    if (!status || block !== null) return;
    setLiveSession((n) => n + 1);
    live.start(chosen.screen);
  }, [live, chosen, screenEditing, status, block, desktop]);
  const toggleLive = useCallback(() => {
    if (live.active) {
      live.stop();
      return;
    }
    startLive();
  }, [live, startLive]);
  const runBlocked = !status || block !== null;
  const runDisabled = chosen ? runBlocked || chosen.saving || !chosen.runnable.ok : true;
  const desktopRunControl = chosen ? (
    <LiveControl
      phase={live.phase}
      disabled={runDisabled}
      title={runBlocked ? "자료 상태를 확인한 뒤 실행하세요" : undefined}
      onToggle={toggleLive}
    />
  ) : null;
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
  useMountedWindow(id);
  useResultKeys({ rows: filteredRows, active, onSelect: selectByKey, onRun: toggleLive }, () => ownsKeys(id));
  useEffect(() => dropPendingOpen, []);
  const copyMode = status?.writer !== undefined;
  const band = status !== undefined && (copyMode || showsUpdateBand(status));
  const offline = useFeedBeforeConnect() !== null;
  const resultFilter: ResultFilterState = {
    query: filterText,
    onlyRising,
    onlyBothBuy,
    onQuery: setFilterText,
    onToggleRising: () => setOnlyRising((v) => !v),
    onToggleBothBuy: () => setOnlyBothBuy((v) => !v),
    onReset: () => { setFilterText(""); setOnlyRising(false); setOnlyBothBuy(false); },
  };
  const draftMinuteMode = chosen ? draftMinuteBars(chosen.draft) : "confirmed";
  const toggleMinuteMode = useCallback((mode: MinuteBarMode) => {
    screenEditing.edit((draft) => setMinuteBars(draft, mode));
  }, [screenEditing]);
  return (
    <aside aria-label="스크리너" data-chart-control className="flex min-h-0 min-w-0 flex-1 flex-col" onPointerDownCapture={() => { lastTouchedWindow = id; }} onFocusCapture={() => { lastTouchedWindow = id; }}>
      {offline && status?.lastDay && <p className="flex-none border-b border-line px-3 py-1.5 text-xs text-text-2">저장된 일봉 {status.lastDay.slice(5).replace("-", "/")}까지 · 오늘 시세는 연결 뒤에 합칩니다</p>}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="max-h-[50%] flex-none overflow-y-auto">
          {statusQuery.isError && <StatusErrorBand message={statusQuery.error.message} onRetry={() => void statusQuery.refetch()} />}
          {band && (status.writer ? <WriterBand status={status} writer={status.writer} /> : <UpdateBand status={status} />)}
          {chosen && desktop ? (
            <SentenceEditor screenEditing={screenEditing} chosen={chosen} entries={view.entries} blocked={runBlocked} menu={(screenItems) => <PanelMenu screen={screen} rows={activeFilteredRows} status={status} lead={screenItems} alertControl={alertMenuControl} />} editing={editing} onEditingChange={setEditing} onRun={toggleLive} runControl={desktopRunControl} />
          ) : chosen ? (
            <ScreenHeader windowId={id} screenEditing={screenEditing} chosen={chosen} entries={view.entries} block={block} status={status} rows={activeFilteredRows} livePhase={live.phase} alertControl={alertMenuControl} onRun={toggleLive} />
          ) : (
            <header className="flex h-[var(--win-head-h)] flex-none items-center gap-1 border-b border-line bg-[var(--strip-bg,var(--surface))] pl-3 pr-1.5 phone:h-[52px]">
              <h2 className={desktop && id !== null ? "sr-only" : "text-b font-[700]"}>스크리너</h2>
              <span className="flex-1" />
              <PanelMenu screen={null} rows={activeFilteredRows} status={status} />
            </header>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {screen ? (
            <Results windowId={id} phone={phone} screen={screen} draftMinuteMode={draftMinuteMode} onMinuteModeChange={toggleMinuteMode} run={run} livePhase={live.phase} rows={rows} filteredRows={filteredRows} diff={tableDiff} onPurgeExited={resultDiff.purgeExited} filter={resultFilter} status={status} block={block} onRun={startLive} onEdit={desktop ? () => setEditing(true) : () => openDialog(id)} selected={active} keyboardFocus={keyboardFocus} onSelect={select} onOpenInCell={openInCell} />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <NoScreen query={screens} onCreate={createScreen} onPreset={createPreset} />
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

interface ResultKeys {
  rows: readonly ScreenerRow[];
  active: SymbolCode | null;
  onSelect(code: SymbolCode): void;
  onRun(): void;
}

export type ScreenerKeyEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented" | "target" | "preventDefault">;

export function handleResultKey(event: ScreenerKeyEvent, { rows, active, onSelect, onRun }: ResultKeys) {
  if (useSelectionStore.getState().dialog || ownsChartKeyboard(event) || isTypingTarget(event.target)) return;
  const action = resultKeyAction(event);
  if (!action) return;
  if (action.kind === "run") {
    event.preventDefault();
    onRun();
    return;
  }
  if (activeListWindow() !== null) return;
  const code = nextResult(rows, pendingResultCode() ?? active, action.step);
  if (rows.length) event.preventDefault();
  if (code) onSelect(code);
}

function useResultKeys({ rows, active, onSelect, onRun }: ResultKeys, owns: () => boolean) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (owns()) handleResultKey(event, { rows, active, onSelect, onRun });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, active, onSelect, onRun]);
}

interface EntryAlertMenuControl {
  readonly prefs: EntryAlertPrefs;
  readonly notificationAccess: EntryNotificationAccess;
  onToggleBadge(): void;
  onToggleSound(): void;
  onToggleBrowser(): void;
}

interface HeaderProps {
  windowId: WindowId | null;
  screenEditing: ScreenEditing;
  chosen: ChosenScreen;
  entries: readonly ScreenEntry[];
  block: RunBlock | null;
  status: ScreenerStatus | undefined;
  rows: readonly ScreenerRow[];
  livePhase: LivePhase;
  alertControl: EntryAlertMenuControl;
  onRun(): void;
}

const BLOCK_HINT: Record<RunBlock, string> = {
  updating: "최근 관측일을 채우는 동안에는 실행할 수 없습니다",
  refetching: "수정 이력을 다시 받는 동안에는 실행할 수 없습니다",
  refetch_pending: "수정 이력을 먼저 확인해야 실행할 수 있습니다",
  missing_day: "자료가 모자라 실행할 수 없습니다",
  empty: "받은 자료가 없어 실행할 수 없습니다",
};

function runHint(block: RunBlock | null, status: ScreenerStatus | undefined): ReactNode {
  if (block) return <span className="text-warning">{BLOCK_HINT[block]}</span>;
  if (!status?.lastDay) return null;
  return "실행할 때 KRX 최신 자료를 수집합니다";
}

function ScreenHeader({ windowId, screenEditing, chosen, entries, block, status, rows, livePhase, alertControl, onRun }: HeaderProps) {
  const { screen } = chosen;
  return (
    <header className="flex-none border-b border-line px-3 pb-3 pt-2">
      <div className="flex items-center gap-1">
        <ScreenPicker windowId={windowId} screenEditing={screenEditing} entries={entries} chosen={chosen} />
        {chosen.dirty && <ChangedBadge />}
        <span className="flex-1" />
        <button type="button" className="tb-btn h-7 gap-1 px-2 text-s text-text-2 phone:h-11 phone:min-w-11" title="조건식 편집" onClick={() => openDialog(windowId)}>
          <PenIcon size={14} />
          편집
        </button>
        <PanelMenu screen={screen} rows={rows} status={status} alertControl={alertControl} />
      </div>
      <div className="mt-2.5 flex items-center gap-2.5">
        <LiveControl
          phase={livePhase}
          disabled={!status || block !== null || chosen.saving || !chosen.runnable.ok}
          showShortcut
          compact={false}
          onToggle={onRun}
        />
        <span className="min-w-0 text-xs leading-[1.4] text-text-2">{runHint(block, status)}</span>
      </div>
    </header>
  );
}

function ScreenPicker({ windowId, screenEditing, entries, chosen }: { windowId: WindowId | null; screenEditing: ScreenEditing; entries: readonly ScreenEntry[]; chosen: ChosenScreen }) {
  const menu = useMenuToggle();
  const name = chosen.title;
  const items: MenuItem[] = [
    ...entries.map((entry): MenuItem => ({ kind: "radio", label: entry.title, hint: entry.dirty ? CHANGED : undefined, checked: entry.source.id === chosen.source.id, onSelect: () => { dropPendingOpen(); screenEditing.choose(entry.source.id); } })),
    { kind: "separator" },
    { kind: "action", label: "새 조건식…", onSelect: () => createInDialog(screenEditing, windowId) },
  ];
  return (
    <div ref={menu.root} className="relative -ml-1.5 min-w-0">
      <button
        ref={menu.button}
        type="button"
        title="조건식 고르기"
        aria-label={`조건식: ${name}`}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
        className="flex min-w-0 max-w-full items-center gap-1.5 rounded-m px-1.5 py-1 hover:bg-raised phone:min-h-11"
      >
        <span className="truncate text-l font-[600]">{name}</span>
        <ChevronIcon />
      </button>
      {menu.open && (
        <Menu label="조건식 고르기" items={items} onClose={menu.close} root={menu.root} className="absolute left-0 top-[calc(100%+4px)] max-h-[60vh] min-w-[240px] overflow-auto" />
      )}
    </div>
  );
}

function PanelMenu({ screen, rows, status, lead = [], alertControl }: { screen: Screen | null; rows: readonly ScreenerRow[]; status: ScreenerStatus | undefined; lead?: readonly MenuItem[]; alertControl?: EntryAlertMenuControl }) {
  const [step, setStep] = useState<null | "main" | "groups">(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setStep(null);
    if (restoreFocus) button.current?.focus();
  }, []);
  const lists = useWatchlistStore((s) => s.lists);
  const followMinutePeriod = useScreenerStore((s) => s.followMinutePeriod);
  const setFollowMinutePeriod = useScreenerStore((s) => s.setFollowMinutePeriod);
  const { start } = useUpdateCommands();
  const retry = useUpdateRetry(status?.update?.error ?? null);
  const waiting = retry?.kind === "waiting" ? retry : null;
  const codes = rows.map((r) => r.symbol);
  const nothing = codes.length === 0;
  const fresh = screen ? listNameFrom(lists, screen.name) : null;
  const newList: MenuItem[] =
    fresh === null
      ? []
      : [{ kind: "action", label: `새 목록 "${fresh}"`, disabled: nothing || lists.length >= MAX_WATCHLISTS, onSelect: () => sendSymbolsToNewWatchlist(fresh, codes) }];
  const minuteItems: MenuItem[] =
    screen && hasMinuteConditions(screen)
      ? [{ kind: "check", label: "주기 따라가기", checked: followMinutePeriod, onSelect: () => setFollowMinutePeriod(!followMinutePeriod) }, { kind: "separator" }]
      : [];
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const copyMode = status?.writer !== undefined;
  const reload = async () => {
    if (await confirmAction(FULL_RELOAD_CONFIRM, { action: "전체 다시 받기" })) void start(true).catch(showUpdateCommandError);
  };
  const alertItems: MenuItem[] = alertControl
    ? [
        { kind: "separator" },
        { kind: "heading", label: "신규 진입 알림" },
        { kind: "check", label: "신규 배지", checked: alertControl.prefs.badge, onSelect: alertControl.onToggleBadge },
        { kind: "check", label: "알림 소리", checked: alertControl.prefs.sound, onSelect: alertControl.onToggleSound },
        {
          kind: "check",
          label: "브라우저 알림",
          checked: alertControl.prefs.browser,
          disabled: alertControl.notificationAccess === "unsupported" || alertControl.notificationAccess === "denied",
          hint: alertControl.notificationAccess === "denied" ? "차단됨" : undefined,
          onSelect: alertControl.onToggleBrowser,
        },
      ]
    : [];
  const reloadItems: MenuItem[] = copyMode
    ? []
    : [
        { kind: "separator" },
        {
          kind: "action",
          label: "전체 다시 받기…",
          hint: waiting?.from ?? (publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined),
          disabled: isUpdating(status) || waiting !== null || offline || needsKiwoom || publicMode,
          onSelect: reload,
        },
      ];
  const items: MenuItem[] = [
    ...(lead.length ? [...lead, { kind: "separator" } satisfies MenuItem] : []),
    ...minuteItems,
    { kind: "heading", label: nothing ? "결과를 관심종목으로 보내기" : `결과 ${count(codes.length)}종목을 관심종목으로 보내기` },
    { kind: "action", label: "그룹 선택해 보내기…", icon: <PlusIcon />, hint: "▸", disabled: nothing, keepOpen: true, onSelect: () => setStep("groups") },
    ...newList,
    ...alertItems,
    ...reloadItems,
  ];
  const menuTitle = copyMode
    ? lead.length
      ? "조건식 저장·이름 바꾸기, 관심종목으로 보내기"
      : "관심종목으로 보내기"
    : lead.length
      ? "조건식 저장·이름 바꾸기, 관심종목으로 보내기, 전체 다시 받기"
      : "관심종목으로 보내기, 전체 다시 받기";
  return (
    <div ref={root} className="relative flex-none">
      <button
        ref={button}
        type="button"
        className="icon-btn phone:h-11 phone:w-11"
        title={menuTitle}
        aria-label={PANEL_MENU}
        aria-haspopup="menu"
        aria-expanded={step !== null}
        onClick={() => setStep((current) => (current === null ? "main" : null))}
      >
        <MoreIcon />
      </button>
      {step === "main" && (
        <Menu key="main" label={PANEL_MENU} items={items} onClose={close} root={root} className="absolute right-0 top-[calc(100%+4px)] max-h-[60vh] min-w-[220px] overflow-auto" />
      )}
      {step === "groups" && (
        <WatchBulkGroupMenu
          key="groups"
          codes={codes}
          suggestedGroupName={screen?.name ?? null}
          root={root}
          className="absolute right-0 top-[calc(100%+4px)]"
          onBack={() => setStep("main")}
          onClose={close}
        />
      )}
    </div>
  );
}

function StatePanel({ title, children, action, tone, icon, busy }: { title: string; children?: ReactNode; action?: ReactNode; tone?: "danger" | "info" | "warning"; icon?: ReactNode; busy?: boolean }) {
  const role = tone === "danger" || tone === "warning" ? "alert" : tone === "info" || busy ? "status" : undefined;
  const defaultIcon = tone === "danger" || tone === "warning" ? <WarningIcon size={24} /> : tone === "info" ? <SpinnerIcon size={20} /> : <EmptyBoxIcon />;
  return (
    <div role={role} data-tone={tone} className="ui-state min-h-0 flex-1 justify-start pt-10">
      <span className={`ui-state-icon ${tone === "info" ? "text-accent" : tone === "warning" ? "text-warning" : ""}`}>{icon ?? defaultIcon}</span>
      <p className="ui-state-title">{title}</p>
      {children && <div className="ui-state-body">{children}</div>}
      {action}
    </div>
  );
}

function NoScreen({ query, onCreate, onPreset }: { query: UseQueryResult<Screens>; onCreate(): void; onPreset(preset: ScreenerQuickPreset): void }) {
  if (query.isPending) return <Skeleton label="조건식을 불러오는 중" rows={6} />;
  if (query.isError) {
    return (
      <StatePanel title="조건식을 불러오지 못했습니다" tone="danger" action={<RetryButton onClick={() => void query.refetch()} />}>
        {query.error.message}
      </StatePanel>
    );
  }
  return (
    <StatePanel
      title="저장한 조건식이 없습니다"
      action={
        <div className="flex flex-col items-center gap-2.5">
          <button type="button" className="btn-primary btn-sm phone:h-11 phone:px-4" onClick={onCreate}>
            <PlusIcon size={14} />새 조건식
          </button>
          <div role="group" aria-label="추천 프리셋" className="flex max-w-[260px] flex-wrap justify-center gap-1 phone:max-w-full phone:gap-2">
            {SCREENER_QUICK_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="h-6 rounded-s border border-line bg-raised px-2 text-xs text-text-2 hover:border-accent hover:text-text phone:h-11 phone:min-w-11 phone:px-3 phone:text-s"
                onClick={() => onPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      }
    >
      조건식에 이름과 조건을 정해 저장하면 여기서 골라 실행합니다.
    </StatePanel>
  );
}

function RetryButton({ onClick, label = RETRY, disabled = false }: { onClick(): void; label?: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" className="btn btn-sm flex-none phone:h-11 phone:min-w-11" disabled={disabled} onClick={onClick}>
      {label}
    </button>
  );
}

const RETRY = "다시 시도";
const KEPT_RESULT = "이전 결과를 그대로 보입니다";

const NOT_RUN: Record<RunBlock | "ready", { title: string; body: string }> = {
  ready: { title: "실행하면 결과가 여기에 나옵니다", body: `행을 누르거나 ↑↓로 결과를 차례로 칸에 엽니다. ${RESULT_KEYS_HINT}` },
  updating: { title: "최근 관측일을 채우고 있습니다", body: "끝나면 실행할 수 있습니다." },
  refetching: { title: "수정 이력을 다시 받고 있습니다", body: "끝나면 실행할 수 있습니다." },
  refetch_pending: { title: "확정 이력 확인이 필요합니다", body: "위에서 업데이트를 실행해 수정 이력을 먼저 확인하세요." },
  missing_day: { title: "새 자료가 필요합니다", body: "위에서 업데이트하면 빠진 관측일을 채웁니다." },
  empty: { title: "저장소가 비어 있습니다", body: "위에서 처음 받기를 누르면 KRX 일봉을 받습니다." },
};

interface ResultFilterState {
  query: string;
  onlyRising: boolean;
  onlyBothBuy: boolean;
  onQuery(value: string): void;
  onToggleRising(): void;
  onToggleBothBuy(): void;
  onReset(): void;
}

interface ResultsProps {
  windowId: WindowId | null;
  phone: boolean;
  screen: Screen;
  draftMinuteMode: MinuteBarMode;
  onMinuteModeChange(mode: MinuteBarMode): void;
  run: ScreenRun | null;
  livePhase: LivePhase;
  rows: readonly ScreenerRow[];
  filteredRows: readonly ScreenerRow[];
  diff: ResultTableDiff;
  onPurgeExited(): void;
  filter: ResultFilterState;
  status: ScreenerStatus | undefined;
  block: RunBlock | null;
  onRun(): void;
  onEdit(): void;
  selected: SymbolCode | null;
  keyboardFocus: KeyboardFocusRequest | null;
  onSelect(code: SymbolCode): void;
  onOpenInCell(code: SymbolCode): void;
}

function useMinuteConfirmRerun(result: ScreenerResult | null, mode: MinuteBarMode): Rerun | null {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [wakes, wake] = useReducer((n: number) => n + 1, 0);
  const next = result?.minuteBasis ? nextMinuteConfirm(result.minuteBasis, result.asOf, mode, result.collectionCompletedAt) : null;
  const now = serverNow(origin);
  const due = next !== null && now >= next.confirmAtMs;
  useEffect(() => {
    if (next === null || due) return;
    const delay = Math.max(0, next.confirmAtMs - serverNow(origin));
    const id = setTimeout(wake, delay);
    return () => clearTimeout(id);
  }, [next, due, origin, wakes]);
  return next !== null && due ? { kind: "minute_confirmed", period: next.period, barStart: next.barStart } : null;
}

function Results({ windowId, phone, screen, draftMinuteMode, onMinuteModeChange, run, livePhase, rows, filteredRows, diff, onPurgeExited, filter, status, block, onRun, onEdit, selected, keyboardFocus, onSelect, onOpenInCell }: ResultsProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const { start } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const copyMode = status?.writer !== undefined;
  const result = shownResult(run);
  const storeVersion = useScreenerStore((s) => s.storeVersion);
  const minuteRerun = useMinuteConfirmRerun(result, screen.minuteBars ?? "confirmed");
  const rerun = block === null ? (rerunReason(run, storeVersion, status) ?? minuteRerun) : null;
  const failure = run?.kind === "failed" ? run : null;
  const reason = failure?.error.reason ?? null;
  const message = reason === "data_changed"
    ? `수집 중 자료가 바뀌었습니다. ${failure?.error.message ?? ""}`
    : failure?.error.message;
  const cannotManualUpdate = offline || needsKiwoom || publicMode;
  const manualUpdateTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const startManualUpdate = () => void start(false).catch(showUpdateCommandError);
  const renderFailureBanner = () => {
    if (!failure) return null;
    if (reason === "minute_unavailable") {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-warning">분봉 조건을 실행할 수 없습니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
        </div>
      );
    }
    if (reason === "stale_data" && hasMinuteConditions(screen)) {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-warning">분봉 수집이 지연되고 있습니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
          <RetryButton disabled={block !== null} onClick={onRun} />
        </div>
      );
    }
    if (reason === "refetch_started") {
      return (
        <div role="status" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line bg-accent-soft px-3 py-2">
          <span className="mt-0.5 flex-none text-accent"><SpinnerIcon size={12} /></span>
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-accent">수정 이력 업데이트를 자동으로 시작했습니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
        </div>
      );
    }
    if (reason === "refetch_in_progress") {
      return (
        <div role="status" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line bg-accent-soft px-3 py-2">
          <span className="mt-0.5 flex-none text-accent"><SpinnerIcon size={12} /></span>
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-accent">수정 이력 업데이트가 진행 중입니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
          <RetryButton disabled onClick={onRun} />
        </div>
      );
    }
    if (reason === "refetch_required") {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-warning">확정 이력 확인이 필요합니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
          {!copyMode && (
            <button
              type="button"
              className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11"
              disabled={cannotManualUpdate || failure.error.manualActionRequired}
              title={manualUpdateTitle}
              onClick={startManualUpdate}
            >
              지금 업데이트
            </button>
          )}
        </div>
      );
    }
    return (
      <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 text-s">
          <span className="block text-danger">실행하지 못했습니다: {message}</span>
          <span className="block text-xs text-text-2">{KEPT_RESULT}</span>
        </span>
        <RetryButton disabled={block !== null} onClick={onRun} />
      </div>
    );
  };
  if (result) return (
    <>
      {renderFailureBanner()}
      <ResultList windowId={windowId} phone={phone} screen={screen} draftMinuteMode={draftMinuteMode} onMinuteModeChange={onMinuteModeChange} result={result} livePhase={livePhase} rows={rows} filteredRows={filteredRows} diff={diff} onPurgeExited={onPurgeExited} filter={filter} status={status} running={run?.kind === "running"} rerun={rerun} onRun={onRun} onEdit={onEdit} selected={selected} keyboardFocus={keyboardFocus} onSelect={onSelect} onOpenInCell={onOpenInCell} />
    </>
  );
  const topLiveStatus = livePhase.kind !== "idle" && livePhase.kind !== "polling" ? (
    <div className="flex flex-none items-center border-b border-line px-3 py-1">
      <LiveStatusLine phase={livePhase} />
    </div>
  ) : null;
  if (failure) {
    if (reason === "minute_unavailable") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel title="분봉 조건을 실행할 수 없습니다" tone="warning">
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "stale_data" && hasMinuteConditions(screen)) {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel title="분봉 수집이 지연되고 있습니다" tone="warning" action={<RetryButton disabled={block !== null} onClick={onRun} />}>
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_started") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {topLiveStatus}
          <StatePanel title="수정 이력 업데이트를 자동으로 시작했습니다" tone="info">
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_in_progress") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {topLiveStatus}
          <StatePanel title="수정 이력 업데이트가 진행 중입니다" tone="info" action={<RetryButton disabled onClick={onRun} />}>
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_required") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {topLiveStatus}
          <StatePanel
            title="확정 이력 확인이 필요합니다"
            tone="warning"
            action={
              copyMode ? undefined : (
                <button
                  type="button"
                  className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11"
                  disabled={cannotManualUpdate || failure.error.manualActionRequired}
                  title={manualUpdateTitle}
                  onClick={startManualUpdate}
                >
                  지금 업데이트
                </button>
              )
            }
          >
            {message}
          </StatePanel>
        </div>
      );
    }
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        {topLiveStatus}
        <StatePanel title="실행하지 못했습니다" tone="danger" action={<RetryButton disabled={block !== null} onClick={onRun} />}>
          결과 없음. {message}
        </StatePanel>
      </div>
    );
  }
  if (run?.kind === "running") return <div className="min-h-0 flex-1 overflow-y-auto"><FirstRun universe={status?.fullHistory.total ?? null} /></div>;
  const { title, body } = NOT_RUN[block ?? "ready"];
  const copyModeBody = copyMode && (block === "empty" || block === "missing_day" || block === "refetch_pending")
    ? "수집기 데몬이 자료를 갱신하면 실행할 수 있습니다."
    : block === null && !desktop
      ? "행을 누르면 차트에서 엽니다"
      : body;
  return <div className="min-h-0 flex-1 overflow-y-auto">{topLiveStatus}<StatePanel title={title}>{copyModeBody}</StatePanel></div>;
}

function FirstRun({ universe }: { universe: number | null }) {
  const label = universe ? `찾는 중 · 대상 ${count(universe)}종목` : "찾는 중";
  return (
    <section aria-label="결과" aria-busy="true" className="flex flex-col">
      <p role="status" className="flex h-7 flex-none items-center gap-1.5 px-3 text-s text-text-2"><SpinnerIcon size={12} />{label}</p>
      <div aria-hidden="true" className="border-t border-line">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex h-[var(--row-h)] items-center gap-2 px-3">
            <span className="h-3 flex-1 rounded-s bg-raised" style={{ maxWidth: `${60 - (index % 3) * 12}%` }} />
            <span className="h-3 w-16 rounded-s bg-raised" />
            <span className="h-4 w-16 rounded-s bg-raised" />
          </div>
        ))}
      </div>
    </section>
  );
}

interface ResultListProps extends Omit<ResultsProps, "run" | "block"> {
  result: ScreenerResult;
  running: boolean;
  rerun: Rerun | null;
}

const collectionTime = (seconds: number) => new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
}).format(new Date(seconds * 1000));

const RESULT_INFO = "수집 시각과 제외 내역";

function ResultInfo({ screen, result, refetch }: { screen: Screen; result: ScreenerResult; refetch: RefetchStatus | undefined }) {
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  const toggle = () => {
    const node = pop.current;
    const anchor = button.current?.getBoundingClientRect();
    if (!node || !anchor) return;
    if (node.matches(":popover-open")) { node.hidePopover(); return; }
    node.showPopover();
    const place = placeOverlay(anchor, node.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, "bottom");
    node.style.left = `${Math.max(OVERLAY_GAP, Math.min(anchor.right - node.offsetWidth, place.left))}px`;
    node.style.top = `${place.top}px`;
  };
  const mixedShortCircuit = result.minuteBasis !== undefined && hasCalendarConditions(screen) && result.excluded.historyShort > 0;
  return (
    <>
      <button ref={button} type="button" data-chart-control className="icon-btn h-[var(--ctl-xs)] w-[var(--ctl-xs)] flex-none phone:h-11 phone:w-11" aria-label={RESULT_INFO} title={RESULT_INFO} aria-expanded={open} aria-describedby={id} onClick={toggle}>
        <InfoIcon size={14} />
      </button>
      <div ref={pop} id={id} popover="auto" role="tooltip" aria-label="결과 자료" className="ui-popover ui-tooltip" onToggle={(event) => setOpen((event.nativeEvent as ToggleEvent).newState === "open")}>
        <div className="space-y-1 text-xs leading-relaxed text-text-2">
          <p>기준 관측일 {result.asOf} · KRX</p>
          <p>수집 범위 (KST) <time>{collectionTime(result.collectionStartedAt)}</time> ~ <time>{collectionTime(result.collectionCompletedAt)}</time></p>
          <p>현재가는 일봉 0봉 가격 · 등락률은 직전 거래 일봉 대비</p>
          <p>잠정은 이번 수집의 당일 요약입니다</p>
          <p>자료 누락 {count(result.missingSummary)}종목{result.missingSummary > 0 && " · 자료를 확인하지 못해 판정에서 빠졌습니다"}</p>
          <p>대상 {count(result.universe)}종목 · 빠짐: {excludedText(result.excluded)}</p>
          {mixedShortCircuit && <p>분봉 이력 부족은 일봉 조건을 통과한 종목 가운데 집계합니다</p>}
          {refetch && refetch.persistentMismatchCount > 0 && (
            <p className="text-warning">
              수정 이력 불일치 지속 {count(refetch.persistentMismatchCount)}종목 ({formatMismatchSample(refetch.persistentMismatches, refetch.persistentMismatchCount)})
            </p>
          )}
        </div>
      </div>
    </>
  );
}

const NO_HIDDEN_EXTRA: readonly ScreenerExtraColumn[] = [];

function ResultList({ windowId, phone, screen, draftMinuteMode, onMinuteModeChange, result, livePhase, rows, filteredRows, diff, onPurgeExited, filter, status, running, rerun, onRun, onEdit, selected, keyboardFocus, onSelect, onOpenInCell }: ResultListProps) {
  const { start } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const sort = useScreenerStore((s) => s.sort);
  const setSort = useScreenerStore((s) => s.setSort);
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const sectionRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const chosenExtra = useMemo(
    () => activeScreenerColumns(screen.conditions, extraColumns, hiddenAutoColumns),
    [screen.conditions, extraColumns, hiddenAutoColumns],
  );
  const { shown: fittedExtra, hidden: hiddenExtra } = useFitted(
    sectionRef,
    phone ? NO_HIDDEN_EXTRA : chosenExtra,
    fitScreenerColumns,
  );
  const effectiveExtra = phone ? chosenExtra : fittedExtra;
  const effectiveHidden = phone ? NO_HIDDEN_EXTRA : hiddenExtra;
  const left = result.excluded.listedTooShort + result.excluded.historyShort;
  const minuteUncovered = result.excluded.minuteUncovered ?? 0;
  const minuteBasis = result.minuteBasis;
  const hasCalendar = hasCalendarConditions(screen);
  const hasFilter = filter.query.trim() !== "" || filter.onlyRising || filter.onlyBothBuy;
  const hasBothMicro = rows.some((row) => row.programNetMillionWon !== undefined) && rows.some((row) => row.whaleNetMillionWon !== undefined);
  const refetch = status?.refetch;
  const hasPersistentMismatch = refetch !== undefined && refetch.persistentMismatchCount > 0;
  const cannotRecheck = offline || needsKiwoom || publicMode || isUpdating(status);
  const recheckTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const dimOnManualRun = running && livePhase.kind === "idle";
  const activeCount = result.rows.length;
  return (
    <section ref={sectionRef} aria-label="결과" aria-busy={running || livePhase.kind === "polling"} className={`flex min-h-0 flex-1 flex-col ${dimOnManualRun ? "opacity-50" : ""}`}>
      <div className="flex h-6 flex-none items-center gap-1.5 pl-3 pr-1.5 text-s phone:h-auto phone:min-h-11">
        <span className="flex-none whitespace-nowrap text-text-2">
          <span className="font-[600] text-text">{hasFilter ? `${count(filteredRows.length)} / ${count(rows.length)}` : count(activeCount)}종목</span>
          {(diff.enteredCount > 0 || diff.exitedCount > 0) && (
            <span data-diff-counts className="ml-1 inline-flex items-center gap-1 text-xs font-[600] tabular-nums">
              {diff.enteredCount > 0 && <span className="text-accent">+{count(diff.enteredCount)}</span>}
              {diff.exitedCount > 0 && <span className="text-text-3">−{count(diff.exitedCount)}</span>}
            </span>
          )}
          {" "}· {dayLabel(result.asOf, result.asOf)} 기준
        </span>
        <span className="min-w-0 flex-1 truncate text-right">
          {livePhase.kind === "idle" ? <DataAgeNote recordedAt={result.collectionCompletedAt} cadence="screener" /> : <LiveStatusLine phase={livePhase} />}
        </span>
        {rows.length > 0 && <ScreenerColumnPicker conditions={screen.conditions} hidden={effectiveHidden} minute={minuteBasis !== undefined || hasMinuteConditions(screen)} />}
        <ResultInfo screen={screen} result={result} refetch={refetch} />
      </div>
      {minuteBasis && (
        <div data-minute-basis className="flex flex-none flex-wrap items-center gap-1 border-t border-line-subtle px-3 py-1 text-xs">
          <span className="rounded-s bg-raised px-1.5 py-0.5 font-[500] text-text-2">{MINUTE_SESSION_LABEL[minuteBasis.session]}</span>
          {hasCalendar && (
            <span className="text-text-3">일봉 {result.asOf.slice(5).replace("-", "/")} 현재 봉</span>
          )}
          {minuteBasis.periods.map((item) => (
            <span key={item.period} className="rounded-s bg-accent-soft px-1.5 py-0.5 font-[500] text-accent">
              {minutePeriodBadge(item, minuteBasis.session, result.asOf)}
            </span>
          ))}
          {minuteBasis.quoteWatermark !== undefined && (
            <span data-quote-watermark className="text-text-3">
              {quoteWatermarkBadge(minuteBasis.quoteWatermark, result.asOf)}
            </span>
          )}
          {minuteUncovered > 0 && (
            <span className="text-text-3">분봉 미수집 {count(minuteUncovered)}종목</span>
          )}
          <div role="group" aria-label="결과 분봉 기준" className="ml-auto flex items-center gap-1">
            <button type="button" aria-pressed={draftMinuteMode === "confirmed"} onClick={() => onMinuteModeChange("confirmed")} className="ui-chip">확정 봉</button>
            <button type="button" aria-pressed={draftMinuteMode === "current"} onClick={() => onMinuteModeChange("current")} className="ui-chip">현재 봉 포함</button>
          </div>
        </div>
      )}
      {hasPersistentMismatch && (
        <div
          role="status"
          data-refetch-mismatch
          className="flex flex-none items-start gap-2 border-t border-line bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-2 text-xs"
        >
          <span className="conn-dot mt-1 flex-none" data-tone="amber" />
          <div className="min-w-0 flex-1">
            <p className="font-[600] text-warning">
              수정 이력 불일치 지속 {count(refetch.persistentMismatchCount)}종목 제외 ({formatMismatchSample(refetch.persistentMismatches, refetch.persistentMismatchCount)})
            </p>
            <p className="mt-0.5 leading-[1.45] text-text-2">
              재조회 뒤에도 확정 일봉이 오늘 기준가와 맞지 않아 판정에서 뺐습니다. 나머지 종목은 정상 판정했습니다.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm flex-none phone:h-11 phone:min-w-11"
            disabled={cannotRecheck}
            title={recheckTitle}
            onClick={() => void start(false).catch(showUpdateCommandError)}
          >
            다시 확인
          </button>
        </div>
      )}
      {rows.length > 0 && (
        <div className="flex h-7 flex-none items-center gap-1 border-t border-line-subtle bg-bg px-2.5 phone:h-auto phone:py-1.5">
          <label className="relative flex min-w-0 flex-1 items-center">
            <span className="pointer-events-none absolute left-1.5 text-text-3"><SearchIcon size={12} /></span>
            <input
              type="search"
              aria-label="결과 내 검색"
              placeholder="종목명·코드"
              value={filter.query}
              onChange={(e) => filter.onQuery(e.target.value)}
              className="h-[var(--ctl-xs)] w-full min-w-0 rounded-s border border-line-strong bg-bg pl-6 pr-5 text-xs text-text outline-none placeholder:text-text-3 focus:border-accent phone:h-11 phone:pr-11 phone:text-l"
            />
            {filter.query && (
              <button
                type="button"
                aria-label="검색 지우기"
                className="absolute right-1 grid size-4 place-items-center rounded-s text-text-3 hover:text-text phone:right-0 phone:size-11"
                onClick={() => filter.onQuery("")}
              >
                <CloseIcon size={11} />
              </button>
            )}
          </label>
          <button
            type="button"
            aria-pressed={filter.onlyRising}
            onClick={filter.onToggleRising}
            className={`h-[var(--ctl-xs)] flex-none rounded-s px-2 text-xs font-[500] phone:h-11 phone:min-w-11 phone:px-3 phone:text-s ${
              filter.onlyRising
                ? "bg-up-soft text-up shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--up)_35%,transparent)]"
                : "border border-line bg-bg text-text-2 hover:bg-hover hover:text-text"
            }`}
          >
            상승
          </button>
          {hasBothMicro && (
            <button
              type="button"
              aria-pressed={filter.onlyBothBuy}
              onClick={filter.onToggleBothBuy}
              className={`h-[var(--ctl-xs)] flex-none rounded-s px-2 text-xs font-[500] phone:h-11 phone:min-w-11 phone:px-3 phone:text-s ${
                filter.onlyBothBuy
                  ? "bg-accent-soft text-accent shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent)_35%,transparent)]"
                  : "border border-line bg-bg text-text-2 hover:bg-hover hover:text-text"
              }`}
            >
              양매수
            </button>
          )}
        </div>
      )}
      {rerun && (
        <p className="mx-3 mb-2 flex flex-none items-center gap-2 rounded-s bg-accent-soft px-2 py-1.5 text-xs text-accent">
          {rerun.kind === "new_day"
            ? `${dayLabel(rerun.day, result.asOf)} 자료가 들어왔습니다`
            : rerun.kind === "minute_confirmed"
              ? `${PERIOD_NAME[rerun.period]} ${formatKstHm(rerun.barStart)} 봉이 확정됐습니다`
              : "저장소 자료가 바뀌었습니다"}
          <span className="flex-1" />
          <button type="button" className="font-[600] underline underline-offset-2 phone:min-h-11" disabled={running} onClick={onRun}>
            {rerun.kind === "minute_confirmed" ? "다시 실행" : "새 자료로 다시 실행"}
          </button>
        </p>
      )}
      {rows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="결과 없음"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={onEdit}><PenIcon size={14} />조건식 고치기</button>}
          >
            {result.missingSummary > 0
              ? `확인한 자료에서는 조건을 모두 만족하는 종목이 없습니다. 자료 누락 ${count(result.missingSummary)}종목은 판정할 수 없습니다.`
              : `대상 ${count(result.universe)}종목 가운데 조건을 모두 만족하는 종목이 없습니다.`}
            {left > 0 && ` 상장 기간이나 이력이 짧아 ${count(left)}종목이 빠졌습니다.`}
            {minuteUncovered > 0 && ` 분봉 미수집 ${count(minuteUncovered)}종목은 판정에서 빠졌습니다.`}
          </StatePanel>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="필터 조건에 맞는 종목이 없습니다"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={filter.onReset}>필터 초기화</button>}
          >
            검색어나 필터를 풀면 결과를 다시 볼 수 있습니다.
          </StatePanel>
        </div>
      ) : (
        <div ref={scrollRef} data-screener-scroll className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]">
          <ResultTable windowId={windowId} phone={phone} screen={screen} asOf={result.asOf} rows={filteredRows} selected={selected} keyboardFocus={keyboardFocus} fittedExtra={effectiveExtra} scrollerRef={scrollRef} sort={sort} diff={diff} onPurgeExited={onPurgeExited} onSort={setSort} onSelect={onSelect} onOpenInCell={onOpenInCell} />
        </div>
      )}
    </section>
  );
}

function StatusErrorBand({ message, onRetry }: { message: string; onRetry(): void }) {
  return (
    <section aria-label="저장소 상태 오류" role="alert" className="flex-none border-b border-line bg-surface px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="conn-dot flex-none" data-tone="red" />
        <span className="min-w-0 flex-1 text-s font-[600] text-danger">저장소 상태를 읽지 못했습니다</span>
        <RetryButton onClick={onRetry} />
      </div>
      {message && <p className="mt-1 text-xs leading-[1.45] text-text-2">{message}</p>}
    </section>
  );
}

const todayNote = (status: ScreenerStatus) => (todayConfirmed(status) ? "오늘 자료까지 받습니다." : "당일 봉은 20:00 뒤에 받습니다.");

type ScreenerWriter = NonNullable<ScreenerStatus["writer"]>;

function WriterBand({ status, writer }: { status: ScreenerStatus; writer: ScreenerWriter }) {
  const reference = status.needDay ?? status.lastDay;
  const stored = status.lastDay && reference ? `${dayLabel(status.lastDay, reference)}까지 있습니다.` : "받은 자료가 없습니다.";
  const stamp = writer.at !== null ? formatKstHm(writer.at) : null;
  const frame = "flex-none border-b border-line bg-surface px-3 py-2.5";

  if (writer.state === "updating") {
    return (
      <section aria-label="업데이트" role="status" data-writer-state="updating" className={frame}>
        <div className="flex items-center gap-2">
          <span className="text-accent">
            <SpinnerIcon />
          </span>
          <span className="min-w-0 truncate text-s font-[600]">수집기 데몬 업데이트 중</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 수집기 데몬이 자료를 갱신하고 있습니다. 끝나면 사본이 자동으로 반영됩니다.
        </p>
      </section>
    );
  }

  if (writer.state === "failed") {
    return (
      <section aria-label="업데이트" role="alert" data-writer-state="failed" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="red" />
          <span className="min-w-0 truncate text-s font-[600]">수집기 데몬 업데이트가 멈췄습니다</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 수집기 데몬에서 오류가 발생했습니다. 서버에서 수집기 상태를 확인하세요.
        </p>
      </section>
    );
  }

  if (writer.state === "not_running") {
    return (
      <section aria-label="업데이트" role="alert" data-writer-state="not_running" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="red" />
          <span className="min-w-0 truncate text-s font-[600]">수집기 데몬이 응답하지 않습니다</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 상태 응답이 2분 넘게 끊겼습니다. 서버에서 수집기 데몬을 확인하세요.
        </p>
      </section>
    );
  }

  if (writer.state === "stale") {
    const title = status.lastDay === null
      ? "아직 받은 KRX 일봉이 없습니다"
      : hasPendingRefetch(status)
        ? "수정 이력 확인 대기 중"
        : "수집기 자료가 최신이 아닙니다";
    const needText = status.needDay !== null ? ` ${dayLabel(status.needDay, status.needDay)} 자료가 필요합니다.` : "";
    return (
      <section aria-label="업데이트" role="status" data-writer-state="stale" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="amber" />
          <span className="min-w-0 truncate text-s font-[600]">{title}</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored}{needText} 수집기 데몬이 갱신을 마치면 자동으로 반영됩니다.
        </p>
      </section>
    );
  }

  if (hasPendingRefetch(status)) {
    return (
      <section aria-label="업데이트" role="status" data-writer-state="ready" className={frame}>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="conn-dot" data-tone="amber" />
          <span className="min-w-0 truncate text-s font-[600]">수정 이력 확인 대기 중</span>
          <span className="flex-1" />
          {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 수집기 데몬이 수정 이력을 확인하면 자동으로 반영됩니다.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="업데이트" data-writer-state="ready" className="flex flex-none items-center gap-2 border-b border-line bg-surface px-3 py-1.5">
      <span aria-hidden="true" className="conn-dot" data-tone="mint" />
      <span className="min-w-0 truncate text-xs text-text-2">
        수집기 최신{status.lastDay && reference ? ` · ${dayLabel(status.lastDay, reference)}까지` : ""}
      </span>
      <span className="flex-1" />
      {stamp && <span className="flex-none text-xs tabular-nums text-text-2">{stamp}</span>}
    </section>
  );
}

function UpdateBand({ status }: { status: ScreenerStatus }) {
  const { start, cancel } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const autoRerunScreenId = useScreenerStore((s) => s.autoRerunScreenId);
  const cancelAutoRerun = useScreenerStore((s) => s.cancelAutoRerun);
  const cannotUpdate = offline || needsKiwoom || publicMode;
  const refreshTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const waitLabel = (label: string) => (offline ? "연결 뒤" : label);
  const run = (full: boolean) => void start(full).catch(showUpdateCommandError);
  const update = status.update;
  const retry = useUpdateRetry(update?.error ?? null);
  const autoRetryFrom = useAutoRetryClock(status.refetch.autoRetryAt);
  const reference = status.needDay ?? status.lastDay;
  const stored = status.lastDay && reference ? `${dayLabel(status.lastDay, reference)}까지 있습니다.` : "받은 자료가 없습니다.";
  const frame = "flex-none border-b border-line bg-surface px-3 py-2.5";
  const kind = updateBandKind(status);

  if (kind === "running" && update) {
    const percent = progressPercent(update);
    const isAutoRefetch = update.origin === "auto_refetch";
    const runningNote =
      update.phase === "refetch" && isAutoRefetch
        ? `${stored} 기준가 차이가 큰 종목의 확정 이력을 자동으로 다시 받습니다.${autoRerunScreenId !== null ? " 끝나면 자동으로 다시 실행합니다." : ""}`
        : update.phase === "refetch"
          ? `${stored} ${PHASE_NOTE.refetch}`
          : `${stored} ${PHASE_NOTE[update.phase]} ${todayNote(status)}`;
    return (
      <section aria-label="업데이트" role="status" className={frame}>
        <div className="flex items-center gap-2">
          <span className="text-accent">
            <SpinnerIcon />
          </span>
          <span className="min-w-0 truncate text-s font-[600]">
            {update.full ? "전체 다시 받기 · " : isAutoRefetch ? "자동 · " : ""}
            {PHASE_LABEL[update.phase]}
          </span>
          <span className="flex-none text-s tabular-nums text-text-2">{progressLabel(update)}</span>
          <span className="flex-1" />
          <button
            type="button"
            className="btn btn-sm flex-none phone:h-11 phone:min-w-11"
            onClick={() => {
              cancelAutoRerun();
              void cancel().catch(showUpdateCommandError);
            }}
          >
            취소
          </button>
        </div>
        <div
          role="progressbar"
          aria-label={`${PHASE_LABEL[update.phase]} 진행률`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised"
        >
          <span className="block h-full origin-left bg-accent" style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {runningNote}
        </p>
      </section>
    );
  }

  if (kind === "stopped" && update?.error && retry) {
    return (
      <section aria-label="업데이트" role="alert" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="red" />
          <span className="text-s font-[600]">업데이트가 멈췄습니다</span>
          <span className="flex-1" />
          {retry.kind !== "operator" && (
            <button
              type="button"
              className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11"
              disabled={retry.kind === "waiting" || cannotUpdate}
              title={refreshTitle}
              onClick={() => run(update.full)}
            >
              {waitLabel(RETRY)}
              {!offline && retry.kind === "waiting" && <span className="font-[400]">· {retry.from}</span>}
            </button>
          )}
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-danger">
          {PHASE_LABEL[update.phase]} {progressText(update)}에서 멈춤: {update.error.message}
        </p>
        <p className="mt-0.5 text-xs leading-[1.45] text-text-2">
          {stored}
          {retry.kind === "ready" && ` ${retry.note}`}
        </p>
      </section>
    );
  }

  if (kind === "refetch_pending") {
    const { refetch } = status;
    const sample = formatPendingSample(refetch.pendingSample, refetch.pendingCount);
    const title = refetch.fullRefetchPending
      ? "중단된 전체 다시 받기를 마쳐야 합니다"
      : `수정 이력 확인이 필요합니다 (${count(refetch.pendingCount)}종목)`;
    const description = refetch.fullRefetchPending
      ? `${stored} 이전 전체 다시 받기가 끝나지 않아 실행이 막혀 있습니다. 위 버튼으로 남은 종목을 이어 받으세요.`
      : publicMode
        ? `${stored} 대상 종목(${sample})의 수정 이력을 운영자 서버에서 확인해야 합니다.`
        : needsKiwoom
          ? `${stored} 대상 종목(${sample})의 수정 이력을 확인해야 하지만 ${SCREENER_REFRESH_TOOLTIP}.`
          : autoRetryFrom !== null
            ? `${stored} 대상 종목(${sample})의 수정 이력을 확인해야 합니다. 자동 재시도는 ${autoRetryFrom} 열리며 지금 업데이트로 바로 받을 수 있습니다.`
            : refetch.pendingCount > 20
              ? `${stored} 기준가 차이가 큰 종목이 20종목을 넘어 자동 업데이트를 건너뛰었습니다(${sample}). 확인 후 위 버튼으로 업데이트하세요.`
              : `${stored} 대상 종목(${sample})의 수정 이력을 먼저 확인해야 실행할 수 있습니다. 위 버튼으로 업데이트하세요.`;
    return (
      <section aria-label="업데이트" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="amber" />
          <span className="min-w-0 truncate text-s font-[600]">{title}</span>
          <span className="flex-1" />
          <button
            type="button"
            className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11"
            disabled={cannotUpdate}
            title={refreshTitle}
            aria-label={offline ? "지금 업데이트 (연결 뒤에 쓸 수 있습니다)" : undefined}
            onClick={() => run(false)}
          >
            {waitLabel("지금 업데이트")}
          </button>
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">{description}</p>
      </section>
    );
  }

  if (kind === "empty") {
    return (
      <section aria-label="업데이트" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="amber" />
          <span className="text-s font-[600]">아직 받은 KRX 일봉이 없습니다</span>
          <span className="flex-1" />
          <button type="button" className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11" disabled={cannotUpdate} title={refreshTitle} aria-label={offline ? "처음 받기 (연결 뒤에 쓸 수 있습니다)" : undefined} onClick={() => run(false)}>
            {waitLabel("처음 받기")}
          </button>
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          스크리너는 서버에 모아 둔 KRX 일봉으로 찾습니다. 처음에는 종목마다 최근 600관측일을 먼저 받아 짧은 조건부터 쓸 수 있고, 전체 과거는 그 뒤에 이어 받습니다.
        </p>
      </section>
    );
  }

  if (kind === "missing_day" && status.needDay !== null) {
    return (
      <section aria-label="업데이트" className={frame}>
        <div className="flex items-center gap-2">
          <span className="conn-dot" data-tone="amber" />
          <span className="text-s font-[600]">자료가 모자랍니다</span>
          <span className="flex-1" />
          <button type="button" className="btn-primary btn-sm flex-none phone:h-11 phone:min-w-11" disabled={cannotUpdate} title={refreshTitle} aria-label={offline ? "업데이트 (연결 뒤에 쓸 수 있습니다)" : undefined} onClick={() => run(false)}>
            {waitLabel("업데이트")}
          </button>
        </div>
        <p className="mt-1.5 text-xs leading-[1.45] text-text-2">
          {stored} 실행하려면 {dayLabel(status.needDay, status.needDay)} 자료가 있어야 합니다. {todayNote(status)}
        </p>
      </section>
    );
  }

  return null;
}
