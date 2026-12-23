import { readMarketQuery } from "../../api/marketQuery";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { VaultAccountId } from "../config";
import { readAccountQuery } from "../accountQuery";
import {
  parseAccountTarget,
  parseEngineCommand,
  parseSignedOrder,
  type EngineAppCommand,
  type EngineKeyListing,
  type EnginePlace,
  type VaultFailure,
} from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import type { AppOnlyAccountListing } from "./keys";
import type { KisBridgeConfig } from "./kisBridge";
import type { TossBridgeConfig } from "./tossBridge";
import type {
  DeskEvent,
  EngineAccountQuery,
  EngineAccountTarget,
  EngineAppEvent,
  EngineMarketQuery,
  EngineMarketQueryOutcome,
} from "./types";

export interface MarketTiming {
  readonly t1: number;
  readonly t2: number;
  readonly t3: number;
}

export interface OrderTiming {
  readonly tClick?: number;
  readonly tWorker: number;
  readonly tAuditStart?: number;
  readonly tAuditEnd?: number;
  readonly tMarkStart?: number;
  readonly tMarkEnd?: number;
  readonly tEngineSend?: number;
}

export type ControlToWorker =
  | { readonly type: "attach_app"; readonly account: VaultAccountId; readonly endpoints: EngineEndpoints; readonly auditOrigin: string; readonly claimFirst?: boolean; readonly measure?: boolean; readonly place?: EnginePlace; readonly kisBridge?: KisBridgeConfig; readonly tossBridge?: TossBridgeConfig; readonly tabLock?: string }
  | { readonly type: "shell_bridge"; readonly bridge: KisBridgeConfig; readonly tossBridge?: TossBridgeConfig | null }
  | { readonly type: "module"; readonly bytes: ArrayBuffer }
  | { readonly type: "module_failed" }
  | { readonly type: "lock" }
  | { readonly type: "bye"; readonly tabLock?: string };

export type WorkerToControl = { readonly type: "need_module" };

export type AppToWorker =
  | { readonly type: "command"; readonly id?: number; readonly command: EngineAppCommand }
  | { readonly type: "order"; readonly id: number; readonly order: SignedOrder; readonly tClick?: number; readonly confirmHighValue?: boolean }
  | { readonly type: "order_ledger_heard"; readonly version: number }
  | { readonly type: "order_withdraw"; readonly key: string }
  | { readonly type: "query"; readonly id: number; readonly target: EngineAccountTarget; readonly query: EngineAccountQuery }
  | { readonly type: "market_query"; readonly id: number; readonly query: EngineMarketQuery }
  | { readonly type: "market_query_cancel"; readonly id: number }
  | { readonly type: "public_ip"; readonly id: number }
  | { readonly type: "bye" };

export type WorkerUnavailable = "other_engine" | "load_failed";

export type WorkerToApp =
  | { readonly type: "ready"; readonly version: number }
  | { readonly type: "locked" }
  | { readonly type: "unavailable"; readonly reason: WorkerUnavailable }
  | { readonly type: "keys"; readonly keys: readonly EngineKeyListing[]; readonly appOnly?: readonly AppOnlyAccountListing[] }
  | { readonly type: "event"; readonly event: EngineAppEvent }
  | { readonly type: "order_event"; readonly event: DeskEvent }
  | { readonly type: "order_result"; readonly id: number; readonly key: string; readonly outcome: GatewayOutcome; readonly text?: string; readonly timing?: OrderTiming }
  | { readonly type: "query_result"; readonly id: number; readonly outcome: GatewayOutcome; readonly text?: string }
  | { readonly type: "market_query_result"; readonly id: number; readonly outcome: EngineMarketQueryOutcome }
  | { readonly type: "public_ip"; readonly id: number; readonly ip: string }
  | { readonly type: "failed"; readonly id: number; readonly code: VaultFailure }
  | { readonly type: "market_bin"; readonly buffer: ArrayBuffer; readonly timing?: MarketTiming };

export const APP_EVENT_TYPES: readonly string[] = ["key", "key_account", "seats", "session"];

const WITHDRAWN_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export type ParsedAppPortMessage = AppToWorker | { readonly type: "unknown"; readonly id: number };

export function parseAppPortMessage(raw: unknown): ParsedAppPortMessage | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { type, id, command, order, tClick, confirmHighValue, target, query, version, key } = raw as Record<string, unknown>;
  if (type === "bye") return { type: "bye" };
  if (type === "order_withdraw") return typeof key === "string" && WITHDRAWN_KEY.test(key) ? { type: "order_withdraw", key } : null;
  if (type === "order_ledger_heard") return typeof version === "number" && Number.isSafeInteger(version) && version >= 0 ? { type: "order_ledger_heard", version } : null;
  const hasId = typeof id === "number" && Number.isSafeInteger(id);
  const reject = (): ParsedAppPortMessage | null => (hasId ? { type: "unknown", id } : null);
  if (type === "command") {
    const parsed = parseEngineCommand(command);
    if (!parsed) return reject();
    return hasId ? { type: "command", id, command: parsed } : { type: "command", command: parsed };
  }
  if (!hasId) return null;
  if (type === "order") {
    const parsed = parseSignedOrder(order);
    if (!parsed) return { type: "unknown", id };
    if (tClick !== undefined && (typeof tClick !== "number" || !Number.isFinite(tClick))) return { type: "unknown", id };
    if (confirmHighValue !== undefined && typeof confirmHighValue !== "boolean") return { type: "unknown", id };
    return {
      type: "order",
      id,
      order: parsed,
      ...(tClick === undefined ? {} : { tClick }),
      ...(confirmHighValue === true ? { confirmHighValue: true } : {}),
    };
  }
  if (type === "query") {
    const parsedTarget = parseAccountTarget(target);
    const parsedQuery = readAccountQuery(query);
    return parsedTarget && parsedQuery ? { type: "query", id, target: parsedTarget, query: parsedQuery } : { type: "unknown", id };
  }
  if (type === "market_query") {
    const parsed = readMarketQuery(query);
    return parsed ? { type: "market_query", id, query: parsed } : { type: "unknown", id };
  }
  if (type === "market_query_cancel") return { type: "market_query_cancel", id };
  if (type === "public_ip") return { type: "public_ip", id };
  return { type: "unknown", id };
}
