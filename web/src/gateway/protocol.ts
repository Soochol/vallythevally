import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { ConnectReply } from "../api/generated/contract/ConnectReply";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayEvent } from "../api/generated/contract/GatewayEvent";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";

export type GatewayLink = "closed" | "connecting" | "backoff" | "open" | "no_keys";

export interface GatewayTicket {
  readonly url: string;
  readonly ticket: string;
}

export type GatewayTabMessage =
  | { readonly type: "state"; readonly visible: boolean; readonly watches: readonly BrokerAccountRef[] }
  | { readonly type: "ticket"; readonly grant: GatewayTicket | null }
  | { readonly type: "call"; readonly callId: number; readonly call: GatewayCall }
  | { readonly type: "retry" }
  | { readonly type: "bye" };

export type GatewayWorkerMessage =
  | { readonly type: "reply"; readonly callId: number; readonly outcome: GatewayOutcome | null; readonly sent: boolean }
  | { readonly type: "event"; readonly event: GatewayEvent }
  | { readonly type: "need_ticket" }
  | { readonly type: "link"; readonly link: GatewayLink; readonly session: ConnectReply | null };

export const targetId = (target: BrokerAccountRef): string => `${target.broker}|${target.brokerAccount}`;

export const TAB_HEARTBEAT_MS = 10_000;
export const TAB_SILENCE_MS = 150_000;
export const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const;
export const NO_KEYS_RETRY_MS = 30_000;
export const TICKET_WAIT_MS = 10_000;
export const UNSENT_CALL_WAIT_MS = 15_000;
export const NOT_CONNECTED_CLOSE = 4404;
