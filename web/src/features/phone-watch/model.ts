import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchMicroEntry } from "../../stores/watchMicro";
import {
  PHONE_MAX_QUOTE_SUBSCRIPTIONS,
  PHONE_VIRTUAL_MAX_ROWS,
  PHONE_VIRTUAL_OVERSCAN,
  type SortDirection,
} from "../phone-ui";

export type PhoneWatchSortKey =
  | "manual"
  | "name"
  | "price"
  | "changeRate"
  | "tradedValue"
  | "volume"
  | "program"
  | "whale";

export interface PhoneWatchSortState {
  readonly key: PhoneWatchSortKey;
  readonly direction: SortDirection;
}

export interface WatchSortSnapshot {
  readonly name?: string;
  readonly quote?: Quote;
  readonly micro?: WatchMicroEntry;
}

export interface PhoneWatchTablePlanInput {
  readonly totalCount: number;
  readonly rowHeight: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscan?: number;
  readonly maxRenderedRows?: number;
  readonly maxLeased?: number;
}

export interface PhoneWatchTablePlan {
  readonly start: number;
  readonly end: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly renderedRowCount: number;
}

function finiteMetric(key: Exclude<PhoneWatchSortKey, "manual" | "name">, snapshot: WatchSortSnapshot): number | null {
  const quote = snapshot.quote;
  const micro = snapshot.micro;
  let value: number | undefined;
  switch (key) {
    case "price":
      value = quote?.price;
      break;
    case "changeRate":
      value = quote?.changeRate;
      break;
    case "tradedValue":
      value = quote?.tradedMillionWon;
      break;
    case "volume":
      value = quote?.volume;
      break;
    case "program":
      value = micro?.programNetMillionWon;
      break;
    case "whale":
      value = micro?.whaleNetMillionWon;
      break;
  }
  return value !== undefined && Number.isFinite(value) ? value : null;
}

export function sortSectionSymbols(
  codes: readonly SymbolCode[],
  sort: PhoneWatchSortState,
  snapshotOf: (code: SymbolCode) => WatchSortSnapshot,
): readonly SymbolCode[] {
  if (sort.key === "manual" || codes.length <= 1) return codes;
  const factor = sort.direction === "asc" ? 1 : -1;

  if (sort.key === "name") {
    const decorated = codes.map((code) => ({
      code,
      label: snapshotOf(code).name?.trim() || code,
    }));
    decorated.sort((a, b) => {
      const cmp = a.label.localeCompare(b.label, "ko-KR");
      if (cmp !== 0) return cmp * factor;
      return a.code.localeCompare(b.code);
    });
    return decorated.map((item) => item.code);
  }

  const metricKey = sort.key;
  const decorated = codes.map((code) => ({
    code,
    value: finiteMetric(metricKey, snapshotOf(code)),
  }));
  decorated.sort((a, b) => {
    if (a.value === null && b.value === null) return a.code.localeCompare(b.code);
    if (a.value === null) return 1;
    if (b.value === null) return -1;
    if (a.value !== b.value) return (a.value - b.value) * factor;
    return a.code.localeCompare(b.code);
  });
  return decorated.map((item) => item.code);
}

export function planPhoneWatchTable(input: PhoneWatchTablePlanInput): PhoneWatchTablePlan {
  const total = Math.max(0, Math.floor(input.totalCount));
  if (total === 0) {
    return {
      start: 0,
      end: 0,
      visibleStart: 0,
      visibleEnd: 0,
      paddingTop: 0,
      paddingBottom: 0,
      renderedRowCount: 0,
    };
  }
  const rowH = Math.max(1, input.rowHeight);
  const viewH = Math.max(rowH, input.viewportHeight);
  const top = Math.max(0, input.scrollTop);
  const overscan = Math.max(0, Math.floor(input.overscan ?? PHONE_VIRTUAL_OVERSCAN));
  const maxRows = Math.max(1, Math.floor(input.maxRenderedRows ?? PHONE_VIRTUAL_MAX_ROWS));
  const maxLeased = Math.max(0, Math.floor(input.maxLeased ?? PHONE_MAX_QUOTE_SUBSCRIPTIONS));

  const visibleStart = Math.max(0, Math.min(total - 1, Math.floor(top / rowH)));
  const rawVisibleEnd = Math.max(visibleStart + 1, Math.min(total, Math.ceil((top + viewH) / rowH)));
  const visibleEnd = Math.min(rawVisibleEnd, visibleStart + maxLeased);

  let start = Math.max(0, visibleStart - overscan);
  let end = Math.min(total, rawVisibleEnd + overscan);

  if (end - start > maxRows) {
    const visCount = rawVisibleEnd - visibleStart;
    if (visCount >= maxRows) {
      start = visibleStart;
      end = Math.min(total, visibleStart + maxRows);
    } else {
      const extra = maxRows - visCount;
      const beforeAvail = visibleStart - start;
      const afterAvail = end - rawVisibleEnd;
      const beforeTake = Math.min(beforeAvail, Math.floor(extra / 2));
      const afterTake = Math.min(afterAvail, extra - beforeTake);
      const spillBefore = Math.min(beforeAvail - beforeTake, extra - beforeTake - afterTake);
      start = visibleStart - (beforeTake + spillBefore);
      end = rawVisibleEnd + afterTake + Math.min(afterAvail - afterTake, extra - (beforeTake + spillBefore) - afterTake);
    }
  }

  return {
    start,
    end,
    visibleStart,
    visibleEnd,
    paddingTop: start * rowH,
    paddingBottom: Math.max(0, total - end) * rowH,
    renderedRowCount: end - start,
  };
}
