import type { KstDate } from "../../api/generated/KstDate";
import type { WindowId } from "../../layout/kinds";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useLayoutStore } from "../../stores/layout";
import { isChartLinkedToSimilar, type SimilarWindowEntry } from "../../stores/similar";
import { findMatchByKey } from "./navigate";

export interface ChartBandInputs {
  readonly hasSession: boolean;
  readonly caseStart: KstDate | null;
  readonly caseEnd: KstDate | null;
  readonly refStart: KstDate | null;
  readonly refEnd: KstDate | null;
}

export const NO_BAND_INPUTS: ChartBandInputs = {
  hasSession: false,
  caseStart: null,
  caseEnd: null,
  refStart: null,
  refEnd: null,
};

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
    if (entry.nav.kind === "case" && entry.nav.cellId === cellId) return entry;
  }
  return null;
}

export function pickBandInputs(
  windows: Record<WindowId, SimilarWindowEntry>,
  layoutWindows: LayoutWindows,
  cellId: WindowId,
  linkedSimilarId: WindowId | null,
  symbol: SymbolCode,
  isDaily: boolean,
): ChartBandInputs {
  const linkedEntry = linkedSimilarId ? windows[linkedSimilarId] : undefined;
  let caseStart: KstDate | null = null;
  let caseEnd: KstDate | null = null;
  let refStart: KstDate | null = null;
  let refEnd: KstDate | null = null;

  const caseEntry = isDaily ? findActiveCaseEntry(windows, layoutWindows, cellId) : null;
  if (caseEntry?.session && caseEntry.nav.kind === "case") {
    const match = findMatchByKey(caseEntry.session, caseEntry.nav.key);
    if (match && match.code === symbol) {
      caseStart = match.start;
      caseEnd = match.end;
    }
  }

  if (isDaily && linkedEntry?.session && linkedEntry.nav.kind === "ref" && linkedEntry.session.reference.code === symbol) {
    const { start, end } = linkedEntry.session.reference;
    if (start && end) {
      refStart = start;
      refEnd = end;
    }
  }

  return { hasSession: Boolean(linkedEntry?.session), caseStart, caseEnd, refStart, refEnd };
}
