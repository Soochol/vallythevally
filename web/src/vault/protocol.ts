import type { Broker } from "../api/generated/contract/Broker";
import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import { isBroker } from "./brokerKeys";
import type { EngineAppEvent, EngineMarketData } from "./engine/types";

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
  | { readonly type: "engine_hello"; readonly id: number; readonly version: number }
  | { readonly type: "engine_command"; readonly id: number; readonly command: EngineAppCommand };

export const ENGINE_VERSION = 1;
export const ENGINE_MAX_SYMBOLS = 1000;
const ENGINE_SYMBOL = /^[A-Z0-9:]{1,12}$/;
const ENGINE_KEY_ID = /^[A-Za-z0-9_-]{43}$/;

export type EngineAppCommand =
  | { readonly type: "want_symbols"; readonly symbols: readonly string[] }
  | { readonly type: "set_key_disabled"; readonly id: string; readonly disabled: boolean }
  | { readonly type: "key_in_use_elsewhere"; readonly id: string }
  | { readonly type: "retry_key"; readonly id: string }
  | { readonly type: "reconnect" };

export type EngineUnavailableReason = "version" | "no_shared_worker" | "other_engine" | "load_failed";

export interface EngineKeyListing {
  readonly id: string;
  readonly broker: VaultBroker;
  readonly alias: string;
}

export const VAULT_COMMANDS: readonly VaultCommand["type"][] = ["connect", "disconnect", "lock", "status", "view", "lease", "sync_seal", "sync_open", "engine_hello", "engine_command"];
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

function parseEngineCommand(value: unknown): EngineAppCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const { type, symbols, id, disabled } = value as { type?: unknown; symbols?: unknown; id?: unknown; disabled?: unknown };
  if (type === "reconnect") return { type };
  if (type === "want_symbols") {
    if (!Array.isArray(symbols) || symbols.length > ENGINE_MAX_SYMBOLS) return null;
    return symbols.every((symbol) => typeof symbol === "string" && ENGINE_SYMBOL.test(symbol)) ? { type, symbols: symbols as string[] } : null;
  }
  if (typeof id !== "string" || !ENGINE_KEY_ID.test(id)) return null;
  if (type === "set_key_disabled") return typeof disabled === "boolean" ? { type, id, disabled } : null;
  if (type === "key_in_use_elsewhere" || type === "retry_key") return { type, id };
  return null;
}

export function parseCommand(data: unknown): VaultCommand | { readonly type: "unknown"; readonly id: number } | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, id, ticket, expiresAt, orderAllowed, version, blob, view, broker, command } = data as {
    type?: unknown;
    id?: unknown;
    ticket?: unknown;
    expiresAt?: unknown;
    orderAllowed?: unknown;
    version?: unknown;
    blob?: unknown;
    view?: unknown;
    broker?: unknown;
    command?: unknown;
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
  if (type === "engine_hello") return Number.isSafeInteger(version) ? { type, id, version: version as number } : { type: "unknown", id };
  if (type === "engine_command") {
    const parsed = parseEngineCommand(command);
    return parsed ? { type, id, command: parsed } : { type: "unknown", id };
  }
  if (type === "disconnect" || type === "lock" || type === "status") return { type, id };
  return { type: "unknown", id };
}
