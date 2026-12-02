import { useEffect, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { Bar } from "../../api/generated/Bar";
import type { ChartController } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { isIndexCode } from "../../lib/symbol";
import { useCell } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import { useSimilarWindowForCell } from "./linkedSimilar";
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
import "./similar.css";

const ONBOARDING_KEY = "vally:similar:onboardingDismissed:v1";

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

function findDateIndices(bars: readonly Bar[], startDate: KstDate, endDate: KstDate): { startIdx: number; endIdx: number } | null {
  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < bars.length; i += 1) {
    const d = kstIsoDate(bars[i]!.t) as KstDate;
    if (startIdx === -1 && d >= startDate) startIdx = i;
    if (d <= endDate) endIdx = i;
  }
  if (startIdx < 0 || endIdx < startIdx) return null;
  return { startIdx, endIdx };
}

interface BoxGeometry {
  readonly left: number;
  readonly width: number;
  readonly top: number;
  readonly height: number;
}

function computeBox(controller: ChartController, startIdx: number, endIdx: number): BoxGeometry | null {
  const x1 = controller.xForLogicalIndex(startIdx);
  const x2 = controller.xForLogicalIndex(endIdx);
  if (x1 === null || x2 === null) return null;
  const spacing = controller.barSpacing();
  const half = Math.max(3, spacing * 0.45);
  const left = Math.min(x1, x2) - half;
  const right = Math.max(x1, x2) + half;
  const pane = controller.pricePaneBounds();
  return {
    left,
    width: Math.max(6, right - left),
    top: pane.top + 4,
    height: Math.max(24, pane.height - 8),
  };
}

interface SimilarChartOverlayProps {
  cellId: WindowId;
  controllerRef: RefObject<ChartController | null>;
  hostRef: RefObject<HTMLElement | null>;
}

export function SimilarChartOverlay({ cellId, controllerRef, hostRef }: SimilarChartOverlayProps) {
  const simWin = useSimilarWindowForCell(cellId);
  const cell = useCell(cellId);
  const selectMode = useSimilarStore((s) => s.selectModeByCell[cellId] ?? false);
  const simEntry = useSimilarStore((s) => (simWin ? s.windows[simWin.id] : undefined));
  const [draft, setDraft] = useState<DraftSelection | null>(null);
  const [tick, setTick] = useState(0);
  const [dismissedOnboarding, setDismissedOnboarding] = useState<boolean>(readOnboardingDismissed);

  useEffect(() => {
    if (!simWin) return;
    let unsub: (() => void) | null = null;
    const attach = () => {
      const ctl = controllerRef.current;
      if (!ctl) return false;
      unsub = ctl.subscribeViewport(() => setTick((t) => t + 1));
      setTick((t) => t + 1);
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
  }, [controllerRef, simWin?.id, cell.symbol, cell.period]);

  const dismissOnboarding = () => {
    if (!dismissedOnboarding) {
      setDismissedOnboarding(true);
      saveOnboardingDismissed();
    }
  };

  const commitSelection = (startIdx: number, endIdx: number, mode: DraftSelection["mode"]) => {
    const ctl = controllerRef.current;
    if (!ctl || !simWin) return;
    const bars = ctl.barsSnapshot();
    const count = endIdx - startIdx + 1;
    if (count < MIN_SELECT_BARS) {
      useSelectionStore.getState().showToast("구간은 3~15봉으로 골라 주세요");
      return;
    }
    if (isEarlyListingIndex(endIdx, ctl.hasOlderBars())) {
      useSelectionStore.getState().showToast("상장 초기 구간은 이평선이 아직 없어 고를 수 없어요");
      return;
    }
    const startBar = bars[startIdx];
    const endBar = bars[endIdx];
    if (!startBar || !endBar) return;
    const start = kstIsoDate(startBar.t) as KstDate;
    const end = kstIsoDate(endBar.t) as KstDate;
    const refine = mode !== "new";
    void useSimilarStore.getState().searchByBars(simWin.id, { code: cell.symbol, start, end }, { refine, keepBookmarks: refine });
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !simWin) return;

    const onPointerDownCapture = (e: PointerEvent) => {
      if (e.button !== 0) return;
      dismissOnboarding();
      if (!selectMode && !e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, input, select, [data-similar-interactive], [data-chart-control]")) return;

      const ctl = controllerRef.current;
      if (!ctl) return;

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

      const rect = host.getBoundingClientRect();
      const startX = e.clientX;
      const anchorIdx = ctl.logicalIndexAtX(e.clientX - rect.left);
      if (anchorIdx === null) return;

      e.preventDefault();
      e.stopPropagation();

      let dragging = false;
      let latest: DraftSelection | null = null;

      const onMove = (ev: PointerEvent) => {
        if (!dragging && Math.abs(ev.clientX - startX) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        const bars = ctl.barsSnapshot();
        const curIdx = ctl.logicalIndexAtX(ev.clientX - rect.left);
        if (curIdx === null) return;
        const next = clampDragRange(anchorIdx, curIdx, bars.length);
        latest = { mode: "new", startIdx: next.start, endIdx: next.end, clamped: next.clamped };
        setDraft(latest);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onUp, true);
        setDraft(null);
        if (dragging && latest) {
          commitSelection(latest.startIdx, latest.endIdx, "new");
        }
      };

      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onUp, true);
    };

    host.addEventListener("pointerdown", onPointerDownCapture, true);
    return () => {
      host.removeEventListener("pointerdown", onPointerDownCapture, true);
    };
  }, [hostRef, controllerRef, simWin?.id, selectMode, cell.period, cell.symbol, dismissedOnboarding]);

  if (!simWin) return null;

  void tick;
  const ctl = controllerRef.current;
  const bars = ctl ? ctl.barsSnapshot() : [];

  const activeRefRange = (() => {
    if (!ctl || !simEntry?.session || simEntry.nav.kind !== "ref") return null;
    if (cell.period !== "D" || simEntry.session.reference.code !== cell.symbol) return null;
    const { start, end } = simEntry.session.reference;
    if (!start || !end) return null;
    return findDateIndices(bars, start, end);
  })();

  const startBoxEdit = (
    e: ReactPointerEvent<HTMLElement>,
    mode: "resize-left" | "resize-right" | "move",
    originStart: number,
    originEnd: number,
  ) => {
    if (e.button !== 0 || !ctl || !hostRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = hostRef.current.getBoundingClientRect();
    const anchorLogical = ctl.logicalIndexAtX(e.clientX - rect.left) ?? originStart;
    let latest: DraftSelection = { mode, startIdx: originStart, endIdx: originEnd, clamped: null };
    setDraft(latest);

    const onMove = (ev: PointerEvent) => {
      const curIdx = ctl.logicalIndexAtX(ev.clientX - rect.left);
      if (curIdx === null) return;
      const barCount = ctl.barsSnapshot().length;
      if (mode === "move") {
        const shifted = shiftIndexRange(originStart, originEnd, curIdx - anchorLogical, barCount);
        latest = { mode, startIdx: shifted.start, endIdx: shifted.end, clamped: null };
      } else {
        const edge = mode === "resize-left" ? "left" : "right";
        const resized = clampResizeRange(edge, originStart, originEnd, curIdx, barCount);
        latest = { mode, startIdx: resized.start, endIdx: resized.end, clamped: resized.clamped };
      }
      setDraft(latest);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      setDraft(null);
      if (latest.startIdx !== originStart || latest.endIdx !== originEnd) {
        commitSelection(latest.startIdx, latest.endIdx, mode);
      }
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  };

  const shownRange = draft
    ? { startIdx: draft.startIdx, endIdx: draft.endIdx, clamped: draft.clamped, isDraft: true }
    : activeRefRange
      ? { startIdx: activeRefRange.startIdx, endIdx: activeRefRange.endIdx, clamped: null as ClampState, isDraft: false }
      : null;

  const box = shownRange && ctl ? computeBox(ctl, shownRange.startIdx, shownRange.endIdx) : null;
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

  const showOnboarding = !dismissedOnboarding && !simEntry?.session && !draft && cell.period === "D" && !isIndexCode(cell.symbol);

  return (
    <div
      className={selectMode ? "sim-chart-overlay sim-chart-overlay-selecting" : "sim-chart-overlay"}
      data-testid="similar-chart-overlay"
      data-select-mode={selectMode ? "true" : "false"}
    >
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

      {showOnboarding && (
        <div className="sim-onboarding-pill" data-testid="similar-onboarding-pill" role="status">
          <span className="sim-onboarding-anim" aria-hidden="true" />
          <span>차트를 좌우로 끌어 3~15봉을 고르면 바로 닮은 구간을 찾아요</span>
        </div>
      )}
    </div>
  );
}
