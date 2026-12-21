import { ORDER_NO_MAX_LENGTH } from "../api/generated/orderNoLimit";
import type { Broker } from "../api/generated/contract/Broker";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { OrderPrice } from "../api/generated/contract/OrderPrice";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../api/generated/contract/SignedOrderResolution";
import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import { isBroker, isBrokerAccount } from "./brokerKeys";
import { parseKisBridgeConfig } from "./engine/kisBridge";
import { parseTossBridgeConfig } from "./engine/tossBridge";
import type { EngineAccountQuery, EngineAccountTarget } from "./engine/types";

export type VaultBroker = Broker;

export type VaultViewMode = "list" | "keys" | "sync";

export type VaultTheme = "dark" | "light";

export const VAULT_MAX_HEIGHT_PX = 4000;

export const isVaultHeight = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= VAULT_MAX_HEIGHT_PX;

export type EnginePlace = "web" | "app";

interface VaultViewFields {
  readonly type: "view";
  readonly id: number;
  readonly theme?: VaultTheme;
}

export type DirectVaultCommand =
  | { readonly type: "disconnect"; readonly id: number }
  | { readonly type: "lock"; readonly id: number }
  | { readonly type: "status"; readonly id: number }
  | (VaultViewFields & { readonly view: VaultViewMode; readonly broker?: VaultBroker })
  | (VaultViewFields & { readonly view: "add"; readonly broker: VaultBroker })
  | (VaultViewFields & { readonly view: "key"; readonly key: string })
  | { readonly type: "sync_seal"; readonly id: number; readonly version: number }
  | { readonly type: "sync_open"; readonly id: number; readonly blob: VaultBlob }
  | { readonly type: "engine_hello"; readonly id: number; readonly version: number; readonly claimFirst?: boolean; readonly measure?: boolean; readonly place?: EnginePlace }
  | { readonly type: "shell_bridge"; readonly id: number; readonly port: number; readonly ticket: string; readonly tossPort?: number; readonly tossTicket?: string }
  | { readonly type: "public_ip"; readonly id: number }
  | { readonly type: "clear_keys"; readonly id: number };

export type VaultCommand = DirectVaultCommand;

export const ENGINE_VERSION = 6;
export const ENGINE_MAX_SYMBOLS = 1000;
const ENGINE_SYMBOL = /^[A-Z0-9:]{1,12}$/;
export const ENGINE_KEY_ID = /^[A-Za-z0-9_-]{43}$/;

export type BookVenue = "krx" | "nxt";

export interface VenueBookWant {
  readonly symbol: string;
  readonly venue: BookVenue;
}

export type EngineAppCommand =
  | {
      readonly type: "want_symbols";
      readonly symbols: readonly string[];
      readonly held?: readonly string[];
      readonly bookSymbols?: readonly string[];
      readonly windows?: number;
      readonly hidden?: boolean;
      readonly venueBooks?: readonly VenueBookWant[];
    }
  | { readonly type: "set_key_disabled"; readonly id: string; readonly disabled: boolean }
  | { readonly type: "key_in_use_elsewhere"; readonly id: string }
  | { readonly type: "key_owner"; readonly id: string; readonly owned: boolean }
  | { readonly type: "retry_key"; readonly id: string }
  | { readonly type: "reconnect" };

export type EngineUnavailableReason = "version" | "no_shared_worker" | "other_engine" | "load_failed" | "session_unavailable";

export interface EngineKeyListing {
  readonly id: string;
  readonly broker: VaultBroker;
  readonly alias: string;
  readonly disabled?: boolean;
}

export const DIRECT_VAULT_COMMANDS: readonly DirectVaultCommand["type"][] = ["disconnect", "lock", "status", "view", "sync_seal", "sync_open", "engine_hello", "shell_bridge", "public_ip", "clear_keys"];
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
  | "storage_failed"
  | "seal_failed"
  | "open_failed"
  | "unsupported"
  | "unknown_command";

export type VaultChangeReason = "key_removed" | "key_saved";

export type VaultReply =
  | { readonly type: "ready"; readonly status: VaultStatus }
  | { readonly type: "changed"; readonly reason: VaultChangeReason; readonly status: VaultStatus; readonly elsewhere?: true }
  | { readonly type: "prompt"; readonly open: boolean }
  | { readonly type: "escape" }
  | { readonly type: "height"; readonly px: number }
  | { readonly type: "unavailable" }
  | { readonly type: "engine_port"; readonly version: number }
  | { readonly type: "engine_unavailable"; readonly reason: EngineUnavailableReason }
  | { readonly type: "public_ip"; readonly id: number; readonly ip: string }
  | { readonly type: "result"; readonly id: number; readonly status: VaultStatus }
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

const isVaultTheme = (value: unknown): value is VaultTheme => value === "dark" || value === "light";

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const ORDER_NO = new RegExp(`^[A-Za-z0-9_-]{1,${ORDER_NO_MAX_LENGTH}}$`);
const ORDER_SYMBOL = /^[A-Z0-9]{6}$/;
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{40,120}$/;
const DEVICE_KEY_TEXT = /^[A-Za-z0-9_-]{20,100}$/;
const U32_MAX = 4_294_967_295;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnsigned(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function parseOrderPrice(value: unknown): OrderPrice | null {
  if (!isRecord(value)) return null;
  if (value.kind === "market" || value.kind === "best_limit") return { kind: value.kind };
  if (value.kind === "after_hours_close") return value.session === "pre" || value.session === "post" ? { kind: "after_hours_close", session: value.session } : null;
  return value.kind === "limit" && isUnsigned(value.price, U32_MAX) ? { kind: "limit", price: value.price } : null;
}

export function parseOrderCommand(value: unknown): OrderCommand | null {
  if (!isRecord(value) || !isRecord(value.target)) return null;
  const { broker, brokerAccount } = value.target;
  if (!isBroker(broker) || !isBrokerAccount(brokerAccount)) return null;
  const target = { broker, brokerAccount };
  if (typeof value.symbol !== "string" || !ORDER_SYMBOL.test(value.symbol)) return null;
  const symbol = value.symbol;
  if (value.type === "place") {
    const price = parseOrderPrice(value.price);
    const sided = value.side === "buy" || value.side === "sell";
    const venued = value.venue === "krx" || value.venue === "nxt" || value.venue === "sor";
    const fundingOk = value.funding === undefined || value.funding === "cash" || value.funding === "cash_margin" || value.funding === "credit";
    if (!price || !sided || !venued || !fundingOk || !isUnsigned(value.quantity, U32_MAX)) return null;
    return {
      type: "place",
      target,
      symbol,
      side: value.side as "buy" | "sell",
      venue: value.venue as "krx" | "nxt" | "sor",
      price,
      quantity: value.quantity,
      ...(value.funding === "cash_margin" || value.funding === "credit" ? { funding: value.funding } : {}),
    };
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
  return isBroker(broker) && isBrokerAccount(brokerAccount) ? { broker, brokerAccount } : null;
}

const isCompactDay = (value: unknown): value is string => typeof value === "string" && /^\d{8}$/.test(value);

export function parseAccountQuery(value: unknown): EngineAccountQuery | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "balance":
    case "holdings":
    case "open_orders":
    case "fills":
    case "funds":
      return { type: value.type };
    case "fills_range":
      return isCompactDay(value.from) && isCompactDay(value.to) ? { type: "fills_range", from: value.from, to: value.to } : null;
    case "order_events":
      return isCompactDay(value.day) ? { type: "order_events", day: value.day } : null;
    case "buying_power":
    case "credit_buying_power":
      return typeof value.symbol === "string" && ORDER_SYMBOL.test(value.symbol) && isUnsigned(value.price, U32_MAX) ? { type: value.type, symbol: value.symbol, price: value.price } : null;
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

export function parseSignedResolution(value: unknown): SignedOrderResolution | null {
  if (!isRecord(value)) return null;
  const signed = signedFields(value);
  if (!signed || typeof value.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(value.idempotencyKey)) return null;
  if (value.orderNo === undefined || value.orderNo === null) return { ...signed, idempotencyKey: value.idempotencyKey };
  return typeof value.orderNo === "string" && ORDER_NO.test(value.orderNo) ? { ...signed, idempotencyKey: value.idempotencyKey, orderNo: value.orderNo } : null;
}

const isSymbolList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= ENGINE_MAX_SYMBOLS && value.every((symbol) => typeof symbol === "string" && ENGINE_SYMBOL.test(symbol));

function parseVenueBooks(value: unknown): VenueBookWant[] | null {
  if (!Array.isArray(value) || value.length > ENGINE_MAX_SYMBOLS) return null;
  const out: VenueBookWant[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const { symbol, venue } = item;
    if (typeof symbol !== "string" || !ORDER_SYMBOL.test(symbol)) return null;
    if (venue !== "krx" && venue !== "nxt") return null;
    out.push({ symbol, venue });
  }
  return out;
}

export function parseEngineCommand(value: unknown): EngineAppCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const { type, symbols, held, bookSymbols, windows, hidden, venueBooks, id, disabled, owned } = value as {
    type?: unknown;
    symbols?: unknown;
    held?: unknown;
    bookSymbols?: unknown;
    windows?: unknown;
    hidden?: unknown;
    venueBooks?: unknown;
    id?: unknown;
    disabled?: unknown;
    owned?: unknown;
  };
  if (type === "reconnect") return { type };
  if (type === "want_symbols") {
    if (!isSymbolList(symbols) || (held !== undefined && !isSymbolList(held)) || (bookSymbols !== undefined && !isSymbolList(bookSymbols)) || (hidden !== undefined && typeof hidden !== "boolean")) return null;
    if (windows !== undefined && !(Number.isInteger(windows) && (windows as number) >= 0 && (windows as number) <= symbols.length)) return null;
    const parsedVenueBooks = venueBooks === undefined ? undefined : parseVenueBooks(venueBooks);
    if (parsedVenueBooks === null) return null;
    return {
      type,
      symbols,
      ...(held === undefined ? {} : { held }),
      ...(bookSymbols === undefined ? {} : { bookSymbols }),
      ...(windows === undefined ? {} : { windows: windows as number }),
      ...(hidden === undefined ? {} : { hidden }),
      ...(parsedVenueBooks === undefined ? {} : { venueBooks: parsedVenueBooks }),
    };
  }
  if (typeof id !== "string" || !ENGINE_KEY_ID.test(id)) return null;
  if (type === "set_key_disabled") return typeof disabled === "boolean" ? { type, id, disabled } : null;
  if (type === "key_owner") return typeof owned === "boolean" ? { type, id, owned } : null;
  if (type === "key_in_use_elsewhere" || type === "retry_key") return { type, id };
  return null;
}

export function parseCommand(data: unknown): DirectVaultCommand | { readonly type: "unknown"; readonly id: number } | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, id, ticket, version, claimFirst, measure, place, port, tossPort, tossTicket, blob, view, broker, key, theme } = data as {
    type?: unknown;
    id?: unknown;
    ticket?: unknown;
    version?: unknown;
    claimFirst?: unknown;
    measure?: unknown;
    place?: unknown;
    port?: unknown;
    tossPort?: unknown;
    tossTicket?: unknown;
    blob?: unknown;
    view?: unknown;
    broker?: unknown;
    key?: unknown;
    theme?: unknown;
  };
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  if (type === "view") {
    if (theme !== undefined && !isVaultTheme(theme)) return { type: "unknown", id };
    const themed = theme === undefined ? {} : { theme };
    if (view === "add") return isBroker(broker) && key === undefined ? { type, id, view, broker, ...themed } : { type: "unknown", id };
    if (view === "key") return typeof key === "string" && ENGINE_KEY_ID.test(key) && broker === undefined ? { type, id, view, key, ...themed } : { type: "unknown", id };
    if (!isViewMode(view) || key !== undefined || (broker !== undefined && !isBroker(broker))) return { type: "unknown", id };
    return broker === undefined ? { type, id, view, ...themed } : { type, id, view, broker: broker as VaultBroker, ...themed };
  }
  if (type === "sync_seal") return Number.isSafeInteger(version) && (version as number) >= 1 ? { type, id, version: version as number } : { type: "unknown", id };
  if (type === "sync_open") return isBlob(blob) ? { type, id, blob } : { type: "unknown", id };
  if (type === "engine_hello") {
    if (
      !Number.isSafeInteger(version) ||
      (claimFirst !== undefined && typeof claimFirst !== "boolean") ||
      (measure !== undefined && typeof measure !== "boolean") ||
      (place !== undefined && place !== "web" && place !== "app")
    ) {
      return { type: "unknown", id };
    }
    return {
      type,
      id,
      version: version as number,
      ...(claimFirst === true ? { claimFirst } : {}),
      ...(measure === true ? { measure } : {}),
      ...(place === "app" ? { place } : {}),
    };
  }
  if (type === "shell_bridge") {
    const parsed = parseKisBridgeConfig({ port, ticket });
    if (!parsed) return { type: "unknown", id };
    const hasToss = tossPort !== undefined || tossTicket !== undefined;
    const parsedToss = hasToss ? parseTossBridgeConfig({ port: tossPort, ticket: tossTicket }) : null;
    if (hasToss && parsedToss === null) return { type: "unknown", id };
    return parsedToss === null
      ? { type, id, port: parsed.port, ticket: parsed.ticket }
      : { type, id, port: parsed.port, ticket: parsed.ticket, tossPort: parsedToss.port, tossTicket: parsedToss.ticket };
  }
  if (type === "disconnect" || type === "lock" || type === "status" || type === "public_ip" || type === "clear_keys") return { type, id };
  return { type: "unknown", id };
}
