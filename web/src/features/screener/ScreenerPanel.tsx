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
import { usePublicMode } from "../../api/serverMode";
import { activeListWindow } from "../../stores/activeWindow";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { shownResult, useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { ChevronIcon, MoreIcon, PenIcon, SpinnerIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { confirmAction } from "../overlay/Confirm";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { draftMinuteBars, draftOf, setMinuteBars } from "../screen-dialog/screenForm";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { SCREENER_REFRESH_TOOLTIP, useScreenerRefreshNeedsKiwoom } from "../status/marketFeed";
import { CHANGED, ChangedBadge } from "./ChangedBadge";
import { entryAlertsOn, installScreenerEntrySoundPrimer, useEntryAlertToggle } from "./entryAlert";
import { LiveControl } from "./LiveControl";
import { dropPendingOpen, type MinuteOpenSync, openResult, openResultInCell, pendingResultCode } from "./resultActions";
import { type ResultTableDiff, useResultDiff } from "./resultDiff";
import { nextResult, resultKeyAction } from "./results";
import type { KeyboardFocusRequest } from "./ResultTable";
import { type ChosenScreen, FIX_INVALID, type ScreenEditing, type ScreenEntry } from "./screenEditing";
import { type ResultFilterState, Results, type ScreenerTableSlotProps } from "./ScreenerResults";
import { NoScreen, StatusErrorBand, UpdateBand, writerNotice, WriterStatus } from "./ScreenerStatusBands";
import { PANEL_MENU, SentenceEditor } from "./SentenceEditor";
import { useScreenEditing } from "./useScreenEditing";
import { type LivePhase, useScreenerLive } from "./useScreenerLive";
import { showUpdateCommandError, STATUS_POLL_MS, useStoreStatus, useUpdateRetry } from "./useScreenerStatusHooks";

const RAIL_POLL_MS = 10_000;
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

export function ScreenerUpdatingMark() {
  const status = useStoreStatus(RAIL_POLL_MS).data;
  if (!isUpdating(status) && status?.writer?.state !== "updating") return null;
  return (
    <span className="text-accent">
      <SpinnerIcon size={10} />
      <span className="sr-only">업데이트 중</span>
    </span>
  );
}

export interface ScreenerSurface {
  readonly selectedSymbol: SymbolCode | null;
  readonly fitColumns: boolean;
  readonly onOpenStock: (row: ScreenerRow, listSymbols: readonly SymbolCode[]) => void;
  readonly renderTable: (props: ScreenerTableSlotProps) => ReactNode;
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
  const { chosen } = view;
  const screen = chosen?.screen ?? null;
  const run = chosen?.run ?? null;
  const statusQuery = useStoreStatus(STATUS_POLL_MS);
  const status = statusQuery.data;
  const block = status ? runBlock(status) : null;
  const sort = useScreenerStore((s) => s.sort);
  const result = shownResult(run);
  const { prefs: alertPrefs, access: notificationAccess, toggle: toggleAlerts } = useEntryAlertToggle();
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
    }),
    [resultDiff.entries, resultDiff.enteredCount, resultDiff.exitedCount, resultDiff.announcement],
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
  const alertItem: MenuItem = {
    kind: "check",
    label: "새 종목 알림",
    checked: entryAlertsOn(alertPrefs),
    hint: notificationAccess === "denied" || notificationAccess === "unsupported" ? "소리만" : undefined,
    onSelect: toggleAlerts,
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
  const band = status !== undefined && !copyMode && showsUpdateBand(status);
  const notice = status?.writer ? writerNotice(status, status.writer) : null;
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
      {offline && status?.lastDay && <p className="flex-none border-b border-line-subtle px-3 py-1 text-xs text-text-2">저장된 일봉 {status.lastDay.slice(5).replace("-", "/")}까지 · 오늘 시세는 연결 뒤에 합칩니다</p>}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="max-h-[50%] flex-none overflow-y-auto">
          {statusQuery.isError && <StatusErrorBand message={statusQuery.error.message} onRetry={() => void statusQuery.refetch()} />}
          {band && <UpdateBand status={status} />}
          {chosen && desktop ? (
            <SentenceEditor screenEditing={screenEditing} chosen={chosen} entries={view.entries} blocked={runBlocked} blockedHint={notice === null} menu={(screenItems) => <PanelMenu screen={screen} status={status} lead={screenItems} alertItem={alertItem} />} editing={editing} onEditingChange={setEditing} onRun={toggleLive} runControl={desktopRunControl} />
          ) : chosen ? (
            <ScreenHeader windowId={id} screenEditing={screenEditing} chosen={chosen} entries={view.entries} block={block} status={status} livePhase={live.phase} alertItem={alertItem} onRun={toggleLive} />
          ) : (
            <header className="flex h-[var(--win-head-h)] flex-none items-center gap-1 bg-[var(--strip-bg,var(--surface))] pl-3 pr-2 phone:h-[52px]">
              <h2 className={desktop && id !== null ? "sr-only" : "text-b font-[600]"}>스크리너</h2>
              <span className="flex-1" />
              <PanelMenu screen={null} status={status} />
            </header>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {status?.writer && notice && !result && (
            <p className="flex flex-none border-b border-line-subtle px-3 py-1">
              <WriterStatus state={status.writer.state} notice={notice} detailed />
            </p>
          )}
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

interface HeaderProps {
  windowId: WindowId | null;
  screenEditing: ScreenEditing;
  chosen: ChosenScreen;
  entries: readonly ScreenEntry[];
  block: RunBlock | null;
  status: ScreenerStatus | undefined;
  livePhase: LivePhase;
  alertItem: MenuItem;
  onRun(): void;
}

const BLOCK_HINT: Record<RunBlock, string> = {
  updating: "최근 관측일을 채우는 동안에는 실행할 수 없습니다",
  refetching: "수정 이력을 다시 받는 동안에는 실행할 수 없습니다",
  refetch_pending: "수정 이력을 먼저 확인해야 실행할 수 있습니다",
  missing_day: "자료가 모자라 실행할 수 없습니다",
  empty: "받은 자료가 없어 실행할 수 없습니다",
};

function ScreenHeader({ windowId, screenEditing, chosen, entries, block, status, livePhase, alertItem, onRun }: HeaderProps) {
  const { screen } = chosen;
  return (
    <header className="flex-none border-b border-line-subtle px-3 pb-3 pt-2">
      <div className="flex items-center gap-1">
        <ScreenPicker windowId={windowId} screenEditing={screenEditing} entries={entries} chosen={chosen} />
        {chosen.dirty && <ChangedBadge />}
        <span className="flex-1" />
        <button type="button" className="tb-btn h-[var(--ctl-m)] gap-1 px-2 text-s text-text-2 phone:h-11 phone:min-w-11" onClick={() => openDialog(windowId)}>
          <PenIcon size={14} />
          편집
        </button>
        <PanelMenu screen={screen} status={status} alertItem={alertItem} />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <LiveControl
          phase={livePhase}
          disabled={!status || block !== null || chosen.saving || !chosen.runnable.ok}
          showShortcut
          compact={false}
          onToggle={onRun}
        />
        {block && <span className="min-w-0 text-xs leading-[1.4] text-warning">{BLOCK_HINT[block]}</span>}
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
        <span className="truncate text-l font-[600]">{name}</span>
        <ChevronIcon />
      </button>
      {menu.open && (
        <Menu label="조건식 고르기" items={items} onClose={menu.close} root={menu.root} className="absolute left-0 top-[calc(100%+4px)] max-h-[60vh] min-w-[240px] overflow-auto" />
      )}
    </div>
  );
}

function PanelMenu({ screen, status, lead = [], alertItem }: { screen: Screen | null; status: ScreenerStatus | undefined; lead?: readonly MenuItem[]; alertItem?: MenuItem }) {
  const menu = useMenuToggle();
  const followMinutePeriod = useScreenerStore((s) => s.followMinutePeriod);
  const setFollowMinutePeriod = useScreenerStore((s) => s.setFollowMinutePeriod);
  const { start } = useUpdateCommands();
  const retry = useUpdateRetry(status?.update?.error ?? null);
  const waiting = retry?.kind === "waiting" ? retry : null;
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const copyMode = status?.writer !== undefined;
  const reload = async () => {
    if (await confirmAction(FULL_RELOAD_CONFIRM, { action: "전체 다시 받기" })) void start(true).catch(showUpdateCommandError);
  };
  const toggles: MenuItem[] = [
    ...(alertItem ? [alertItem] : []),
    ...(screen && hasMinuteConditions(screen)
      ? [{ kind: "check", label: "주기 따라가기", checked: followMinutePeriod, onSelect: () => setFollowMinutePeriod(!followMinutePeriod) } satisfies MenuItem]
      : []),
  ];
  const reloadItems: MenuItem[] = copyMode
    ? []
    : [
        {
          kind: "action",
          label: "전체 다시 받기…",
          hint: waiting?.from ?? (publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined),
          disabled: isUpdating(status) || waiting !== null || offline || needsKiwoom || publicMode,
          onSelect: reload,
        },
      ];
  const items = [toggles, lead, reloadItems]
    .filter((section) => section.length > 0)
    .flatMap((section, index): readonly MenuItem[] => (index === 0 ? section : [{ kind: "separator" }, ...section]));
  if (items.length === 0) return null;
  return (
    <div ref={menu.root} className="relative flex-none">
      <button
        ref={menu.button}
        type="button"
        className="icon-btn phone:h-11 phone:w-11"
        title={PANEL_MENU}
        aria-label={PANEL_MENU}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
      >
        <MoreIcon />
      </button>
      {menu.open && (
        <Menu label={PANEL_MENU} items={items} onClose={menu.close} root={menu.root} className="absolute right-0 top-[calc(100%+4px)] max-h-[60vh] min-w-[220px] overflow-auto" />
      )}
    </div>
  );
}
