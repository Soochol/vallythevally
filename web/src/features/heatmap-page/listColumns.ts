export const LIST_COLUMN_MIN_PX = 320;

const HEAD_LINES = 2;
const EMPTY_LINES = 2;

export type ListLayout = "chip" | "stacked";

export interface ListColumnPlan {
  layout: ListLayout;
  count: number;
}

export function planListColumns(width: number, phone: boolean): ListColumnPlan {
  if (phone || (width > 0 && width < LIST_COLUMN_MIN_PX)) return { layout: "stacked", count: 1 };
  return { layout: "chip", count: Math.max(1, Math.floor(width / LIST_COLUMN_MIN_PX)) };
}

export function groupLines(rowCount: number): number {
  return HEAD_LINES + (rowCount === 0 ? EMPTY_LINES : rowCount);
}

function fill(lines: readonly number[], capacity: number): number[][] {
  const columns: number[][] = [[]];
  let height = 0;
  lines.forEach((line, index) => {
    if (height > 0 && height + line > capacity) {
      columns.push([]);
      height = 0;
    }
    columns[columns.length - 1]!.push(index);
    height += line;
  });
  return columns;
}

export function keepColumns(keys: readonly string[], columnOf: ReadonlyMap<string, number>, count: number): number[][] | null {
  if (keys.length !== columnOf.size) return null;
  const columns: number[][] = Array.from({ length: Math.max(1, count) }, () => []);
  for (const [index, key] of keys.entries()) {
    const column = columnOf.get(key);
    if (column === undefined || column >= columns.length) return null;
    columns[column]!.push(index);
  }
  return columns;
}

export function balanceColumns(lines: readonly number[], count: number): number[][] {
  const columnCount = Math.max(1, count);
  let low = Math.max(0, ...lines);
  let high = lines.reduce((sum, line) => sum + line, 0);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (fill(lines, middle).length <= columnCount) high = middle;
    else low = middle + 1;
  }
  const columns = lines.length === 0 ? [] : fill(lines, low);
  while (columns.length < columnCount) columns.push([]);
  return columns;
}
