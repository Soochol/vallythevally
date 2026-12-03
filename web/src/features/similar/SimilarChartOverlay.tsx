import { useEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { ChartController, ChartViewportSnapshot } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { isIndexCode } from "../../lib/symbol";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { useCell, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { isChartLinkedToSimilar, useSimilarStore, visibleMatchesOf, type SimilarWindowEntry } from "../../stores/similar";
import { findDateIndices, isPointInsidePlot, logicalIndexAtX, xForLogicalIndex } from "./chartBridge";
import { useSimilarWindowForCell } from "./linkedSimilar";
import { AFTER_FLOW_BARS, applyPendingFocus, findMatchByKey } from "./navigate";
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
import "./similarChart.css";

const ONBOARDING_KEY = "vally:similar:onboardingDismissed:v1";
const EXCLUDED_TARGET_SELECTOR =
  "button, input, select, textarea, [data-similar-interactive], [data-chart-control], [data-indicator-row], [data-compare-row], .drawing-overlay";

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

interface DraftSelection {
  readonly mode: "new" | "resize-left" | "resize-right" | "move";
  readonly startIdx: number;
  readonly endIdx: number;
  readonly clamped: ClampState;
}

interface BoxGeometry {
  readonly left: number;
  readonly width: number;
  readonly top: number;
  readonly height: number;
}

function computeBox(snapshot: ChartViewportSnapshot, startIdx: number, endIdx: number): BoxGeometry | null {
  const x1 = xForLogicalIndex(snapshot, startIdx);
  const x2 = xForLogicalIndex(snapshot, endIdx);
  if (x1 === null || x2 === null) return null;
  const plot = snapshot.plotRect;
  if (plot.width <= 0 || plot.height <= 0) return null;
  const half = Math.max(3, snapshot.barSpacing * 0.45);
  const rawLeft = Math.min(x1, x2) - half - plot.left;
  const rawRight = Math.max(x1, x2) + half - plot.left;
  const left = Math.max(0, rawLeft);
  const right = Math.min(plot.width, rawRight);
  if (right <= left) return null;
  return {
    left,
    width: Math.min(plot.width - left, Math.max(6, right - left)),
    top: 4,
    height: Math.max(24, plot.height - 8),
  };
}

function isDrawingBusy(cellId: WindowId): boolean {
  const state = useDrawingSession.getState();
  const drawing = cellDrawing(state, cellId);
  return state.tool !== null || state.mode !== null || drawing.editor !== null || drawing.selected.length > 0;
}

function computeAfterFlowBox(
  snapshot: ChartViewportSnapshot,
  afterStartIdx: number,
  afterEndIdx: number,
  caseRightEdge: number | null,
): BoxGeometry | null {
  const xEnd = xForLogicalIndex(snapshot, afterEndIdx);
  if (xEnd === null) return null;
  const plot = snapshot.plotRect;
  if (plot.width <= 0 || plot.height <= 0) return null;
  const half = Math.max(3, snapshot.barSpacing * 0.45);
  let rawLeft: number;
  if (caseRightEdge !== null) {
    rawLeft = caseRightEdge;
  } else {
    const xStart = xForLogicalIndex(snapshot, afterStartIdx);
    rawLeft = xStart !== null ? xStart - half - plot.left : 0;
  }
  const left = Math.max(0, rawLeft);
  const right = Math.min(plot.width, xEnd + half - plot.left);
  if (right - left < 8) return null;
  return {
    left,
    width: right - left,
    top: 4,
    height: Math.max(24, plot.height - 8),
  };
}

type LayoutWindows = ReturnType<typeof useLayoutStore.getState>["layout"]["windows"];

function findActiveCaseEntry(
  windows: Record<WindowId, SimilarWindowEntry>,
  layoutWindows: LayoutWindows,
  cellId: WindowId,
): SimilarWindowEntry | null {
  const chart = layoutWindows.find((w) => w.id === cellId && w.kind === "chart");
  if (!chart || chart.kind !== "chart") return null;
  for (const [id, entry] of Object.entries(windows) as [WindowId, SimilarWindowEntry][]) {
    if (!entry.session) continue;
    const simWin = layoutWindows.find((w) => w.id === id && w.kind === "similar");
    if (!simWin || simWin.kind !== "similar" || !isChartLinkedToSimilar(chart, simWin)) continue;
    if (entry.nav.kind === "case" && entry.nav.cellId === cellId) {
      return entry;
    }
  }
  return null;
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
  const similarWindows = useSimilarStore((s) => s.windows);
  const selectMode = useSimilarStore((s) => s.selectModeByCell[cellId] ?? false);
  const simEntry = simWin ? similarWindows[simWin.id] : undefined;
  const caseEntry = useMemo(
    () => findActiveCaseEntry(similarWindows, layoutWindows, cellId),
    [similarWindows, layoutWindows, cellId],
  );
  const drawingBusy = useDrawingSession((s) => {
    const drawing = cellDrawing(s, cellId);
    return s.tool !== null || s.mode !== null || drawing.editor !== null || drawing.selected.length > 0;
  });
  const [draft, setDraft] = useState<DraftSelection | null>(null);
  const [, bumpViewport] = useReducer((n: number) => n + 1, 0);
  const [dismissedOnboarding, setDismissedOnboarding] = useState<boolean>(readOnboardingDismissed);
  const dismissedOnboardingRef = useRef(dismissedOnboarding);
  dismissedOnboardingRef.current = dismissedOnboarding;
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const hasOverlayWork = Boolean(simWin) || Boolean(caseEntry);

  useEffect(() => {
    if (!simWin && selectMode) {
      useSimilarStore.getState().setSelectMode(cellId, false);
    }
  }, [cellId, simWin, selectMode]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const active = Boolean(simWin) && selectMode && !drawingBusy && cell.period === "D" && !isIndexCode(cell.symbol);
    if (active) host.dataset.similarSelecting = "true";
    else delete host.dataset.similarSelecting;
    return () => {
      delete host.dataset.similarSelecting;
    };
  }, [hostRef, simWin, selectMode, drawingBusy, cell.period, cell.symbol]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, [simWin?.id, cell.symbol, cell.period]);

  useEffect(() => {
    if (!hasOverlayWork) return;
    let unsub: (() => void) | null = null;
    const onViewport = () => {
      applyPendingFocus(cellId);
      bumpViewport();
    };
    const attach = () => {
      const ctl = controllerRef.current;
      if (!ctl) return false;
      unsub = ctl.subscribeViewport(onViewport);
      onViewport();
      return true;
    };
    if (!attach()) {
      const id = requestAnimationFrame(() => { attach(); });
      return () => {
        cancelAnimationFrame(id);
        unsub?.();
      };
    }
    return () => { unsub?.(); };
  }, [controllerRef, cellId, hasOverlayWork, simWin?.id, cell.symbol, cell.period]);

  const dismissOnboarding = () => {
    if (!dismissedOnboardingRef.current) {
      dismissedOnboardingRef.current = true;
      setDismissedOnboarding(true);
      saveOnboardingDismissed();
    }
  };

  const commitSelection = (
    targetWinId: WindowId,
    expectedSymbol: typeof cell.symbol,
    startIdx: number,
    endIdx: number,
    mode: DraftSelection["mode"],
  ) => {
    const ctl = controllerRef.current;
    if (!ctl) return;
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
    void useSimilarStore.getState().searchByBars(targetWinId, { code: expectedSymbol, start, end }, { refine, keepBookmarks: refine });
  };

  const attachWindowDrag = (
    pointerId: number,
    onPointerMove: (ev: PointerEvent) => void,
    onComplete: (commit: boolean) => void,
  ) => {
    activeDragCleanupRef.current?.();
    let done = false;

    const cleanup = () => {
      if (done) return;
      done = true;
      window.removeEventListener("pointermove", handleMove, true);
      window.removeEventListener("pointerup", handleUp, true);
      window.removeEventListener("pointercancel", handleCancel, true);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("keydown", handleKeyDown, true);
      if (activeDragCleanupRef.current === abort) {
        activeDragCleanupRef.current = null;
      }
    };

    const handleMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      onPointerMove(ev);
    };

    const handleUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      onComplete(true);
    };

    const handleCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      onComplete(false);
    };

    const handleBlur = () => {
      cleanup();
      onComplete(false);
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
      onComplete(false);
    };

    const abort = () => {
      cleanup();
      onComplete(false);
    };

    activeDragCleanupRef.current = abort;
    window.addEventListener("pointermove", handleMove, true);
    window.addEventListener("pointerup", handleUp, true);
    window.addEventListener("pointercancel", handleCancel, true);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("keydown", handleKeyDown, true);
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !simWin) return;
    const simWinId = simWin.id;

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

      const anchorIdx = logicalIndexAtX(startSnap, localX);
      if (anchorIdx === null) return;

      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const expectedSymbol = cell.symbol;
      let dragging = false;
      let latest: DraftSelection | null = null;

      attachWindowDrag(
        e.pointerId,
        (ev) => {
          if (!dragging && Math.abs(ev.clientX - startX) < DRAG_THRESHOLD_PX) return;
          dragging = true;
          const curSnap = ctl.viewportSnapshot();
          if (!curSnap) return;
          const curIdx = logicalIndexAtX(curSnap, ev.clientX - rect.left);
          if (curIdx === null) return;
          const next = clampDragRange(anchorIdx, curIdx, curSnap.bars.length);
          latest = { mode: "new", startIdx: next.start, endIdx: next.end, clamped: next.clamped };
          setDraft(latest);
        },
        (commit) => {
          setDraft(null);
          if (commit && dragging && latest) {
            commitSelection(simWinId, expectedSymbol, latest.startIdx, latest.endIdx, "new");
          }
        },
      );
    };

    host.addEventListener("pointerdown", onPointerDownCapture, true);
    return () => {
      host.removeEventListener("pointerdown", onPointerDownCapture, true);
    };
  }, [hostRef, controllerRef, cellId, simWin?.id, selectMode, cell.period, cell.symbol]);

  if (!hasOverlayWork) return null;

  const ctl = controllerRef.current;
  const snap = ctl ? ctl.viewportSnapshot() : null;
  const bars = snap ? snap.bars : [];
  const plot = snap ? snap.plotRect : null;

  const activeCaseOverlay = (() => {
    if (!snap || !caseEntry?.session || caseEntry.nav.kind !== "case" || cell.period !== "D") return null;
    const caseKey = caseEntry.nav.key;
    const { rows } = visibleMatchesOf(caseEntry.session);
    const rowIdx = rows.findIndex((r) => r.key === caseKey);
    const match = rowIdx >= 0 ? rows[rowIdx]!.match : findMatchByKey(caseEntry.session, caseKey);
    if (!match || match.code !== cell.symbol) return null;
    const indices = findDateIndices(bars, match.start, match.end, snap.hasOlderBars);
    if (!indices) return null;
    const caseBox = computeBox(snap, indices.startIdx, indices.endIdx);
    const afterStart = indices.endIdx + 1;
    const afterEnd = Math.min(bars.length - 1, indices.endIdx + AFTER_FLOW_BARS);
    const afterBox =
      afterStart <= afterEnd
        ? computeAfterFlowBox(snap, afterStart, afterEnd, caseBox ? caseBox.left + caseBox.width : null)
        : null;
    if (!caseBox && !afterBox) return null;
    const posText = rowIdx >= 0 ? `사례 ${rowIdx + 1}/${rows.length}` : "사례";
    const label = `${posText} · 일치 ${Math.round(match.score)}`;
    return { caseBox, afterBox, label };
  })();

  const activeRefRange = (() => {
    if (!snap || !simWin || !simEntry?.session || simEntry.nav.kind !== "ref") return null;
    if (cell.period !== "D" || simEntry.session.reference.code !== cell.symbol) return null;
    const { start, end } = simEntry.session.reference;
    if (!start || !end) return null;
    return findDateIndices(bars, start, end, snap.hasOlderBars);
  })();

  const startBoxEdit = (
    e: ReactPointerEvent<HTMLElement>,
    mode: "resize-left" | "resize-right" | "move",
    originStart: number,
    originEnd: number,
  ) => {
    if (!simWin || e.button !== 0 || !ctl || !snap || !hostRef.current) return;
    if (!selectMode && !e.shiftKey) return;
    if (isDrawingBusy(cellId)) return;
    e.preventDefault();
    e.stopPropagation();
    dismissOnboarding();
    const simWinId = simWin.id;
    const expectedSymbol = cell.symbol;
    const rect = hostRef.current.getBoundingClientRect();
    const anchorLogical = logicalIndexAtX(snap, e.clientX - rect.left) ?? originStart;
    let latest: DraftSelection = { mode, startIdx: originStart, endIdx: originEnd, clamped: null };
    setDraft(latest);

    attachWindowDrag(
      e.pointerId,
      (ev) => {
        const curSnap = ctl.viewportSnapshot();
        if (!curSnap) return;
        const curIdx = logicalIndexAtX(curSnap, ev.clientX - rect.left);
        if (curIdx === null) return;
        const barCount = curSnap.bars.length;
        if (mode === "move") {
          const shifted = shiftIndexRange(originStart, originEnd, curIdx - anchorLogical, barCount);
          latest = { mode, startIdx: shifted.start, endIdx: shifted.end, clamped: null };
        } else {
          const edge = mode === "resize-left" ? "left" : "right";
          const resized = clampResizeRange(edge, originStart, originEnd, curIdx, barCount);
          latest = { mode, startIdx: resized.start, endIdx: resized.end, clamped: resized.clamped };
        }
        setDraft(latest);
      },
      (commit) => {
        setDraft(null);
        if (commit && (latest.startIdx !== originStart || latest.endIdx !== originEnd)) {
          commitSelection(simWinId, expectedSymbol, latest.startIdx, latest.endIdx, mode);
        }
      },
    );
  };

  const shownRange = draft
    ? { startIdx: draft.startIdx, endIdx: draft.endIdx, clamped: draft.clamped, isDraft: true }
    : activeRefRange
      ? { startIdx: activeRefRange.startIdx, endIdx: activeRefRange.endIdx, clamped: null as ClampState, isDraft: false }
      : null;

  const box = shownRange && snap ? computeBox(snap, shownRange.startIdx, shownRange.endIdx) : null;
  const tagText = (() => {
    if (!shownRange) return "";
    const sBar = bars[shownRange.startIdx];
    const eBar = bars[shownRange.endIdx];
    if (!sBar || !eBar) return "";
    return formatRangeTag(
      kstIsoDate(sBar.t) as KstDate,
      kstIsoDate(eBar.t) as KstDate,
      shownRange.endIdx - shownRange.startIdx + 1,
      shownRange.clamped,
    );
  })();

  const showOnboarding =
    Boolean(simWin) &&
    !dismissedOnboarding &&
    !simEntry?.session &&
    !draft &&
    !activeCaseOverlay &&
    cell.period === "D" &&
    !isIndexCode(cell.symbol);

  return (
    <div
      className="sim-chart-overlay"
      data-testid="similar-chart-overlay"
      data-select-mode={selectMode ? "true" : "false"}
      data-drawing-busy={drawingBusy ? "true" : undefined}
    >
      {plot && plot.width > 0 && plot.height > 0 && (
        <div
          className="sim-plot-clip"
          style={{ left: plot.left, top: plot.top, width: plot.width, height: plot.height }}
        >
          {activeCaseOverlay && !draft && (
            <>
              {activeCaseOverlay.caseBox && (
                <div
                  className="sim-case-band"
                  data-testid="similar-case-band"
                  style={{
                    left: activeCaseOverlay.caseBox.left,
                    top: activeCaseOverlay.caseBox.top,
                    width: activeCaseOverlay.caseBox.width,
                    height: activeCaseOverlay.caseBox.height,
                  }}
                >
                  <div className="sim-case-tag" data-testid="similar-case-tag">
                    {activeCaseOverlay.label}
                  </div>
                </div>
              )}
              {activeCaseOverlay.afterBox && (
                <div
                  className="sim-after-flow"
                  data-testid="similar-after-flow"
                  style={{
                    left: activeCaseOverlay.afterBox.left,
                    top: activeCaseOverlay.afterBox.top,
                    width: activeCaseOverlay.afterBox.width,
                    height: activeCaseOverlay.afterBox.height,
                  }}
                >
                  <span className="sim-after-flow-label">이후 흐름 →</span>
                </div>
              )}
            </>
          )}

          {box && shownRange && (
            <div
              className={shownRange.clamped !== null ? "sim-sel-box sim-sel-box-clamped" : "sim-sel-box"}
              data-testid={shownRange.isDraft ? "similar-draft-box" : "similar-ref-box"}
              data-similar-interactive="true"
              data-clamped={shownRange.clamped ?? undefined}
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
              onPointerDown={(e) => {
                if (!shownRange.isDraft) {
                  startBoxEdit(e, "move", shownRange.startIdx, shownRange.endIdx);
                }
              }}
            >
              {tagText && (
                <div
                  className={shownRange.clamped !== null ? "sim-sel-tag sim-sel-tag-clamped" : "sim-sel-tag"}
                  data-testid="similar-sel-tag"
                >
                  {tagText}
                </div>
              )}
              {!shownRange.isDraft && (
                <>
                  <div
                    className="sim-sel-handle sim-sel-handle-left"
                    data-testid="similar-handle-left"
                    data-similar-interactive="true"
                    role="slider"
                    aria-label="구간 시작 조정"
                    aria-valuenow={shownRange.endIdx - shownRange.startIdx + 1}
                    onPointerDown={(e) => startBoxEdit(e, "resize-left", shownRange.startIdx, shownRange.endIdx)}
                  />
                  <div
                    className="sim-sel-handle sim-sel-handle-right"
                    data-testid="similar-handle-right"
                    data-similar-interactive="true"
                    role="slider"
                    aria-label="구간 끝 조정"
                    aria-valuenow={shownRange.endIdx - shownRange.startIdx + 1}
                    onPointerDown={(e) => startBoxEdit(e, "resize-right", shownRange.startIdx, shownRange.endIdx)}
                  />
                </>
              )}
            </div>
          )}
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
