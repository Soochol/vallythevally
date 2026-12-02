import type { KstDate } from "../../api/generated/KstDate";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore, type SearchSession } from "../../stores/similar";
import { controllerFor } from "../grid/controllers";
import { caseKeyOf, type CaseKey } from "./explain";

export const AFTER_FLOW_BARS = 10;
const REF_RIGHT_PAD_BARS = 6;

interface PendingFocus {
  readonly code: SymbolCode;
  readonly start: KstDate;
  readonly end: KstDate;
  readonly rightPadBars: number;
  readonly seq: number;
  jumped: boolean;
}

const pendingFocusByCell = new Map<WindowId, PendingFocus>();
let focusSeq = 0;
let programmaticJumpDepth = 0;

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

export function findTargetChartForSimilar(winId: WindowId, explicitCellId?: WindowId): WindowId | null {
  const layout = useLayoutStore.getState().layout;
  const charts = chartWindows(layout);
  if (charts.length === 0) return null;
  if (explicitCellId && charts.some((c) => c.id === explicitCellId)) {
    return explicitCellId;
  }
  const entry = useSimilarStore.getState().windows[winId];
  if (entry && (entry.nav.kind === "case" || entry.nav.kind === "free")) {
    const remembered = entry.nav.cellId;
    if (charts.some((c) => c.id === remembered)) return remembered;
  }
  const simWin = layout.windows.find((w) => w.id === winId);
  if (simWin && simWin.link !== null) {
    const linked = charts.find((c) => c.link === simWin.link);
    if (linked) return linked.id;
  }
  const activeCell = useSelectionStore.getState().activeCell;
  const active = charts.find((c) => c.id === activeCell);
  return active?.id ?? charts[0]?.id ?? null;
}

export function applyPendingFocus(cellId: WindowId): boolean {
  const pending = pendingFocusByCell.get(cellId);
  if (!pending) return false;
  const ctl = controllerFor(cellId);
  if (!ctl || !ctl.isReady()) return false;
  if (ctl.activeSymbol() !== pending.code || ctl.activePeriod() !== "D") return false;
  if (ctl.barsSnapshot().length === 0) return false;

  if (ctl.focusDateRange(pending.start, pending.end, pending.rightPadBars)) {
    pendingFocusByCell.delete(cellId);
    return true;
  }

  if (!pending.jumped) {
    pending.jumped = true;
    const targetSeq = pending.seq;
    void ctl.jumpToDate(pending.end).then(() => {
      const current = pendingFocusByCell.get(cellId);
      if (!current || current.seq !== targetSeq) return;
      const latestCtl = controllerFor(cellId);
      if (latestCtl && latestCtl.activeSymbol() === current.code && latestCtl.activePeriod() === "D") {
        latestCtl.focusDateRange(current.start, current.end, current.rightPadBars);
      }
      pendingFocusByCell.delete(cellId);
    });
  }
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
  rightPadBars: number,
): void {
  pendingFocusByCell.set(cellId, {
    code,
    start,
    end,
    rightPadBars,
    seq: ++focusSeq,
    jumped: false,
  });

  withProgrammaticJump(() => {
    const layoutState = useLayoutStore.getState();
    const chart = chartWindows(layoutState.layout).find((c) => c.id === cellId);
    if (!chart) return;
    if (chart.symbol !== code) {
      layoutState.setSymbol(cellId, { code });
    }
    if (chart.period !== "D") {
      layoutState.setPeriod(cellId, "D");
    }
  });

  applyPendingFocus(cellId);
}

export function navigateToCase(winId: WindowId, key: CaseKey, explicitCellId?: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session) return false;
  const match = findMatchByKey(entry.session, key);
  if (!match) return false;
  const cellId = findTargetChartForSimilar(winId, explicitCellId);
  if (!cellId) {
    useSimilarStore.getState().selectCase(winId, key);
    return true;
  }
  useSimilarStore.getState().selectCase(winId, key, cellId);
  jumpChartToRange(cellId, match.code, match.start, match.end, AFTER_FLOW_BARS);
  return true;
}

export function navigateStepCase(winId: WindowId, delta: -1 | 1, explicitCellId?: WindowId): boolean {
  const cellId = findTargetChartForSimilar(winId, explicitCellId);
  const row = useSimilarStore.getState().stepCase(winId, delta, cellId ?? undefined);
  if (!row) return false;
  if (cellId) {
    jumpChartToRange(cellId, row.match.code, row.match.start, row.match.end, AFTER_FLOW_BARS);
  }
  return true;
}

export function navigateToRef(winId: WindowId, explicitCellId?: WindowId): boolean {
  const entry = useSimilarStore.getState().windows[winId];
  if (!entry?.session) return false;
  const cellId = findTargetChartForSimilar(winId, explicitCellId);
  const { code, start, end } = entry.session.reference;
  useSimilarStore.getState().selectCase(winId, null);
  if (cellId && code && start && end) {
    jumpChartToRange(cellId, code, start, end, REF_RIGHT_PAD_BARS);
  }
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
    if (sameLayout && programmaticJumpDepth === 0) {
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
