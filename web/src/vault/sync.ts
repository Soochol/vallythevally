import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import type { VaultKdf } from "../api/generated/contract/VaultKdf";
import { isBroker } from "./brokerKeys";
import { buffer, fromBase64url, toBase64url, utf8 } from "./bytes";
import type { StoredKey } from "./store";

export const VAULT_BLOB_FORMAT = 1;
export const PBKDF2_MIN_ITERATIONS = 600_000;
export const ARGON2ID_MIN_MEMORY_KIB = 64 * 1024;
export const ARGON2ID_MIN_ITERATIONS = 3;
export const DEFAULT_KDF: VaultKdf = { kind: "pbkdf2_sha256", iterations: PBKDF2_MIN_ITERATIONS };
const SALT_BYTES = 16;
const IV_BYTES = 12;

export type SyncFailure = "wrong_password" | "weak_kdf" | "bad_blob" | "open_failed";

export function kdfText(kdf: VaultKdf): string {
  return kdf.kind === "argon2id" ? `argon2id:m=${kdf.memoryKib},t=${kdf.iterations},p=${kdf.parallelism}` : `pbkdf2-sha256:i=${kdf.iterations}`;
}

export function kdfMeetsFloor(kdf: VaultKdf): boolean {
  return kdf.kind === "argon2id" ? kdf.memoryKib >= ARGON2ID_MIN_MEMORY_KIB && kdf.iterations >= ARGON2ID_MIN_ITERATIONS && kdf.parallelism >= 1 : kdf.iterations >= PBKDF2_MIN_ITERATIONS;
}

function aad(account: string, format: number, kdf: VaultKdf, version: number): Uint8Array {
  return utf8(`tikk-vault-sync-v1\n${account}\n${format}\n${kdfText(kdf)}\n${version}`);
}

async function derive(password: string, salt: Uint8Array, kdf: VaultKdf): Promise<CryptoKey | null> {
  if (kdf.kind !== "pbkdf2_sha256") return null;
  const secret = utf8(password);
  try {
    const base = await crypto.subtle.importKey("raw", buffer(secret), "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: buffer(salt), iterations: kdf.iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally {
    secret.fill(0);
  }
}

function plainKeys(keys: readonly StoredKey[]): StoredKey[] {
  return keys.map(({ broker, label, appKey, appSecret, htsId, accountNo }) => ({ broker, label, appKey, appSecret, ...(htsId ? { htsId } : {}), ...(accountNo ? { accountNo } : {}) }));
}

export async function sealKeys(keys: readonly StoredKey[], password: string, account: string, version: number, kdf: VaultKdf = DEFAULT_KDF, random: (count: number) => Uint8Array = (count) => crypto.getRandomValues(new Uint8Array(count))): Promise<VaultBlob> {
  const salt = random(SALT_BYTES);
  const iv = random(IV_BYTES);
  const key = await derive(password, salt, kdf);
  if (key === null) throw new Error("이 브라우저에서 쓸 수 없는 키 유도 방식입니다");
  const plain = utf8(JSON.stringify({ keys: plainKeys(keys) }));
  try {
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(iv), additionalData: buffer(aad(account, VAULT_BLOB_FORMAT, kdf, version)) }, key, buffer(plain));
    return { format: VAULT_BLOB_FORMAT, version, kdf, salt: toBase64url(salt), iv: toBase64url(iv), ciphertext: toBase64url(new Uint8Array(sealed)) };
  } finally {
    plain.fill(0);
  }
}

function isStoredKey(value: unknown): value is StoredKey {
  if (typeof value !== "object" || value === null) return false;
  const key = value as Record<string, unknown>;
  const optional = (field: unknown) => field === undefined || typeof field === "string";
  return isBroker(key.broker) && typeof key.label === "string" && typeof key.appKey === "string" && typeof key.appSecret === "string" && optional(key.htsId) && optional(key.accountNo);
}

export async function openKeys(blob: VaultBlob, password: string, account: string): Promise<{ readonly ok: true; readonly keys: StoredKey[] } | { readonly ok: false; readonly code: SyncFailure }> {
  if (blob.format !== VAULT_BLOB_FORMAT) return { ok: false, code: "bad_blob" };
  if (!kdfMeetsFloor(blob.kdf)) return { ok: false, code: "weak_kdf" };
  let salt: Uint8Array;
  let iv: Uint8Array;
  let data: Uint8Array;
  try {
    [salt, iv, data] = [fromBase64url(blob.salt), fromBase64url(blob.iv), fromBase64url(blob.ciphertext)];
  } catch {
    return { ok: false, code: "bad_blob" };
  }
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) return { ok: false, code: "bad_blob" };
  let key: CryptoKey | null;
  try {
    key = await derive(password, salt, blob.kdf);
  } catch {
    return { ok: false, code: "open_failed" };
  }
  if (key === null) return { ok: false, code: "weak_kdf" };
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(iv), additionalData: buffer(aad(account, blob.format, blob.kdf, blob.version)) }, key, buffer(data)));
  } catch {
    return { ok: false, code: "wrong_password" };
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as { keys?: unknown };
    return Array.isArray(parsed.keys) && parsed.keys.every(isStoredKey) ? { ok: true, keys: parsed.keys } : { ok: false, code: "bad_blob" };
  } catch {
    return { ok: false, code: "bad_blob" };
  } finally {
    plain.fill(0);
  }
}
