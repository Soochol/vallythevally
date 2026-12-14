import type { AccountUpdate } from "../api/generated/contract/AccountUpdate";
import type { Broker } from "../api/generated/contract/Broker";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { BrokerSessionState } from "../api/generated/contract/BrokerSessionState";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";

export type OrdersLink = "closed" | "connecting" | "backoff" | "open" | "no_keys";

export type OrdersEvent =
  | { readonly type: "account"; readonly target: BrokerAccountRef; readonly update: AccountUpdate }
  | { readonly type: "session"; readonly broker: Broker; readonly state: BrokerSessionState };

export interface OrdersTicket {
  readonly url: string;
  readonly ticket: string;
}

export type OrdersTabMessage =
  | { readonly type: "state"; readonly visible: boolean; readonly watches: readonly BrokerAccountRef[] }
  | { readonly type: "ticket"; readonly grant: OrdersTicket | null }
  | { readonly type: "call"; readonly callId: number; readonly call: GatewayCall }
  | { readonly type: "retry" }
  | { readonly type: "bye" };

export type OrdersWorkerMessage =
  | { readonly type: "reply"; readonly callId: number; readonly outcome: GatewayOutcome | null; readonly sent: boolean }
  | { readonly type: "event"; readonly event: OrdersEvent }
  | { readonly type: "need_ticket" }
  | { readonly type: "link"; readonly link: OrdersLink; readonly session: null };

export const targetId = (target: BrokerAccountRef): string => `${target.broker}|${target.brokerAccount}`;

export const TAB_HEARTBEAT_MS = 10_000;
