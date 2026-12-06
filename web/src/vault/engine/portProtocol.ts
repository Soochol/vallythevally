import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import {
  parseAccountQuery,
  parseAccountTarget,
  parseEngineCommand,
  parseSignedOrder,
  parseSignedResolution,
  parseSignedSwitch,
  type EngineAppCommand,
  type EngineKeyListing,
  type VaultFailure,
} from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import type { AppOnlyAccountListing } from "./keys";
import type { EngineAccountQuery, EngineAccountTarget, EngineAppEvent, EngineOrderEvent } from "./types";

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
  readonly tEngineSend?: number;
}

export type ControlToWorker =
  | { readonly type: "attach_app"; readonly endpoints: EngineEndpoints; readonly auditOrigin: string; readonly claimFirst?: boolean; readonly measure?: boolean; readonly tabLock?: string }
  | { readonly type: "module"; readonly bytes: ArrayBuffer }
  | { readonly type: "module_failed" }
  | { readonly type: "lock" }
  | { readonly type: "bye"; readonly tabLock?: string };

export type WorkerToControl = { readonly type: "need_module" };

export type AppToWorker =
  | { readonly type: "command"; readonly id?: number; readonly command: EngineAppCommand }
  | { readonly type: "order"; readonly id: number; readonly order: SignedOrder; readonly tClick?: number }
  | { readonly type: "order_switch"; readonly id: number; readonly signed: SignedOrderSwitch }
  | { readonly type: "order_resolve"; readonly id: number; readonly resolution: SignedOrderResolution }
  | { readonly type: "query"; readonly id: number; readonly target: EngineAccountTarget; readonly query: EngineAccountQuery }
  | { readonly type: "public_ip"; readonly id: number }
  | { readonly type: "bye" };

export type WorkerUnavailable = "other_engine" | "load_failed";

export type WorkerToApp =
  | { readonly type: "ready"; readonly version: number }
  | { readonly type: "locked" }
  | { readonly type: "unavailable"; readonly reason: WorkerUnavailable }
  | { readonly type: "keys"; readonly keys: readonly EngineKeyListing[]; readonly appOnly?: readonly AppOnlyAccountListing[] }
  | { readonly type: "event"; readonly event: EngineAppEvent }
  | { readonly type: "order_event"; readonly event: EngineOrderEvent }
  | { readonly type: "order_result"; readonly id: number; readonly key: string; readonly outcome: GatewayOutcome; readonly text?: string; readonly timing?: OrderTiming }
  | { readonly type: "query_result"; readonly id: number; readonly outcome: GatewayOutcome }
  | { readonly type: "public_ip"; readonly id: number; readonly ip: string }
  | { readonly type: "done"; readonly id: number }
  | { readonly type: "failed"; readonly id: number; readonly code: VaultFailure }
  | { readonly type: "market_bin"; readonly buffer: ArrayBuffer; readonly timing?: MarketTiming };

export const APP_EVENT_TYPES: readonly string[] = ["key", "key_account", "seats", "session"];

export type ParsedAppPortMessage = AppToWorker | { readonly type: "unknown"; readonly id: number };

export function parseAppPortMessage(raw: unknown): ParsedAppPortMessage | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { type, id, command, order, tClick, signed, resolution, target, query } = raw as Record<string, unknown>;
  if (type === "bye") return { type: "bye" };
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
    return tClick === undefined ? { type: "order", id, order: parsed } : { type: "order", id, order: parsed, tClick };
  }
  if (type === "order_switch") {
    const parsed = parseSignedSwitch(signed);
    return parsed ? { type: "order_switch", id, signed: parsed } : { type: "unknown", id };
  }
  if (type === "order_resolve") {
    const parsed = parseSignedResolution(resolution);
    return parsed ? { type: "order_resolve", id, resolution: parsed } : { type: "unknown", id };
  }
  if (type === "query") {
    const parsedTarget = parseAccountTarget(target);
    const parsedQuery = parseAccountQuery(query);
    return parsedTarget && parsedQuery ? { type: "query", id, target: parsedTarget, query: parsedQuery } : { type: "unknown", id };
  }
  if (type === "public_ip") return { type: "public_ip", id };
  return { type: "unknown", id };
}
