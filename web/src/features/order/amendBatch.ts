import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { formatPrice } from "../../lib/format";
import { SIDE_LABEL } from "./orderRules";
import { isUnanswered, type NotedCommand, type OrderStatus, REJECT_TEXT, RETRY_LABEL } from "./statusText";

export type AmendOutcome =
  | { readonly kind: "accepted"; readonly order: TradingOpenOrder; readonly orderNo: string | null }
  | { readonly kind: "excluded"; readonly order: TradingOpenOrder }
  | { readonly kind: "failed"; readonly order: TradingOpenOrder; readonly reason: string }
  | { readonly kind: "unknown"; readonly order: TradingOpenOrder };

export interface AmendBatchResult {
  readonly outcomes: readonly AmendOutcome[];
  readonly commands: readonly OrderCommand[];
}

export interface AmendBatch {
  readonly side: OrderSide;
  readonly price: number;
  readonly orders: readonly TradingOpenOrder[];
  retry(orderNos: ReadonlySet<string>): void;
}

export interface AmendPorts {
  openOrders(): Promise<readonly TradingOpenOrder[]>;
  amend(order: TradingOpenOrder): Promise<NotedCommand>;
  refusal(): string | null;
  settled(outcome: AmendOutcome, done: number): void;
}

const reasonOf = (command: NotedCommand): string => command.note ?? (command.reason ? REJECT_TEXT[command.reason] : "사유를 알 수 없습니다");

export function outcomeOfCommand(order: TradingOpenOrder, command: NotedCommand): AmendOutcome {
  if (command.state === "accepted") return { kind: "accepted", order, orderNo: command.orderNo };
  if (command.state !== "rejected") return { kind: "unknown", order };
  if (command.reason === "order_not_found") return { kind: "excluded", order };
  return { kind: "failed", order, reason: reasonOf(command) };
}

export const OPEN_ORDERS_UNREAD_TEXT = "미체결 목록을 불러오지 못했습니다";

export async function runAmendBatch(batch: Pick<AmendBatch, "side" | "price" | "orders">, code: string, ports: AmendPorts): Promise<AmendBatchResult> {
  const listed = await ports.openOrders().catch(() => null);
  if (listed === null) {
    const unsent: AmendOutcome[] = batch.orders.map((order) => ({ kind: "failed", order, reason: OPEN_ORDERS_UNREAD_TEXT }));
    unsent.forEach((outcome, index) => ports.settled(outcome, index + 1));
    return { outcomes: unsent, commands: [] };
  }
  const fresh = new Map(listed.map((order) => [order.orderNo, order]));
  const outcomes: AmendOutcome[] = [];
  const commands: OrderCommand[] = [];
  const attempt = async (planned: TradingOpenOrder): Promise<AmendOutcome> => {
    const order = fresh.get(planned.orderNo);
    if (!order || order.code !== code || order.side !== batch.side || order.price === batch.price || !(order.openQuantity > 0)) return { kind: "excluded", order: planned };
    const refusal = ports.refusal();
    if (refusal !== null) return { kind: "failed", order, reason: refusal };
    try {
      const command = await ports.amend(order);
      commands.push(command);
      return outcomeOfCommand(order, command);
    } catch (error) {
      if (isUnanswered(error)) return { kind: "unknown", order };
      return { kind: "failed", order, reason: error instanceof Error ? error.message : "사유를 알 수 없습니다" };
    }
  };
  for (const planned of batch.orders) {
    const outcome = await attempt(planned);
    outcomes.push(outcome);
    ports.settled(outcome, outcomes.length);
  }
  return { outcomes, commands };
}

const priceText = (price: number): string => formatPrice(price, false);

export const statusOfAmendingAll = ({ side, price, orders }: Pick<AmendBatch, "side" | "price" | "orders">, done: number): OrderStatus =>
  ({ tone: "info", text: `정정 중 · ${SIDE_LABEL[side]} ${orders.length}건 → ${priceText(price)} (${done}/${orders.length})` });

const stayingAt = (failed: readonly { readonly order: TradingOpenOrder }[]): string => {
  const prices = new Set(failed.map((outcome) => outcome.order.price));
  return prices.size === 1 ? priceText([...prices][0]!) : "원래 가격";
};

const sharedReason = (failed: readonly { readonly reason: string }[]): string => {
  const reasons = new Set(failed.map((outcome) => outcome.reason));
  return reasons.size === 1 ? ` · ${[...reasons][0]}` : "";
};

export function statusOfAmendBatch(batch: AmendBatch, { outcomes }: AmendBatchResult): OrderStatus {
  const accepted = outcomes.filter((outcome) => outcome.kind === "accepted").length;
  const excluded = outcomes.filter((outcome) => outcome.kind === "excluded").length;
  const unknown = outcomes.filter((outcome) => outcome.kind === "unknown").length;
  const failed = outcomes.filter((outcome) => outcome.kind === "failed");
  const nothingMoved = failed.length > 0 && failed.length === outcomes.length;
  const parts = nothingMoved
    ? [`정정되지 않았습니다 · 주문은 ${stayingAt(failed)}에 그대로 있습니다${sharedReason(failed)}`]
    : [
      ...(accepted > 0 ? [`${SIDE_LABEL[batch.side]} ${accepted}건 정정 접수 → ${priceText(batch.price)}`] : []),
      ...(excluded > 0 ? [`${excluded}건은 그사이 체결되어 제외`] : []),
      ...(failed.length > 0 ? [`${failed.length}건 실패(${stayingAt(failed)}에 그대로)${sharedReason(failed)}`] : []),
      ...(unknown > 0 ? [`${unknown}건은 결과를 확인하지 못해 미체결 목록을 다시 불러왔습니다`] : []),
    ];
  const text = parts.join(" · ");
  if (failed.length === 0) return { tone: excluded + unknown > 0 ? "warn" : "ok", text };
  let used = false;
  const run = () => {
    if (used) return;
    used = true;
    batch.retry(new Set(failed.map((outcome) => outcome.order.orderNo)));
  };
  return { tone: "error", text, action: { label: nothingMoved ? RETRY_LABEL : `${failed.length}건 ${RETRY_LABEL}`, run } };
}
