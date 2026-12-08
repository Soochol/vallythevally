import type { OrderDiagnostic } from "../../api/generated/contract/OrderDiagnostic";
import type { AccountUpdate } from "../../api/generated/contract/AccountUpdate";
import type { BookState } from "../../api/generated/contract/BookState";
import type { BrokerSessionState } from "../../api/generated/contract/BrokerSessionState";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import type { OrderResolvedBy } from "../../api/generated/contract/OrderResolvedBy";
import type { EngineView } from "./orderView";
import type { BrokersState } from "../../api/generated/contract/BrokersState";
import type { FeedVenue } from "../../api/generated/contract/FeedVenue";
import type { ProgramRow } from "../../api/generated/contract/ProgramRow";
import type { TradePrint } from "../../api/generated/contract/TradePrint";

export type EngineMarketData =
  | { readonly type: "trades"; readonly symbol: string; readonly venue: FeedVenue; readonly prints: readonly TradePrint[] }
  | { readonly type: "book"; readonly symbol: string; readonly venue: FeedVenue; readonly state: BookState }
  | { readonly type: "program"; readonly symbol: string; readonly rows: readonly ProgramRow[] }
  | { readonly type: "brokers"; readonly symbol: string; readonly state: BrokersState };

export type EngineKeyView =
  | { readonly type: "issuing" | "ready" | "disabled" | "waiting" | "unsupported" }
  | { readonly type: "blocked"; readonly reason: "token_rejected" | "token_lost" | "in_use_elsewhere"; readonly sinceMs: number };

export type EnginePoolView = { readonly type: "running" } | { readonly type: "ip_registration_needed"; readonly sinceMs: number };

export type EngineAppEvent =
  | { readonly type: "key"; readonly key: string; readonly view: EngineKeyView }
  | { readonly type: "key_account"; readonly key: string; readonly account: string }
  | { readonly type: "seats"; readonly subscribe: readonly (readonly [string, string])[]; readonly release: readonly (readonly [string, string])[]; readonly overflow: readonly string[]; readonly pool: EnginePoolView }
  | { readonly type: "session"; readonly key: string; readonly state: BrokerSessionState };

export type EngineEvent = EngineAppEvent | { readonly type: "market"; readonly key: string; readonly data: readonly EngineMarketData[] } | { readonly type: string };

export type EngineFailStage = "connect" | "await_response" | "read_body";

export type EngineHttpResult =
  | { readonly type: "answered"; readonly status: number; readonly body: string; readonly nextKey?: string }
  | { readonly type: "failed"; readonly stage: EngineFailStage; readonly timedOut: boolean };

export interface EngineHttpHeader {
  readonly name: string;
  readonly value: string;
}

export interface EngineHttpCall {
  readonly id: number;
  readonly broker?: "kiwoom" | "kis";
  readonly method?: "GET" | "POST";
  readonly path: string;
  readonly apiId: string;
  readonly token: string | null;
  readonly headers?: readonly EngineHttpHeader[];
  readonly body: string;
  readonly continueKey?: string;
  readonly orderKey?: string;
}

export type EngineOutput =
  | { readonly type: "http"; readonly value: EngineHttpCall }
  | { readonly type: "ws_open"; readonly value: { readonly key: string; readonly broker?: "kiwoom" | "kis" } }
  | { readonly type: "ws_send"; readonly value: { readonly key: string; readonly text: string } }
  | { readonly type: "ws_close"; readonly value: { readonly key: string } }
  | { readonly type: "event"; readonly value: EngineEvent };

export type EngineAccountQuery =
  | { readonly type: "balance" }
  | { readonly type: "holdings" }
  | { readonly type: "open_orders" }
  | { readonly type: "fills" }
  | { readonly type: "fills_range"; readonly from: string; readonly to: string }
  | { readonly type: "buying_power"; readonly symbol: string; readonly price: number };

export interface EngineAccountTarget {
  readonly broker: string;
  readonly brokerAccount: string;
}

export type EngineOrderWire =
  | { readonly type: "query_account"; readonly request: number; readonly target: EngineAccountTarget; readonly query: EngineAccountQuery }
  | { readonly type: "place_order"; readonly key: string; readonly command: OrderCommand }
  | { readonly type: "set_order_switch"; readonly enabled: boolean; readonly signedAtMs: number }
  | { readonly type: "sync_orders"; readonly orders: readonly { readonly key: string; readonly command: OrderCommand; readonly atMs: number; readonly sendStarted: boolean }[]; readonly claimed: readonly string[]; readonly announce?: boolean };

export type EngineOrderEvent =
  | { readonly type: "order_result"; readonly key: string; readonly outcome: GatewayOutcome }
  | { readonly type: "order_refusal"; readonly key: string; readonly text: string }
  | { readonly type: "order_unresolved"; readonly key: string; readonly command?: OrderCommand }
  | { readonly type: "order_manual"; readonly key: string }
  | { readonly type: "order_diagnostic"; readonly key: string; readonly diagnostic: OrderDiagnostic }
  | { readonly type: "order_outside_engine"; readonly key: string }
  | { readonly type: "order_resolved"; readonly key: string; readonly orderNo: string | null; readonly by: OrderResolvedBy }
  | { readonly type: "order_switch"; readonly enabled: boolean }
  | { readonly type: "account_query_result"; readonly request: number; readonly outcome: GatewayOutcome }
  | { readonly type: "account"; readonly target: EngineAccountTarget; readonly update: AccountUpdate };

export const ORDER_EVENT_TYPES: readonly string[] = ["order_result", "order_refusal", "order_unresolved", "order_manual", "order_diagnostic", "order_outside_engine", "order_resolved", "order_switch", "account_query_result", "account"];

export type DeskEvent =
  | { readonly type: "order_ledger"; readonly ledger: OrderLedgerSnapshot }
  | { readonly type: "order_view"; readonly key: string; readonly view: EngineView }
  | { readonly type: "order_closed"; readonly key: string; readonly result: OrderAuditResult }
  | { readonly type: "order_switch"; readonly enabled: boolean }
  | { readonly type: "account"; readonly target: EngineAccountTarget; readonly update: AccountUpdate };

export type EngineCommandWire =
  | EngineOrderWire
  | { readonly type: "set_host_capabilities"; readonly kis: boolean }
  | { readonly type: "add_key"; readonly id: string; readonly key: { readonly broker: string; readonly label: string; readonly appKey: string; readonly appSecret: string; readonly htsId?: string; readonly accountNo?: string } }
  | { readonly type: "remove_key"; readonly id: string }
  | { readonly type: "set_key_disabled"; readonly id: string; readonly disabled: boolean }
  | { readonly type: "key_in_use_elsewhere"; readonly id: string }
  | { readonly type: "retry_key"; readonly id: string }
  | { readonly type: "want_symbols"; readonly symbols: readonly string[] }
  | { readonly type: "reconnect" };

export type EngineInput =
  | { readonly type: "command"; readonly value: EngineCommandWire }
  | { readonly type: "http"; readonly value: { readonly id: number; readonly result: EngineHttpResult } }
  | { readonly type: "ws_opened"; readonly value: { readonly key: string } }
  | { readonly type: "ws_frame"; readonly value: { readonly key: string; readonly text: string } }
  | { readonly type: "ws_closed"; readonly value: { readonly key: string } }
  | { readonly type: "tick" };

export interface EngineLike {
  step(nowMs: number, input: string): string;
  nextWakeMs(): number | undefined;
}
