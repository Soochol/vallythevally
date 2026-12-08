import type { PersistedAccumulateState } from "../../accumulate-engine/persistedState";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { EngineKeyListing, EnginePlace } from "../protocol";
import type { DeskEvent, EngineAccountQuery, EngineAccountTarget } from "./types";

export interface AccumulateOrderOutcome {
  readonly key: string;
  readonly outcome: GatewayOutcome;
  readonly text?: string;
}

export interface AccumulateHost {
  readonly auditOrigin: string;
  readonly place: () => EnginePlace;
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly keys: () => readonly EngineKeyListing[];
  readonly accountOf: (keyId: string) => string | null;
  readonly isKeyOwned: (keyId: string) => boolean;
  readonly isKeyOwnershipPending: (keyId: string) => boolean;
  readonly isKeyAccountPending: (keyId: string) => boolean;
  readonly isOrderSwitchReady: () => boolean;
  readonly orderSwitchOn: () => boolean;
  readonly query: (target: EngineAccountTarget, query: EngineAccountQuery) => Promise<GatewayOutcome>;
  readonly placeOrder: (order: SignedOrder) => Promise<AccumulateOrderOutcome>;
  readonly broadcast: (event: unknown) => void;
  readonly loadWasm?: () => Promise<ArrayBuffer>;
  readonly loadState: () => Promise<unknown>;
  readonly saveState: (state: PersistedAccumulateState) => Promise<void>;
}

export interface AccumulateHook {
  onReady?(): void;
  onLocked?(): void;
  onKeysChanged?(keys: readonly EngineKeyListing[]): void;
  onKeyOwnerChanged?(id: string, owned: boolean): void;
  onOrderEvent?(event: DeskEvent): void;
  onPlaceChanged?(place: EnginePlace): void;
  onMessage?(action: string, payload: unknown): Promise<unknown> | unknown;
  replay?(): readonly unknown[];
  dispose?(): void;
}

export type AccumulateHookFactory = (host: AccumulateHost) => AccumulateHook;

export interface AccumulateRegistrationModule {
  readonly createAccumulateHook?: AccumulateHookFactory;
}

let registeredFactory: AccumulateHookFactory | null = null;

export function registerAccumulateHook(factory: AccumulateHookFactory | null): void {
  registeredFactory = factory;
}

export function resolveAccumulateHook(discovered?: Readonly<Record<string, AccumulateRegistrationModule>>): AccumulateHookFactory | null {
  if (registeredFactory !== null) return registeredFactory;
  if (discovered) {
    for (const mod of Object.values(discovered)) {
      if (typeof mod.createAccumulateHook === "function") return mod.createAccumulateHook;
    }
  }
  return null;
}
