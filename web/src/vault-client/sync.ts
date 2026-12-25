import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import type { VaultBlobConflict } from "../api/generated/contract/VaultBlobConflict";
import type { VaultBlobView } from "../api/generated/contract/VaultBlobView";
import { ApiRequestError } from "../api/http";
import { withReadRetry } from "../api/retry";
import { useServerClock } from "../api/serverClock";
import { base64url, bindDeviceKey, type DeviceSigner } from "../feed/ticket";
import { accountFetch } from "../session/accountFetch";
import { kdfText } from "../vault/sync";
import { toward } from "../lib/josa";

const CONTEXT = "tikk-vault-blob-v1";
const PATH = "/v1/vault-blob";
const VERSION_KEY = "tikk.vault-sync.version";
const versionKey = (account: string) => `${VERSION_KEY}.${account}`;
const strongVersionKey = (account: string) => `tikk.vault-sync.strong-version.${account}`;

export const VAULT_SYNC_AUDIT_KEY = ["vault-sync", "downloads"] as const;

export function vaultSyncProblemText(error: unknown): string {
  if (error instanceof VaultSyncError && error.code === "vault_reads_exhausted") return "금고 묶음 내려받기가 한 시간 한도를 넘었습니다.";
  if (error instanceof VaultSyncError && error.status === 429) return "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.";
  if (error instanceof VaultSyncError && error.status === 401) return "로그인 상태를 확인하지 못했습니다.";
  if (error instanceof VaultSyncError && error.code === "account_changed") return "다른 계정으로 로그인되어 있습니다.";
  return "키 암호화 서버 저장 요청이 실패했습니다.";
}

export type BlobWrite = { readonly ok: true; readonly view: VaultBlobView | null } | { readonly ok: false; readonly latestVersion: number | null };

export class VaultSyncError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`키 암호화 서버 저장 요청이 ${toward(`${status}${code ? ` ${code}` : ""}`)} 끝났습니다`);
  }
}

async function digest(text: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

export async function putSigningInput(readVersion: number, blob: VaultBlob, signedAtMs: number): Promise<string> {
  return `${CONTEXT}\nput\n${readVersion}\n${blob.version}\n${blob.format}\n${kdfText(blob.kdf)}\n${blob.salt}\n${blob.iv}\n${await digest(blob.ciphertext)}\n${signedAtMs}`;
}

export const deleteSigningInput = (readVersion: number, signedAtMs: number): string => `${CONTEXT}\ndelete\n${readVersion}\n${signedAtMs}`;

export const readSigningInput = (signedAtMs: number): string => `${CONTEXT}\nget\n${signedAtMs}`;

type SendResult =
  | { readonly ok: true; readonly response: Response }
  | { readonly ok: false; readonly status: number; readonly code: string | null; readonly body: unknown };

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function errorCodeOf(body: unknown): string | null {
  if (body !== null && typeof body === "object" && "code" in body && typeof body.code === "string") return body.code;
  return null;
}

function conflictVersion(body: unknown): number | null {
  if (body !== null && typeof body === "object" && "latestVersion" in body) return (body as VaultBlobConflict).latestVersion;
  return null;
}

function retryAtOf(body: unknown): number | null {
  if (body !== null && typeof body === "object" && "retryAt" in body && typeof body.retryAt === "number" && Number.isFinite(body.retryAt)) {
    return body.retryAt;
  }
  return null;
}

async function signedSend(signer: DeviceSigner, send: (signedAtMs: number) => Promise<Response>, fetcher: typeof fetch, now: () => number): Promise<SendResult> {
  let last = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const signedAtMs = Math.max(now(), last + 1);
    last = signedAtMs;
    const response = await send(signedAtMs);
    useServerClock.getState().observe(response.headers.get("Date"), performance.now());
    if (response.ok) return { ok: true, response };
    const body = await readJsonBody(response);
    const code = errorCodeOf(body);
    if (code === "device_key_required") await bindDeviceKey(signer, fetcher, now);
    else if (code !== "replayed_signature") return { ok: false, status: response.status, code, body };
  }
  throw new VaultSyncError(409, "replayed_signature");
}

const json = { "Content-Type": "application/json" };

export async function fetchBlob(signer: DeviceSigner, fetcher: typeof fetch = accountFetch, now: () => number = Date.now): Promise<VaultBlobView | null> {
  const pending: { wrapped: { readonly sentinel: ApiRequestError; readonly original: unknown } | null } = { wrapped: null };
  try {
    return await withReadRetry(async () => {
      const result = await signedSend(
        signer,
        async (signedAtMs) => {
          const signature = base64url(await signer.sign(readSigningInput(signedAtMs)));
          try {
            return await fetcher(PATH, { credentials: "include", headers: { "x-tikk-signed-at": String(signedAtMs), "x-tikk-signature": signature } });
          } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            const sentinel = new ApiRequestError("network", "서버에 연결하지 못했습니다");
            pending.wrapped = { sentinel, original: error };
            throw sentinel;
          }
        },
        fetcher,
        now,
      );
      if (!result.ok) {
        if (result.status === 404) return null;
        const retryAt = result.status === 429 || result.status === 503 ? retryAtOf(result.body) : null;
        const original = new VaultSyncError(result.status, result.code);
        if (retryAt !== null) {
          const sentinel = new ApiRequestError(result.status === 503 ? "collector_unavailable" : "internal", result.code ?? (result.status === 429 ? "rate_limited" : "unavailable"), {
            reason: result.status === 429 ? "rate_limited" : null,
            retryAt,
          });
          pending.wrapped = { sentinel, original };
          throw sentinel;
        }
        throw original;
      }
      return (await result.response.json()) as VaultBlobView;
    });
  } catch (error) {
    if (pending.wrapped !== null && error === pending.wrapped.sentinel) throw pending.wrapped.original;
    throw error;
  }
}

export async function putBlob(signer: DeviceSigner, readVersion: number, blob: VaultBlob, fetcher: typeof fetch = accountFetch, now: () => number = Date.now): Promise<BlobWrite> {
  const result = await signedSend(signer, async (signedAtMs) => fetcher(PATH, { method: "PUT", credentials: "include", headers: json, body: JSON.stringify({ readVersion, blob, signedAtMs, signature: base64url(await signer.sign(await putSigningInput(readVersion, blob, signedAtMs))) }) }), fetcher, now);
  if (!result.ok) {
    if (result.status === 409 && result.code === "version_conflict") return { ok: false, latestVersion: conflictVersion(result.body) };
    throw new VaultSyncError(result.status, result.code);
  }
  return { ok: true, view: (await result.response.json()) as VaultBlobView };
}

export async function deleteBlob(signer: DeviceSigner, readVersion: number, fetcher: typeof fetch = accountFetch, now: () => number = Date.now): Promise<BlobWrite> {
  const result = await signedSend(signer, async (signedAtMs) => fetcher(PATH, { method: "DELETE", credentials: "include", headers: json, body: JSON.stringify({ readVersion, signedAtMs, signature: base64url(await signer.sign(deleteSigningInput(readVersion, signedAtMs))) }) }), fetcher, now);
  if (!result.ok) {
    if (result.status === 409 && result.code === "version_conflict") return { ok: false, latestVersion: conflictVersion(result.body) };
    throw new VaultSyncError(result.status, result.code);
  }
  return { ok: true, view: null };
}

export async function resetSyncBlob(
  signer: DeviceSigner,
  knownVersion: number | null,
  fetcher: typeof fetch = accountFetch,
  now: () => number = Date.now,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly latestVersion: number | null }> {
  let written = await deleteBlob(signer, knownVersion ?? 0, fetcher, now);
  if (!written.ok && written.latestVersion !== null) {
    written = await deleteBlob(signer, written.latestVersion, fetcher, now);
  }
  return written.ok ? { ok: true } : written;
}

export function rememberedVersion(account: string): number | null {
  try {
    const value = Number(localStorage.getItem(versionKey(account)));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function rememberVersion(account: string, version: number | null): void {
  try {
    localStorage.removeItem(VERSION_KEY);
    if (version === null) {
      localStorage.removeItem(versionKey(account));
      localStorage.removeItem(strongVersionKey(account));
    } else localStorage.setItem(versionKey(account), String(version));
  } catch {
    return;
  }
}

export function rememberStrongPassword(account: string, version: number): void {
  try {
    localStorage.setItem(strongVersionKey(account), String(version));
  } catch {
    return;
  }
}

export function hasStrongPassword(account: string, version: number): boolean {
  try {
    return localStorage.getItem(strongVersionKey(account)) === String(version);
  } catch {
    return false;
  }
}
