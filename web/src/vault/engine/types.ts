import type { EngineMarketQuery, EngineMarketQueryError, EngineMarketQueryOutcome } from "../../api/directMarketRoute";
import type { OrderDiagnostic } from "../../api/generated/contract/OrderDiagnostic";
import type { AccountUpdate } from "../../api/generated/contract/AccountUpdate";
import type { AfterHoursState } from "../../api/generated/contract/AfterHoursState";
import type { BookState } from "../../api/generated/contract/BookState";
import type { Broker } from "../../api/generated/contract/Broker";
import type { BrokerSessionState } from "../../api/generated/contract/BrokerSessionState";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import type { OrderResolvedBy } from "../../api/generated/contract/OrderResolvedBy";
import type { EngineView } from "./orderView";
import type { BrokersState } from "../../api/generated/contract/BrokersState";
import type { FeedVenue } from "../../api/generated/contract/FeedVenue";
import type { IndexState } from "../../api/generated/contract/IndexState";
import type { ProgramRow } from "../../api/generated/contract/ProgramRow";
import type { QuoteState } from "../../api/generated/contract/QuoteState";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import type { VenueBookWant } from "../protocol";

export type EngineMarketData =
  | { readonly type: "trades"; readonly symbol: string; readonly venue: FeedVenue; readonly prints: readonly TradePrint[] }
  | { readonly type: "book"; readonly symbol: string; readonly venue: FeedVenue; readonly state: BookState }
  | { readonly type: "quote"; readonly symbol: string; readonly venue: FeedVenue; readonly state: QuoteState }
  | { readonly type: "index"; readonly symbol: string; readonly state: IndexState }
  | { readonly type: "program"; readonly symbol: string; readonly rows: readonly ProgramRow[] }
  | { readonly type: "brokers"; readonly symbol: string; readonly state: BrokersState }
  | { readonly type: "after_hours"; readonly symbol: string; readonly state: AfterHoursState };

export type EngineKeyView =
  | { readonly type: "issuing" | "ready" | "disabled" | "waiting" | "unsupported" }
  | { readonly type: "blocked"; readonly reason: "token_rejected" | "token_lost" | "in_use_elsewhere" | "ip_blocked"; readonly sinceMs: number };

export type EnginePoolView = { readonly type: "running" } | { readonly type: "ip_registration_needed"; readonly sinceMs: number };

export type EngineAppEvent =
  | { readonly type: "key"; readonly key: string; readonly view: EngineKeyView }
  | { readonly type: "key_account"; readonly key: string; readonly account: string }
  | { readonly type: "seats"; readonly subscribe: readonly (readonly [string, string])[]; readonly release: readonly (readonly [string, string])[]; readonly overflow: readonly string[]; readonly pool: EnginePoolView }
  | { readonly type: "session"; readonly key: string; readonly state: BrokerSessionState };

export type EngineEvent = EngineAppEvent | { readonly type: string };

export type EngineFailStage = "connect" | "await_response" | "read_body";

export type EngineHttpResult =
  | { readonly type: "answered"; readonly status: number; readonly body: string; readonly nextKey?: string; readonly continuesWithoutKey?: boolean }
  | { readonly type: "failed"; readonly stage: EngineFailStage; readonly timedOut: boolean };

export interface EngineHttpHeader {
  readonly name: string;
  readonly value: string;
}

export interface EngineHttpCall {
  readonly id: number;
  readonly broker?: Broker;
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
  | { readonly type: "ws_open"; readonly value: { readonly key: string; readonly broker?: Broker; readonly token?: string } }
  | { readonly type: "ws_send"; readonly value: { readonly key: string; readonly text: string } }
  | { readonly type: "ws_close"; readonly value: { readonly key: string } }
  | { readonly type: "event"; readonly value: EngineEvent };

export type EngineAccountQuery =
  | { readonly type: "balance" }
  | { readonly type: "holdings" }
  | { readonly type: "open_orders" }
  | { readonly type: "fills" }
  | { readonly type: "funds" }
  | { readonly type: "fills_range"; readonly from: string; readonly to: string }
  | { readonly type: "order_events"; readonly day: string }
  | { readonly type: "buying_power"; readonly symbol: string; readonly price: number }
  | { readonly type: "credit_buying_power"; readonly symbol: string; readonly price: number };

export interface EngineAccountTarget {
  readonly broker: string;
  readonly brokerAccount: string;
}

export type EngineOrderWire =
  | { readonly type: "query_account"; readonly request: number; readonly target: EngineAccountTarget; readonly query: EngineAccountQuery }
  | { readonly type: "place_order"; readonly key: string; readonly command: OrderCommand; readonly confirmHighValue?: boolean }
  | { readonly type: "withdraw_order"; readonly key: string }
  | { readonly type: "sync_orders"; readonly orders: readonly { readonly key: string; readonly command: OrderCommand; readonly atMs: number; readonly sendStarted: boolean; readonly confirmHighValue?: boolean }[]; readonly claimed: readonly string[]; readonly announce?: boolean };

export type EngineOrderEvent =
  | { readonly type: "order_result"; readonly key: string; readonly outcome: GatewayOutcome }
  | { readonly type: "order_refusal"; readonly key: string; readonly text: string }
  | { readonly type: "order_unresolved"; readonly key: string; readonly command?: OrderCommand }
  | { readonly type: "order_manual"; readonly key: string }
  | { readonly type: "order_diagnostic"; readonly key: string; readonly diagnostic: OrderDiagnostic }
  | { readonly type: "order_outside_engine"; readonly key: string }
  | { readonly type: "order_resolved"; readonly key: string; readonly orderNo: string | null; readonly by: OrderResolvedBy }
  | { readonly type: "account_query_result"; readonly request: number; readonly outcome: GatewayOutcome; readonly text?: string }
  | { readonly type: "account"; readonly target: EngineAccountTarget; readonly update: AccountUpdate };

export const ORDER_EVENT_TYPES: readonly string[] = ["order_result", "order_refusal", "order_unresolved", "order_manual", "order_diagnostic", "order_outside_engine", "order_resolved", "account_query_result", "account"];

export type DeskEvent =
  | { readonly type: "order_ledger"; readonly ledger: OrderLedgerSnapshot }
  | { readonly type: "order_view"; readonly key: string; readonly view: EngineView }
  | { readonly type: "order_closed"; readonly key: string; readonly result: OrderAuditResult }
  | { readonly type: "account"; readonly target: EngineAccountTarget; readonly update: AccountUpdate };

export type { EngineMarketQuery, EngineMarketQueryError, EngineMarketQueryOutcome };

export type EngineMarketWire =
  | { readonly type: "query_market"; readonly request: number; readonly query: EngineMarketQuery }
  | { readonly type: "cancel_market_query"; readonly request: number };

export type EngineMarketEvent =
  | { readonly type: "market_query_result"; readonly request: number; readonly outcome: EngineMarketQueryOutcome };

export const MARKET_EVENT_TYPES: readonly string[] = ["market_query_result"];

export type EngineCommandWire =
  | EngineOrderWire
  | EngineMarketWire
  | { readonly type: "set_host_capabilities"; readonly kis: boolean; readonly toss?: boolean }
  | { readonly type: "add_key"; readonly id: string; readonly key: { readonly broker: string; readonly label: string; readonly appKey: string; readonly appSecret: string; readonly htsId?: string; readonly accountNo?: string } }
  | { readonly type: "remove_key"; readonly id: string }
  | { readonly type: "set_key_disabled"; readonly id: string; readonly disabled: boolean }
  | { readonly type: "key_in_use_elsewhere"; readonly id: string }
  | { readonly type: "retry_key"; readonly id: string }
  | {
      readonly type: "want_symbols";
      readonly symbols: readonly string[];
      readonly held?: readonly string[];
      readonly bookSymbols?: readonly string[];
      readonly windows?: number;
      readonly venueBooks?: readonly VenueBookWant[];
    }
  | { readonly type: "reconnect" };

export const FRAME_MARKET = 1;
export const FRAME_OUTPUTS = 2;
export const FRAME_BAD_KEY = 4;

export type EngineInput =
  | { readonly type: "command"; readonly value: EngineCommandWire }
  | { readonly type: "http"; readonly value: { readonly id: number; readonly result: EngineHttpResult } }
  | { readonly type: "ws_opened"; readonly value: { readonly key: string } }
  | { readonly type: "ws_closed"; readonly value: { readonly key: string } }
  | { readonly type: "tick" };

export interface EngineLike {
  step(nowMs: number, input: string): string;
  wsFrame(nowMs: number, key: string, text: string): number;
  takeMarket(): Uint8Array;
  takeOutputs(): string;
  nextWakeMs(): number | undefined;
}
