import { useRef } from "react";
import type { WindowId } from "../../layout/kinds";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useLayoutStore } from "../../stores/layout";
import { useSimilarStore, type SimilarWindowEntry } from "../../stores/similar";
import { findLinkedCaseEntry, type LayoutWindows } from "./linkedSimilar";
import { findMatchByKey } from "./navigate";
import type { BandDates } from "./similarBands";

export interface ChartBandInputs {
  readonly hasSession: boolean;
  readonly caseDates: BandDates | null;
  readonly refDates: BandDates | null;
}

export const NO_BAND_INPUTS: ChartBandInputs = { hasSession: false, caseDates: null, refDates: null };

function datesEqual(a: BandDates | null, b: BandDates | null): boolean {
  return a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end);
}

export function bandInputsEqual(a: ChartBandInputs, b: ChartBandInputs): boolean {
  return a.hasSession === b.hasSession && datesEqual(a.caseDates, b.caseDates) && datesEqual(a.refDates, b.refDates);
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
  let caseDates: BandDates | null = null;
  let refDates: BandDates | null = null;

  const caseEntry = isDaily ? findLinkedCaseEntry(windows, layoutWindows, cellId)?.entry : undefined;
  if (caseEntry?.session && caseEntry.nav.kind === "case") {
    const match = findMatchByKey(caseEntry.session, caseEntry.nav.key);
    if (match && match.code === symbol) caseDates = { start: match.start, end: match.end };
  }

  if (isDaily && linkedEntry?.session && linkedEntry.nav.kind === "ref" && linkedEntry.session.reference.code === symbol) {
    const { start, end } = linkedEntry.session.reference;
    if (start && end) refDates = { start, end };
  }

  return { hasSession: Boolean(linkedEntry?.session), caseDates, refDates };
}

export function useBandInputs(
  cellId: WindowId,
  linkedSimilarId: WindowId | null,
  symbol: SymbolCode,
  isDaily: boolean,
): ChartBandInputs {
  const layoutWindows = useLayoutStore((s) => s.layout.windows);
  const previous = useRef(NO_BAND_INPUTS);
  return useSimilarStore((s) => {
    const next = pickBandInputs(s.windows, layoutWindows, cellId, linkedSimilarId, symbol, isDaily);
    if (bandInputsEqual(previous.current, next)) return previous.current;
    previous.current = next;
    return next;
  });
}
