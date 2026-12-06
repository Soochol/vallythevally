import type { Broker } from "../api/generated/contract/Broker";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { OrderAuditResultRequest } from "../api/generated/contract/OrderAuditResultRequest";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { OrderIntentRequest } from "../api/generated/contract/OrderIntentRequest";
import type { OrderPrice } from "../api/generated/contract/OrderPrice";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../api/generated/contract/SignedOrderSwitch";
import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import { isBroker } from "./brokerKeys";
import type { EngineAccountQuery, EngineAccountTarget, EngineAppEvent, EngineMarketData, EngineOrderEvent } from "./engine/types";

export type VaultBroker = Broker;

export type VaultViewMode = "list" | "keys" | "sync";

export type VaultCommand =
  | { readonly type: "connect"; readonly id: number; readonly ticket: string }
  | { readonly type: "disconnect"; readonly id: number }
  | { readonly type: "lock"; readonly id: number }
  | { readonly type: "status"; readonly id: number }
  | { readonly type: "view"; readonly id: number; readonly view: VaultViewMode; readonly broker?: VaultBroker }
  | { readonly type: "lease"; readonly id: number; readonly ticket: string; readonly expiresAt: number; readonly orderAllowed: boolean }
  | { readonly type: "sync_seal"; readonly id: number; readonly version: number }
  | { readonly type: "sync_open"; readonly id: number; readonly blob: VaultBlob }
  | { readonly type: "engine_hello"; readonly id: number; readonly version: number; readonly claimFirst?: boolean }
  | { readonly type: "engine_command"; readonly id: number; readonly command: EngineAppCommand }
  | { readonly type: "engine_order"; readonly id: number; readonly order: SignedOrder }
  | { readonly type: "engine_order_switch"; readonly id: number; readonly signed: SignedOrderSwitch }
  | { readonly type: "engine_order_resolve"; readonly id: number; readonly resolution: SignedOrderResolution }
  | { readonly type: "engine_audit_reply"; readonly id: number; readonly status: number; readonly body: unknown }
  | { readonly type: "engine_query"; readonly id: number; readonly target: EngineAccountTarget; readonly query: EngineAccountQuery }
  | { readonly type: "public_ip"; readonly id: number };

export type EngineAuditCall =
  | { readonly kind: "intent"; readonly request: OrderIntentRequest }
  | { readonly kind: "result"; readonly request: OrderAuditResultRequest }
  | { readonly kind: "switch"; readonly signed: SignedOrderSwitch }
  | { readonly kind: "unresolved" };

export const ENGINE_VERSION = 1;
export const ENGINE_MAX_SYMBOLS = 1000;
const ENGINE_SYMBOL = /^[A-Z0-9:]{1,12}$/;
const ENGINE_KEY_ID = /^[A-Za-z0-9_-]{43}$/;

export type EngineAppCommand =
  | { readonly type: "want_symbols"; readonly symbols: readonly string[] }
  | { readonly type: "set_key_disabled"; readonly id: string; readonly disabled: boolean }
  | { readonly type: "key_in_use_elsewhere"; readonly id: string }
  | { readonly type: "key_owner"; readonly id: string; readonly owned: boolean }
  | { readonly type: "retry_key"; readonly id: string }
  | { readonly type: "reconnect" };

export type EngineUnavailableReason = "version" | "no_shared_worker" | "other_engine" | "load_failed";

export interface EngineKeyListing {
  readonly id: string;
  readonly broker: VaultBroker;
  readonly alias: string;
  readonly disabled?: boolean;
}

export const VAULT_COMMANDS: readonly VaultCommand["type"][] = ["connect", "disconnect", "lock", "status", "view", "lease", "sync_seal", "sync_open", "engine_hello", "engine_command", "engine_order", "engine_order_switch", "engine_order_resolve", "engine_audit_reply", "engine_query", "public_ip"];
export const MAX_SYNC_CIPHERTEXT_CHARS = 12 * 1024;

export interface VaultStatus {
  readonly keys: number;
  readonly brokers: readonly VaultBroker[];
  readonly connected: boolean;
}

export type VaultFailure =
  | "cancelled"
  | "reset_requested"
  | "wrong_password"
  | "weak_kdf"
  | "bad_blob"
  | "bad_lease"
  | "no_keys"
  | "bad_ticket"
  | "not_signed_in"
  | "account_mismatch"
  | "gateway_key_untrusted"
  | "gateway_unreachable"
  | "key_in_use"
  | "ip_not_registered"
  | "key_rejected"
  | "broker_unavailable"
  | "busy"
  | "cell_full"
  | "rejected"
  | "ip_check_failed"
  | "unsupported"
  | "unknown_command";

export type VaultChangeReason = "key_removed" | "key_saved";

export type VaultReply =
  | { readonly type: "ready"; readonly status: VaultStatus }
  | { readonly type: "changed"; readonly reason: VaultChangeReason; readonly status: VaultStatus }
  | { readonly type: "prompt"; readonly open: boolean }
  | { readonly type: "unavailable" }
  | { readonly type: "engine_ready"; readonly version: number }
  | { readonly type: "engine_unavailable"; readonly reason: EngineUnavailableReason }
  | { readonly type: "engine_keys"; readonly keys: readonly EngineKeyListing[] }
  | { readonly type: "engine_event"; readonly event: EngineAppEvent }
  | { readonly type: "engine_market"; readonly data: readonly EngineMarketData[] }
  | { readonly type: "engine_order_result"; readonly id: number; readonly key: string; readonly outcome: GatewayOutcome; readonly text?: string }
  | { readonly type: "engine_order_event"; readonly event: EngineOrderEvent }
  | { readonly type: "engine_audit"; readonly id: number; readonly call: EngineAuditCall }
  | { readonly type: "engine_query_result"; readonly id: number; readonly outcome: GatewayOutcome }
  | { readonly type: "public_ip"; readonly id: number; readonly ip: string }
  | { readonly type: "result"; readonly id: number; readonly status: VaultStatus }
  | { readonly type: "leased"; readonly id: number; readonly envelope: string; readonly expiresAt: number; readonly status: VaultStatus }
  | { readonly type: "sync_sealed"; readonly id: number; readonly blob: VaultBlob; readonly status: VaultStatus }
  | { readonly type: "failed"; readonly id: number; readonly code: VaultFailure; readonly status: VaultStatus };

function isBlob(value: unknown): value is VaultBlob {
  if (typeof value !== "object" || value === null) return false;
  const blob = value as Record<string, unknown>;
  const kdf = blob.kdf as Record<string, unknown> | null | undefined;
  const kdfOk = typeof kdf === "object" && kdf !== null && (kdf.kind === "pbkdf2_sha256" ? Number.isSafeInteger(kdf.iterations) : kdf.kind === "argon2id" && [kdf.memoryKib, kdf.iterations, kdf.parallelism].every(Number.isSafeInteger));
  return Number.isSafeInteger(blob.format) && Number.isSafeInteger(blob.version) && kdfOk && typeof blob.salt === "string" && blob.salt.length <= 64 && typeof blob.iv === "string" && blob.iv.length <= 64 && typeof blob.ciphertext === "string" && blob.ciphertext.length <= MAX_SYNC_CIPHERTEXT_CHARS;
}

function isViewMode(value: unknown): value is VaultViewMode {
  return value === "list" || value === "keys" || value === "sync";
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const ORDER_NO = /^[0-9]{1,10}$/;
const BROKER_ACCOUNT = /^[0-9A-Za-z-]{4,20}$/;
const ORDER_SYMBOL = /^[A-Z0-9]{6}$/;
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{40,120}$/;
const DEVICE_KEY_TEXT = /^[A-Za-z0-9_-]{20,100}$/;
const U32_MAX = 4_294_967_295;
const MAX_AUDIT_BODY_CHARS = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnsigned(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function parseOrderPrice(value: unknown): OrderPrice | null {
  if (!isRecord(value)) return null;
  if (value.kind === "market" || value.kind === "best_limit") return { kind: value.kind };
  return value.kind === "limit" && isUnsigned(value.price, U32_MAX) ? { kind: "limit", price: value.price } : null;
}

function auditBodySize(body: unknown): number {
  try {
    return JSON.stringify(body).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function parseOrderCommand(value: unknown): OrderCommand | null {
  if (!isRecord(value) || !isRecord(value.target)) return null;
  const { broker, brokerAccount } = value.target;
  if (!isBroker(broker) || typeof brokerAccount !== "string" || !BROKER_ACCOUNT.test(brokerAccount)) return null;
  const target = { broker, brokerAccount };
  if (typeof value.symbol !== "string" || !ORDER_SYMBOL.test(value.symbol)) return null;
  const symbol = value.symbol;
  if (value.type === "place") {
    const price = parseOrderPrice(value.price);
    const sided = value.side === "buy" || value.side === "sell";
    const venued = value.venue === "krx" || value.venue === "nxt" || value.venue === "sor";
    if (!price || !sided || !venued || !isUnsigned(value.quantity, U32_MAX)) return null;
    return { type: "place", target, symbol, side: value.side as "buy" | "sell", venue: value.venue as "krx" | "nxt" | "sor", price, quantity: value.quantity };
  }
  if (typeof value.originalOrderNo !== "string" || !ORDER_NO.test(value.originalOrderNo)) return null;
  const originalOrderNo = value.originalOrderNo;
  if (value.type === "amend") {
    const price = parseOrderPrice(value.price);
    return price && isUnsigned(value.quantity, U32_MAX) ? { type: "amend", target, symbol, originalOrderNo, price, quantity: value.quantity } : null;
  }
  if (value.type !== "cancel") return null;
  if (value.quantity === undefined) return { type: "cancel", target, symbol, originalOrderNo };
  return isUnsigned(value.quantity, U32_MAX) ? { type: "cancel", target, symbol, originalOrderNo, quantity: value.quantity } : null;
}

export function parseAccountTarget(value: unknown): EngineAccountTarget | null {
  if (!isRecord(value)) return null;
  const { broker, brokerAccount } = value;
  return isBroker(broker) && typeof brokerAccount === "string" && BROKER_ACCOUNT.test(brokerAccount) ? { broker, brokerAccount } : null;
}

export function parseAccountQuery(value: unknown): EngineAccountQuery | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "balance":
    case "holdings":
    case "open_orders":
    case "fills":
      return { type: value.type };
    case "buying_power":
      return typeof value.symbol === "string" && ORDER_SYMBOL.test(value.symbol) && isUnsigned(value.price, U32_MAX) ? { type: "buying_power", symbol: value.symbol, price: value.price } : null;
    default:
      return null;
  }
}

function signedFields(value: Record<string, unknown>): { deviceKey: string; signedAtMs: number; signature: string } | null {
  const { deviceKey, signedAtMs, signature } = value;
  if (typeof deviceKey !== "string" || !DEVICE_KEY_TEXT.test(deviceKey) || typeof signature !== "string" || !SIGNATURE_TEXT.test(signature) || !Number.isSafeInteger(signedAtMs) || (signedAtMs as number) <= 0) return null;
  return { deviceKey, signedAtMs: signedAtMs as number, signature };
}

export function parseSignedOrder(value: unknown): SignedOrder | null {
  if (!isRecord(value)) return null;
  const signed = signedFields(value);
  const command = parseOrderCommand(value.command);
  if (!signed || !command || typeof value.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(value.idempotencyKey)) return null;
  return { ...signed, command, idempotencyKey: value.idempotencyKey };
}

export function parseSignedSwitch(value: unknown): SignedOrderSwitch | null {
  if (!isRecord(value) || typeof value.enabled !== "boolean") return null;
  const signed = signedFields(value);
  return signed ? { ...signed, enabled: value.enabled } : null;
}

export function parseSignedResolution(value: unknown): SignedOrderResolution | null {
  if (!isRecord(value)) return null;
  const signed = signedFields(value);
  if (!signed || typeof value.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(value.idempotencyKey)) return null;
  if (value.orderNo === undefined || value.orderNo === null) return { ...signed, idempotencyKey: value.idempotencyKey };
  return typeof value.orderNo === "string" && ORDER_NO.test(value.orderNo) ? { ...signed, idempotencyKey: value.idempotencyKey, orderNo: value.orderNo } : null;
}

function parseEngineCommand(value: unknown): EngineAppCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const { type, symbols, id, disabled, owned } = value as { type?: unknown; symbols?: unknown; id?: unknown; disabled?: unknown; owned?: unknown };
  if (type === "reconnect") return { type };
  if (type === "want_symbols") {
    if (!Array.isArray(symbols) || symbols.length > ENGINE_MAX_SYMBOLS) return null;
    return symbols.every((symbol) => typeof symbol === "string" && ENGINE_SYMBOL.test(symbol)) ? { type, symbols: symbols as string[] } : null;
  }
  if (typeof id !== "string" || !ENGINE_KEY_ID.test(id)) return null;
  if (type === "set_key_disabled") return typeof disabled === "boolean" ? { type, id, disabled } : null;
  if (type === "key_owner") return typeof owned === "boolean" ? { type, id, owned } : null;
  if (type === "key_in_use_elsewhere" || type === "retry_key") return { type, id };
  return null;
}

export function parseCommand(data: unknown): VaultCommand | { readonly type: "unknown"; readonly id: number } | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, id, ticket, expiresAt, orderAllowed, version, claimFirst, blob, view, broker, command, order, signed, resolution, status, body, target, query } = data as {
    type?: unknown;
    id?: unknown;
    ticket?: unknown;
    expiresAt?: unknown;
    orderAllowed?: unknown;
    version?: unknown;
    claimFirst?: unknown;
    blob?: unknown;
    view?: unknown;
    broker?: unknown;
    command?: unknown;
    order?: unknown;
    signed?: unknown;
    resolution?: unknown;
    status?: unknown;
    body?: unknown;
    target?: unknown;
    query?: unknown;
  };
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  if (type === "connect") return typeof ticket === "string" && ticket.length <= 256 ? { type, id, ticket } : { type: "unknown", id };
  if (type === "view") {
    if (!isViewMode(view) || (broker !== undefined && !isBroker(broker))) return { type: "unknown", id };
    return broker === undefined ? { type, id, view } : { type, id, view, broker: broker as VaultBroker };
  }
  if (type === "lease") return typeof ticket === "string" && ticket.length <= 256 && Number.isSafeInteger(expiresAt) && typeof orderAllowed === "boolean" ? { type, id, ticket, expiresAt: expiresAt as number, orderAllowed } : { type: "unknown", id };
  if (type === "sync_seal") return Number.isSafeInteger(version) && (version as number) >= 1 ? { type, id, version: version as number } : { type: "unknown", id };
  if (type === "sync_open") return isBlob(blob) ? { type, id, blob } : { type: "unknown", id };
  if (type === "engine_hello") {
    if (!Number.isSafeInteger(version) || (claimFirst !== undefined && typeof claimFirst !== "boolean")) return { type: "unknown", id };
    return claimFirst === true ? { type, id, version: version as number, claimFirst } : { type, id, version: version as number };
  }
  if (type === "engine_command") {
    const parsed = parseEngineCommand(command);
    return parsed ? { type, id, command: parsed } : { type: "unknown", id };
  }
  if (type === "engine_order") {
    const parsed = parseSignedOrder(order);
    return parsed ? { type, id, order: parsed } : { type: "unknown", id };
  }
  if (type === "engine_order_switch") {
    const parsed = parseSignedSwitch(signed);
    return parsed ? { type, id, signed: parsed } : { type: "unknown", id };
  }
  if (type === "engine_order_resolve") {
    const parsed = parseSignedResolution(resolution);
    return parsed ? { type, id, resolution: parsed } : { type: "unknown", id };
  }
  if (type === "engine_audit_reply") {
    return Number.isSafeInteger(status) && auditBodySize(body ?? null) <= MAX_AUDIT_BODY_CHARS ? { type, id, status: status as number, body: body ?? null } : { type: "unknown", id };
  }
  if (type === "engine_query") {
    const parsedTarget = parseAccountTarget(target);
    const parsedQuery = parseAccountQuery(query);
    return parsedTarget && parsedQuery ? { type, id, target: parsedTarget, query: parsedQuery } : { type: "unknown", id };
  }
  if (type === "disconnect" || type === "lock" || type === "status" || type === "public_ip") return { type, id };
  return { type: "unknown", id };
}
