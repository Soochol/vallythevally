import type { ApiErrorBody } from "../api/generated/contract/ApiErrorBody";
import type { Audience } from "../api/generated/contract/Audience";
import type { DeviceKeyBinding } from "../api/generated/contract/DeviceKeyBinding";
import type { TicketGrant } from "../api/generated/contract/TicketGrant";
import type { TicketRequest } from "../api/generated/contract/TicketRequest";
import { accountFetch } from "../session/accountFetch";

export interface DeviceSigner {
  publicKey(): Promise<Uint8Array>;
  sign(message: string): Promise<Uint8Array>;
}

export class TicketError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`입장권을 받지 못했다: ${status} ${code ?? ""}`.trim());
  }
}

export function base64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as Partial<ApiErrorBody>;
    return typeof body.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

async function postJson(fetcher: typeof fetch, path: string, body: unknown): Promise<Response> {
  return fetcher(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
}

export async function bindDeviceKey(signer: DeviceSigner, fetcher: typeof fetch = accountFetch, now: () => number = Date.now): Promise<void> {
  const publicKey = base64url(await signer.publicKey());
  const signedAtMs = now();
  const binding: DeviceKeyBinding = { publicKey, signedAtMs, signature: base64url(await signer.sign(`tikk-device-key-v1\n${publicKey}\n${signedAtMs}`)) };
  const response = await postJson(fetcher, "/v1/device-key", binding);
  if (!response.ok) throw new TicketError(response.status, await errorCode(response));
}

export async function fetchTicket(signer: DeviceSigner, audience: Audience, fetcher: typeof fetch = accountFetch, now: () => number = Date.now): Promise<TicketGrant> {
  let lastSignedAt = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const signedAtMs = Math.max(now(), lastSignedAt + 1);
    lastSignedAt = signedAtMs;
    const request: TicketRequest = { audience, signedAtMs, signature: base64url(await signer.sign(`tikk-ticket-request-v1\n${audience}\n${signedAtMs}`)) };
    const response = await postJson(fetcher, "/v1/tickets", request);
    if (response.ok) return (await response.json()) as TicketGrant;
    const code = await errorCode(response);
    if (code === "device_key_required") await bindDeviceKey(signer, fetcher, now);
    else if (code !== "replayed_signature") throw new TicketError(response.status, code);
  }
  throw new TicketError(409, "ticket_retries_exhausted");
}

export async function fetchRtTicket(signer: DeviceSigner, fetcher: typeof fetch = accountFetch, now: () => number = Date.now): Promise<string> {
  return (await fetchTicket(signer, "rt", fetcher, now)).ticket;
}

export async function fetchVisitorTicket(fetcher: typeof fetch = fetch): Promise<string> {
  const response = await postJson(fetcher, "/v1/visitor-tickets", {});
  if (!response.ok) throw new TicketError(response.status, await errorCode(response));
  return ((await response.json()) as TicketGrant).ticket;
}

const DB_NAME = "tikk-device";
const STORE = "keys";
const KEY_ID = "device";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function openKeys(): Promise<IDBDatabase> {
  const open = indexedDB.open(DB_NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  return request(open);
}

async function loadOrCreatePair(): Promise<CryptoKeyPair> {
  const db = await openKeys();
  try {
    const stored = (await request(db.transaction(STORE, "readonly").objectStore(STORE).get(KEY_ID))) as CryptoKeyPair | undefined;
    if (stored) return stored;
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    await request(db.transaction(STORE, "readwrite").objectStore(STORE).put(pair, KEY_ID));
    return pair;
  } finally {
    db.close();
  }
}

export function browserDeviceSigner(): DeviceSigner {
  let pair: Promise<CryptoKeyPair> | null = null;
  const keys = () =>
    (pair ??= (navigator.locks ? (navigator.locks.request("tikk-device-key", loadOrCreatePair) as Promise<CryptoKeyPair>) : loadOrCreatePair()).catch((error: unknown) => {
      pair = null;
      throw error;
    }));
  return {
    publicKey: async () => new Uint8Array(await crypto.subtle.exportKey("raw", (await keys()).publicKey)),
    sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, (await keys()).privateKey, new TextEncoder().encode(message))),
  };
}
