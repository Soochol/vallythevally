import type { Broker } from "../../api/generated/Broker";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { OrdersState } from "../../api/generated/OrdersState";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import { readDirectEnabled } from "../../feed/direct/config";
import { isBrokerAppOnlyHere } from "../../shell";
import { maskedTail } from "../direct-feed/accountNumber";
import { brokerTagAmong } from "../../lib/brokers";

export const ORDER_LOCK_TEXT = "이 계좌는 데스크톱 앱에서 주문할 수 있습니다";

export const webOrderLocked = (broker: Broker): boolean => readDirectEnabled() && isBrokerAppOnlyHere(broker);

export const FALLBACK_NOTICE = "고른 계좌가 꺼져 시세 키 계좌로 돌아갑니다";
export const MANAGE_ACCOUNTS_TEXT = "계좌는 시스템 설정에서 관리합니다";

export interface CurrentAccount {
  readonly keyId: string | null;
  readonly broker: Broker;
  readonly brokerTag: string | null;
  readonly ref: string | null;
  readonly tail: string | null;
  readonly state: OrdersState;
  readonly message: string;
}

export type AccountSettle = "settled" | "settling" | "overdue" | "keepFallback";

export type AccountFallback = "none" | "keepSaved" | "forgetSaved";

export interface OrderAccountChoice {
  readonly accounts: readonly OrdersAccount[];
  readonly current: CurrentAccount | null;
  readonly fallback: AccountFallback;
}

export const isPickable = (account: OrdersAccount): boolean => account.state === "on" && account.accountRef !== null;

const currentOf = (account: OrdersAccount, accounts: readonly OrdersAccount[]): CurrentAccount => ({ keyId: account.keyId, broker: account.broker, brokerTag: brokerTagAmong(account.broker, accounts), ref: account.accountRef, tail: account.accountTail, state: account.state, message: "" });

export function chooseAccount(status: OrdersStatus | undefined, saved: string | null, settle: AccountSettle = "settled"): OrderAccountChoice {
  if (status === undefined) return { accounts: [], current: null, fallback: "none" };
  const accounts = status.accounts;
  const picked = saved === null || settle === "keepFallback" ? undefined : accounts.find((account) => account.accountRef === saved && isPickable(account));
  if (picked) return { accounts, current: currentOf(picked, accounts), fallback: "none" };
  if (saved !== null && settle === "settling") return { accounts, current: null, fallback: "none" };
  const savedFallback: AccountFallback = saved === null ? "none" : settle === "settled" ? "forgetSaved" : "keepSaved";
  const market = accounts.find((account) => account.market);
  if (market) {
    return { accounts, current: { keyId: market.keyId, broker: market.broker, brokerTag: brokerTagAmong(market.broker, accounts), ref: status.accountRef, tail: status.accountTail, state: status.state, message: status.message }, fallback: savedFallback };
  }
  const fallback = accounts.find(isPickable) ?? (accounts.length === 1 ? accounts[0] : undefined);
  if (fallback) {
    const current = currentOf(fallback, accounts);
    return { accounts, current: fallback.state === "on" ? current : { ...current, message: fallback.state === status.state ? status.message : "" }, fallback: savedFallback };
  }
  return { accounts, current: { keyId: null, broker: "kiwoom", brokerTag: null, ref: status.accountRef, tail: status.accountTail, state: status.state, message: status.message }, fallback: savedFallback };
}

export const canPick = (accounts: readonly OrdersAccount[]): boolean => accounts.length > 1;

export const withBrokerTag = (brokerTag: string | null, text: string): string => (brokerTag === null ? text : `${brokerTag} ${text}`);

export const accountNumberText = (brokerTag: string | null, tail: string | null): string => {
  if (tail !== null) return withBrokerTag(brokerTag, maskedTail(tail));
  return withBrokerTag(brokerTag, brokerTag === null ? "계좌 —" : "—");
};

export const optionNumber = (account: OrdersAccount, accounts: readonly OrdersAccount[]): string => (account.accountTail === null ? "계좌 미확인" : accountNumberText(brokerTagAmong(account.broker, accounts), account.accountTail));

export function optionNote(account: OrdersAccount): string | null {
  if (account.state === "account_changed") return "계좌 바뀜";
  if (account.state !== "on") return "주문 꺼짐";
  return account.market ? "시세" : null;
}

export const selectedKeyAlias = (choice: OrderAccountChoice): string | null => choice.accounts.find((account) => account.keyId === choice.current?.keyId)?.alias ?? null;

export function namedAccountText(choice: OrderAccountChoice): string {
  const number = accountNumberText(choice.current?.brokerTag ?? null, choice.current?.tail ?? null);
  const alias = selectedKeyAlias(choice);
  return alias === null ? number : `${alias} ${number}`;
}
