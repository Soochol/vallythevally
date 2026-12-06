import type { BrokerRefusal } from "../api/generated/contract/BrokerRefusal";
import type { KeysAccepted } from "../api/generated/contract/KeysAccepted";
import { buffer, fromBase64url, toBase64url, utf8 } from "./bytes";
import { type GatewayKeyCertificate, verifyGatewayKey } from "./certificate";
import { ENVELOPE_MAX_LIFETIME_SECS, envelopeAad, envelopeToBase64url, LEASE_MAX_LIFETIME_SECS, envelopeFromBase64url, encodeEnvelope, HPKE_INFO, ticketParty, type TicketParty } from "./envelope";
import { isBroker } from "./brokerKeys";
import { open, seal } from "./hpke";
import { isSecureUrl } from "./engine/endpoints";
import type { VaultBroker, VaultFailure } from "./protocol";
import { keyFingerprint, type StoredKey, type StoredToken } from "./store";

export interface VaultBaseConfig {
  readonly appOrigin: string;
  readonly kiwoomRestUrl?: string;
  readonly kiwoomWsUrl?: string;
  readonly auditUrl?: string;
}

export interface GatewayVaultConfig extends VaultBaseConfig {
  readonly direct: false;
  readonly gatewayUrl: string;
  readonly rootPublicKey: string;
}

export interface DirectVaultConfig extends VaultBaseConfig {
  readonly direct: true;
}

export type VaultConfig = GatewayVaultConfig | DirectVaultConfig;

export interface Keyring {
  keys(): Promise<StoredKey[]>;
  tokens(): Promise<StoredToken[]>;
  saveTokens(tokens: readonly StoredToken[]): Promise<void>;
  readonly returnKey: CryptoKeyPair;
  readonly returnPublic: Uint8Array;
}

export type ConnectOutcome = { readonly ok: true; readonly brokers: VaultBroker[] } | { readonly ok: false; readonly code: VaultFailure };

const ENVELOPE_LIFETIME_SECS = 60;

export function parseConfig(value: unknown): VaultConfig | null {
  if (typeof value !== "object" || value === null) return null;
  const { appOrigin, gatewayUrl, rootPublicKey, direct, kiwoomRestUrl, kiwoomWsUrl, auditUrl } = value as Record<string, unknown>;
  if (typeof appOrigin !== "string") return null;
  if (direct !== undefined && typeof direct !== "boolean") return null;
  try {
    if (new URL(appOrigin).origin !== appOrigin) return null;
  } catch {
    return null;
  }
  if ((kiwoomRestUrl !== undefined && !isSecureUrl(kiwoomRestUrl, "https:")) || (kiwoomWsUrl !== undefined && !isSecureUrl(kiwoomWsUrl, "wss:")) || (auditUrl !== undefined && !isSecureUrl(auditUrl, "https:"))) return null;
  const base: VaultBaseConfig = {
    appOrigin,
    ...(kiwoomRestUrl === undefined ? {} : { kiwoomRestUrl }),
    ...(kiwoomWsUrl === undefined ? {} : { kiwoomWsUrl }),
    ...(auditUrl === undefined ? {} : { auditUrl: auditUrl.replace(/\/+$/, "") }),
  };
  if (direct === true) return { ...base, direct: true };
  if (typeof gatewayUrl !== "string" || typeof rootPublicKey !== "string") return null;
  try {
    if (new URL(gatewayUrl).protocol !== "https:") return null;
    if (fromBase64url(rootPublicKey).length !== 65) return null;
  } catch {
    return null;
  }
  return {
    ...base,
    direct: false,
    gatewayUrl: gatewayUrl.replace(/\/+$/, ""),
    rootPublicKey,
  };
}

function parseBrokerRefusal(value: unknown): BrokerRefusal | null {
  if (value === "ip_not_registered" || value === "key_rejected" || value === "broker_down") return value;
  return null;
}

export function mapGatewayRejection(status: number, body: unknown): VaultFailure {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  const refusal = parseBrokerRefusal(record?.refusal);
  const code = typeof record?.code === "string" ? record.code : null;
  if (status === 401 || code === "bad_signature") return "bad_ticket";
  if (refusal === "ip_not_registered") return "ip_not_registered";
  if (refusal === "key_rejected") return "key_rejected";
  if (refusal === "broker_down") return "broker_unavailable";
  if (code === "key_in_use") return "key_in_use";
  if (status === 429) return "busy";
  if (code === "cell_full") return "cell_full";
  if (status === 503) return "gateway_unreachable";
  if (code === "rate_limited" || code === "broker_unavailable") return "broker_unavailable";
  return "rejected";
}

async function currentTokens(keys: readonly StoredKey[], tokens: readonly StoredToken[], nowSecs: number): Promise<StoredToken[]> {
  const prints = new Set(await Promise.all(keys.map(async (key) => `${key.broker}|${toBase64url(await keyFingerprint(key))}`)));
  return tokens.filter((token) => prints.has(`${token.broker}|${token.keyFingerprint}`) && token.expiresAt > nowSecs);
}

function isStoredToken(value: unknown): value is StoredToken {
  if (typeof value !== "object" || value === null) return false;
  const token = value as Record<string, unknown>;
  return isBroker(token.broker) && typeof token.keyFingerprint === "string" && typeof token.accessToken === "string" && token.accessToken.length > 0 && typeof token.proof === "string" && Number.isSafeInteger(token.expiresAt) && (token.approvalKey === undefined || typeof token.approvalKey === "string");
}

export async function sessionAccount(config: VaultBaseConfig, fetcher: typeof fetch): Promise<string | null> {
  try {
    const response = await fetcher(`${config.appOrigin}/v1/session`, { credentials: "include", headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    const view = (await response.json()) as { account?: unknown };
    return typeof view.account === "string" ? view.account : null;
  } catch {
    return null;
  }
}

async function openReturnedTokens(keyring: Keyring, sealedText: string, party: TicketParty, nowSecs: number): Promise<StoredToken[] | null> {
  try {
    const envelope = envelopeFromBase64url(sealedText);
    if (envelope.purpose !== "tokens_to_vault" || envelope.expiresAt <= nowSecs) return null;
    const plain = await open(keyring.returnKey.privateKey, keyring.returnPublic, HPKE_INFO.tokens_to_vault, envelopeAad(envelope, party), envelope);
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as { tokens?: StoredToken[] };
    plain.fill(0);
    return Array.isArray(parsed.tokens) && parsed.tokens.every(isStoredToken) ? parsed.tokens : null;
  } catch {
    return null;
  }
}

export async function connectKeys(config: GatewayVaultConfig, keyring: Keyring, ticket: string, fetcher: typeof fetch = fetch, nowSecs: () => number = () => Math.floor(Date.now() / 1000)): Promise<ConnectOutcome> {
  let party: TicketParty;
  try {
    party = ticketParty(ticket);
  } catch {
    return { ok: false, code: "bad_ticket" };
  }
  const keys = await keyring.keys();
  if (keys.length === 0) return { ok: false, code: "no_keys" };
  const account = await sessionAccount(config, fetcher);
  if (account === null) return { ok: false, code: "not_signed_in" };
  if (account !== toBase64url(party.account)) return { ok: false, code: "account_mismatch" };
  let certificate: GatewayKeyCertificate;
  try {
    const response = await fetcher(`${config.gatewayUrl}/v1/gateway-key`, { credentials: "omit" });
    if (!response.ok) return { ok: false, code: "gateway_unreachable" };
    certificate = (await response.json()) as GatewayKeyCertificate;
  } catch {
    return { ok: false, code: "gateway_unreachable" };
  }
  const now = nowSecs();
  const gateway = await verifyGatewayKey(certificate, fromBase64url(config.rootPublicKey), now);
  if (!gateway) return { ok: false, code: "gateway_key_untrusted" };
  const stored = await keyring.tokens();
  const tokens = await currentTokens(keys, stored, now);
  const bundle = { keys, tokens, tokenReturnKey: toBase64url(keyring.returnPublic) };
  const head = { purpose: "keys_to_gateway" as const, recipient: gateway.recipient, expiresAt: now + Math.min(ENVELOPE_LIFETIME_SECS, ENVELOPE_MAX_LIFETIME_SECS), nonce: crypto.getRandomValues(new Uint8Array(16)) };
  const plain = utf8(JSON.stringify(bundle));
  const sealed = await seal(gateway.publicKey, HPKE_INFO.keys_to_gateway, envelopeAad(head, party), plain);
  plain.fill(0);
  let response: Response;
  try {
    response = await fetcher(`${config.gatewayUrl}/v1/keys`, { method: "POST", credentials: "omit", headers: { Authorization: `Bearer ${ticket}`, "Content-Type": "application/octet-stream" }, body: buffer(encodeEnvelope({ ...head, ...sealed })) });
  } catch {
    return { ok: false, code: "gateway_unreachable" };
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    return { ok: false, code: mapGatewayRejection(response.status, body) };
  }
  const accepted = (await response.json()) as KeysAccepted;
  if (accepted.sealedTokens) {
    const returned = await openReturnedTokens(keyring, accepted.sealedTokens, party, nowSecs());
    if (returned) {
      const replaced = new Set(returned.map((token) => `${token.broker}|${token.keyFingerprint}`));
      await keyring.saveTokens([...tokens.filter((token) => !replaced.has(`${token.broker}|${token.keyFingerprint}`)), ...returned]);
    }
  }
  return { ok: true, brokers: accepted.reply.brokers };
}

export type LeaseOutcome = { readonly ok: true; readonly envelope: string } | { readonly ok: false; readonly code: VaultFailure };

export async function sealLease(config: GatewayVaultConfig, keyring: Keyring, ticket: string, expiresAt: number, orderAllowed: boolean, fetcher: typeof fetch = fetch, nowSecs: () => number = () => Math.floor(Date.now() / 1000)): Promise<LeaseOutcome> {
  let party: TicketParty;
  try {
    party = ticketParty(ticket);
  } catch {
    return { ok: false, code: "bad_ticket" };
  }
  const now = nowSecs();
  if (expiresAt <= now || expiresAt - now > LEASE_MAX_LIFETIME_SECS) return { ok: false, code: "bad_lease" };
  const keys = await keyring.keys();
  if (keys.length === 0) return { ok: false, code: "no_keys" };
  const account = await sessionAccount(config, fetcher);
  if (account === null) return { ok: false, code: "not_signed_in" };
  if (account !== toBase64url(party.account)) return { ok: false, code: "account_mismatch" };
  let certificate: GatewayKeyCertificate;
  try {
    const response = await fetcher(`${config.gatewayUrl}/v1/gateway-lease-key`, { credentials: "omit" });
    if (!response.ok) return { ok: false, code: "gateway_unreachable" };
    certificate = (await response.json()) as GatewayKeyCertificate;
  } catch {
    return { ok: false, code: "gateway_unreachable" };
  }
  const lease = await verifyGatewayKey(certificate, fromBase64url(config.rootPublicKey), now);
  if (!lease) return { ok: false, code: "gateway_key_untrusted" };
  const head = { purpose: "lease_to_gateway" as const, recipient: lease.recipient, expiresAt, nonce: crypto.getRandomValues(new Uint8Array(16)) };
  const plain = utf8(JSON.stringify({ keys, orderAllowed }));
  const sealed = await seal(lease.publicKey, HPKE_INFO.lease_to_gateway, envelopeAad(head, party), plain);
  plain.fill(0);
  return { ok: true, envelope: envelopeToBase64url({ ...head, ...sealed }) };
}
