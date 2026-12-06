import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { direction, formatPercent } from "../../lib/format";
import type { WatchSection } from "../../lib/watchlist";
import type { WatchMicroEntry } from "../../stores/watchMicro";
import {
  CONSENSUS_AXIS_META,
  type ConsensusAxisPoint,
  type MiniMapTile,
  PHONE_MAX_QUOTE_SUBSCRIPTIONS,
  PHONE_VIRTUAL_MAX_ROWS,
  PHONE_VIRTUAL_OVERSCAN,
  type PhoneDirection,
  scaleSignalStrength,
  type SortDirection,
} from "../phone-ui";

export type PhoneWatchViewMode = "list" | "table" | "map";

export type PhoneWatchSortKey =
  | "manual"
  | "name"
  | "price"
  | "changeRate"
  | "change"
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

export interface GroupSummary {
  readonly count: number;
  readonly avgChangeRate: number | null;
  readonly direction: PhoneDirection;
}

export interface PhoneWatchListPlanInput {
  readonly sections: readonly WatchSection[];
  readonly grouped: boolean;
  readonly collapsed: readonly string[];
  readonly rowHeight: number;
  readonly headHeight: number;
  readonly groupGap: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscan?: number;
  readonly maxRenderedRows?: number;
  readonly maxLeased?: number;
}

export interface PhoneWatchSectionSlice {
  readonly groupId: string;
  readonly start: number;
  readonly end: number;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly bodyTop: number;
}

export interface PhoneWatchListPlan {
  readonly slices: readonly PhoneWatchSectionSlice[];
  readonly leasedSymbols: readonly SymbolCode[];
  readonly renderedRowCount: number;
  readonly totalRowCount: number;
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

const WHALE_STRENGTH_CAP = 1_000;
const PROGRAM_STRENGTH_CAP = 2_000;
const PRESSURE_RATE_CAP = 5;
const MIN_ACTIVE_STRENGTH = 0.2;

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
    case "change":
      value = quote?.change;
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

export function summarizeGroup(
  codes: readonly SymbolCode[],
  quoteOf: (code: SymbolCode) => Quote | undefined,
): GroupSummary {
  let sum = 0;
  let valid = 0;
  for (const code of codes) {
    const rate = quoteOf(code)?.changeRate;
    if (rate !== undefined && Number.isFinite(rate)) {
      sum += rate;
      valid += 1;
    }
  }
  if (valid === 0) {
    return { count: codes.length, avgChangeRate: null, direction: "flat" };
  }
  const avg = sum / valid;
  return { count: codes.length, avgChangeRate: avg, direction: direction(avg) };
}

function scaledStrength(absValue: number, cap: number): number {
  return scaleSignalStrength(absValue, cap, MIN_ACTIVE_STRENGTH);
}

export function deriveWatchConsensus(
  quote: Quote | undefined,
  micro: WatchMicroEntry,
): readonly ConsensusAxisPoint[] {
  const whaleVal = micro.whaleNetMillionWon;
  const whaleDir: PhoneDirection = whaleVal !== undefined && Number.isFinite(whaleVal) ? direction(whaleVal) : "flat";
  const whaleStrength = whaleVal !== undefined && Number.isFinite(whaleVal) && whaleVal !== 0
    ? scaledStrength(Math.abs(whaleVal), WHALE_STRENGTH_CAP)
    : 0;

  const programVal = micro.programNetMillionWon;
  const programDir: PhoneDirection = programVal !== undefined && Number.isFinite(programVal) ? direction(programVal) : "flat";
  const programStrength = programVal !== undefined && Number.isFinite(programVal) && programVal !== 0
    ? scaledStrength(Math.abs(programVal), PROGRAM_STRENGTH_CAP)
    : 0;

  const hasPressure =
    quote !== undefined
    && Number.isFinite(quote.change)
    && Number.isFinite(quote.changeRate)
    && Number.isFinite(quote.volume)
    && quote.volume > 0
    && quote.change !== 0;
  const pressureDir: PhoneDirection = hasPressure ? direction(quote.change) : "flat";
  const pressureStrength = hasPressure ? scaledStrength(Math.abs(quote.changeRate), PRESSURE_RATE_CAP) : 0;

  return [
    { key: "whale", label: CONSENSUS_AXIS_META.whale.label, direction: whaleDir, strength: whaleStrength },
    { key: "program", label: CONSENSUS_AXIS_META.program.label, direction: programDir, strength: programStrength },
    { key: "broker", label: CONSENSUS_AXIS_META.broker.label, direction: "flat", strength: 0 },
    { key: "etf", label: CONSENSUS_AXIS_META.etf.label, direction: "flat", strength: 0 },
    { key: "pressure", label: CONSENSUS_AXIS_META.pressure.label, direction: pressureDir, strength: pressureStrength },
  ];
}

export function formatSignedRateWithMark(changeRate: number): string {
  const dir = direction(changeRate);
  const signed = formatPercent(changeRate);
  if (dir === "up") return `▲ ${signed}`;
  if (dir === "down") return `▼ ${signed}`;
  return signed;
}

export function buildWatchMapTiles(
  codes: readonly SymbolCode[],
  nameOf: (code: SymbolCode) => string,
  quoteOf: (code: SymbolCode) => Quote | undefined,
  cap = PHONE_MAX_QUOTE_SUBSCRIPTIONS,
): readonly MiniMapTile[] {
  const limit = Math.max(0, Math.floor(cap));
  if (limit === 0) return [];
  const seen = new Set<SymbolCode>();
  const tiles: MiniMapTile[] = [];
  for (const code of codes) {
    if (seen.has(code)) continue;
    seen.add(code);
    const quote = quoteOf(code);
    const weight =
      quote?.tradedMillionWon !== undefined && Number.isFinite(quote.tradedMillionWon) && quote.tradedMillionWon > 0
        ? quote.tradedMillionWon
        : 1;
    const hasRate = quote !== undefined && Number.isFinite(quote.changeRate);
    const changeRate = hasRate ? quote.changeRate : 0;
    tiles.push({
      id: code,
      label: nameOf(code),
      sublabel: hasRate ? formatSignedRateWithMark(changeRate) : undefined,
      weight,
      changeRate,
      direction: hasRate ? direction(changeRate) : "flat",
    });
    if (tiles.length >= limit) break;
  }
  return tiles;
}

interface RawSectionBounds {
  readonly groupId: string;
  readonly count: number;
  readonly bodyTop: number;
  readonly collapsed: boolean;
  readonly visStart: number;
  readonly visEnd: number;
  readonly rawStart: number;
  readonly rawEnd: number;
}

export function planPhoneWatchList(input: PhoneWatchListPlanInput): PhoneWatchListPlan {
  const rowH = Math.max(1, input.rowHeight);
  const viewH = Math.max(rowH, input.viewportHeight);
  const top = Math.max(0, input.scrollTop);
  const overscan = Math.max(0, Math.floor(input.overscan ?? PHONE_VIRTUAL_OVERSCAN));
  const maxRows = Math.max(1, Math.floor(input.maxRenderedRows ?? PHONE_VIRTUAL_MAX_ROWS));
  const maxLeased = Math.max(0, Math.floor(input.maxLeased ?? PHONE_MAX_QUOTE_SUBSCRIPTIONS));
  const hidden = new Set(input.collapsed);

  const visTop = top;
  const visBottom = top + viewH;
  const rawTop = Math.max(0, top - overscan * rowH);
  const rawBottom = top + viewH + overscan * rowH;

  const bounds: RawSectionBounds[] = [];
  const leased: SymbolCode[] = [];
  const seenLeased = new Set<SymbolCode>();
  let cursor = 0;
  let renderedSections = 0;
  let totalRowCount = 0;

  for (const section of input.sections) {
    const count = section.symbols.length;
    if (!input.grouped) {
      totalRowCount += count;
      const visStart = Math.max(0, Math.min(count, Math.floor(visTop / rowH)));
      const visEnd = Math.max(visStart, Math.min(count, Math.ceil(visBottom / rowH)));
      const rawStart = Math.max(0, Math.min(count, Math.floor(rawTop / rowH)));
      const rawEnd = Math.max(rawStart, Math.min(count, Math.ceil(rawBottom / rowH)));
      bounds.push({
        groupId: section.group.id,
        count,
        bodyTop: 0,
        collapsed: false,
        visStart,
        visEnd,
        rawStart,
        rawEnd,
      });
      for (let i = visStart; i < visEnd && leased.length < maxLeased; i++) {
        const code = section.symbols[i]!;
        if (!seenLeased.has(code)) {
          seenLeased.add(code);
          leased.push(code);
        }
      }
      continue;
    }

    if (renderedSections > 0) cursor += input.groupGap;
    renderedSections += 1;
    cursor += input.headHeight;
    const bodyTop = cursor;
    const isCollapsed = hidden.has(section.group.id);
    if (isCollapsed || count === 0) {
      bounds.push({
        groupId: section.group.id,
        count,
        bodyTop,
        collapsed: isCollapsed,
        visStart: 0,
        visEnd: 0,
        rawStart: 0,
        rawEnd: 0,
      });
      continue;
    }

    totalRowCount += count;
    const visStart = Math.max(0, Math.min(count, Math.floor((visTop - bodyTop) / rowH)));
    const visEnd = Math.max(visStart, Math.min(count, Math.ceil((visBottom - bodyTop) / rowH)));
    const rawStart = Math.max(0, Math.min(count, Math.floor((rawTop - bodyTop) / rowH)));
    const rawEnd = Math.max(rawStart, Math.min(count, Math.ceil((rawBottom - bodyTop) / rowH)));
    bounds.push({
      groupId: section.group.id,
      count,
      bodyTop,
      collapsed: false,
      visStart,
      visEnd,
      rawStart,
      rawEnd,
    });
    for (let i = visStart; i < visEnd && leased.length < maxLeased; i++) {
      const code = section.symbols[i]!;
      if (!seenLeased.has(code)) {
        seenLeased.add(code);
        leased.push(code);
      }
    }
    cursor += count * rowH;
  }

  let totalRaw = 0;
  let totalVis = 0;
  let totalBefore = 0;
  let totalAfter = 0;
  for (const item of bounds) {
    totalRaw += item.rawEnd - item.rawStart;
    totalVis += item.visEnd - item.visStart;
    totalBefore += item.visStart - item.rawStart;
    totalAfter += item.rawEnd - item.visEnd;
  }

  const starts = bounds.map((item) => item.rawStart);
  const ends = bounds.map((item) => item.rawEnd);

  if (totalRaw > maxRows) {
    if (totalVis >= maxRows) {
      let remaining = maxRows;
      for (let i = 0; i < bounds.length; i++) {
        const item = bounds[i]!;
        const take = Math.min(remaining, item.visEnd - item.visStart);
        starts[i] = item.visStart;
        ends[i] = item.visStart + take;
        remaining -= take;
      }
    } else {
      for (let i = 0; i < bounds.length; i++) {
        starts[i] = bounds[i]!.visStart;
        ends[i] = bounds[i]!.visEnd;
      }
      const extra = maxRows - totalVis;
      const baseBefore = Math.min(totalBefore, Math.floor(extra / 2));
      const baseAfter = Math.min(totalAfter, extra - baseBefore);
      const spillBefore = Math.min(totalBefore - baseBefore, extra - baseBefore - baseAfter);
      let beforeBudget = baseBefore + spillBefore;
      let afterBudget = baseAfter + Math.min(totalAfter - baseAfter, extra - beforeBudget - baseAfter);

      for (let i = bounds.length - 1; i >= 0 && beforeBudget > 0; i--) {
        const item = bounds[i]!;
        const avail = item.visStart - item.rawStart;
        const take = Math.min(beforeBudget, avail);
        starts[i] = item.visStart - take;
        beforeBudget -= take;
      }
      for (let i = 0; i < bounds.length && afterBudget > 0; i++) {
        const item = bounds[i]!;
        const avail = item.rawEnd - item.visEnd;
        const take = Math.min(afterBudget, avail);
        ends[i] = item.visEnd + take;
        afterBudget -= take;
      }
    }
  }

  let renderedRowCount = 0;
  const slices: PhoneWatchSectionSlice[] = bounds.map((item, i) => {
    const start = starts[i]!;
    const end = ends[i]!;
    renderedRowCount += end - start;
    return {
      groupId: item.groupId,
      start,
      end,
      paddingTop: item.collapsed ? 0 : start * rowH,
      paddingBottom: item.collapsed ? 0 : Math.max(0, item.count - end) * rowH,
      bodyTop: item.bodyTop,
    };
  });

  return { slices, leasedSymbols: leased, renderedRowCount, totalRowCount };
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
