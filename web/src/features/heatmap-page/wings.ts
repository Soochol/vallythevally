import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SnapshotRow } from "./arrange";

export type WingSide = "up" | "down" | "still";

export interface WingSeat {
  readonly side: WingSide;
  readonly line: number;
}

export interface Wings {
  readonly seats: ReadonlyMap<SymbolCode, WingSeat>;
  readonly up: number;
  readonly down: number;
  readonly still: string | null;
  readonly stillLine: number;
}

export function stillLabel(flat: number, unquoted: number): string | null {
  const parts = [flat > 0 && `보합 ${flat}`, unquoted > 0 && `시세 없음 ${unquoted}`].filter((part) => part !== false);
  return parts.length > 0 ? parts.join(" · ") : null;
}

const sideOf = ({ changeRate }: SnapshotRow): WingSide => (changeRate === null || changeRate === 0 ? "still" : changeRate > 0 ? "up" : "down");

export function wingsOf(rows: readonly SnapshotRow[]): Wings {
  const counts = { up: 0, down: 0, still: 0 };
  const sides = rows.map((row) => {
    const side = sideOf(row);
    counts[side] += 1;
    return { code: row.code, side, line: counts[side] };
  });
  const stillLine = Math.max(counts.up, counts.down) + 1;
  const seats = new Map(sides.map(({ code, side, line }) => [code, { side, line: side === "still" ? stillLine + line : line }]));
  const unquoted = rows.filter((row) => row.changeRate === null).length;
  return { seats, up: counts.up, down: counts.down, still: stillLabel(counts.still - unquoted, unquoted), stillLine };
}

export function widestRate(rows: readonly SnapshotRow[], floor: number): number {
  return Math.max(floor, ...rows.map((row) => Math.abs(row.changeRate ?? 0)));
}
