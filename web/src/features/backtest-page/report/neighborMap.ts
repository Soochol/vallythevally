import type { BacktestParamSpec } from "../../../api/generated/BacktestParamSpec";
import { formatNumber } from "../codeText";
import type { NeighborCell } from "../verdict";

export interface Move {
  id: number;
  value: number;
}

export interface PreviewCell {
  key: string;
  text: string;
  dir: "up" | "down" | undefined;
  level: number;
  current: boolean;
  where: string | null;
  move: { x: Move; y: Move | null } | null;
}

function moved(param: BacktestParamSpec, value: number, offset: number): number | null {
  if (offset === 0) return value;
  if (param.step === null || param.step === undefined || param.step <= 0) return null;
  const next = Number((value + offset * param.step).toFixed(6));
  return next < param.low - 1e-9 || next > param.high + 1e-9 ? null : next;
}

export const topDown = <Cell extends { dx: number; dy: number }>(cells: ReadonlyArray<Cell>): Cell[] => [...cells].sort((a, b) => b.dy - a.dy || a.dx - b.dx);

export const largestFirst = (values: ReadonlyArray<number>): number[] => values.map((_, index) => index).sort((a, b) => values[b]! - values[a]!);

export function mapPercent(value: number): string {
  const percent = Number((value * 100).toFixed(1));
  return `${percent < 0 ? "−" : percent > 0 ? "+" : ""}${Math.abs(percent)}%`;
}

const nameOf = (param: BacktestParamSpec) => param.label ?? param.name ?? `param ${param.id + 1}`;

export function previewCells(cells: ReadonlyArray<NeighborCell>, params: ReadonlyArray<BacktestParamSpec & { value: number }>): PreviewCell[] {
  const [x, y] = params;
  const peak = Math.max(...cells.map((cell) => Math.abs(cell.value ?? 0)), Number.EPSILON);
  return topDown(cells).map((cell) => {
      const across = x ? moved(x, x.value, cell.dx) : null;
      const down = y ? moved(y, y.value, cell.dy) : null;
      const reachable = x !== undefined && across !== null && (y === undefined || down !== null) && cell.value !== null;
      const text = cell.value === null ? "·" : mapPercent(cell.value);
      return {
        key: `${cell.dx},${cell.dy}`,
        text,
        dir: text.startsWith("+") ? "up" : text.startsWith("−") ? "down" : undefined,
        level: cell.value === null ? 0 : Math.min(4, Math.max(1, Math.ceil((Math.abs(cell.value) / peak) * 4))),
        current: cell.isCenter,
        where: reachable ? [`${nameOf(x)} ${formatNumber(across)}`, ...(y && down !== null ? [`${nameOf(y)} ${formatNumber(down)}`] : [])].join(", ") : null,
        move: reachable && !cell.isCenter ? { x: { id: x.id, value: across }, y: y && down !== null ? { id: y.id, value: down } : null } : null,
      };
  });
}
