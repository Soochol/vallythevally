import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { formatPrice } from "../../lib/format";
import type { Settlement } from "./commandLedger";
import { SIDE_LABEL } from "../../lib/orderSide";
import type { NotedCommand } from "../../orders/order/notedCommand";
import { isUnanswered, type OrderStatus, REJECT_TEXT, RETRY_LABEL } from "./statusText";

export type Exclusion = "filled" | "withdrawn" | "unlisted" | "unconfirmed" | "at_target" | "sending";

export type AmendOutcome =
  | { readonly kind: "accepted"; readonly order: TradingOpenOrder; readonly orderNo: string | null }
  | { readonly kind: "excluded"; readonly order: TradingOpenOrder; readonly why: Exclusion }
  | { readonly kind: "failed"; readonly order: TradingOpenOrder; readonly reason: string }
  | { readonly kind: "unknown"; readonly order: TradingOpenOrder; readonly unansweredId: string | null };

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

export interface AmendClaim {
  readonly commandId: string;
  settle(settlement: Settlement): void;
}

export interface AmendResend {
  readonly label: string;
  run(orders: readonly TradingOpenOrder[]): void;
}

export interface AmendPorts {
  openOrders(): Promise<readonly TradingOpenOrder[]>;
  executions(): Promise<readonly TradingExecution[]>;
  awaitsAnswer(order: TradingOpenOrder): boolean;
  claim(order: TradingOpenOrder): AmendClaim | null;
  amend(order: TradingOpenOrder, commandId: string): Promise<NotedCommand>;
  refusal(): string | null;
  settled(outcome: AmendOutcome, done: number): void;
}

const reasonOf = (command: NotedCommand): string => command.note ?? (command.reason ? REJECT_TEXT[command.reason] : "사유를 알 수 없습니다");

export function outcomeOfCommand(order: TradingOpenOrder, command: NotedCommand): AmendOutcome {
  if (command.state === "accepted") return { kind: "accepted", order, orderNo: command.orderNo };
  if (command.state !== "rejected") return { kind: "unknown", order, unansweredId: null };
  if (command.reason === "order_not_found") return { kind: "excluded", order, why: "unlisted" };
  return { kind: "failed", order, reason: reasonOf(command) };
}

export const OPEN_ORDERS_UNREAD_TEXT = "미체결 목록을 불러오지 못했습니다";

const filledQuantity = (executions: readonly TradingExecution[], orderNo: string): number =>
  executions.reduce((sum, execution) => (execution.orderNo === orderNo ? sum + execution.quantity : sum), 0);

async function explainUnlisted(outcomes: readonly AmendOutcome[], ports: AmendPorts): Promise<readonly AmendOutcome[]> {
  const unlisted = (outcome: AmendOutcome): boolean => outcome.kind === "excluded" && outcome.why === "unlisted";
  if (!outcomes.some(unlisted)) return outcomes;
  const executions = await ports.executions().catch(() => null);
  if (executions === null) return outcomes;
  return outcomes.map((outcome) => {
    if (outcome.kind !== "excluded" || outcome.why !== "unlisted") return outcome;
    const filled = filledQuantity(executions, outcome.order.orderNo);
    if (filled === 0) return { ...outcome, why: "withdrawn" };
    return filled >= outcome.order.quantity ? { ...outcome, why: "filled" } : outcome;
  });
}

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
    const found = fresh.get(planned.orderNo);
    const live = found && found.code === code && found.side === batch.side && found.openQuantity > 0 ? found : null;
    const resending = ports.awaitsAnswer(planned);
    if (live === null && !resending) return { kind: "excluded", order: planned, why: "unlisted" };
    if (live?.price === batch.price) return { kind: "excluded", order: planned, why: "at_target" };
    const order = live ?? planned;
    const refusal = ports.refusal();
    if (refusal !== null) return { kind: "failed", order, reason: refusal };
    const claim = ports.claim(order);
    if (claim === null) return { kind: "excluded", order, why: "sending" };
    try {
      const command = await ports.amend(order, claim.commandId);
      claim.settle("answered");
      commands.push(command);
      const outcome = outcomeOfCommand(order, command);
      return resending && outcome.kind === "excluded" ? { ...outcome, why: "unconfirmed" } : outcome;
    } catch (error) {
      const unanswered = isUnanswered(error);
      claim.settle(unanswered ? "unanswered" : "answered");
      if (unanswered) return { kind: "unknown", order, unansweredId: claim.commandId };
      return { kind: "failed", order, reason: error instanceof Error ? error.message : "사유를 알 수 없습니다" };
    }
  };
  for (const planned of batch.orders) {
    const outcome = await attempt(planned);
    outcomes.push(outcome);
    ports.settled(outcome, outcomes.length);
  }
  return { outcomes: await explainUnlisted(outcomes, ports), commands };
}

export const unansweredIdOf = ({ outcomes }: AmendBatchResult): string | null => {
  for (const outcome of outcomes) if (outcome.kind === "unknown" && outcome.unansweredId !== null) return outcome.unansweredId;
  return null;
};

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

const EXCLUSION_TEXT: Readonly<Record<Exclusion, (price: string) => string>> = {
  filled: () => "그사이 체결되어",
  withdrawn: () => "다른 곳에서 취소·정정되어",
  unlisted: () => "미체결 목록에 없어",
  unconfirmed: () => "앞서 보낸 정정이 반영됐을 수 있어",
  at_target: (price) => `이미 ${price} 가격이라`,
  sending: () => "이미 보내는 중이라",
};

const exclusionParts = (outcomes: readonly AmendOutcome[], price: number): string[] =>
  (Object.keys(EXCLUSION_TEXT) as Exclusion[]).flatMap((why) => {
    const count = outcomes.filter((outcome) => outcome.kind === "excluded" && outcome.why === why).length;
    return count > 0 ? [`${count}건은 ${EXCLUSION_TEXT[why](priceText(price))} 제외`] : [];
  });

const once = (action: () => void): (() => void) => {
  let used = false;
  return () => {
    if (used) return;
    used = true;
    action();
  };
};

export function statusOfAmendBatch(batch: AmendBatch, { outcomes }: AmendBatchResult, resend?: AmendResend): OrderStatus {
  const accepted = outcomes.filter((outcome) => outcome.kind === "accepted").length;
  const excluded = outcomes.filter((outcome) => outcome.kind === "excluded").length;
  const unanswered = outcomes.filter((outcome) => outcome.kind === "unknown" && outcome.unansweredId !== null);
  const unknown = outcomes.filter((outcome) => outcome.kind === "unknown").length - unanswered.length;
  const failed = outcomes.filter((outcome) => outcome.kind === "failed");
  const nothingMoved = failed.length > 0 && failed.length === outcomes.length;
  const parts = nothingMoved
    ? [`정정되지 않았습니다 · 주문은 ${stayingAt(failed)}에 그대로 있습니다${sharedReason(failed)}`]
    : [
      ...(accepted > 0 ? [`${SIDE_LABEL[batch.side]} ${accepted}건 정정 접수 → ${priceText(batch.price)}`] : []),
      ...exclusionParts(outcomes, batch.price),
      ...(failed.length > 0 ? [`${failed.length}건 실패(${stayingAt(failed)}에 그대로)${sharedReason(failed)}`] : []),
      ...(unknown > 0 ? [`${unknown}건은 결과를 확인하지 못해 미체결 목록을 다시 불러왔습니다`] : []),
      ...(unanswered.length > 0 ? [`${unanswered.length}건은 서버의 답을 받지 못했습니다. 다시 보내면 같은 명령으로 보냅니다`] : []),
    ];
  const text = parts.join(" · ");
  const filled = outcomes.flatMap((outcome) => (outcome.kind === "excluded" && outcome.why === "filled" ? [outcome.order.orderNo] : []));
  const covered = filled.length > 0 ? { coversFillsOf: filled } : {};
  if (unanswered.length > 0 && resend) {
    const orders = [...unanswered, ...failed].map((outcome) => outcome.order);
    return { tone: "error", text, action: { label: resend.label, run: once(() => resend.run(orders)) }, ...covered };
  }
  if (failed.length === 0) return { tone: excluded + unknown + unanswered.length > 0 ? "warn" : "ok", text, ...covered };
  const run = once(() => batch.retry(new Set(failed.map((outcome) => outcome.order.orderNo))));
  return { tone: "error", text, action: { label: nothingMoved ? RETRY_LABEL : `${failed.length}건 ${RETRY_LABEL}`, run }, ...covered };
}
