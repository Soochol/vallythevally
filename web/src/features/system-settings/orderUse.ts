import type { Broker } from "../../api/generated/contract/Broker";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { OrdersState } from "../../api/generated/OrdersState";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import { maskedTail } from "../direct-feed/accountNumber";

export const NO_ACCOUNT_TEXT = "켤 때 확인";
export const REMOVE_ORDERS_NOTE = "주문 사용이 꺼지고, 이 계좌를 고른 호가주문창은 시세 공급원 계좌로 돌아갑니다";

export function enableTail(broker: Broker, serverTail: string | null, typedTail: string): string | null {
  if (broker === "kiwoom") return serverTail;
  return /^\d{2}$/.test(typedTail) ? typedTail : null;
}

export const canConfirmEnable = (broker: Broker, accountConfirmed: boolean, typedTail: string): boolean => (broker === "kiwoom" ? accountConfirmed : enableTail(broker, null, typedTail) !== null);

export const accountNumberOf = (tail: string | null): string => (tail === null ? NO_ACCOUNT_TEXT : maskedTail(tail));

export function orderMarkOf(state: OrdersState): { readonly text: string; readonly tone: "on" | "off" | "warn" } {
  switch (state) {
    case "on":
      return { text: "주문 켜짐", tone: "on" };
    case "account_changed":
      return { text: "계좌 바뀜", tone: "warn" };
    case "off":
    case "file_unusable":
      return { text: "주문 꺼짐", tone: "off" };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

export const orderCanTurnOn = (state: OrdersState): boolean => state === "off" || state === "account_changed";
export const orderCanTurnOff = (state: OrdersState): boolean => state === "on" || state === "account_changed";
export const orderSwitchOn = (state: OrdersState): boolean => state === "on";
export const orderInUse = (account: OrdersAccount | undefined): boolean => account !== undefined && orderCanTurnOff(account.state);

export function mergeOrdersStatus(old: OrdersStatus | undefined, result: OrdersStatus, market: boolean): OrdersStatus {
  return old === undefined || market ? result : { ...old, accounts: result.accounts };
}

export function orderStateSentence(state: OrdersState, mock: boolean): string {
  switch (state) {
    case "on":
      return mock ? "켜짐 · 호가주문 창에서 누른 주문이 이 모의투자 계좌로 나갑니다" : "켜짐 · 호가주문 창에서 누른 주문이 이 계좌로 실제 체결됩니다";
    case "off":
      return "꺼짐 · 이 계좌로 주문이 나가지 않습니다";
    case "account_changed":
      return "계좌가 바뀌었습니다 · 끄거나 계좌를 다시 확인해 켜세요";
    case "file_unusable":
      return "꺼짐 · 주문 설정을 읽을 수 없어 지금은 켤 수 없습니다";
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

export const enableWarning = (mock: boolean): string => (mock ? "켜면 호가주문 창에서 누른 주문이 이 모의투자 계좌로 나갑니다. 실제 체결은 아닙니다" : "켜면 호가주문 창에서 누른 주문이 이 계좌로 실제 체결됩니다");
