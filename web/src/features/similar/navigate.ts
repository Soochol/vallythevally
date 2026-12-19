import type { KstDate } from "../../api/generated/KstDate";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { isIntraday } from "../../lib/time";
import { chartWindows, useLayoutStore, type SimilarWindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { isChartLinkedToSimilar, onSimilarLayoutSwitch, useSimilarStore, visibleMatchesOf, type SearchSession } from "../../stores/similar";
import { controllerFor } from "../grid/controllers";
import { focusControllerDateRange, type FocusCoverage } from "./chartBridge";
import { caseKeyOf, type CaseKey } from "../../stores/similarExplain";
import { findTargetChartForSimilar } from "./linkedSimilar";

export const AFTER_FLOW_DAYS = 10;
const REF_RIGHT_PAD_DAYS = 6;
const LOCKED_CHART_NOTICE = "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.";
const MISSING_BARS_NOTICE = "이 주기에는 그 날짜의 봉이 없어 받은 곳까지만 보여 줍니다";

interface PendingFocus {
  readonly code: SymbolCode;
  readonly start: KstDate;
  readonly end: KstDate;
  readonly rightPadDays: number;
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

function focusPending(cellId: WindowId, pending: PendingFocus, coverage: FocusCoverage = "whole"): boolean {
  const ctl = controllerFor(cellId);
  const snap = ctl?.viewportSnapshot();
  if (!ctl || !snap || snap.symbol !== pending.code) return false;
  applyingFocusCells.add(cellId);
  try {
    return focusControllerDateRange(ctl, pending.start, pending.end, pending.rightPadDays, coverage);
  } finally {
    applyingFocusCells.delete(cellId);
  }
}

function isCurrentPending(cellId: WindowId, seq: number): PendingFocus | null {
  const current = pendingFocusByCell.get(cellId);
  return current && current.seq === seq ? current : null;
}

async function loadPendingRange(cellId: WindowId, pending: PendingFocus, initialDate: KstDate, intraday: boolean): Promise<void> {
  const seq = pending.seq;
  const outcome = await controllerFor(cellId)?.loadDate(initialDate);
  const current = isCurrentPending(cellId, seq);
  if (!current) return;
  let focused = focusPending(cellId, current);
  if (!focused && !intraday && initialDate !== current.start) {
    const snap = controllerFor(cellId)?.viewportSnapshot();
    if (snap && snap.bars.length > 0 && snap.hasOlderBars && (kstIsoDate(snap.bars[0]!.t) as KstDate) > current.start) {
      await controllerFor(cellId)?.loadDate(current.start);
      const after = isCurrentPending(cellId, seq);
      if (!after) return;
      focused = focusPending(cellId, after);
    }
  }
  if (!focused && focusPending(cellId, current, "loaded")) {
    useSelectionStore.getState().showToast(MISSING_BARS_NOTICE);
  } else if (!focused && (outcome === "empty" || outcome === "failed")) {
    useSelectionStore.getState().showToast(MISSING_BARS_NOTICE);
  }
  if (isCurrentPending(cellId, seq)) pendingFocusByCell.delete(cellId);
}

export function applyPendingFocus(cellId: WindowId): boolean {
  if (applyingFocusCells.has(cellId)) return false;
  const pending = pendingFocusByCell.get(cellId);
  if (!pending) return false;
  const ctl = controllerFor(cellId);
  const snap = ctl?.viewportSnapshot();
  if (!ctl || !snap || !snap.ready || snap.period === null) return false;
  if (snap.symbol !== pending.code) return false;
  if (snap.bars.length === 0) return false;
  if (pending.jumped) return false;

  applyingFocusCells.add(cellId);
  let activeSnap: typeof snap | null;
  try {
    if (ctl.jumpBadgeState() !== null) {
      ctl.endJumpMode();
    }
    activeSnap = ctl.viewportSnapshot();
  } finally {
    applyingFocusCells.delete(cellId);
  }
  if (!activeSnap || !activeSnap.ready || activeSnap.bars.length === 0 || activeSnap.period === null) return false;
  if (focusPending(cellId, pending)) {
    if (isCurrentPending(cellId, pending.seq)) pendingFocusByCell.delete(cellId);
    return true;
  }

  pending.jumped = true;
  const intraday = isIntraday(activeSnap.period);
  const firstDate = kstIsoDate(activeSnap.bars[0]!.t) as KstDate;
  const lastDate = kstIsoDate(activeSnap.bars[activeSnap.bars.length - 1]!.t) as KstDate;
  const initialDate = !intraday && pending.start < firstDate && pending.end <= lastDate ? pending.start : pending.end;
  void loadPendingRange(cellId, pending, initialDate, intraday);
  return false;
}

export function clearPendingFocus(cellId: WindowId): void {
  pendingFocusByCell.delete(cellId);
}

export function jumpChartToRange(
  cellId: WindowId,
  code: SymbolCode,
  start: KstDate,
  end: KstDate,
  rightPadDays: number,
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
    rightPadDays,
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
      }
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

function endSelectModeOfLinkedCharts(winId: WindowId): void {
  const layout = useLayoutStore.getState().layout;
  const simWin = layout.windows.find((w): w is SimilarWindowState => w.id === winId && w.kind === "similar");
  if (!simWin) return;
  const similar = useSimilarStore.getState();
  for (const chart of chartWindows(layout)) {
    if (isChartLinkedToSimilar(chart, simWin)) similar.setSelectMode(chart.id, false);
  }
}

export function navigateToCase(winId: WindowId, key: CaseKey, explicitCellId?: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session) return false;
  const match = findMatchByKey(entry.session, key);
  if (!match) return false;
  endSelectModeOfLinkedCharts(winId);
  const cellId = findTargetChartForSimilar(winId, explicitCellId)?.id ?? null;
  if (!cellId) {
    useSimilarStore.getState().selectCase(winId, key);
    return true;
  }
  if (!jumpChartToRange(cellId, match.code, match.start, match.end, AFTER_FLOW_DAYS)) {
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
    if (!jumpChartToRange(cellId, code, start, end, REF_RIGHT_PAD_DAYS)) {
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
  return jumpChartToRange(cellId, match.code, match.start, match.end, AFTER_FLOW_DAYS);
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
