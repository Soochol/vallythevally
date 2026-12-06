import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useUpdateCommands } from "../../api/screener";
import type { WindowId } from "../../layout/kinds";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import {
  firstMinutePeriod,
  hasMinuteConditions,
  hasQuoteTotalsConditions,
  hasQuoteWallConditions,
  isUpdating,
  kstDateFromUnix,
  PUBLIC_UPDATE_TOOLTIP,
  type RunBlock,
  runBlock,
  type ScreenerQuickPreset,
  showsUpdateBand,
} from "../../lib/screener";
import { isTypingTarget } from "../../lib/typingTarget";
import { listNameFrom, MAX_WATCHLISTS } from "../../lib/watchlist";
import { usePublicMode } from "../../public-mode/serverMode";
import { activeListWindow } from "../../stores/activeWindow";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { shownResult, useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { ChevronIcon, MoreIcon, PenIcon, PlusIcon, SpinnerIcon } from "../icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { confirmAction } from "../overlay/Confirm";
import { ownsChartKeyboard } from "../overlay/topLayer";
import { usePhoneShellStore } from "../phone-shell";
import { draftMinuteBars, draftOf, setMinuteBars } from "../screen-dialog/screenForm";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { SCREENER_REFRESH_TOOLTIP, useScreenerRefreshNeedsKiwoom } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { sendSymbolsToNewWatchlist } from "../watch/membershipActions";
import { WatchBulkGroupMenu } from "../watch/WatchGroupPickerMenu";
import { CHANGED, ChangedBadge } from "./ChangedBadge";
import {
  type EntryAlertPrefs,
  type EntryNotificationAccess,
  installScreenerEntrySoundPrimer,
  useEntryAlertPrefs,
  useEntryNotificationAccess,
} from "./entryAlert";
import { LiveControl } from "./LiveControl";
import { PhoneResultTable } from "./PhoneResultTable";
import { dropPendingOpen, type MinuteOpenSync, openResult, openResultInCell, pendingResultCode } from "./resultActions";
import { type ResultTableDiff, useResultDiff } from "./resultDiff";
import { nextResult, resultKeyAction } from "./results";
import type { KeyboardFocusRequest } from "./ResultTable";
import { type ChosenScreen, FIX_INVALID, type ScreenEditing, type ScreenEntry } from "./screenEditing";
import { type ResultFilterState, Results, type ScreenerTableSlotProps } from "./ScreenerResults";
import { NoScreen, StatusErrorBand, UpdateBand, WriterBand } from "./ScreenerStatusBands";
import { PANEL_MENU, SentenceEditor } from "./SentenceEditor";
import { useScreenEditing } from "./useScreenEditing";
import { type LivePhase, useScreenerLive } from "./useScreenerLive";
import { showUpdateCommandError, STATUS_POLL_MS, useStoreStatus, useUpdateRetry } from "./useScreenerStatusHooks";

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

export interface ScreenerSurface {
  readonly selectedSymbol: SymbolCode | null;
  readonly fitColumns: boolean;
  readonly onOpenStock: (row: ScreenerRow, listSymbols: readonly SymbolCode[]) => void;
  readonly renderTable: (props: ScreenerTableSlotProps) => ReactNode;
}

const renderPhoneScreenerTable = (props: ScreenerTableSlotProps) => (
  <PhoneResultTable
    screen={props.screen}
    asOf={props.asOf}
    rows={props.rows}
    selected={props.selected}
    fittedExtra={props.fittedExtra}
    scrollerRef={props.scrollerRef}
    sort={props.sort}
    diff={props.diff}
    onPurgeExited={props.onPurgeExited}
    onSort={props.onSort}
    onSelect={props.onSelect}
  />
);

export function PhoneScreener({
  open,
  onOpenStock,
}: {
  readonly open: boolean;
  readonly onOpenStock: (
    symbol: SymbolCode,
    options?: {
      readonly context?: {
        readonly listSymbols?: readonly SymbolCode[];
        readonly previewName?: string;
        readonly previewPrice?: number;
        readonly previewChangeRate?: number;
      };
    },
  ) => void;
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const phoneSymbol = usePhoneShellStore((s) => s.symbol);
  const openStock = useCallback(
    (row: ScreenerRow, listSymbols: readonly SymbolCode[]) => {
      onOpenStock(row.symbol, {
        context: {
          listSymbols,
          previewName: row.name,
          previewPrice: row.close,
          previewChangeRate: row.changeRate ?? undefined,
        },
      });
    },
    [onOpenStock],
  );
  const surface = useMemo<ScreenerSurface>(
    () => ({
      selectedSymbol: phoneSymbol,
      fitColumns: false,
      onOpenStock: openStock,
      renderTable: renderPhoneScreenerTable,
    }),
    [phoneSymbol, openStock],
  );
  if (!open || desktop) return null;
  return (
    <div className="fixed inset-x-0 bottom-[calc(var(--phone-tabs-h)+var(--safe-bottom))] top-[var(--safe-top)] z-30 flex flex-col bg-bg pl-[var(--safe-left)] pr-[var(--safe-right)] phone-land:bottom-0 phone-land:left-[calc(var(--phone-tabs-h)+var(--safe-left))] phone-land:pb-[var(--safe-bottom)] phone-land:pl-0">
      <ScreenerPanel id={null} surface={surface} />
    </div>
  );
}

export function ScreenerPanel({
  id,
  surface,
}: {
  id: WindowId | null;
  surface?: ScreenerSurface;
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
  const active = surface ? surface.selectedSymbol : unlinked ? localSelected : watched;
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
            <Results
              windowId={id}
              fitColumns={surface ? surface.fitColumns : true}
              renderTable={surface?.renderTable}
              screen={screen}
              draftMinuteMode={draftMinuteMode}
              onMinuteModeChange={toggleMinuteMode}
              run={run}
              livePhase={live.phase}
              rows={rows}
              filteredRows={filteredRows}
              diff={tableDiff}
              onPurgeExited={resultDiff.purgeExited}
              filter={resultFilter}
              status={status}
              block={block}
              onRun={startLive}
              onEdit={desktop ? () => setEditing(true) : () => openDialog(id)}
              selected={active}
              keyboardFocus={keyboardFocus}
              onSelect={select}
              onOpenInCell={openInCell}
            />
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
