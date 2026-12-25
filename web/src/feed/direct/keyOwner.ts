import type { KeyOwnerConflict } from "../../api/generated/contract/KeyOwnerConflict";
import type { KeyOwnerPlace } from "../../api/generated/contract/KeyOwnerPlace";
import { deviceStorage } from "../../lib/deviceStorage";
import { accountFetch } from "../../session/accountFetch";
import { isDesktopApp } from "../../shell";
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

export const KEY_OWNER_CHANNEL = "tikk-key-owner";

export type OwnerRequest = { readonly type: "takeover" | "keep_off"; readonly id: string };

export interface OwnerChannel {
  post(request: OwnerRequest): void;
  listen(handler: (request: OwnerRequest) => void): () => void;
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
  readonly channel?: OwnerChannel | null;
  readonly place?: KeyOwnerPlace;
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
  private readonly heldElsewhere = new Set<string>();
  private readonly claiming = new Set<string>();
  private readonly retries = new Map<string, unknown>();
  private holderValue: string | null = null;
  private active = false;
  private started = false;
  private engine: EngineState = "off";
  private beatTimer: unknown = null;
  private releaseLock: (() => void) | null = null;
  private stopChannel: (() => void) | null = null;

  constructor(
    private readonly deps: KeyOwnerDeps,
    private readonly port: KeyOwnerPort,
    private readonly report: OwnerReport,
    private readonly heardOrderVersion?: (version: number) => void,
    private readonly readOrderLedger?: () => void,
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
    this.stopChannel = this.deps.channel?.listen((request) => this.requested(request)) ?? null;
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
    this.stopChannel?.();
    this.stopChannel = null;
    this.releaseLock?.();
    this.releaseLock = null;
    this.clearBeat();
    for (const handle of this.retries.values()) this.deps.clearTimer(handle);
    this.retries.clear();
    this.owned.clear();
    this.heldElsewhere.clear();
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

  async takeover(id: string): Promise<void> {
    const listing = this.listings.get(id);
    if (!listing) return;
    if (!this.active) return this.deps.channel?.post({ type: "takeover", id });
    if (this.claiming.has(id)) return;
    const handle = this.retries.get(id);
    if (handle !== undefined) this.deps.clearTimer(handle);
    this.retries.delete(id);
    this.claiming.add(id);
    try {
      await this.tryClaim(listing, true);
    } finally {
      this.claiming.delete(id);
    }
  }

  keepOff(id: string): void {
    const listing = this.listings.get(id);
    this.port.command({ type: "set_key_disabled", id, disabled: true });
    if (!listing) return;
    if (!this.active) return this.deps.channel?.post({ type: "keep_off", id });
    this.letGo(listing);
  }

  private requested(request: OwnerRequest): void {
    if (!this.active) return;
    if (request.type === "takeover") void this.takeover(request.id);
    else {
      const listing = this.listings.get(request.id);
      if (listing) this.letGo(listing);
    }
  }

  private letGo(listing: EngineKeyListing): void {
    this.forget(listing.id);
    void this.post("release", listing);
    this.report(listing.id, "pending");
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
    this.heldElsewhere.clear();
    for (const handle of this.retries.values()) this.deps.clearTimer(handle);
    this.retries.clear();
    this.clearBeat();
  }

  private forget(id: string): void {
    this.owned.delete(id);
    this.heldElsewhere.delete(id);
    const handle = this.retries.get(id);
    if (handle !== undefined) this.deps.clearTimer(handle);
    this.retries.delete(id);
    this.clearIdleBeat();
  }

  private claimMissing(): void {
    if (!this.active || (this.engine !== "starting" && this.engine !== "ready")) return;
    for (const listing of this.listings.values()) {
      if (listing.disabled === true || this.owned.has(listing.id) || this.claiming.has(listing.id) || this.retries.has(listing.id)) continue;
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

  private async tryClaim(listing: EngineKeyListing, takeover = false): Promise<ClaimResult> {
    const fingerprint = fingerprintHex(listing.id);
    if (fingerprint === null) return "elsewhere";
    let boundOnce = false;
    for (;;) {
      let response: Response;
      try {
        const signedAtMs = this.deps.now();
        const place: KeyOwnerPlace = this.deps.place ?? "web";
        const signature = base64url(await this.deps.signer.sign(claimSigningInput(listing.broker, fingerprint, place, this.holder, takeover, signedAtMs)));
        response = await this.post("claim", listing, { place, takeover, signedAtMs, signature });
      } catch {
        return "failed";
      }
      if (response.status === 200) {
        if (!this.active || !this.listings.has(listing.id)) return "owned";
        this.owned.add(listing.id);
        this.heldElsewhere.delete(listing.id);
        this.port.command({ type: "key_owner", id: listing.id, owned: true });
        if (takeover) this.port.command({ type: "retry_key", id: listing.id });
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
      if (code === "account_changed") return "failed";
      if (response.status === 409) {
        const conflict = await conflictOf(response);
        this.port.command({ type: "key_owner", id: listing.id, owned: false });
        this.report(listing.id, "elsewhere", conflict);
        if (this.active && this.listings.has(listing.id)) this.watchElsewhere(listing.id);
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

  private watchElsewhere(id: string): void {
    this.heldElsewhere.add(id);
    this.ensureBeat();
  }

  private clearIdleBeat(): void {
    if (this.owned.size === 0 && this.heldElsewhere.size === 0) this.clearBeat();
  }

  private clearBeat(): void {
    if (this.beatTimer !== null) this.deps.clearTimer(this.beatTimer);
    this.beatTimer = null;
  }

  private async beat(): Promise<void> {
    if (this.owned.size === 0 && this.heldElsewhere.size > 0) this.readOrderLedger?.();
    for (const id of [...this.owned]) {
      const listing = this.listings.get(id);
      if (!listing || !this.active) continue;
      let response: Response;
      try {
        response = await this.post("beat", listing);
      } catch {
        continue;
      }
      if (response.ok) {
        const version = await orderVersionOf(response);
        if (version !== null) this.heardOrderVersion?.(version);
        continue;
      }
      if (response.status !== 409) continue;
      const code = (await conflictOf(response)).code;
      if (code === "account_changed" || !this.owned.has(id)) continue;
      this.owned.delete(id);
      if (code === "taken_over") {
        this.port.command({ type: "key_owner", id, owned: false });
        this.report(id, "taken_over");
        this.heldElsewhere.add(id);
      } else {
        this.claimMissing();
      }
    }
    this.clearIdleBeat();
  }
}

async function orderVersionOf(response: Response): Promise<number | null> {
  try {
    const body = (await response.clone().json()) as { orderVersion?: unknown };
    return typeof body.orderVersion === "number" && Number.isSafeInteger(body.orderVersion) ? body.orderVersion : null;
  } catch {
    return null;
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

function browserOwnerChannel(): OwnerChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel(KEY_OWNER_CHANNEL);
  return {
    post: (request) => channel.postMessage(request),
    listen: (handler) => {
      const listener = (event: MessageEvent<OwnerRequest>) => {
        const { type, id } = event.data ?? {};
        if ((type === "takeover" || type === "keep_off") && typeof id === "string") handler({ type, id });
      };
      channel.addEventListener("message", listener);
      return () => channel.removeEventListener("message", listener);
    },
  };
}

const FORGETFUL_STORAGE: KeyOwnerDeps["storage"] = { getItem: () => null, setItem: () => undefined };

export function browserKeyOwnerDeps(signer: DeviceSigner): KeyOwnerDeps {
  return {
    fetch: accountFetch,
    signer,
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as number),
    locks: typeof navigator !== "undefined" && navigator.locks ? { request: (name, callback) => navigator.locks.request(name, callback) } : null,
    storage: deviceStorage() ?? FORGETFUL_STORAGE,
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    channel: browserOwnerChannel(),
    place: isDesktopApp() ? "app" : "web",
  };
}
