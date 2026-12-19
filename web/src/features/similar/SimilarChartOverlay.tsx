import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartController, ChartViewportSnapshot } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { isIndexCode } from "../../lib/symbol";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { useCell, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { isChartLinkedToSimilar, useSimilarStore } from "../../stores/similar";
import { pickBandInputs } from "./chartBandInputs";
import { isPointInsidePlot, logicalIndexAtX } from "./chartBridge";
import { useSimilarWindowForCell } from "./linkedSimilar";
import { AFTER_FLOW_BARS, applyPendingFocus } from "./navigate";
import {
  clampDragRange,
  clampResizeRange,
  DRAG_THRESHOLD_PX,
  formatRangeTag,
  isEarlyListingIndex,
  MIN_SELECT_BARS,
  shiftIndexRange,
  type ClampState,
} from "./rangeSelect";
import {
  bandPixels,
  EMPTY_BAND_SCENE,
  hitSelectionAt,
  resolveBandScene,
  sceneAttributes,
  sceneEquals,
  sceneWithDraft,
  type BandDates,
  type SelectionHit,
  type SimilarBandScene,
} from "./similarBands";
import { SimilarBandSource, similarBandsExtension } from "./similarBandsPrimitive";
import "./similarChart.css";

const ONBOARDING_KEY = "vally:similar:onboardingDismissed:v1";
const EXCLUDED_TARGET_SELECTOR =
  "button, input, select, textarea, [data-chart-control], [data-indicator-row], [data-compare-row], .drawing-overlay";

function readOnboardingDismissed(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(ONBOARDING_KEY) === "1";
  } catch {
    return true;
  }
}

function saveOnboardingDismissed(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ONBOARDING_KEY, "1");
  } catch {
    return;
  }
}

type DragMode = "new" | "resize-left" | "resize-right" | "move";

interface DraftSelection {
  readonly mode: DragMode;
  readonly startIdx: number;
  readonly endIdx: number;
  readonly clamped: ClampState;
}

interface DraftTag {
  readonly text: string;
  readonly centerX: number;
  readonly plotLeft: number;
  readonly plotTop: number;
  readonly plotWidth: number;
  readonly plotHeight: number;
}

interface DraftView extends DraftSelection {
  readonly tag: DraftTag | null;
}

const NO_BARS_STAMP = {
  bars: null,
  length: -1,
  firstT: null,
  hasOlderBars: false,
  symbol: null,
  period: null,
  expectedSymbol: "",
  caseDates: null,
  refDates: null,
} as const;

function isDrawingBusy(cellId: WindowId): boolean {
  const state = useDrawingSession.getState();
  const drawing = cellDrawing(state, cellId);
  return state.tool !== null || state.mode !== null || drawing.editor !== null || drawing.selected.length > 0;
}

function withController(
  controllerRef: RefObject<ChartController | null>,
  run: (ctl: ChartController) => () => void,
): () => void {
  const ctl = controllerRef.current;
  if (ctl) return run(ctl);
  let stop: (() => void) | null = null;
  const frame = requestAnimationFrame(() => {
    const late = controllerRef.current;
    if (late) stop = run(late);
  });
  return () => {
    cancelAnimationFrame(frame);
    stop?.();
  };
}

function useResolvedBandScene(
  controllerRef: RefObject<ChartController | null>,
  cellId: WindowId,
  enabled: boolean,
  symbol: string,
  watchKey: string,
  caseDates: BandDates | null,
  refDates: BandDates | null,
): SimilarBandScene {
  const [scene, setScene] = useState<SimilarBandScene>(EMPTY_BAND_SCENE);
  const sceneRef = useRef<SimilarBandScene>(EMPTY_BAND_SCENE);
  const stampRef = useRef<{
    bars: unknown;
    length: number;
    firstT: number | null;
    hasOlderBars: boolean;
    symbol: string | null;
    period: string | null;
    expectedSymbol: string;
    caseDates: BandDates | null;
    refDates: BandDates | null;
  } | null>(null);
  const datesRef = useRef({ caseDates, refDates });
  datesRef.current = { caseDates, refDates };

  useEffect(() => {
    if (!enabled) {
      stampRef.current = null;
      sceneRef.current = EMPTY_BAND_SCENE;
      setScene(EMPTY_BAND_SCENE);
      return;
    }
    const resolve = () => {
      const snap = controllerRef.current?.viewportSnapshot();
      if (!snap) return;
      const { caseDates: nextCase, refDates: nextRef } = datesRef.current;
      const firstT = snap.bars.length > 0 ? snap.bars[0]!.t : null;
      const prev = stampRef.current ?? NO_BARS_STAMP;
      if (
        prev.bars === snap.bars &&
        prev.length === snap.bars.length &&
        prev.firstT === firstT &&
        prev.hasOlderBars === snap.hasOlderBars &&
        prev.symbol === snap.symbol &&
        prev.period === snap.period &&
        prev.expectedSymbol === symbol &&
        prev.caseDates === nextCase &&
        prev.refDates === nextRef
      ) {
        return;
      }
      stampRef.current = {
        bars: snap.bars,
        length: snap.bars.length,
        firstT,
        hasOlderBars: snap.hasOlderBars,
        symbol: snap.symbol,
        period: snap.period,
        expectedSymbol: symbol,
        caseDates: nextCase,
        refDates: nextRef,
      };
      const matchesChart = snap.period === "D" && snap.symbol === symbol;
      const next = resolveBandScene({
        bars: snap.bars,
        hasOlderBars: snap.hasOlderBars,
        caseDates: matchesChart ? nextCase : null,
        refDates: matchesChart ? nextRef : null,
        afterFlowBars: AFTER_FLOW_BARS,
      });
      if (sceneEquals(sceneRef.current, next)) return;
      sceneRef.current = next;
      setScene(next);
    };
    const onViewport = () => {
      applyPendingFocus(cellId);
      resolve();
    };
    return withController(controllerRef, (ctl) => {
      const unsubscribe = ctl.subscribeViewport(onViewport);
      onViewport();
      return unsubscribe;
    });
  }, [controllerRef, cellId, enabled, symbol, watchKey, caseDates, refDates]);

  return enabled ? scene : EMPTY_BAND_SCENE;
}

function commitSelection(
  cellId: WindowId,
  ctl: ChartController,
  targetWinId: WindowId,
  expectedSymbol: SymbolCode,
  startIdx: number,
  endIdx: number,
  mode: DragMode,
): void {
  const layout = useLayoutStore.getState().layout;
  const targetSim = layout.windows.find((w) => w.id === targetWinId && w.kind === "similar");
  if (!targetSim || targetSim.kind !== "similar") return;
  const currentCell = layout.windows.find((w) => w.id === cellId && w.kind === "chart");
  if (!currentCell || currentCell.kind !== "chart" || !isChartLinkedToSimilar(currentCell, targetSim)) return;
  if (currentCell.symbol !== expectedSymbol || currentCell.period !== "D") return;

  const snap = ctl.viewportSnapshot();
  if (!snap) return;
  const bars = snap.bars;
  const count = endIdx - startIdx + 1;
  if (count < MIN_SELECT_BARS) {
    useSelectionStore.getState().showToast("구간은 3~15봉으로 골라 주세요");
    return;
  }
  if (isEarlyListingIndex(endIdx, snap.hasOlderBars, snap.venue)) {
    useSelectionStore.getState().showToast("상장 초기 구간은 이평선이 아직 없어 고를 수 없어요");
    return;
  }
  const startBar = bars[startIdx];
  const endBar = bars[endIdx];
  if (!startBar || !endBar) return;
  const start = kstIsoDate(startBar.t) as KstDate;
  const end = kstIsoDate(endBar.t) as KstDate;
  const refine = mode !== "new";
  void useSimilarStore
    .getState()
    .searchByBars(targetWinId, { code: expectedSymbol, start, end }, { refine, keepBookmarks: refine });
}

function draftTagFor(snap: ChartViewportSnapshot, draft: DraftSelection): DraftTag | null {
  const plot = snap.plotRect;
  const pixels = bandPixels({ startIdx: draft.startIdx, endIdx: draft.endIdx }, snap.logicalToX, snap.barSpacing, plot.width);
  const startBar = snap.bars[draft.startIdx];
  const endBar = snap.bars[draft.endIdx];
  if (!pixels || !startBar || !endBar) return null;
  return {
    text: formatRangeTag(
      kstIsoDate(startBar.t) as KstDate,
      kstIsoDate(endBar.t) as KstDate,
      draft.endIdx - draft.startIdx + 1,
      draft.clamped,
    ),
    centerX: (pixels.left + pixels.right) / 2,
    plotLeft: plot.left,
    plotTop: plot.top,
    plotWidth: plot.width,
    plotHeight: plot.height,
  };
}

interface SelectionDragArgs {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly hostLeft: number;
  readonly ctl: ChartController;
  readonly mode: DragMode;
  readonly originStart: number;
  readonly originEnd: number;
  readonly anchorIdx: number;
  readonly publish: (draft: DraftView) => void;
  readonly finish: (commit: DraftSelection | null) => void;
}

function startSelectionDrag(args: SelectionDragArgs): () => void {
  const { pointerId, startClientX, hostLeft, ctl, mode, originStart, originEnd, anchorIdx, publish, finish } = args;
  const thresholdPx = mode === "new" ? DRAG_THRESHOLD_PX : 0;
  let latestClientX = startClientX;
  let passedThreshold = false;
  let frame = 0;
  let published: DraftSelection | null = null;
  let done = false;

  const nextDraft = (): { draft: DraftSelection; snap: ChartViewportSnapshot } | null => {
    const snap = ctl.viewportSnapshot();
    if (!snap) return null;
    const curIdx = logicalIndexAtX(snap, latestClientX - hostLeft);
    if (curIdx === null) return null;
    const barCount = snap.bars.length;
    if (mode === "new") {
      const next = clampDragRange(anchorIdx, curIdx, barCount);
      return { draft: { mode, startIdx: next.start, endIdx: next.end, clamped: next.clamped }, snap };
    }
    if (mode === "move") {
      const shifted = shiftIndexRange(originStart, originEnd, curIdx - anchorIdx, barCount);
      return { draft: { mode, startIdx: shifted.start, endIdx: shifted.end, clamped: null }, snap };
    }
    const resized = clampResizeRange(mode === "resize-left" ? "left" : "right", originStart, originEnd, curIdx, barCount);
    return { draft: { mode, startIdx: resized.start, endIdx: resized.end, clamped: resized.clamped }, snap };
  };

  const flush = () => {
    frame = 0;
    const next = nextDraft();
    if (!next) return;
    const { draft, snap } = next;
    if (
      published !== null &&
      published.startIdx === draft.startIdx &&
      published.endIdx === draft.endIdx &&
      published.clamped === draft.clamped
    ) {
      return;
    }
    published = draft;
    publish({ ...draft, tag: draftTagFor(snap, draft) });
  };

  const cleanup = () => {
    if (done) return false;
    done = true;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    window.removeEventListener("pointermove", handleMove, true);
    window.removeEventListener("pointerup", handleUp, true);
    window.removeEventListener("pointercancel", handleCancel, true);
    window.removeEventListener("blur", handleBlur);
    window.removeEventListener("keydown", handleKeyDown, true);
    return true;
  };

  const handleMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    latestClientX = ev.clientX;
    if (!passedThreshold && Math.abs(ev.clientX - startClientX) < thresholdPx) return;
    passedThreshold = true;
    if (frame === 0) frame = requestAnimationFrame(flush);
  };

  const handleUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const wasMoved = passedThreshold;
    if (!cleanup()) return;
    finish(wasMoved ? (nextDraft()?.draft ?? null) : null);
  };

  const abort = () => {
    if (cleanup()) finish(null);
  };

  const handleCancel = (ev: PointerEvent) => {
    if (ev.pointerId === pointerId) abort();
  };

  const handleBlur = () => abort();

  const handleKeyDown = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    abort();
  };

  window.addEventListener("pointermove", handleMove, true);
  window.addEventListener("pointerup", handleUp, true);
  window.addEventListener("pointercancel", handleCancel, true);
  window.addEventListener("blur", handleBlur);
  window.addEventListener("keydown", handleKeyDown, true);
  return abort;
}

const HIT_CURSOR: Readonly<Record<SelectionHit, string>> = {
  "resize-left": "resize",
  "resize-right": "resize",
  move: "move",
};

function setHostCursor(host: HTMLElement, cursor: string | null): void {
  if (cursor === null) {
    if (host.dataset.similarCursor !== undefined) delete host.dataset.similarCursor;
  } else if (host.dataset.similarCursor !== cursor) {
    host.dataset.similarCursor = cursor;
  }
}

interface SimilarChartOverlayProps {
  cellId: WindowId;
  controllerRef: RefObject<ChartController | null>;
  hostRef: RefObject<HTMLElement | null>;
}

export function SimilarChartOverlay({ cellId, controllerRef, hostRef }: SimilarChartOverlayProps) {
  const simWin = useSimilarWindowForCell(cellId);
  const cell = useCell(cellId);
  const layoutWindows = useLayoutStore((s) => s.layout.windows);
  const selectMode = useSimilarStore((s) => s.selectModeByCell[cellId] ?? false);
  const simWinId = simWin?.id ?? null;
  const isDaily = cell.period === "D";
  const bandInputs = useSimilarStore(
    useShallow((s) => pickBandInputs(s.windows, layoutWindows, cellId, simWinId, cell.symbol, isDaily)),
  );
  const drawingBusy = useDrawingSession((s) => {
    const drawing = cellDrawing(s, cellId);
    return s.tool !== null || s.mode !== null || drawing.editor !== null || drawing.selected.length > 0;
  });
  const [draft, setDraft] = useState<DraftView | null>(null);
  const [dismissedOnboarding, setDismissedOnboarding] = useState<boolean>(readOnboardingDismissed);
  const dismissedOnboardingRef = useRef(dismissedOnboarding);
  dismissedOnboardingRef.current = dismissedOnboarding;
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const [source] = useState(() => new SimilarBandSource());
  const hasOverlayWork = simWin !== null;

  const caseDates = useMemo<BandDates | null>(
    () => (bandInputs.caseStart && bandInputs.caseEnd ? { start: bandInputs.caseStart, end: bandInputs.caseEnd } : null),
    [bandInputs.caseStart, bandInputs.caseEnd],
  );
  const refDates = useMemo<BandDates | null>(
    () => (bandInputs.refStart && bandInputs.refEnd ? { start: bandInputs.refStart, end: bandInputs.refEnd } : null),
    [bandInputs.refStart, bandInputs.refEnd],
  );
  const resolvedScene = useResolvedBandScene(
    controllerRef,
    cellId,
    hasOverlayWork,
    cell.symbol,
    `${simWinId}|${cell.period}`,
    caseDates,
    refDates,
  );
  const scene = useMemo(
    () => (draft ? sceneWithDraft({ startIdx: draft.startIdx, endIdx: draft.endIdx }, draft.clamped) : resolvedScene),
    [draft, resolvedScene],
  );
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  useLayoutEffect(() => {
    source.set(scene);
  }, [source, scene]);

  useEffect(() => {
    if (!hasOverlayWork) return;
    return withController(controllerRef, (ctl) => ctl.attach(similarBandsExtension(source)));
  }, [controllerRef, hasOverlayWork, source]);

  useEffect(() => {
    if (!simWin && selectMode) {
      useSimilarStore.getState().setSelectMode(cellId, false);
    }
  }, [cellId, simWin, selectMode]);

  const selecting = Boolean(simWin) && selectMode && !drawingBusy && cell.period === "D" && !isIndexCode(cell.symbol);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (selecting) host.dataset.similarSelecting = "true";
    else delete host.dataset.similarSelecting;
    return () => {
      delete host.dataset.similarSelecting;
      delete host.dataset.similarCursor;
    };
  }, [hostRef, selecting]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, [simWin?.id, cell.symbol, cell.period]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !selecting) return;
    const onHover = (e: PointerEvent) => {
      if (activeDragCleanupRef.current !== null) return;
      const selection = sceneRef.current.selection;
      const ctl = controllerRef.current;
      const snap = selection && !selection.draft ? ctl?.viewportSnapshot() : null;
      if (!selection || !snap) {
        setHostCursor(host, null);
        return;
      }
      const rect = host.getBoundingClientRect();
      const hit = hitSelectionAt(snap.plotRect, selection.range, snap.logicalToX, snap.barSpacing, e.clientX - rect.left, e.clientY - rect.top);
      setHostCursor(host, hit === null ? null : HIT_CURSOR[hit]);
    };
    host.addEventListener("pointermove", onHover);
    return () => host.removeEventListener("pointermove", onHover);
  }, [hostRef, controllerRef, selecting]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !simWin) return;
    const targetWinId = simWin.id;
    const expectedSymbol = cell.symbol;

    const dismissOnboarding = () => {
      if (!dismissedOnboardingRef.current) {
        dismissedOnboardingRef.current = true;
        setDismissedOnboarding(true);
        saveOnboardingDismissed();
      }
    };

    const beginDrag = (
      ctl: ChartController,
      e: PointerEvent,
      hostLeft: number,
      mode: DragMode,
      originStart: number,
      originEnd: number,
      anchorIdx: number,
    ) => {
      activeDragCleanupRef.current?.();
      setHostCursor(host, mode === "move" ? "grabbing" : mode === "new" ? null : "resize");
      const endDrag = () => {
        activeDragCleanupRef.current = null;
        setHostCursor(host, null);
        setDraft(null);
      };
      activeDragCleanupRef.current = startSelectionDrag({
        pointerId: e.pointerId,
        startClientX: e.clientX,
        hostLeft,
        ctl,
        mode,
        originStart,
        originEnd,
        anchorIdx,
        publish: setDraft,
        finish: (final) => {
          endDrag();
          if (!final) return;
          if (mode !== "new" && final.startIdx === originStart && final.endIdx === originEnd) return;
          commitSelection(cellId, ctl, targetWinId, expectedSymbol, final.startIdx, final.endIdx, mode);
        },
      });
    };

    const onPointerDownCapture = (e: PointerEvent) => {
      if (e.button !== 0) return;
      dismissOnboarding();
      if (!selectMode && !e.shiftKey) return;
      if (isDrawingBusy(cellId)) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(EXCLUDED_TARGET_SELECTOR)) return;

      const ctl = controllerRef.current;
      const startSnap = ctl?.viewportSnapshot();
      if (!ctl || !startSnap) return;

      const rect = host.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      if (!isPointInsidePlot(startSnap, localX, localY)) return;

      if (cell.period !== "D") {
        e.preventDefault();
        e.stopPropagation();
        useSelectionStore.getState().showToast("구간 선택은 일봉에서 해요");
        return;
      }
      if (isIndexCode(cell.symbol)) {
        e.preventDefault();
        e.stopPropagation();
        useSelectionStore.getState().showToast("지수는 유사 패턴 기준 종목으로 쓸 수 없어요");
        return;
      }

      const selection = sceneRef.current.selection;
      const hit =
        selection && !selection.draft
          ? hitSelectionAt(startSnap.plotRect, selection.range, startSnap.logicalToX, startSnap.barSpacing, localX, localY)
          : null;
      const pointerIdx = logicalIndexAtX(startSnap, localX);

      if (hit && selection) {
        e.preventDefault();
        e.stopPropagation();
        const { startIdx, endIdx } = selection.range;
        beginDrag(ctl, e, rect.left, hit, startIdx, endIdx, pointerIdx ?? startIdx);
        return;
      }

      if (pointerIdx === null) return;
      e.preventDefault();
      e.stopPropagation();
      beginDrag(ctl, e, rect.left, "new", pointerIdx, pointerIdx, pointerIdx);
    };

    host.addEventListener("pointerdown", onPointerDownCapture, true);
    return () => {
      host.removeEventListener("pointerdown", onPointerDownCapture, true);
    };
  }, [hostRef, controllerRef, cellId, simWin?.id, selectMode, cell.period, cell.symbol]);

  if (!hasOverlayWork) return null;

  const showOnboarding =
    !dismissedOnboarding &&
    !bandInputs.hasSession &&
    draft === null &&
    scene.caseRange === null &&
    cell.period === "D" &&
    !isIndexCode(cell.symbol);
  const tag = draft?.tag ?? null;
  const tagClamped = draft !== null && draft.clamped !== null;

  return (
    <div
      className="sim-chart-overlay"
      data-testid="similar-chart-overlay"
      data-select-mode={selectMode ? "true" : "false"}
      data-drawing-busy={drawingBusy ? "true" : undefined}
      {...sceneAttributes(scene)}
    >
      {tag && (
        <div
          className="sim-plot-clip"
          style={{ left: tag.plotLeft, top: tag.plotTop, width: tag.plotWidth, height: tag.plotHeight }}
        >
          <div
            className={tagClamped ? "sim-sel-tag sim-sel-tag-clamped" : "sim-sel-tag"}
            data-testid="similar-sel-tag"
            style={{ left: tag.centerX }}
          >
            {tag.text}
          </div>
        </div>
      )}

      {showOnboarding && (
        <div className="sim-onboarding-pill" data-testid="similar-onboarding-pill" role="status">
          <span className="sim-onboarding-anim" aria-hidden="true" />
          <span>차트를 좌우로 끌어 3~15봉을 고르면 바로 닮은 구간을 찾아요</span>
        </div>
      )}
    </div>
  );
}
