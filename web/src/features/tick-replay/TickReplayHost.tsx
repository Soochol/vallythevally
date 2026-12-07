import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { useBookReplayAvailable } from "../../api/bookReplay";
import type { BookReplayCoverage } from "../../api/generated/BookReplayCoverage";
import { isTypingTarget } from "../../lib/typingTarget";
import { activeListWindow } from "../../stores/activeWindow";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import {
  exitActiveReplay,
  playbackModeFromPrefs,
  type TickReplayTarget,
  useTickReplayStore,
} from "../../stores/tickReplay";
import { useBookReplayPref, useVenue } from "../../stores/ui";
import { filterProgramDays, programAbsenceOf, REPLAY_REASON } from "../book-replay/replay";
import { resolveHistoryEdge } from "../history-edge/historyEdge";
import { ownsChartKeyboard } from "../overlay/topLayer";
import { pageOfPath } from "../page-rail/pages";
import { ReplayEngine } from "../replay-core/replayEngine";
import { useReplayData } from "../replay-core/useReplayData";
import {
  getWorkspaceSurface,
  useWorkspaceReplayCharts,
  useWorkspaceSurface,
} from "../surface/workspaceSurface";
import { shouldStopTickReplayOnLayout } from "./scope";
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

function handleSharedReplayPrefKey(event: KeyboardEvent): boolean {
  if (isModeToggleKey(event)) {
    event.preventDefault();
    useTickReplayStore.getState().togglePlaybackKind();
    return true;
  }
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    if (activeListWindow() !== null || isInteractiveTarget(event.target, ARROW_INTERACTIVE_SELECTOR)) return true;
    event.preventDefault();
    useTickReplayStore.getState().stepPlaybackSpeed(event.key === "ArrowUp" ? 1 : -1);
    return true;
  }
  return false;
}

function ActiveTickReplayHost({
  runId,
  target,
}: {
  readonly runId: number;
  readonly target: TickReplayTarget;
}) {
  const onWorkspace = (pageOfPath(useLocation().pathname) ?? "workspace") === "workspace";
  const data = useReplayData(target.symbol, target.date);
  const layout = useLayoutStore((s) => s.layout);
  const groupSymbols = useLayoutStore((s) => s.groupSymbols);
  const layoutSession = useLayoutStore((s) => s.session);
  const venue = useVenue();
  const surface = useWorkspaceSurface();
  const replayCharts = useWorkspaceReplayCharts();

  const targetIsPhoneRef = useRef(
    getWorkspaceSurface().kind === "phone" && getWorkspaceSurface().chart(target.cellId) !== null,
  );
  const initialLayoutRef = useRef({ id: layout.id, session: layoutSession, venue });
  const attachedRef = useRef(false);
  const controlUnsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const initial = initialLayoutRef.current;
    if (targetIsPhoneRef.current) {
      const currentChart = surface.kind === "phone"
        ? replayCharts.find((chart) => chart.id === target.cellId)
        : undefined;
      if (venue !== initial.venue || currentChart === undefined || currentChart.symbol !== target.symbol) {
        useTickReplayStore.getState().stop();
      }
      return;
    }
    if (
      layout.id !== initial.id
      || layoutSession !== initial.session
      || venue !== initial.venue
      || shouldStopTickReplayOnLayout(layout, groupSymbols, target)
    ) {
      useTickReplayStore.getState().stop();
    }
  }, [layout, groupSymbols, layoutSession, venue, target, surface, replayCharts]);

  useEffect(() => {
    const store = useTickReplayStore.getState();
    if (attachedRef.current) {
      if (data.activeDate === target.date && data.session !== null) {
        store.updateSession(runId, data.session, data.isArchive);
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
      store.setLoad(runId, { kind: "empty", edge, programEdge });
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
      store.setLoad(runId, { kind: "error", message: REPLAY_REASON.failed });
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
      code: target.symbol,
      session: data.session,
      meta: data.replayMeta,
      initialSec: target.start.kind === "atSec" ? target.start.sec : undefined,
      snapToFirstTick: target.start.kind === "dayStart",
    });
    engine.setMode(playbackModeFromPrefs(useTickReplayStore.getState().playbackPrefs));
    const sessionEndLimitMs = Math.max(data.session.sessionStartSec * 1_000, data.session.sessionEndSec * 1_000 - 100);
    if (target.autoPlay && engine.getFrame().cursorMs < sessionEndLimitMs) {
      engine.setPlaying(true);
    }
    store.attachEngine(runId, {
      session: data.session,
      engine,
      isArchive: data.isArchive,
    });
    controlUnsubRef.current?.();
    controlUnsubRef.current = engine.subscribeControl((control) => {
      useTickReplayStore.getState().setControl(runId, control);
    });
  }, [
    runId,
    target.symbol,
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

  useEffect(() => {
    if (!onWorkspace) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isBlockedReplayKeyEvent(event)) return;
      const current = useTickReplayStore.getState().state;
      if (current.kind !== "active" || current.runId !== runId) return;
      if (event.key === "Escape") {
        event.preventDefault();
        exitActiveReplay();
        return;
      }
      if (handleSharedReplayPrefKey(event)) return;
      const engine = current.engine;
      if (!engine) return;
      if (event.key === " ") {
        if (isInteractiveTarget(event.target, SPACE_INTERACTIVE_SELECTOR)) return;
        event.preventDefault();
        engine.togglePlay();
      } else if (event.key === "ArrowLeft") {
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
  }, [onWorkspace, runId]);

  return null;
}

function ExploreReplayHost() {
  const onWorkspace = (pageOfPath(useLocation().pathname) ?? "workspace") === "workspace";
  const replayCharts = useWorkspaceReplayCharts();
  const activeOnSurface = onWorkspace && replayCharts.length > 0;
  const target = useExploreReplayTarget(activeOnSurface);

  const startTickRef = useRef(target.startTick);
  startTickRef.current = target.startTick;
  const canStartRef = useRef(target.canStartTick);
  canStartRef.current = target.canStartTick;

  useEffect(() => {
    if (!activeOnSurface) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isBlockedReplayKeyEvent(event)) return;
      if (handleSharedReplayPrefKey(event)) return;
      if (event.key === " ") {
        if (isInteractiveTarget(event.target, SPACE_INTERACTIVE_SELECTOR) || !canStartRef.current) return;
        event.preventDefault();
        startTickRef.current();
      } else if (event.key === "Escape") {
        event.preventDefault();
        exitActiveReplay();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeOnSurface]);

  return null;
}

export function TickReplayHost() {
  const activeRunId = useTickReplayStore((s) => (s.state.kind === "active" ? s.state.runId : null));
  const activeTarget = useTickReplayStore((s) => (s.state.kind === "active" ? s.state.target : null));
  const bookPref = useBookReplayPref();
  const bookAvailable = useBookReplayAvailable(bookPref);

  if (activeRunId !== null && activeTarget !== null) {
    return <ActiveTickReplayHost key={activeRunId} runId={activeRunId} target={activeTarget} />;
  }
  if (bookAvailable) {
    return <ExploreReplayHost />;
  }
  return null;
}
