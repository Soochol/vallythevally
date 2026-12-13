import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { displayBarAt, displayLength, type History } from "../barFeed";

function hasTailShape(
  prev: readonly Bar[],
  nextLen: number,
  barAt: (index: number) => Bar | undefined,
  bar: Bar,
): boolean {
  if (barAt(nextLen - 1) !== bar) return false;
  const kept = nextLen - 1;
  if (kept !== prev.length && !(kept === prev.length - 1 && prev[kept]?.t === bar.t)) return false;
  return kept === 0 || barAt(kept - 1) === prev[kept - 1];
}

export function isTailChange(prev: readonly Bar[], next: readonly Bar[], bar: Bar): boolean {
  return hasTailShape(prev, next.length, (i) => next[i], bar);
}

export function isHistoryTailChange(prev: readonly Bar[], next: History, bar: Bar): boolean {
  return hasTailShape(prev, displayLength(next), (i) => displayBarAt(next, i), bar);
}

export type SyncOp = "preview" | "confirm" | "create";

export function syncOp(
  prev: readonly Bar[],
  next: readonly Bar[],
  bar: Bar,
  kind: "live" | "confirmed",
  committedT: UnixSeconds | null,
): SyncOp {
  if (!isTailChange(prev, next, bar) || (committedT !== null && bar.t <= committedT)) return "create";
  return kind === "confirmed" ? "confirm" : "preview";
}

export function syncHistoryOp(
  prev: readonly Bar[],
  next: History,
  bar: Bar,
  kind: "live" | "confirmed",
  committedT: UnixSeconds | null,
): SyncOp {
  if (!isHistoryTailChange(prev, next, bar) || (committedT !== null && bar.t <= committedT)) return "create";
  return kind === "confirmed" ? "confirm" : "preview";
}
