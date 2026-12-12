import type { KstDate } from "../../api/generated/KstDate";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { onSimilarLayoutSwitch, useSimilarStore, visibleMatchesOf, type SearchSession } from "../../stores/similar";
import { controllerFor } from "../grid/controllers";
import { focusControllerDateRange } from "./chartBridge";
import { caseKeyOf, type CaseKey } from "../../stores/similarExplain";
import { findTargetChartForSimilar } from "./linkedSimilar";

export const AFTER_FLOW_BARS = 10;
const REF_RIGHT_PAD_BARS = 6;
const LOCKED_CHART_NOTICE = "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.";

interface PendingFocus {
  readonly code: SymbolCode;
  readonly start: KstDate;
  readonly end: KstDate;
  readonly rightPadBars: number;
  readonly seq: number;
  jumped: boolean;
}

const pendingFocusByCell = new Map<WindowId, PendingFocus>();
const applyingFocusCells = new Set<WindowId>();
let focusSeq = 0;
let programmaticJumpDepth = 0;

onSimilarLayoutSwitch(() => {
  pendingFocusByCell.clear();
});

function withProgrammaticJump<T>(fn: () => T): T {
  programmaticJumpDepth += 1;
  try {
    return fn();
  } finally {
    programmaticJumpDepth -= 1;
  }
}

export function findMatchByKey(session: SearchSession, key: CaseKey): PatternMatchItem | null {
  for (const match of session.matches) {
    if (caseKeyOf(match.code, match.end) === key) return match;
  }
  for (const match of session.savedExtras) {
    if (caseKeyOf(match.code, match.end) === key) return match;
  }
  return null;
}

export function applyPendingFocus(cellId: WindowId): boolean {
  if (applyingFocusCells.has(cellId)) return false;
  const pending = pendingFocusByCell.get(cellId);
  if (!pending) return false;
  const ctl = controllerFor(cellId);
  const snap = ctl?.viewportSnapshot();
  if (!ctl || !snap || !snap.ready) return false;
  if (snap.symbol !== pending.code || snap.period !== "D") return false;
  if (snap.bars.length === 0) return false;

  applyingFocusCells.add(cellId);
  try {
    if (ctl.jumpBadgeState() !== null) {
      ctl.endJumpMode();
    }
    const activeSnap = ctl.viewportSnapshot();
    if (!activeSnap || !activeSnap.ready || activeSnap.bars.length === 0) return false;
    const focused = focusControllerDateRange(ctl, pending.start, pending.end, pending.rightPadBars);
    if (focused) {
      if (pendingFocusByCell.get(cellId)?.seq === pending.seq) {
        pendingFocusByCell.delete(cellId);
      }
      return true;
    }

    if (!pending.jumped) {
      pending.jumped = true;
      const targetSeq = pending.seq;
      const firstDate = kstIsoDate(activeSnap.bars[0]!.t) as KstDate;
      const lastDate = kstIsoDate(activeSnap.bars[activeSnap.bars.length - 1]!.t) as KstDate;
      const initialJumpDate =
        pending.start < firstDate && pending.end <= lastDate ? pending.start : pending.end;
      void ctl.loadDailyDate(initialJumpDate).then(async () => {
        const current = pendingFocusByCell.get(cellId);
        if (!current || current.seq !== targetSeq) return;
        const latestCtl = controllerFor(cellId);
        const latestSnap = latestCtl?.viewportSnapshot();
        if (latestCtl && latestSnap && latestSnap.symbol === current.code && latestSnap.period === "D") {
          let focused = false;
          applyingFocusCells.add(cellId);
          try {
            focused = focusControllerDateRange(latestCtl, current.start, current.end, current.rightPadBars);
          } finally {
            applyingFocusCells.delete(cellId);
          }
          if (
            !focused &&
            initialJumpDate !== current.start &&
            latestSnap.bars.length > 0 &&
            latestSnap.hasOlderBars &&
            (kstIsoDate(latestSnap.bars[0]!.t) as KstDate) > current.start
          ) {
            await latestCtl.loadDailyDate(current.start);
            const afterCurrent = pendingFocusByCell.get(cellId);
            if (!afterCurrent || afterCurrent.seq !== targetSeq) return;
            const afterCtl = controllerFor(cellId);
            const afterSnap = afterCtl?.viewportSnapshot();
            if (afterCtl && afterSnap && afterSnap.symbol === afterCurrent.code && afterSnap.period === "D") {
              applyingFocusCells.add(cellId);
              try {
                focusControllerDateRange(afterCtl, afterCurrent.start, afterCurrent.end, afterCurrent.rightPadBars);
              } finally {
                applyingFocusCells.delete(cellId);
              }
            }
          }
        }
        if (pendingFocusByCell.get(cellId)?.seq === targetSeq) {
          pendingFocusByCell.delete(cellId);
        }
      });
    }
    return false;
  } finally {
    applyingFocusCells.delete(cellId);
  }
}

export function clearPendingFocus(cellId: WindowId): void {
  pendingFocusByCell.delete(cellId);
}

export function jumpChartToRange(
  cellId: WindowId,
  code: SymbolCode,
  start: KstDate,
  end: KstDate,
  rightPadBars: number,
): boolean {
  const layoutState = useLayoutStore.getState();
  const chart = chartWindows(layoutState.layout).find((c) => c.id === cellId);
  if (!chart) return false;
  if (chart.symbol !== code && layoutState.lockedWindows.includes(cellId)) {
    useSelectionStore.getState().showToast(LOCKED_CHART_NOTICE);
    pendingFocusByCell.delete(cellId);
    return false;
  }

  const nextSeq = ++focusSeq;
  pendingFocusByCell.set(cellId, {
    code,
    start,
    end,
    rightPadBars,
    seq: nextSeq,
    jumped: false,
  });

  let symbolAccepted = true;
  withProgrammaticJump(() => {
    const latest = useLayoutStore.getState();
    const current = chartWindows(latest.layout).find((c) => c.id === cellId);
    if (!current) {
      symbolAccepted = false;
      return;
    }
    if (current.symbol !== code) {
      const result = latest.setSymbol(cellId, { code });
      const after = chartWindows(useLayoutStore.getState().layout).find((c) => c.id === cellId);
      if (after?.symbol !== code) {
        if (result.notice) useSelectionStore.getState().showToast(result.notice);
        symbolAccepted = false;
        return;
      }
    }
    if (current.period !== "D") {
      useLayoutStore.getState().setPeriod(cellId, "D");
    }
  });

  if (!symbolAccepted) {
    if (pendingFocusByCell.get(cellId)?.seq === nextSeq) {
      pendingFocusByCell.delete(cellId);
    }
    return false;
  }

  applyPendingFocus(cellId);
  return true;
}

export function navigateToCase(winId: WindowId, key: CaseKey, explicitCellId?: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session) return false;
  const match = findMatchByKey(entry.session, key);
  if (!match) return false;
  const cellId = findTargetChartForSimilar(winId, explicitCellId)?.id ?? null;
  if (!cellId) {
    useSimilarStore.getState().selectCase(winId, key);
    return true;
  }
  if (!jumpChartToRange(cellId, match.code, match.start, match.end, AFTER_FLOW_BARS)) {
    return false;
  }
  useSimilarStore.getState().selectCase(winId, key, cellId);
  return true;
}

export function navigateStepCase(winId: WindowId, delta: -1 | 1, explicitCellId?: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session) return false;
  const { rows, cursorIndex } = visibleMatchesOf(entry.session);
  if (rows.length === 0) return false;
  const nextIndex =
    cursorIndex === -1
      ? delta > 0
        ? 0
        : rows.length - 1
      : Math.max(0, Math.min(rows.length - 1, cursorIndex + delta));
  const target = rows[nextIndex];
  if (!target) return false;
  return navigateToCase(winId, target.key, explicitCellId);
}

export function navigateToRef(winId: WindowId, explicitCellId?: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session) return false;
  const cellId = findTargetChartForSimilar(winId, explicitCellId)?.id ?? null;
  const { code, start, end } = entry.session.reference;
  if (cellId && code && start && end) {
    if (!jumpChartToRange(cellId, code, start, end, REF_RIGHT_PAD_BARS)) {
      return false;
    }
    useSimilarStore.getState().dismissOtherBarsOnCell(cellId, winId);
  }
  useSimilarStore.getState().selectCase(winId, null);
  return true;
}

export function resumeFromFree(winId: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session || entry.nav.kind !== "free" || !entry.nav.resume) return false;
  const { resume, cellId } = entry.nav;
  if (resume.kind === "case") {
    if (findMatchByKey(entry.session, resume.key)) {
      return navigateToCase(winId, resume.key, cellId);
    }
    return navigateToRef(winId, cellId);
  }
  return navigateToRef(winId, cellId);
}

export function restoreHydratedCaseNav(winId: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session || entry.nav.kind !== "case") return false;
  const nav = entry.nav;
  const match = findMatchByKey(entry.session, nav.key);
  if (!match) return false;
  const cellId = findTargetChartForSimilar(winId)?.id ?? null;
  if (!cellId) return false;
  return jumpChartToRange(cellId, match.code, match.start, match.end, AFTER_FLOW_BARS);
}

export function installSimilarLayoutWatcher(): () => void {
  let prevLayoutId = useLayoutStore.getState().layout.id;
  let prevSession = useLayoutStore.getState().session;
  let prevCharts = new Map(
    chartWindows(useLayoutStore.getState().layout).map((c) => [c.id, { symbol: c.symbol, period: c.period }]),
  );

  return useLayoutStore.subscribe((state) => {
    const nextCharts = new Map(
      chartWindows(state.layout).map((c) => [c.id, { symbol: c.symbol, period: c.period }]),
    );
    const sameLayout = state.layout.id === prevLayoutId && state.session === prevSession;
    if (!sameLayout) {
      pendingFocusByCell.clear();
    } else if (programmaticJumpDepth === 0) {
      for (const [cellId, next] of nextCharts) {
        const prev = prevCharts.get(cellId);
        if (prev && (prev.symbol !== next.symbol || prev.period !== next.period)) {
          pendingFocusByCell.delete(cellId);
          useSimilarStore.getState().markCellFree(cellId);
        }
      }
    }
    prevLayoutId = state.layout.id;
    prevSession = state.session;
    prevCharts = nextCharts;
  });
}
