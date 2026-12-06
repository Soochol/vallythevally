import type { KeyOwnerConflict } from "../../api/generated/contract/KeyOwnerConflict";
import type { KeyOwnerPlace } from "../../api/generated/contract/KeyOwnerPlace";
import type { EngineAppCommand, EngineKeyListing } from "../../vault/protocol";
import { base64url, bindDeviceKey, type DeviceSigner } from "../ticket";
import type { EngineState } from "../enginePort";

export type KeyOwner = "pending" | "owned" | "elsewhere" | "taken_over";

export interface OwnerDetail {
  readonly place?: KeyOwnerPlace;
  readonly sinceMs?: number;
}

export const KEY_OWNER_HOLDER_STORAGE = "tikk.keyOwnerHolder";
export const KEY_OWNER_LOCK = "tikk-key-owner";
export const KEY_OWNER_BEAT_MS = 30_000;
export const KEY_OWNER_RETRY_MS = 30_000;

export interface OwnerLocks {
  request(name: string, callback: () => Promise<unknown>): Promise<unknown>;
}

export interface KeyOwnerDeps {
  readonly fetch: typeof fetch;
  readonly signer: DeviceSigner;
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly locks: OwnerLocks | null;
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly randomBytes: (length: number) => Uint8Array;
}

export interface KeyOwnerPort {
  command(command: EngineAppCommand): void;
}

export type OwnerReport = (id: string, owner: KeyOwner, detail?: OwnerDetail) => void;

const hexOf = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export function fingerprintHex(id: string): string | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
  const padded = id.replace(/-/g, "+").replace(/_/g, "/") + "=";
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  if (binary.length !== 32) return null;
  return hexOf(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

export function claimSigningInput(broker: string, fingerprint: string, place: string, holder: string, takeover: boolean, signedAtMs: number): string {
  return `tikk-key-owner-claim-v1\n${broker}\n${fingerprint}\n${place}\n${holder}\n${takeover}\n${signedAtMs}`;
}

type ClaimResult = "owned" | "elsewhere" | "failed";

export class KeyOwnerCoordinator {
  private readonly listings = new Map<string, EngineKeyListing>();
  private readonly owned = new Set<string>();
  private readonly claiming = new Set<string>();
  private readonly retries = new Map<string, unknown>();
  private holderValue: string | null = null;
  private active = false;
  private started = false;
  private engine: EngineState = "off";
  private beatTimer: unknown = null;
  private releaseLock: (() => void) | null = null;

  constructor(
    private readonly deps: KeyOwnerDeps,
    private readonly port: KeyOwnerPort,
    private readonly report: OwnerReport,
  ) {}

  get holder(): string {
    if (this.holderValue !== null) return this.holderValue;
    const stored = this.deps.storage.getItem(KEY_OWNER_HOLDER_STORAGE);
    if (stored !== null && /^[0-9a-f]{32}$/.test(stored)) return (this.holderValue = stored);
    const made = hexOf(this.deps.randomBytes(16));
    this.deps.storage.setItem(KEY_OWNER_HOLDER_STORAGE, made);
    return (this.holderValue = made);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    if (this.deps.locks === null) return this.activate();
    void this.deps.locks.request(KEY_OWNER_LOCK, () => {
      if (!this.started) return Promise.resolve();
      this.activate();
      return new Promise<void>((resolve) => {
        this.releaseLock = resolve;
      });
    });
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.active = false;
    this.releaseLock?.();
    this.releaseLock = null;
    this.clearBeat();
    for (const handle of this.retries.values()) this.deps.clearTimer(handle);
    this.retries.clear();
    this.owned.clear();
    this.listings.clear();
  }

  engineState(state: EngineState): void {
    this.engine = state;
    if (state === "unavailable") this.giveUp();
    else this.claimMissing();
  }

  keys(next: readonly EngineKeyListing[]): void {
    const gone = [...this.listings.keys()].filter((id) => !next.some((listing) => listing.id === id));
    for (const id of gone) {
      const listing = this.listings.get(id)!;
      this.listings.delete(id);
      this.forget(id);
      if (this.active) void this.post("release", listing);
    }
    for (const listing of next) this.listings.set(listing.id, listing);
    this.claimMissing();
  }

  private activate(): void {
    this.active = true;
    this.claimMissing();
  }

  private giveUp(): void {
    for (const id of [...this.owned]) {
      const listing = this.listings.get(id);
      if (listing && this.active) void this.post("release", listing);
    }
    this.owned.clear();
    for (const handle of this.retries.values()) this.deps.clearTimer(handle);
    this.retries.clear();
    this.clearBeat();
  }

  private forget(id: string): void {
    this.owned.delete(id);
    const handle = this.retries.get(id);
    if (handle !== undefined) this.deps.clearTimer(handle);
    this.retries.delete(id);
    if (this.owned.size === 0) this.clearBeat();
  }

  private claimMissing(): void {
    if (!this.active || (this.engine !== "starting" && this.engine !== "ready")) return;
    for (const listing of this.listings.values()) {
      if (this.owned.has(listing.id) || this.claiming.has(listing.id) || this.retries.has(listing.id)) continue;
      void this.claim(listing);
    }
  }

  private async claim(listing: EngineKeyListing): Promise<void> {
    this.claiming.add(listing.id);
    let result: ClaimResult = "failed";
    try {
      result = await this.tryClaim(listing);
    } finally {
      this.claiming.delete(listing.id);
    }
    if (!this.active || !this.listings.has(listing.id)) return;
    if (result === "failed") return this.retryLater(listing);
  }

  private retryLater(listing: EngineKeyListing): void {
    const handle = this.deps.setTimer(() => {
      this.retries.delete(listing.id);
      this.claimMissing();
    }, KEY_OWNER_RETRY_MS);
    this.retries.set(listing.id, handle);
  }

  private async tryClaim(listing: EngineKeyListing): Promise<ClaimResult> {
    const fingerprint = fingerprintHex(listing.id);
    if (fingerprint === null) return "elsewhere";
    let boundOnce = false;
    for (;;) {
      let response: Response;
      try {
        const signedAtMs = this.deps.now();
        const signature = base64url(await this.deps.signer.sign(claimSigningInput(listing.broker, fingerprint, "web", this.holder, false, signedAtMs)));
        response = await this.post("claim", listing, { place: "web", takeover: false, signedAtMs, signature });
      } catch {
        return "failed";
      }
      if (response.status === 200) {
        if (!this.active || !this.listings.has(listing.id)) return "owned";
        this.owned.add(listing.id);
        this.port.command({ type: "key_owner", id: listing.id, owned: true });
        this.report(listing.id, "owned");
        this.ensureBeat();
        return "owned";
      }
      const code = await errorCodeOf(response);
      if (code === "device_key_required" && !boundOnce) {
        boundOnce = true;
        try {
          await bindDeviceKey(this.deps.signer, this.deps.fetch, this.deps.now);
        } catch {
          return "failed";
        }
        continue;
      }
      if (response.status === 409) {
        const conflict = await conflictOf(response);
        this.port.command({ type: "key_owner", id: listing.id, owned: false });
        this.report(listing.id, "elsewhere", conflict);
        return "elsewhere";
      }
      return "failed";
    }
  }

  private async post(path: "claim" | "beat" | "release", listing: EngineKeyListing, extra: Record<string, unknown> = {}): Promise<Response> {
    const fingerprint = fingerprintHex(listing.id);
    if (fingerprint === null) throw new Error("키 지문 모양이 아니다");
    const body = { broker: listing.broker, keyFingerprint: fingerprint, holder: this.holder, ...extra };
    return this.deps.fetch(`/v1/key-owners/${path}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
  }

  private ensureBeat(): void {
    if (this.beatTimer !== null) return;
    const tick = () => {
      this.beatTimer = this.deps.setTimer(tick, KEY_OWNER_BEAT_MS);
      void this.beat();
    };
    this.beatTimer = this.deps.setTimer(tick, KEY_OWNER_BEAT_MS);
  }

  private clearBeat(): void {
    if (this.beatTimer !== null) this.deps.clearTimer(this.beatTimer);
    this.beatTimer = null;
  }

  private async beat(): Promise<void> {
    for (const id of [...this.owned]) {
      const listing = this.listings.get(id);
      if (!listing || !this.active) continue;
      let response: Response;
      try {
        response = await this.post("beat", listing);
      } catch {
        continue;
      }
      if (response.status === 204 || response.ok) continue;
      if (response.status !== 409) continue;
      const code = (await conflictOf(response)).code;
      if (!this.owned.has(id)) continue;
      this.owned.delete(id);
      if (code === "taken_over") {
        this.port.command({ type: "key_owner", id, owned: false });
        this.report(id, "taken_over");
      } else {
        this.claimMissing();
      }
    }
    if (this.owned.size === 0) this.clearBeat();
  }
}

async function errorCodeOf(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as { code?: unknown };
    return typeof body.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

async function conflictOf(response: Response): Promise<OwnerDetail & { code: string | null }> {
  try {
    const body = (await response.json()) as Partial<KeyOwnerConflict>;
    return {
      code: typeof body.code === "string" ? body.code : null,
      ...(body.place === "web" || body.place === "app" || body.place === "gateway" ? { place: body.place } : {}),
      ...(typeof body.sinceMs === "number" ? { sinceMs: body.sinceMs } : {}),
    };
  } catch {
    return { code: null };
  }
}

export function browserKeyOwnerDeps(signer: DeviceSigner): KeyOwnerDeps {
  return {
    fetch: (input, init) => fetch(input, init),
    signer,
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as number),
    locks: typeof navigator !== "undefined" && navigator.locks ? { request: (name, callback) => navigator.locks.request(name, callback) } : null,
    storage: localStorage,
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
  };
}
