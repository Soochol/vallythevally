import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchArrange } from "../../api/generated/WatchArrange";
import type { WatchColumnCount } from "../../api/generated/WatchColumnCount";
import type { WatchView } from "../../api/generated/WatchView";
import { rowKey, type WatchColumn, type WatchRowRef, type WatchSection } from "../../lib/watchlist";
import {
  fitColumnsAt,
  WATCH_AUTO_COLUMN_WIDTH,
  WATCH_MIN_COLUMN_WIDTH,
  watchAutoColumnWidth,
  watchMinColumnWidth,
  type WatchVariant,
} from "./columns";

export type { WatchArrange, WatchColumnCount, WatchView };

export const WATCH_COLUMN_GAP = 1;
export const WATCH_MAX_COLUMNS = 4;
export const WATCH_MULTICOL_MIN_WIDTH = WATCH_MIN_COLUMN_WIDTH * 2 + WATCH_COLUMN_GAP;
export const WATCH_LEASE_DEBOUNCE_MS = 120;

export { WATCH_AUTO_COLUMN_WIDTH, WATCH_MIN_COLUMN_WIDTH };

export interface ColumnPlanInput {
  readonly width: number;
  readonly choice: WatchColumnCount;
  readonly chosen: readonly WatchColumn[];
  readonly rowFontPx: number;
  readonly edgePx?: number;
  readonly grouped?: boolean;
  readonly variant: WatchVariant;
}

export interface ColumnPlan {
  readonly count: number;
  readonly columnWidth: number;
  readonly narrowed: boolean;
  readonly shown: readonly WatchColumn[];
  readonly hidden: readonly WatchColumn[];
}

export type FlowCell =
  | { readonly kind: "head"; readonly groupId: string; readonly sectionIndex: number }
  | { readonly kind: "row"; readonly ref: WatchRowRef; readonly index: number; readonly sectionIndex: number }
  | { readonly kind: "spacer" };

export interface FlowCoord {
  readonly page: number;
  readonly col: number;
  readonly row: number;
}

export interface FlowPage {
  readonly columns: readonly (readonly FlowCell[])[];
}

export interface FlowPlanInput {
  readonly sections: readonly WatchSection[];
  readonly grouped: boolean;
  readonly collapsed: readonly string[];
  readonly columnCount: number;
  readonly viewportHeight: number;
  readonly rowHeight: number;
  readonly scrollTop: number;
  readonly leaseCap?: number;
}

export interface FlowPlan {
  readonly columnCount: number;
  readonly rowsPerColumn: number;
  readonly pageHeight: number;
  readonly pages: readonly FlowPage[];
  readonly visiblePages: readonly number[];
  readonly renderPages: readonly number[];
  readonly visibleSymbols: readonly SymbolCode[];
  readonly leased: readonly SymbolCode[];
  readonly overflow: readonly SymbolCode[];
  coord(key: string): FlowCoord | null;
}

export type FlowMove =
  | { readonly axis: "col"; readonly delta: -1 | 1 }
  | { readonly axis: "page"; readonly delta: -1 | 1 };

export interface WatchLeaseCapResult {
  readonly leased: readonly SymbolCode[];
  readonly overflow: readonly SymbolCode[];
}

export function autoWatchColumnCount(
  width: number,
  minColumnWidth = WATCH_MIN_COLUMN_WIDTH,
  autoColumnWidth = WATCH_AUTO_COLUMN_WIDTH,
): number {
  const available = Math.max(0, width);
  const multicolMinWidth = minColumnWidth * 2 + WATCH_COLUMN_GAP;
  if (available < multicolMinWidth) return 1;
  return Math.max(
    1,
    Math.min(
      WATCH_MAX_COLUMNS,
      Math.floor((available + WATCH_COLUMN_GAP) / (autoColumnWidth + WATCH_COLUMN_GAP)),
    ),
  );
}

function columnWidthFor(width: number, count: number): number {
  if (count <= 1) return width;
  return (width - (count - 1) * WATCH_COLUMN_GAP) / count;
}

export function planWatchColumns(input: ColumnPlanInput): ColumnPlan {
  const width = Math.max(0, input.width);
  const grouped = input.grouped ?? false;
  const minColumnWidth = watchMinColumnWidth(input.rowFontPx, input.edgePx, grouped);
  const autoColumnWidth = watchAutoColumnWidth(input.rowFontPx, input.edgePx, grouped);
  const multicolMinWidth = minColumnWidth * 2 + WATCH_COLUMN_GAP;
  let count: number;
  let narrowed: boolean;

  if (input.variant === "phone") {
    count = 1;
    narrowed = false;
  } else if (width < multicolMinWidth) {
    count = 1;
    narrowed = input.choice !== "auto" && input.choice > 1;
  } else if (input.choice === "auto") {
    count = autoWatchColumnCount(width, minColumnWidth, autoColumnWidth);
    narrowed = false;
  } else {
    const requested = Math.max(1, Math.min(WATCH_MAX_COLUMNS, input.choice));
    count = requested;
    while (count > 1 && columnWidthFor(width, count) < minColumnWidth) {
      count -= 1;
    }
    narrowed = count < requested;
  }

  const columnWidth = columnWidthFor(width, count);
  if (input.variant === "phone") {
    return { count, columnWidth, narrowed, shown: input.chosen, hidden: [] };
  }

  const shown = fitColumnsAt(input.rowFontPx, input.edgePx, grouped)(input.chosen, columnWidth);
  const hidden = input.chosen.filter((column) => !shown.includes(column));
  return { count, columnWidth, narrowed, shown, hidden };
}

export function dedupeSymbols(lists: readonly (readonly SymbolCode[])[]): SymbolCode[] {
  const seen = new Set<SymbolCode>();
  const unique: SymbolCode[] = [];
  for (const list of lists) {
    for (const code of list) {
      if (seen.has(code)) continue;
      seen.add(code);
      unique.push(code);
    }
  }
  return unique;
}

export function capWatchLeases(
  lists: readonly (readonly SymbolCode[])[],
  cap = Number.POSITIVE_INFINITY,
): WatchLeaseCapResult {
  const unique = dedupeSymbols(lists);
  if (!Number.isFinite(cap)) {
    return { leased: unique, overflow: [] };
  }
  const limit = Math.max(0, Math.floor(cap));
  return {
    leased: unique.slice(0, limit),
    overflow: unique.slice(limit),
  };
}

function buildFlowItems(
  sections: readonly WatchSection[],
  grouped: boolean,
  collapsed: readonly string[],
): FlowCell[] {
  const hidden = new Set(collapsed);
  const items: FlowCell[] = [];

  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
    const section = sections[sectionIndex]!;
    const groupId = section.group.id;
    if (!grouped) {
      for (let index = 0; index < section.symbols.length; index++) {
        items.push({ kind: "row", ref: { code: section.symbols[index]!, groupId }, index, sectionIndex });
      }
      continue;
    }
    items.push({ kind: "head", groupId, sectionIndex });
    if (hidden.has(groupId)) continue;
    for (let index = 0; index < section.symbols.length; index++) {
      items.push({ kind: "row", ref: { code: section.symbols[index]!, groupId }, index, sectionIndex });
    }
  }

  return items;
}

function pageRange(start: number, end: number): number[] {
  const out: number[] = [];
  for (let page = start; page <= end; page++) out.push(page);
  return out;
}

export function planWatchFlow(input: FlowPlanInput): FlowPlan {
  const columnCount = Math.max(1, Math.min(WATCH_MAX_COLUMNS, Math.floor(input.columnCount)));
  const rowH = Math.max(1, input.rowHeight);
  const viewH = Math.max(rowH, input.viewportHeight);
  const rowsPerColumn = Math.max(1, Math.floor(viewH / rowH));
  const pageHeight = Math.max(rowsPerColumn * rowH, viewH);

  const items = buildFlowItems(input.sections, input.grouped, input.collapsed);
  const slots: FlowCell[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const nextItem = items[i + 1];
    if (
      item.kind === "head"
      && rowsPerColumn > 1
      && slots.length % rowsPerColumn === rowsPerColumn - 1
      && nextItem?.kind === "row"
    ) {
      slots.push({ kind: "spacer" });
    }
    slots.push(item);
  }

  const slotsPerPage = columnCount * rowsPerColumn;
  const pageCount = Math.max(1, Math.ceil(slots.length / slotsPerPage));
  const pages: FlowPage[] = [];
  const coords = new Map<string, FlowCoord>();

  for (let page = 0; page < pageCount; page++) {
    const columns: FlowCell[][] = [];
    for (let col = 0; col < columnCount; col++) {
      const cells: FlowCell[] = [];
      const base = page * slotsPerPage + col * rowsPerColumn;
      for (let row = 0; row < rowsPerColumn; row++) {
        const cell = slots[base + row];
        if (!cell) break;
        cells.push(cell);
        if (cell.kind === "row") {
          coords.set(rowKey(cell.ref), { page, col, row });
        }
      }
      columns.push(cells);
    }
    pages.push({ columns });
  }

  const scrollTop = Math.max(0, input.scrollTop);
  const firstVisible = Math.max(0, Math.min(pageCount - 1, Math.floor(scrollTop / pageHeight)));
  const lastVisible = Math.max(
    firstVisible,
    Math.min(pageCount - 1, Math.ceil((scrollTop + viewH) / pageHeight) - 1),
  );
  const visiblePages = pageRange(firstVisible, lastVisible);
  const renderPages = pageRange(
    Math.max(0, firstVisible - 1),
    Math.min(pageCount - 1, lastVisible + 1),
  );

  const visibleRaw: SymbolCode[] = [];
  for (const pageIndex of visiblePages) {
    const page = pages[pageIndex]!;
    for (const column of page.columns) {
      for (const cell of column) {
        if (cell.kind === "row") visibleRaw.push(cell.ref.code);
      }
    }
  }

  const visibleDeduped = dedupeSymbols([visibleRaw]);
  const capped = capWatchLeases([visibleDeduped], input.leaseCap ?? Number.POSITIVE_INFINITY);

  return {
    columnCount,
    rowsPerColumn,
    pageHeight,
    pages,
    visiblePages,
    renderPages,
    visibleSymbols: visibleDeduped,
    leased: capped.leased,
    overflow: capped.overflow,
    coord: (key) => coords.get(key) ?? null,
  };
}

function rowNear(column: readonly FlowCell[], targetRow: number): WatchRowRef | null {
  if (column.length === 0) return null;
  const start = Math.min(targetRow, column.length - 1);
  for (let r = start; r >= 0; r--) {
    const cell = column[r]!;
    if (cell.kind === "row") return cell.ref;
  }
  for (let r = start + 1; r < column.length; r++) {
    const cell = column[r]!;
    if (cell.kind === "row") return cell.ref;
  }
  return null;
}

function firstRowInPage(page: FlowPage): WatchRowRef | null {
  for (const column of page.columns) {
    for (const cell of column) {
      if (cell.kind === "row") return cell.ref;
    }
  }
  return null;
}

function lastRowInPage(page: FlowPage): WatchRowRef | null {
  for (let c = page.columns.length - 1; c >= 0; c--) {
    const column = page.columns[c]!;
    for (let r = column.length - 1; r >= 0; r--) {
      const cell = column[r]!;
      if (cell.kind === "row") return cell.ref;
    }
  }
  return null;
}

export function flowAdjacentRow(plan: FlowPlan, key: string, move: FlowMove): WatchRowRef | null {
  const origin = plan.coord(key);
  if (origin === null) return null;

  if (move.axis === "col") {
    const nextCol = origin.col + move.delta;
    if (nextCol < 0 || nextCol >= plan.columnCount) return null;
    const page = plan.pages[origin.page];
    if (!page) return null;
    return rowNear(page.columns[nextCol]!, origin.row);
  }

  const nextPageIndex = origin.page + move.delta;
  if (nextPageIndex < 0) {
    const first = firstRowInPage(plan.pages[0]!);
    return first !== null && rowKey(first) !== key ? first : null;
  }
  if (nextPageIndex >= plan.pages.length) {
    const last = lastRowInPage(plan.pages[plan.pages.length - 1]!);
    return last !== null && rowKey(last) !== key ? last : null;
  }

  const targetPage = plan.pages[nextPageIndex]!;
  const sameCol = rowNear(targetPage.columns[origin.col]!, origin.row);
  if (sameCol !== null) return sameCol;
  return move.delta > 0 ? lastRowInPage(targetPage) : firstRowInPage(targetPage);
}

export function flowColumnTailGroupId(
  plan: FlowPlan,
  pageIndex: number,
  colIndex: number,
  sections: readonly WatchSection[],
  grouped: boolean,
): string {
  if (!grouped) return sections[0]!.group.id;
  for (let p = pageIndex; p >= 0; p--) {
    const page = plan.pages[p];
    if (!page) continue;
    const maxCol = p === pageIndex ? colIndex : page.columns.length - 1;
    for (let c = maxCol; c >= 0; c--) {
      const column = page.columns[c]!;
      for (let r = column.length - 1; r >= 0; r--) {
        const cell = column[r]!;
        if (cell.kind === "row") return cell.ref.groupId;
        if (cell.kind === "head") return cell.groupId;
      }
    }
  }
  return sections[sections.length - 1]!.group.id;
}
