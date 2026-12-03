import type { SymbolCode } from "../../api/generated/SymbolCode";
import { rowKey, type WatchSection } from "../../lib/watchlist";

export const WATCH_OVERSCAN_ROWS = 8;
export const WATCH_LEASE_OVERSCAN_ROWS = 0;
export const WATCH_VIRTUAL_THRESHOLD = 60;
export const WATCH_DEFAULT_ROW_HEIGHT = 32;
export const WATCH_PHONE_ROW_HEIGHT = 56;
export const WATCH_GROUP_HEAD_HEIGHT = 28;
export const WATCH_PHONE_GROUP_HEAD_HEIGHT = 44;
export const WATCH_GROUP_GAP = 6;
export const WATCH_FIRST_PAINT_HEIGHT = 600;

export interface WatchVirtualMetrics {
  readonly rowHeight: number;
  readonly headHeight: number;
  readonly groupGap: number;
}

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
  grouped: boolean,
  collapsed: readonly string[],
  viewport: WatchViewport,
  overscanRows = WATCH_OVERSCAN_ROWS,
  leaseOverscanRows = WATCH_LEASE_OVERSCAN_ROWS,
): WatchVirtualPlan {
  const hidden = new Set(collapsed);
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
    if (grouped && section.group !== null && hidden.has(section.group.id)) continue;
    totalVisibleRows += section.symbols.length;
  }
  const virtualize = totalVisibleRows > WATCH_VIRTUAL_THRESHOLD;

  let cursor = 0;
  let renderedSections = 0;

  for (const section of sections) {
    const count = section.symbols.length;
    if (!grouped) {
      const start = virtualize ? Math.max(0, Math.min(count, Math.floor(viewTop / rowH))) : 0;
      const end = virtualize ? Math.max(start, Math.min(count, Math.ceil(viewBottom / rowH))) : count;
      slices.push({
        start,
        end,
        paddingTop: start * rowH,
        paddingBottom: (count - end) * rowH,
        bodyTop: 0,
      });
      const leaseStart = Math.max(0, Math.min(count, Math.floor(leaseTop / rowH)));
      const leaseEnd = Math.max(leaseStart, Math.min(count, Math.ceil(leaseBottom / rowH)));
      for (let i = leaseStart; i < leaseEnd; i++) {
        const code = section.symbols[i]!;
        if (!seen.has(code)) {
          seen.add(code);
          leased.push(code);
        }
      }
      continue;
    }

    const isGroup = section.group !== null;
    if (!isGroup && count === 0) {
      slices.push({ start: 0, end: 0, paddingTop: 0, paddingBottom: 0, bodyTop: cursor });
      continue;
    }

    if (renderedSections > 0) cursor += viewport.groupGap;
    renderedSections += 1;
    cursor += viewport.headHeight;
    const bodyTop = cursor;

    const isCollapsed = section.group !== null && hidden.has(section.group.id);
    if (isCollapsed || count === 0) {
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
  grouped: boolean,
  collapsed: readonly string[],
  targetKey: string,
  metrics: WatchVirtualMetrics,
): number | null {
  const hidden = new Set(collapsed);
  const rowH = Math.max(1, metrics.rowHeight);
  let cursor = 0;
  let renderedSections = 0;

  for (const section of sections) {
    const groupId = section.group?.id ?? null;
    const count = section.symbols.length;
    if (!grouped) {
      const index = section.symbols.findIndex((code) => rowKey({ code, groupId }) === targetKey);
      return index < 0 ? null : index * rowH;
    }
    if (groupId === null && count === 0) continue;
    if (renderedSections > 0) cursor += metrics.groupGap;
    renderedSections += 1;
    cursor += metrics.headHeight;
    if (groupId !== null && hidden.has(groupId)) continue;
    const index = section.symbols.findIndex((code) => rowKey({ code, groupId }) === targetKey);
    if (index >= 0) return cursor + index * rowH;
    cursor += count * rowH;
  }
  return null;
}

export function sameSymbols(a: readonly SymbolCode[], b: readonly SymbolCode[]): boolean {
  return a.length === b.length && a.every((code, index) => code === b[index]);
}
