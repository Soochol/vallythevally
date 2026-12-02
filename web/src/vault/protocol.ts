export type VaultBroker = "kiwoom" | "kis";

export type VaultCommand =
  | { readonly type: "connect"; readonly id: number; readonly ticket: string }
  | { readonly type: "disconnect"; readonly id: number }
  | { readonly type: "lock"; readonly id: number }
  | { readonly type: "status"; readonly id: number }
  | { readonly type: "lease"; readonly id: number; readonly ticket: string; readonly expiresAt: number; readonly orderAllowed: boolean };

export const VAULT_COMMANDS: readonly VaultCommand["type"][] = ["connect", "disconnect", "lock", "status", "lease"];

export interface VaultStatus {
  readonly keys: number;
  readonly brokers: readonly VaultBroker[];
  readonly connected: boolean;
}

export type VaultFailure = "bad_lease" | "no_keys" | "bad_ticket" | "not_signed_in" | "account_mismatch" | "gateway_key_untrusted" | "gateway_unreachable" | "key_in_use" | "rejected" | "unsupported" | "unknown_command";

export type VaultReply =
  | { readonly type: "ready"; readonly status: VaultStatus }
  | { readonly type: "changed"; readonly reason: "key_removed"; readonly status: VaultStatus }
  | { readonly type: "result"; readonly id: number; readonly status: VaultStatus }
  | { readonly type: "leased"; readonly id: number; readonly envelope: string; readonly expiresAt: number; readonly status: VaultStatus }
  | { readonly type: "failed"; readonly id: number; readonly code: VaultFailure; readonly status: VaultStatus };

export function parseCommand(data: unknown): VaultCommand | { readonly type: "unknown"; readonly id: number } | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, id, ticket, expiresAt, orderAllowed } = data as { type?: unknown; id?: unknown; ticket?: unknown; expiresAt?: unknown; orderAllowed?: unknown };
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  if (type === "connect") return typeof ticket === "string" && ticket.length <= 256 ? { type, id, ticket } : { type: "unknown", id };
  if (type === "lease") return typeof ticket === "string" && ticket.length <= 256 && Number.isSafeInteger(expiresAt) && typeof orderAllowed === "boolean" ? { type, id, ticket, expiresAt: expiresAt as number, orderAllowed } : { type: "unknown", id };
  if (type === "disconnect" || type === "lock" || type === "status") return { type, id };
  return { type: "unknown", id };
}
