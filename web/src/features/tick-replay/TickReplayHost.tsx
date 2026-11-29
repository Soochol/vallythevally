import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useBookReplayAvailable, useBookReplayDays } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { isTypingTarget } from "../../lib/typingTarget";
import { useBookReplayStore } from "../../stores/bookReplay";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { type ActiveTickReplayState, exitActiveReplay, useTickReplayStore } from "../../stores/tickReplay";
import { useBookReplayPref, useVenue } from "../../stores/ui";
import { kstDateOf, REPLAY_REASON } from "../book-replay/replay";
import { ownsChartKeyboard } from "../overlay/topLayer";
import { pageOfPath } from "../page-rail/pages";
import { ReplayEngine } from "../replay-core/replayEngine";
import { useReplayData } from "../replay-core/useReplayData";
import { secondOfDay } from "../trades/tape";
import { shouldStopTickReplayOnLayout } from "./scope";
import { type DockPos, ExploreReplayDock, TickReplayDock } from "./TickReplayDock";

interface Props {
  readonly workspaceRef: RefObject<HTMLElement | null>;
}

const OPEN_OVERLAY_SELECTOR = '[role="menu"], [role="dialog"], [role="alertdialog"]';

function hasOpenOverlay(): boolean {
  return document.querySelector(OPEN_OVERLAY_SELECTOR) !== null;
}

function ActiveTickReplayHost({
  active,
  workspaceRef,
  pos,
  onPosChange,
}: {
  readonly active: ActiveTickReplayState;
  readonly workspaceRef: RefObject<HTMLElement | null>;
  readonly pos: DockPos | null;
  readonly onPosChange: (next: DockPos | null) => void;
}) {
  const { runId, target } = active;
  const onWorkspace = (pageOfPath(useLocation().pathname) ?? "workspace") === "workspace";
  const data = useReplayData(target.symbol, target.date);
  const layout = useLayoutStore((s) => s.layout);
  const groupSymbols = useLayoutStore((s) => s.groupSymbols);
  const layoutSession = useLayoutStore((s) => s.session);
  const venue = useVenue();

  const initialLayoutRef = useRef({ id: layout.id, session: layoutSession, venue });
  const attachedRef = useRef(false);
  const controlUnsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const initial = initialLayoutRef.current;
    if (
      layout.id !== initial.id
      || layoutSession !== initial.session
      || venue !== initial.venue
      || shouldStopTickReplayOnLayout(layout, groupSymbols, target)
    ) {
      useTickReplayStore.getState().stop();
    }
  }, [layout, groupSymbols, layoutSession, venue, target]);

  useEffect(() => {
    const store = useTickReplayStore.getState();
    if (data.replayFailed) {
      store.setLoad(runId, { kind: "error", message: REPLAY_REASON.failed });
      return;
    }
    if (!data.daysPending && data.days.length > 0 && !data.days.includes(target.date)) {
      store.setLoad(runId, { kind: "empty", reason: REPLAY_REASON.dayNotCollected });
      return;
    }
    if (data.replayMeta !== null && data.replayMeta.coverage !== "collected") {
      const reason =
        data.replayMeta.coverage === "symbol_not_collected"
          ? REPLAY_REASON.symbolNotCollected
          : REPLAY_REASON.dayNotCollected;
      store.setLoad(runId, { kind: "empty", reason });
      return;
    }
    if (data.activeDate !== target.date || data.session === null) return;
    if (attachedRef.current) {
      store.updateSession(runId, data.session, data.isArchive);
      return;
    }

    attachedRef.current = true;
    const engine = new ReplayEngine({
      code: target.symbol,
      session: data.session,
      meta: data.replayMeta,
      initialSec: target.start.kind === "atSec" ? target.start.sec : undefined,
      snapToFirstTick: target.start.kind === "dayStart",
    });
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
    data.replayFailed,
    data.daysPending,
    data.days,
    data.replayMeta,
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
      if (
        event.isComposing
        || event.ctrlKey
        || event.metaKey
        || event.altKey
        || isTypingTarget(event.target)
        || useSelectionStore.getState().dialog !== null
        || ownsChartKeyboard(event)
      ) {
        return;
      }
      const current = useTickReplayStore.getState().state;
      if (current.kind !== "active" || current.runId !== runId) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        exitActiveReplay();
        return;
      }
      const engine = current.engine;
      if (!engine) return;
      if (event.key === " ") {
        event.preventDefault();
        event.stopImmediatePropagation();
        engine.togglePlay();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.shiftKey) engine.stepSec(-10);
        else engine.stepTick(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.shiftKey) engine.stepSec(10);
        else engine.stepTick(1);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onWorkspace, runId]);

  const symbolName = data.symbolInfo?.name ?? target.symbol;
  return (
    <TickReplayDock
      active={active}
      symbolName={symbolName}
      workspaceRef={workspaceRef}
      pos={pos}
      onPosChange={onPosChange}
      onSwitchToExplore={() => useTickReplayStore.getState().returnToExplore()}
      onExit={exitActiveReplay}
    />
  );
}

function ExploreReplayHost({
  workspaceRef,
  pos,
  onPosChange,
}: {
  readonly workspaceRef: RefObject<HTMLElement | null>;
  readonly pos: DockPos | null;
  readonly onPosChange: (next: DockPos | null) => void;
}) {
  const onWorkspace = (pageOfPath(useLocation().pathname) ?? "workspace") === "workspace";
  const hovered = useBookReplayStore((s) => s.hovered);
  const pointed = useBookReplayStore((s) => s.pointed);
  const pointedCellId = useBookReplayStore((s) => s.pointedCellId);
  const activeCell = useSelectionStore((s) => s.activeCell);
  const layout = useLayoutStore((s) => s.layout);

  const charts = chartWindows(layout);
  const sourcePoint = hovered !== null
    ? { cellId: hovered.cellId, symbol: hovered.symbol, bar: hovered.bar }
    : pointed !== null
      ? { cellId: pointedCellId, symbol: pointed.symbol, bar: pointed.bar }
      : null;

  const targetChart = sourcePoint === null
    ? null
    : charts.find((c) => c.id === sourcePoint.cellId && c.symbol === sourcePoint.symbol && isMinutePeriod(c.period))
      ?? charts.find((c) => c.id === activeCell && c.symbol === sourcePoint.symbol && isMinutePeriod(c.period))
      ?? charts.find((c) => c.symbol === sourcePoint.symbol && isMinutePeriod(c.period))
      ?? null;

  const symbol = sourcePoint?.symbol ?? null;
  const stockSymbol = symbol !== null && !isIndexCode(symbol) ? symbol : null;
  const symbolInfo = useSymbolInfo(symbol ?? "").data;
  const daysQuery = useBookReplayDays(stockSymbol ?? "", stockSymbol !== null);

  const targetDate = sourcePoint !== null ? kstDateOf(sourcePoint.bar.start) : null;
  const hasCollectedDay = targetDate !== null && (daysQuery.data?.days.includes(targetDate) ?? false);
  const canStartTick = targetChart !== null && stockSymbol !== null && targetDate !== null && hasCollectedDay;
  const startDisabledReason = sourcePoint === null
    ? "분봉 차트의 봉을 먼저 가리키세요"
    : targetChart === null || stockSymbol === null
      ? "분봉 종목 차트에서만 틱 재생할 수 있습니다"
      : daysQuery.isPending
        ? "수집 여부 확인 중"
        : "수집 데이터 없음";

  const startTickFromCurrent = useCallback(() => {
    if (!canStartTick || sourcePoint === null || targetChart === null || targetDate === null) return;
    useTickReplayStore.getState().start({
      cellId: targetChart.id,
      symbol: sourcePoint.symbol,
      link: targetChart.link,
      date: targetDate,
      start: { kind: "atSec", sec: secondOfDay(sourcePoint.bar.start) },
      autoPlay: true,
    });
  }, [canStartTick, sourcePoint, targetChart, targetDate]);

  const startTickRef = useRef(startTickFromCurrent);
  startTickRef.current = startTickFromCurrent;
  const canStartRef = useRef(canStartTick);
  canStartRef.current = canStartTick;

  useEffect(() => {
    if (!onWorkspace) return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== " "
        || event.isComposing
        || event.ctrlKey
        || event.metaKey
        || event.altKey
        || isTypingTarget(event.target)
        || useSelectionStore.getState().dialog !== null
        || ownsChartKeyboard(event)
        || hasOpenOverlay()
      ) {
        return;
      }
      if (!canStartRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      startTickRef.current();
    };
    const onBubbleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape"
        || event.defaultPrevented
        || event.isComposing
        || event.ctrlKey
        || event.metaKey
        || event.altKey
        || isTypingTarget(event.target)
        || useSelectionStore.getState().dialog !== null
        || ownsChartKeyboard(event)
        || hasOpenOverlay()
      ) {
        return;
      }
      event.preventDefault();
      exitActiveReplay();
    };
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [onWorkspace]);

  const symbolName = symbol !== null ? (symbolInfo?.name ?? symbol) : null;
  const statusNote = sourcePoint !== null && targetChart !== null && stockSymbol !== null && !daysQuery.isPending && !hasCollectedDay
    ? "수집 없음"
    : undefined;

  return (
    <ExploreReplayDock
      symbolName={symbolName}
      canStartTick={canStartTick}
      startDisabledReason={startDisabledReason}
      statusNote={statusNote}
      anchorCellId={targetChart?.id ?? activeCell}
      workspaceRef={workspaceRef}
      pos={pos}
      onPosChange={onPosChange}
      onStartTick={startTickFromCurrent}
      onExit={exitActiveReplay}
    />
  );
}

export function TickReplayHost({ workspaceRef }: Props) {
  const tickState = useTickReplayStore((s) => s.state);
  const bookPref = useBookReplayPref();
  const bookAvailable = useBookReplayAvailable(bookPref);
  const [dockPos, setDockPos] = useState<DockPos | null>(null);

  if (tickState.kind === "active") {
    return (
      <ActiveTickReplayHost
        key={tickState.runId}
        active={tickState}
        workspaceRef={workspaceRef}
        pos={dockPos}
        onPosChange={setDockPos}
      />
    );
  }
  if (bookAvailable) {
    return (
      <ExploreReplayHost
        workspaceRef={workspaceRef}
        pos={dockPos}
        onPosChange={setDockPos}
      />
    );
  }
  return null;
}
