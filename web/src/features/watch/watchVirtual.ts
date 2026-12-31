import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { isBlankMemo, rowKey, type WatchSection } from "../../lib/watchlist";

export const WATCH_OVERSCAN_ROWS = 8;
export const WATCH_LEASE_OVERSCAN_ROWS = 0;
export const WATCH_VIRTUAL_THRESHOLD = 60;
export const WATCH_DEFAULT_ROW_HEIGHT = 32;
export const WATCH_PHONE_MEMO_HEIGHT = 44;
export const WATCH_FIRST_PAINT_HEIGHT = 600;
const MEMO_TO_ROW = 30 / 46;

export const watchMemoHeight = (rowHeight: number): number => Math.round(rowHeight * MEMO_TO_ROW);

export type MemoHead = "none" | "memo";

export const memoHeadOf = (group: WatchGroup, editing: boolean): MemoHead => (editing || !isBlankMemo(group) ? "memo" : "none");

export const memoHeadsOf = (sections: readonly WatchSection[], editing: string | null): readonly MemoHead[] =>
  sections.map(({ group }) => memoHeadOf(group, group.id === editing));

export interface WatchVirtualMetrics {
  readonly rowHeight: number;
  readonly memoHeight: number;
}

export const memoHeadHeight = (head: MemoHead, { memoHeight }: Pick<WatchVirtualMetrics, "memoHeight">): number => (head === "none" ? 0 : memoHeight);

export interface WatchViewport extends WatchVirtualMetrics {
  readonly top: number;
  readonly height: number;
}

export interface WatchSectionSlice {
  readonly start: number;
  readonly end: number;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly bodyTop: number;
}

export interface WatchVirtualPlan {
  readonly slices: readonly WatchSectionSlice[];
  readonly leasedSymbols: readonly SymbolCode[];
}

export function planWatchVirtual(
  sections: readonly WatchSection[],
  heads: readonly MemoHead[],
  viewport: WatchViewport,
  overscanRows = WATCH_OVERSCAN_ROWS,
  leaseOverscanRows = WATCH_LEASE_OVERSCAN_ROWS,
): WatchVirtualPlan {
  const rowH = Math.max(1, viewport.rowHeight);
  const viewHeight = Math.max(rowH, viewport.height);
  const overscanPx = overscanRows * rowH;
  const viewTop = Math.max(0, viewport.top - overscanPx);
  const viewBottom = viewport.top + viewHeight + overscanPx;
  const leaseOverscanPx = Math.max(0, leaseOverscanRows) * rowH;
  const leaseTop = Math.max(0, viewport.top - leaseOverscanPx);
  const leaseBottom = viewport.top + viewHeight + leaseOverscanPx;
  const slices: WatchSectionSlice[] = [];
  const leased: SymbolCode[] = [];
  const seen = new Set<SymbolCode>();

  let totalVisibleRows = 0;
  for (const section of sections) {
    totalVisibleRows += section.symbols.length;
  }
  const virtualize = totalVisibleRows > WATCH_VIRTUAL_THRESHOLD;

  let cursor = 0;

  for (const [index, section] of sections.entries()) {
    const count = section.symbols.length;
    cursor += memoHeadHeight(heads[index]!, viewport);
    const bodyTop = cursor;

    if (count === 0) {
      slices.push({ start: 0, end: 0, paddingTop: 0, paddingBottom: 0, bodyTop });
      continue;
    }

    const bodyHeight = count * rowH;
    const localTop = viewTop - bodyTop;
    const localBottom = viewBottom - bodyTop;
    const start = virtualize ? Math.max(0, Math.min(count, Math.floor(localTop / rowH))) : 0;
    const end = virtualize ? Math.max(start, Math.min(count, Math.ceil(localBottom / rowH))) : count;
    slices.push({
      start,
      end,
      paddingTop: start * rowH,
      paddingBottom: (count - end) * rowH,
      bodyTop,
    });
    const leaseLocalTop = leaseTop - bodyTop;
    const leaseLocalBottom = leaseBottom - bodyTop;
    const leaseStart = Math.max(0, Math.min(count, Math.floor(leaseLocalTop / rowH)));
    const leaseEnd = Math.max(leaseStart, Math.min(count, Math.ceil(leaseLocalBottom / rowH)));
    for (let i = leaseStart; i < leaseEnd; i++) {
      const code = section.symbols[i]!;
      if (!seen.has(code)) {
        seen.add(code);
        leased.push(code);
      }
    }
    cursor += bodyHeight;
  }

  return { slices, leasedSymbols: leased };
}

export function findWatchRowTop(
  sections: readonly WatchSection[],
  heads: readonly MemoHead[],
  targetKey: string,
  metrics: WatchVirtualMetrics,
): number | null {
  const rowH = Math.max(1, metrics.rowHeight);
  let cursor = 0;

  for (const [at, section] of sections.entries()) {
    const groupId = section.group.id;
    const count = section.symbols.length;
    cursor += memoHeadHeight(heads[at]!, metrics);
    const index = section.symbols.findIndex((code) => rowKey({ code, groupId }) === targetKey);
    if (index >= 0) return cursor + index * rowH;
    cursor += count * rowH;
  }
  return null;
}

export function sameSymbols(a: readonly SymbolCode[], b: readonly SymbolCode[]): boolean {
  return a.length === b.length && a.every((code, index) => code === b[index]);
}
