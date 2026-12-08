import type { OrderSide } from "../../api/generated/OrderSide";
import { formatPrice } from "../../lib/format";
import { dragOrderCount, dragQuantity, dragSide, type DragSource, type DragTarget, judgeDrag, SIDE_LABEL } from "./orderRules";

export interface DragView {
  readonly source: DragSource;
  readonly target: DragTarget;
  readonly canModify: boolean;
}

export interface BestQuotes {
  readonly ask: number | null;
  readonly bid: number | null;
}

export type DragVerdict = "idle" | "modify" | "cancel" | "blocked";

export type PillTone = "idle" | "modify" | "marketable" | "cancel" | "stay";

export interface DragPill {
  readonly tone: PillTone;
  readonly title: string;
  readonly detail: string | null;
}

export type Departure = "whole" | number | null;

export const STAY_TEXT = "여기서 놓으면 그만둡니다";
export const WRONG_SIDE_DETAIL = "놓으면 아무 일도 없습니다";
export const UNSUPPORTED_TEXT = "이 계좌는 정정할 수 없습니다";
export const UNSUPPORTED_DETAIL = "밖에 놓으면 취소";
export const MARKETABLE_TEXT = "바로 체결될 수 있는 가격";

export const opensDropCells = (view: Pick<DragView, "source" | "canModify">): boolean => view.canModify && view.source.kind !== "total";

const outcomeOf = ({ source, target }: DragView) => judgeDrag({ source, target, escaped: false });

export function dragVerdict(view: DragView): DragVerdict {
  const outcome = outcomeOf(view);
  if (outcome.kind === "cancel") return "cancel";
  if (outcome.kind === "modify") return view.canModify ? "modify" : "blocked";
  return view.target.kind === "ladder" ? "idle" : "blocked";
}

export function dropQuantityAt(view: DragView | null, side: OrderSide, price: number, rowKey: string): number | null {
  if (view === null || view.target.kind !== "cell") return null;
  const { target } = view;
  if (target.side !== side || target.price !== price) return null;
  if (target.rowKey !== undefined && target.rowKey !== rowKey) return null;
  return dragVerdict(view) === "modify" ? dragQuantity(view.source) : null;
}

export const dropText = (source: DragSource, resting: number | null, moving: number): string => {
  if (resting !== null) return `${resting.toLocaleString("ko-KR")} → ${(resting + moving).toLocaleString("ko-KR")}`;
  return source.kind === "total" ? moving.toLocaleString("ko-KR") : `+${moving.toLocaleString("ko-KR")}`;
};

export function departureOf(source: DragSource | undefined, side: OrderSide, price: number, resting: number): Departure {
  if (source === undefined || side !== dragSide(source)) return null;
  if (source.kind === "total") return "whole";
  if (source.kind === "chip") return source.group.price === price ? "whole" : null;
  if (source.order.price !== price) return null;
  const remaining = resting - source.order.openQuantity;
  return remaining > 0 ? remaining : "whole";
}

const shares = (quantity: number): string => `${quantity.toLocaleString("ko-KR")}주`;
const priceText = (price: number): string => formatPrice(price, false);

const sourcePrice = (source: DragSource): number | null =>
  source.kind === "chip" ? source.group.price : source.kind === "order" ? source.order.price : null;

const sourceText = (source: DragSource): string => {
  const side = SIDE_LABEL[dragSide(source)];
  const count = dragOrderCount(source);
  const quantity = shares(dragQuantity(source));
  return source.kind === "total" || count > 1 ? `${side} ${count}건 · ${quantity}` : `${side} ${quantity}`;
};

function cancelPill(source: DragSource): DragPill {
  const count = dragOrderCount(source);
  const quantity = shares(dragQuantity(source));
  const price = sourcePrice(source);
  if (price === null) return { tone: "cancel", title: `놓으면 ${SIDE_LABEL[dragSide(source)]} ${count}건 모두 취소`, detail: quantity };
  return { tone: "cancel", title: `놓으면 ${count}건 취소`, detail: `${SIDE_LABEL[dragSide(source)]} ${quantity} · ${priceText(price)}` };
}

const marketable = (side: OrderSide, price: number, best: BestQuotes): boolean =>
  side === "buy" ? best.ask !== null && price >= best.ask : best.bid !== null && price <= best.bid;

function idlePill(view: DragView): DragPill {
  if (!view.canModify) return { tone: "stay", title: UNSUPPORTED_TEXT, detail: UNSUPPORTED_DETAIL };
  const hint = opensDropCells(view) ? "같은 쪽 칸에 놓으면 정정" : "밖에 놓으면 취소";
  return { tone: "idle", title: sourceText(view.source), detail: `${hint} · Esc 그만두기` };
}

export function dragPill(view: DragView, best: BestQuotes): DragPill {
  const { source, target } = view;
  const outcome = outcomeOf(view);
  if (outcome.kind === "cancel") return cancelPill(source);
  if (target.kind === "ladder") return idlePill(view);
  if (target.kind === "cell" && !view.canModify) return { tone: "stay", title: UNSUPPORTED_TEXT, detail: UNSUPPORTED_DETAIL };
  if (target.kind === "cell" && target.side !== dragSide(source)) return { tone: "stay", title: `${SIDE_LABEL[target.side]} 칸에는 놓을 수 없습니다`, detail: WRONG_SIDE_DETAIL };
  if (outcome.kind !== "modify") return { tone: "stay", title: STAY_TEXT, detail: null };
  const title = `${dragOrderCount(source)}건 정정 → ${priceText(outcome.price)}`;
  if (marketable(dragSide(source), outcome.price, best)) return { tone: "marketable", title, detail: MARKETABLE_TEXT };
  return { tone: "modify", title, detail: `${SIDE_LABEL[dragSide(source)]} ${shares(dragQuantity(source))}` };
}
