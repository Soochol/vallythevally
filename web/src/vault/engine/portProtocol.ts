import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import type { EngineAppCommand, EngineKeyListing, VaultFailure } from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import type { EngineAccountQuery, EngineAccountTarget, EngineAppEvent, EngineMarketData, EngineOrderEvent } from "./types";

export type PageToWorker =
  | { readonly type: "hello"; readonly endpoints: EngineEndpoints; readonly auditOrigin: string; readonly claimFirst?: boolean; readonly tabLock?: string }
  | { readonly type: "module"; readonly bytes: ArrayBuffer }
  | { readonly type: "command"; readonly command: EngineAppCommand }
  | { readonly type: "order"; readonly id: number; readonly order: SignedOrder }
  | { readonly type: "order_switch"; readonly id: number; readonly signed: SignedOrderSwitch }
  | { readonly type: "order_resolve"; readonly id: number; readonly resolution: SignedOrderResolution }
  | { readonly type: "query"; readonly id: number; readonly target: EngineAccountTarget; readonly query: EngineAccountQuery }
  | { readonly type: "lock" }
  | { readonly type: "bye" };

export type WorkerUnavailable = "other_engine" | "load_failed";

export type WorkerToPage =
  | { readonly type: "need_module" }
  | { readonly type: "ready" }
  | { readonly type: "locked" }
  | { readonly type: "unavailable"; readonly reason: WorkerUnavailable }
  | { readonly type: "keys"; readonly keys: readonly EngineKeyListing[] }
  | { readonly type: "event"; readonly event: EngineAppEvent }
  | { readonly type: "order_event"; readonly event: EngineOrderEvent }
  | { readonly type: "order_result"; readonly id: number; readonly key: string; readonly outcome: GatewayOutcome; readonly text?: string }
  | { readonly type: "query_result"; readonly id: number; readonly outcome: GatewayOutcome }
  | { readonly type: "done"; readonly id: number }
  | { readonly type: "failed"; readonly id: number; readonly code: VaultFailure }
  | { readonly type: "market"; readonly data: readonly EngineMarketData[] };

export const APP_EVENT_TYPES: readonly string[] = ["key", "key_account", "seats", "session"];
