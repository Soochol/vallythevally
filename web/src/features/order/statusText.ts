import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderType } from "../../api/generated/OrderType";
import type { NotedCommand } from "../../orders/order/notedCommand";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderRejectReason } from "../../api/generated/OrderRejectReason";
import { ApiRequestError } from "../../api/http";
import { OrderNotSent } from "../../orders/notSent";
import { formatPrice } from "../../lib/format";
import { SIDE_LABEL } from "../../lib/orderSide";
import { afterHoursName } from "./afterHoursOrder";
import type { CancelPlan } from "./orderRules";
import type { OrderFillReport } from "../../stores/orderSound";
import { AMEND_CANCEL_UNKNOWN_TEXT, ORDER_UNSENT_TEXT, UNRESOLVED_BAND_TEXT } from "./unresolvedText";
import type { PendingState } from "./pendingWrites";

export const MARGIN_SETTLEMENT_TEXT = "결제일(D+2)까지 입금";

export const MOCK_KRX_ONLY_TEXT = "모의투자는 KRX 주문만 됩니다";

export const REPLAY_LOCKED_TEXT = "호가 복기를 해제해야 주문이 들어갑니다";
export const REPLAY_ORDER_TITLE = "당시 미체결 주문";
export const REPLAY_UNLOCK_LABEL = "실시간 복귀";
export const UNSUPPORTED_TEXT = "이 계좌는 정정할 수 없습니다";

export const statusOfReplayLocked = (onUnlock: () => void): OrderStatus => ({
  tone: "error",
  text: REPLAY_LOCKED_TEXT,
  action: { label: REPLAY_UNLOCK_LABEL, run: onUnlock },
});

export const REJECT_TEXT: Readonly<Record<OrderRejectReason, string>> = {
  orders_off: "주문 사용이 꺼져 있습니다",
  not_connected: "연결되지 않았습니다",
  auth_blocked: "인증이 막혀 있습니다",
  account_changed: "주문을 켠 뒤 계좌가 바뀌었습니다",
  unknown_pending: UNRESOLVED_BAND_TEXT,
  invalid_order: "주문 내용이 올바르지 않습니다",
  unknown_symbol: "알 수 없는 종목입니다",
  high_value_unconfirmed: "1억원 이상 주문은 확인이 필요합니다",
  over_single_order_cap: "1회 주문 상한을 넘습니다",
  off_tick: "호가 단위에 맞지 않는 가격입니다",
  out_of_limit: "상·하한가 범위를 벗어난 가격입니다",
  limits_unavailable: "상·하한가를 확인하지 못했습니다",
  sell_over_sellable: "매도 가능 수량을 넘습니다",
  buy_over_buying_power: "매수 가능 금액을 넘습니다",
  nxt_unavailable: "NXT에서 거래되지 않는 종목입니다",
  mock_krx_only: MOCK_KRX_ONLY_TEXT,
  order_not_found: "정정·취소할 주문을 찾지 못했습니다",
  not_sent: "주문을 보내지 못했습니다",
  kiwoom_rejected: "주문이 받아들여지지 않았습니다",
  kiwoom_unavailable: "주문 연결이 응답하지 않습니다",
};

export type StatusTone = "info" | "ok" | "error" | "warn";

export interface OrderStatus {
  readonly tone: StatusTone;
  readonly text: string;
  readonly undoOrderNo?: string;
  readonly unknown?: boolean;
  readonly fades?: boolean;
  readonly action?: { readonly label: string; readonly run: () => void };
  readonly coversFillsOf?: readonly string[];
}

const describe = (command: OrderCommand): string => {
  const price = command.price !== null ? `${formatPrice(command.price, false)}원` : null;
  const quantity = command.quantity !== null ? command.quantity.toLocaleString("ko-KR") : null;
  const side = command.kind === "buy" || command.kind === "sell" ? SIDE_LABEL[command.kind] : command.kind === "modify" ? "정정" : "취소";
  const figures = [quantity, price].filter((figure) => figure !== null).join(" · ");
  return figures === "" ? side : `${side} ${figures}`;
};

export function statusOfCommand(command: NotedCommand): OrderStatus {
  switch (command.state) {
    case "accepted": {
      const undoOrderNo = command.kind === "buy" || command.kind === "sell" ? command.orderNo ?? undefined : undefined;
      if (command.note !== undefined) return { tone: "warn", text: command.note, undoOrderNo };
      return { tone: "ok", text: `접수 · ${describe(command)}`, undoOrderNo };
    }
    case "rejected":
      return { tone: "error", text: `거절 · ${command.note ?? (command.reason ? REJECT_TEXT[command.reason] : "사유를 알 수 없습니다")}` };
    case "unknown":
      return { tone: "warn", text: "결과를 확인하지 못했습니다", unknown: true };
    default:
      return { tone: "info", text: `줄 서는 중 · ${describe(command)}` };
  }
}

export const statusOfFill = (report: OrderFillReport): OrderStatus => ({
  tone: "ok",
  text: `체결 · ${SIDE_LABEL[report.side]} ${report.filledQuantity.toLocaleString("ko-KR")}${report.price > 0 ? ` · ${formatPrice(report.price, false)}원` : ""}${report.remaining > 0 ? ` · 남음 ${report.remaining.toLocaleString("ko-KR")}` : ""}`,
});

export function withMargin(status: OrderStatus, margin: number): OrderStatus {
  if (margin <= 0 || status.tone !== "ok") return status;
  return { ...status, tone: "warn", fades: true, text: `${status.text} · 미수 약 ${margin.toLocaleString("ko-KR")}원, ${MARGIN_SETTLEMENT_TEXT}` };
}

export const PENDING_TEXT: Readonly<Record<PendingState, string>> = { sending: "보내는 중", canceling: "취소 중", modifying: "정정 중" };

export const PENDING_CHIP_TEXT: Readonly<Record<PendingState, string>> = { sending: "보냄…", canceling: "취소…", modifying: "정정…" };

export const STALE_BOOK_TEXT = "호가가 멈춰 주문을 보내지 않았습니다";
export const IP_UNREGISTERED_TEXT = "IP가 등록되지 않아 주문할 수 없습니다";

export const RETRY_LABEL = "다시 보내기";

export const CANCEL_REFUSAL: Readonly<Record<Exclude<CancelPlan["kind"], "ready">, OrderStatus>> = {
  empty: { tone: "info", text: "취소할 주문이 없습니다", fades: true },
};

const won = (price: number): string => `${formatPrice(price, false)}원`;

const priceOrTypeText = (price: number, orderType: OrderType): string =>
  orderType === "market" ? "시장가" : orderType === "best_limit" ? "최유리" : won(price);

export const statusOfSending = (side: OrderSide, quantity: number, price: number, orderType: OrderType = "limit"): OrderStatus =>
  ({ tone: "info", text: `${PENDING_TEXT.sending} · ${SIDE_LABEL[side]} ${quantity.toLocaleString("ko-KR")} · ${priceOrTypeText(price, orderType)}` });

export const statusOfSendingStop = (side: OrderSide, quantity: number, reached: string): OrderStatus =>
  ({ tone: "info", text: `${PENDING_TEXT.sending} · ${SIDE_LABEL[side]} ${quantity.toLocaleString("ko-KR")} · ${reached}` });

export const statusOfSendingAfterHours = (side: OrderSide, quantity: number, session: AfterHoursSession): OrderStatus =>
  ({ tone: "info", text: `${PENDING_TEXT.sending} · ${SIDE_LABEL[side]} ${quantity.toLocaleString("ko-KR")} · ${afterHoursName(session)}` });

export const statusOfCanceling = (target?: { readonly side: OrderSide; readonly price: number }): OrderStatus =>
  ({ tone: "info", text: target ? `${PENDING_TEXT.canceling} · ${SIDE_LABEL[target.side]} ${won(target.price)}` : PENDING_TEXT.canceling });

export const statusOfCancelProgress = (done: number, total: number): OrderStatus =>
  ({ tone: "info", text: `${PENDING_TEXT.canceling} ${done}/${total}` });

export interface SweepTally {
  readonly done: number;
  readonly total: number;
  readonly cancelled: number;
  readonly gone: number;
  readonly filled: number;
  readonly unsent: number;
  readonly unknownPlaces: number;
  readonly unknownCancels: number;
  readonly refusal: OrderStatus | null;
  readonly retry: OrderStatus["action"] | null;
}

export function statusOfCancelSweep(tally: SweepTally): OrderStatus {
  if (tally.done < tally.total) return statusOfCancelProgress(tally.done, tally.total);
  const accepted = tally.cancelled > 0 ? ` (접수 ${tally.cancelled}건)` : "";
  const retry = tally.retry === null ? {} : { action: tally.retry };
  if (tally.unknownPlaces > 0) return { tone: "warn", unknown: true, text: `결과를 모르는 주문 ${tally.unknownPlaces}건은 취소하지 못했습니다${accepted}`, ...retry };
  if (tally.unknownCancels > 0) return { tone: "warn", text: `${AMEND_CANCEL_UNKNOWN_TEXT}${accepted}`, ...retry };
  if (tally.refusal !== null) return { ...tally.refusal, ...retry };
  const finished = tally.gone + tally.filled;
  const finishedText = tally.gone > 0 ? "이미 체결·취소" : "이미 체결";
  const unsent = tally.unsent > 0 ? `보내지 않음 · ${tally.unsent}건` : null;
  if (tally.cancelled > 0) {
    const done = finished > 0 ? `취소 접수 · ${tally.cancelled}건 (${finished}건은 ${finishedText})` : `취소 접수 · ${tally.cancelled}건`;
    return { tone: "ok", text: [done, unsent].filter((part) => part !== null).join(" · ") };
  }
  if (unsent !== null) return { tone: "info", text: unsent };
  if (finished > 0) return { tone: "info", text: tally.gone > 0 ? `이미 체결·취소된 주문 · ${finished}건` : `이미 체결됨 · ${finished}건` };
  return { tone: "info", text: "취소할 주문이 없습니다", fades: true };
}

export const statusOfModifying = (from: number, to: number): OrderStatus =>
  ({ tone: "info", text: `${PENDING_TEXT.modifying} · ${won(from)} → ${won(to)}` });

export const isUnanswered = (error: unknown): boolean =>
  !(error instanceof OrderNotSent) && (!(error instanceof ApiRequestError) || error.code === "network" || error.code === "internal");

export const retryLabelOf = (account: string | null): string => (account === null ? RETRY_LABEL : `${RETRY_LABEL} · ${account}`);

function retryableFailure(text: string, retry: (() => void) | undefined, account: string | null): OrderStatus {
  if (!retry) return { tone: "error", text };
  let used = false;
  const run = () => {
    if (used) return;
    used = true;
    retry();
  };
  return { tone: "error", text, action: { label: retryLabelOf(account), run } };
}

export function statusOfFailure(error: unknown, retry?: () => void, account: string | null = null): OrderStatus {
  if (error instanceof OrderNotSent) return retryableFailure(ORDER_UNSENT_TEXT, retry, account);
  if (!(error instanceof ApiRequestError) || isUnanswered(error)) return retryableFailure("서버의 답을 받지 못했습니다. 다시 보내면 같은 명령으로 보냅니다", retry, account);
  return { tone: "error", text: `거절 · ${error.message}` };
}
