import type { PatternReferenceSummary } from "../../api/generated/PatternReferenceSummary";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import type { VisibleMatchRow } from "../../stores/similar";

export type FilterPatch = Partial<SimilarWindowFilters>;

export interface PeekBasis {
  readonly reference: PatternReferenceSummary;
  readonly lastDay: string | null;
}

const MOST_SAME_ALLOWS_ONE_IN = 5;

function yearsBefore(day: string, years: number): string {
  return `${Number(day.slice(0, 4)) - years}${day.slice(4)}`;
}

export function leavesUnder(patch: FilterPatch, { reference, lastDay }: PeekBasis, { match }: VisibleMatchRow): boolean {
  const { frame } = match;
  if (patch.align === true && frame.alignment !== reference.frame.alignment) return true;
  if (patch.slope === "same" && frame.slope20 !== reference.frame.slope20) return true;
  if (patch.slope60 === true && frame.slope60 !== reference.frame.slope60) return true;
  if (patch.barPosition === true && frame.position !== reference.frame.position) return true;
  if (patch.dtw === false && match.dtwShift !== 0) return true;
  if (patch.dir === "all" && match.dirMismatches > 0) return true;
  if (patch.dir === "most" && match.dirMismatches > Math.floor(reference.barCount / MOST_SAME_ALLOWS_ONE_IN)) return true;
  if (patch.scope === "self" && match.code !== reference.code) return true;
  if (patch.sameDates === false && reference.start !== null && reference.end !== null && match.end >= reference.start && match.start <= reference.end) return true;
  if (patch.period !== undefined && lastDay !== null && match.end < yearsBefore(lastDay, Number.parseInt(patch.period, 10))) return true;
  return false;
}
