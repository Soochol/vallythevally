import type { OrderSide } from "../../api/generated/OrderSide";
import { canRestAt, dragQuantity, dragSide, type DragSource, type DragTarget, judgeDrag, movingGroups, stopGroupOf } from "./orderRules";

export interface DragView {
  readonly source: DragSource;
  readonly target: DragTarget;
  readonly canModify: boolean;
  readonly lastPrice?: number | null;
}

export type DragVerdict = "idle" | "modify" | "cancel" | "blocked";

export type Departure = "whole" | number | null;

const movingQuantity = (source: DragSource, to: number): number =>
  source.kind === "total" ? movingGroups(source.groups, to).reduce((sum, group) => sum + group.quantity, 0) : dragQuantity(source);

const outcomeOf = ({ source, target, canModify, lastPrice }: DragView) => judgeDrag({ source, target, canModify, lastPrice, escaped: false });

export function dragVerdict(view: DragView): DragVerdict {
  const outcome = outcomeOf(view);
  if (outcome.kind === "cancel") return "cancel";
  if (outcome.kind === "modify") return "modify";
  return view.target.kind === "ladder" ? "idle" : "blocked";
}

export function dropQuantityAt(view: DragView | null, side: OrderSide, price: number, rowKey: string): number | null {
  if (view === null || view.target.kind !== "cell") return null;
  const { target } = view;
  if (target.side !== side || target.price !== price) return null;
  if (target.rowKey !== undefined && target.rowKey !== rowKey) return null;
  return dragVerdict(view) === "modify" ? movingQuantity(view.source, price) : null;
}

export const dropText = (source: DragSource, resting: number | null, moving: number): string => {
  if (resting !== null) return `${resting.toLocaleString("ko-KR")} → ${(resting + moving).toLocaleString("ko-KR")}`;
  return source.kind === "total" ? moving.toLocaleString("ko-KR") : `+${moving.toLocaleString("ko-KR")}`;
};

export function departureOf(source: DragSource | undefined, side: OrderSide, price: number, resting: number): Departure {
  if (source === undefined || side !== dragSide(source)) return null;
  if (source.kind === "total") return "whole";
  if (stopGroupOf(source) !== null) return null;
  if (source.kind === "chip") return source.group.price === price ? "whole" : null;
  if (source.order.price !== price) return null;
  const remaining = resting - source.order.openQuantity;
  return remaining > 0 ? remaining : "whole";
}

export const isStopDeparting = (view: DragView | null, side: OrderSide, price: number): boolean => {
  if (view === null) return false;
  if (view.source.kind === "total") return view.source.side === side && dragVerdict(view) === "cancel";
  const stop = stopGroupOf(view.source);
  return stop !== null && stop.side === side && stop.price === price;
};

export const isBlockedForStop = (view: DragView | null, side: OrderSide, price: number): boolean =>
  view !== null && stopGroupOf(view.source)?.side === side && !canRestAt(view.source, price, view.lastPrice ?? null);
