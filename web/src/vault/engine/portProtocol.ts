import type { EngineAppCommand } from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import type { EngineAppEvent, EngineMarketData, EngineOrderEvent, EngineOrderWire } from "./types";

export interface WorkerKey {
  readonly id: string;
  readonly key: { readonly broker: string; readonly label: string; readonly appKey: string; readonly appSecret: string; readonly htsId?: string; readonly accountNo?: string };
  readonly disabled: boolean;
}

export type PageToWorker =
  | { readonly type: "hello"; readonly endpoints: EngineEndpoints; readonly claimFirst?: boolean }
  | { readonly type: "module"; readonly bytes: ArrayBuffer }
  | { readonly type: "keys"; readonly keys: readonly WorkerKey[] }
  | { readonly type: "command"; readonly command: EngineAppCommand }
  | { readonly type: "order"; readonly command: EngineOrderWire }
  | { readonly type: "lock" }
  | { readonly type: "bye" };

export type WorkerUnavailable = "other_engine" | "load_failed";

export type WorkerToPage =
  | { readonly type: "need_module" }
  | { readonly type: "ready" }
  | { readonly type: "unavailable"; readonly reason: WorkerUnavailable }
  | { readonly type: "event"; readonly event: EngineAppEvent }
  | { readonly type: "order_event"; readonly event: EngineOrderEvent }
  | { readonly type: "market"; readonly data: readonly EngineMarketData[] };

export const APP_EVENT_TYPES: readonly string[] = ["key", "key_account", "seats", "session"];
