import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { useShallow } from "zustand/react/shallow";
import { bookReplayMetaKey, useBookReplayAvailable } from "../../api/bookReplay";
import type { BookReplayMeta } from "../../api/generated/BookReplayMeta";
import type { BookReplayCoverage } from "../../api/generated/BookReplayCoverage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { resolveHistoryEdge } from "../../lib/historyEdge";
import { isTypingTarget } from "../../lib/typingTarget";
import { relayControl } from "../../replay/controlRelay";
import { ReplayEngine } from "../../replay/replayEngine";
import { activeListWindow, activeWindowId } from "../../stores/activeWindow";
import { useLayoutStore } from "../../stores/layout";
import {
  PHONE_SCOPE_KEY,
  playbackModeFromPrefs,
  type ReplayScopeKey,
  type TickReplayTarget,
  useReplayStore,
} from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore, useVenue } from "../../stores/ui";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { filterProgramDays, programAbsenceOf, REPLAY_REASON } from "../book-replay/replay";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { pageOfPath } from "../page-rail/pages";
import { useReplayData } from "../replay-core/useReplayData";
import { isPhoneSurface, useIsPhoneSurface } from "../surface/surfacePort";
import { useWorkspaceReplayCharts } from "../surface/workspaceSurface";
import { planPhoneReplayLifetime, planReplayLifetime, resolveChartScopeKey } from "./scope";
import { replayGapAt } from "./replayTimeline";
import { useChartReplayModel } from "./useChartReplayModel";
import { useExploreReplayTarget } from "./useExploreReplayTarget";

const OPEN_OVERLAY_SELECTOR = '[role="menu"], [role="dialog"], [role="alertdialog"]';
const SPACE_INTERACTIVE_SELECTOR =
  'button, a, [role="button"], [role="tab"], [role="switch"], [role="radio"], [role="checkbox"], [role="slider"], [role="combobox"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="treeitem"]';
const ARROW_INTERACTIVE_SELECTOR =
  '[role="tab"], [role="switch"], [role="radio"], [role="checkbox"], [role="slider"], [role="combobox"], [role="listbox"], [role="option"], [role="spinbutton"], [role="menuitem"], [role="menuitemradio"], [role="treeitem"], [role="separator"]';

function hasOpenOverlay(): boolean {
  return document.querySelector(OPEN_OVERLAY_SELECTOR) !== null;
}

function isInteractiveTarget(target: EventTarget | null, selector: string): boolean {
  return target instanceof Element && target.closest(selector) !== null;
}

function isBlockedReplayKeyEvent(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented
    || event.isComposing
    || event.ctrlKey
    || event.metaKey
    || event.altKey
    || isTypingTarget(event.target)
    || useSelectionStore.getState().dialog !== null
    || ownsChartKeyboard(event)
    || hasOpenOverlay()
  );
}

function isModeToggleKey(event: KeyboardEvent): boolean {
  if (event.shiftKey) return false;
  return event.code === "KeyM" || event.key === "m" || event.key === "M";
}

function handleSharedReplayPrefKey(event: KeyboardEvent, key: ReplayScopeKey): boolean {
  if (isModeToggleKey(event)) {
    event.preventDefault();
    useReplayStore.getState().togglePlaybackKind(key);
    return true;
  }
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const listOwner = activeListWindow();
    if ((listOwner !== null && activeWindowId() === listOwner) || isInteractiveTarget(event.target, ARROW_INTERACTIVE_SELECTOR)) return true;
    event.preventDefault();
    useReplayStore.getState().stepPlaybackSpeed(key, event.key === "ArrowUp" ? 1 : -1);
    return true;
  }
  return false;
}

function TickRunHost({ replayKey, runId }: { readonly replayKey: ReplayScopeKey; readonly runId: number }) {
  const target = useReplayStore((s) => {
    const phase = s.replays.get(replayKey)?.phase;
    return phase !== undefined && phase.kind === "tick" ? phase.target : null;
  });
  const symbol = useReplayStore((s) => s.replays.get(replayKey)?.symbol ?? null);
  if (target === null || symbol === null) return null;
  return <TickRunData replayKey={replayKey} runId={runId} symbol={symbol} target={target} />;
}

function TickRunData({
  replayKey,
  runId,
  symbol,
  target,
}: {
  readonly replayKey: ReplayScopeKey;
  readonly runId: number;
  readonly symbol: SymbolCode;
  readonly target: TickReplayTarget;
}) {
  const data = useReplayData(symbol, target.date);
  const attachedRef = useRef(false);
  const controlUnsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const store = useReplayStore.getState();
    if (attachedRef.current) {
      if (data.activeDate === target.date && data.session !== null) {
        store.updateSession(replayKey, runId, data.session, data.isArchive);
      }
      return;
    }
    const programDays = filterProgramDays(data.days, data.archiveDays);
    const setEmptyLoad = (
      availableDays: readonly string[] | undefined,
      programAvailableDays: readonly string[] | undefined,
      absence: Exclude<BookReplayCoverage, "collected">,
    ) => {
      const edge = resolveHistoryEdge({
        requestedDate: target.date,
        availableDays,
        absence,
        today: data.today,
      });
      const programEdge = resolveHistoryEdge({
        requestedDate: target.date,
        availableDays: programAvailableDays,
        absence: programAbsenceOf(absence, availableDays, programAvailableDays),
        today: data.today,
      });
      store.setLoad(replayKey, runId, { kind: "empty", edge, programEdge });
    };
    if (data.isIndex) {
      setEmptyLoad([], [], "symbol_not_collected");
      return;
    }
    if (data.uncollectedPastDay) {
      setEmptyLoad(
        data.days,
        programDays,
        data.days.length === 0 ? "symbol_not_collected" : "day_not_collected",
      );
      return;
    }
    if (data.replayFailed || data.accessFailed || (!data.accessPending && !data.available)) {
      store.setLoad(replayKey, runId, { kind: "error", message: REPLAY_REASON.failed });
      return;
    }
    if (data.replayMeta !== null && data.replayMeta.coverage !== "collected") {
      setEmptyLoad(
        data.daysLoaded ? data.days : undefined,
        data.daysLoaded ? programDays : undefined,
        data.replayMeta.coverage,
      );
      return;
    }
    if (data.needsMinuteFallback && !data.replayDayFetching && data.replayDay !== null && data.replayDay.coverage !== "collected") {
      setEmptyLoad(
        data.daysLoaded ? data.days : undefined,
        data.daysLoaded ? programDays : undefined,
        data.replayDay.coverage,
      );
      return;
    }
    if (data.activeDate !== target.date || data.session === null) return;

    attachedRef.current = true;
    const engine = new ReplayEngine({
      code: symbol,
      session: data.session,
      meta: data.replayMeta,
      initialSec: target.start.kind === "atSec" ? target.start.sec : undefined,
      snapToFirstTick: target.start.kind === "dayStart",
    });
    const prefs = useReplayStore.getState().replays.get(replayKey)?.prefs;
    if (prefs !== undefined) engine.setMode(playbackModeFromPrefs(prefs));
    const sessionEndLimitMs = Math.max(data.session.sessionStartSec * 1_000, data.session.sessionEndSec * 1_000 - 100);
    if (target.autoPlay && engine.getFrame().cursorMs < sessionEndLimitMs) {
      engine.setPlaying(true);
    }
    store.attachEngine(replayKey, runId, {
      session: data.session,
      engine,
      isArchive: data.isArchive,
    });
    controlUnsubRef.current?.();
    controlUnsubRef.current = relayControl(engine, (control) => {
      useReplayStore.getState().setControl(replayKey, runId, control);
    });
  }, [
    replayKey,
    runId,
    symbol,
    target.date,
    target.start,
    target.autoPlay,
    data.isIndex,
    data.accessPending,
    data.accessFailed,
    data.available,
    data.replayFailed,
    data.daysLoaded,
    data.uncollectedPastDay,
    data.days,
    data.archiveDays,
    data.today,
    data.needsMinuteFallback,
    data.replayMeta,
    data.replayDay,
    data.replayDayFetching,
    data.activeDate,
    data.session,
    data.isArchive,
  ]);

  useEffect(() => {
    return () => {
      controlUnsubRef.current?.();
      controlUnsubRef.current = null;
    };
  }, []);

  return null;
}

function ReplayLifetime() {
  const layout = useLayoutStore((s) => s.layout);
  const groupSymbols = useLayoutStore((s) => s.groupSymbols);
  const layoutSession = useLayoutStore((s) => s.session);
  const venue = useVenue();
  const phone = useIsPhoneSurface();
  const replayCharts = useWorkspaceReplayCharts();
  const signature = useReplayStore(
    useShallow((s) => [...s.replays.values()].map((r) => `${r.key}|${r.barCellId}|${r.symbol}|${r.phase.kind}`)),
  );
  const epochRef = useRef({ id: layout.id, session: layoutSession, venue });

  useEffect(() => {
    const epoch = epochRef.current;
    const store = useReplayStore.getState();
    if (venue !== epoch.venue) {
      store.closeAll();
    } else if (layout.id !== epoch.id || layoutSession !== epoch.session) {
      for (const key of [...store.replays.keys()]) {
        if (key !== PHONE_SCOPE_KEY) store.close(key);
      }
    }
    epochRef.current = { id: layout.id, session: layoutSession, venue };
  }, [layout.id, layoutSession, venue]);

  useEffect(() => {
    const store = useReplayStore.getState();
    for (const replay of [...store.replays.values()]) {
      const action = replay.key === PHONE_SCOPE_KEY
        ? planPhoneReplayLifetime(replay, replayCharts[0] ?? null)
        : planReplayLifetime(replay, replayCharts, groupSymbols);
      if (action.kind === "close") store.close(replay.key);
      else if (action.kind === "moveBar") store.moveBar(replay.key, action.cellId);
      else if (action.kind === "changeSymbol") store.setSymbol(replay.key, action.symbol);
    }
  }, [layout, groupSymbols, replayCharts, signature, phone]);

  return null;
}

function PhoneExploreRestore() {
  const phone = useIsPhoneSurface();
  const pref = useUiStore((s) => s.prefs.bookReplay);
  const available = useBookReplayAvailable(phone && pref);
  const chart = useWorkspaceReplayCharts()[0] ?? null;
  const open = useReplayStore((s) => s.replays.has(PHONE_SCOPE_KEY));
  const chartId = chart?.id ?? null;
  const symbol = chart?.symbol ?? null;

  useEffect(() => {
    if (!phone || !pref || !available || open || chartId === null || symbol === null) return;
    useReplayStore.getState().open(PHONE_SCOPE_KEY, chartId, symbol);
  }, [phone, pref, available, open, chartId, symbol]);

  return null;
}

type SpaceStartRef = { current: (() => void) | null };

function ChartSpaceAction({ replayKey, startRef }: { readonly replayKey: ReplayScopeKey; readonly startRef: SpaceStartRef }) {
  const model = useChartReplayModel(replayKey);
  const canPlay = model?.canPlay ?? false;
  const play = model?.play;
  const action = canPlay && play !== undefined ? play : null;
  startRef.current = action;
  useEffect(() => () => {
    if (startRef.current === action) startRef.current = null;
  });
  return null;
}

function PhoneExploreSpaceAction({ startRef }: { readonly startRef: SpaceStartRef }) {
  const target = useExploreReplayTarget(true);
  const action = target.startTick;
  startRef.current = action;
  useEffect(() => () => {
    if (startRef.current === action) startRef.current = null;
  });
  return null;
}

function ReplayKeyboard() {
  const onWorkspace = (pageOfPath(useLocation().pathname) ?? "workspace") === "workspace";
  const activeCell = useSelectionStore((s) => s.activeCell);
  const phone = useIsPhoneSurface();
  const key = useLayoutStore((s) => resolveChartScopeKey(s.layout, activeCell, s.groupSymbols, s.lockedWindows, phone));
  const phase = useReplayStore((s) => (key === null ? null : (s.replays.get(key)?.phase.kind ?? null)));
  const queryClient = useQueryClient();
  const spaceStartRef: SpaceStartRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!onWorkspace) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isBlockedReplayKeyEvent(event)) return;
      const { layout, groupSymbols, lockedWindows } = useLayoutStore.getState();
      const replayKey = resolveChartScopeKey(
        layout,
        useSelectionStore.getState().activeCell,
        groupSymbols,
        lockedWindows,
        isPhoneSurface(),
      );
      if (replayKey === null) return;
      const replay = useReplayStore.getState().replays.get(replayKey);
      if (replay === undefined) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeReplay(replayKey);
        return;
      }
      if (handleSharedReplayPrefKey(event, replayKey)) return;
      if (event.key === " ") {
        if (isInteractiveTarget(event.target, SPACE_INTERACTIVE_SELECTOR)) return;
        if (replayKey === PHONE_SCOPE_KEY && replay.phase.kind === "tick") {
          if (replay.phase.engine === null) return;
          event.preventDefault();
          replay.phase.engine.togglePlay();
          return;
        }
        if (replay.phase.kind === "tick") {
          const { engine, control, target } = replay.phase;
          if (engine === null) return;
          event.preventDefault();
          const meta = queryClient.getQueryData<BookReplayMeta>(bookReplayMetaKey(replay.symbol, target.date));
          if (control.playing || replayGapAt(meta, control.activeSecond, true) === null) engine.togglePlay();
          return;
        }
        const act = spaceStartRef.current;
        if (act === null) return;
        event.preventDefault();
        act();
        return;
      }
      if (replay.phase.kind === "explore") return;
      const engine = replay.phase.engine;
      if (!engine) return;
      if (event.key === "ArrowLeft") {
        if (isInteractiveTarget(event.target, ARROW_INTERACTIVE_SELECTOR)) return;
        event.preventDefault();
        if (event.shiftKey) engine.stepSec(-10);
        else engine.stepTick(-1);
      } else if (event.key === "ArrowRight") {
        if (isInteractiveTarget(event.target, ARROW_INTERACTIVE_SELECTOR)) return;
        event.preventDefault();
        if (event.shiftKey) engine.stepSec(10);
        else engine.stepTick(1);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onWorkspace]);

  if (key === null || phase !== "explore") return null;
  if (key === PHONE_SCOPE_KEY) return <PhoneExploreSpaceAction key={key} startRef={spaceStartRef} />;
  return <ChartSpaceAction key={key} replayKey={key} startRef={spaceStartRef} />;
}

export function TickReplayHost() {
  const anyReplay = useReplayStore((s) => s.replays.size > 0);
  const tickRuns = useReplayStore(
    useShallow((s) =>
      [...s.replays.values()].flatMap((r) => (r.phase.kind === "tick" ? [`${r.key}|${r.phase.runId}`] : [])),
    ),
  );

  return (
    <>
      <PhoneExploreRestore />
      {anyReplay && <ReplayLifetime />}
      {anyReplay && <ReplayKeyboard />}
      {tickRuns.map((run) => {
        const separator = run.lastIndexOf("|");
        const replayKey = run.slice(0, separator) as ReplayScopeKey;
        const runId = Number(run.slice(separator + 1));
        return <TickRunHost key={run} replayKey={replayKey} runId={runId} />;
      })}
    </>
  );
}
