import { useRef } from "react";
import type { WindowId } from "../../layout/kinds";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useLayoutStore } from "../../stores/layout";
import { useSimilarStore, type SimilarWindowEntry } from "../../stores/similar";
import { findLinkedCaseEntry, type LayoutWindows } from "./linkedSimilar";
import { findMatchByKey } from "./navigate";
import type { BandDates } from "./similarBands";

export interface ChartBandInputs {
  readonly caseDates: BandDates | null;
  readonly refDates: BandDates | null;
  readonly suggestsRecent: boolean;
}

export const NO_BAND_INPUTS: ChartBandInputs = { caseDates: null, refDates: null, suggestsRecent: false };

function datesEqual(a: BandDates | null, b: BandDates | null): boolean {
  return a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end);
}

export function bandInputsEqual(a: ChartBandInputs, b: ChartBandInputs): boolean {
  return a.suggestsRecent === b.suggestsRecent && datesEqual(a.caseDates, b.caseDates) && datesEqual(a.refDates, b.refDates);
}

export function pickBandInputs(
  windows: Record<WindowId, SimilarWindowEntry>,
  layoutWindows: LayoutWindows,
  cellId: WindowId,
  linkedSimilarId: WindowId | null,
  symbol: SymbolCode,
): ChartBandInputs {
  const linkedEntry = linkedSimilarId ? windows[linkedSimilarId] : undefined;
  let caseDates: BandDates | null = null;
  let refDates: BandDates | null = null;

  const caseEntry = findLinkedCaseEntry(windows, layoutWindows, cellId)?.entry;
  if (caseEntry?.session && caseEntry.nav.kind === "case") {
    const match = findMatchByKey(caseEntry.session, caseEntry.nav.key);
    if (match && match.code === symbol) caseDates = { start: match.start, end: match.end };
  }

  const showsCase = linkedEntry?.nav.kind === "case";
  if (linkedEntry?.session && !showsCase && linkedEntry.session.reference.code === symbol) {
    const { start, end } = linkedEntry.session.reference;
    if (start && end) refDates = { start, end };
  }

  return { caseDates, refDates, suggestsRecent: linkedSimilarId !== null && !showsCase && caseDates === null && refDates === null };
}

export function useBandInputs(
  cellId: WindowId,
  linkedSimilarId: WindowId | null,
  symbol: SymbolCode,
): ChartBandInputs {
  const layoutWindows = useLayoutStore((s) => s.layout.windows);
  const previous = useRef(NO_BAND_INPUTS);
  return useSimilarStore((s) => {
    const next = pickBandInputs(s.windows, layoutWindows, cellId, linkedSimilarId, symbol);
    if (bandInputsEqual(previous.current, next)) return previous.current;
    previous.current = next;
    return next;
  });
}
