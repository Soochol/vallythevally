import { create } from "zustand";
import type { BrokerSessionState } from "../api/generated/contract/BrokerSessionState";
import { usePublicMode } from "../api/serverMode";
import { isBrokerDirectHere } from "../shell";
import { accountRefOf } from "../orders/orders";
import { readDirectEnabled } from "../feed/direct/config";
import type { KeyOwner, OwnerDetail } from "../feed/direct/keyOwner";
import { type EngineState, VAULT_UNKNOWN, type VaultReport } from "../feed/enginePort";
import { TOSS_WATCH_SYMBOLS_LIMIT, WATCH_SYMBOLS_PER_KEY } from "../vault-client/directFeedCopy";
import { conditionOfKey } from "../vault-client/keyStates";
import { takesKeyField } from "../vault/brokerKeys";
import type { AppOnlyAccountListing } from "../vault/engine/keys";
import type { EngineAppEvent, EngineKeyView, EnginePoolView } from "../vault/engine/types";
import type { EngineKeyListing } from "../vault/protocol";

export interface PresenceKey {
  readonly id: string;
  readonly broker: EngineKeyListing["broker"];
  readonly alias: string;
  readonly view: EngineKeyView | null;
  readonly owner: KeyOwner;
  readonly ownerDetail: OwnerDetail | null;
  readonly account: string | null;
  readonly disabled: boolean;
}

interface OwnerRecord {
  readonly owner: KeyOwner;
  readonly detail: OwnerDetail | null;
  readonly inferred?: boolean;
}

interface KeyPresenceState {
  readonly vault: VaultReport;
  readonly engine: EngineState;
  readonly engineHeldByOldTab: boolean;
  readonly listings: readonly EngineKeyListing[];
  readonly knownKeyIds: ReadonlySet<string>;
  readonly keyRemovals: number;
  readonly keys: readonly PresenceKey[];
  readonly appOnlyAccounts: readonly AppOnlyAccountListing[];
  readonly pool: EnginePoolView | null;
  readonly seats: ReadonlyMap<string, string>;
  readonly overflow: ReadonlySet<string>;
  readonly sessions: Readonly<Record<string, BrokerSessionState>>;
  readonly views: Readonly<Record<string, EngineKeyView>>;
  readonly accounts: Readonly<Record<string, string>>;
  readonly owners: Readonly<Record<string, OwnerRecord>>;
  setVault(vault: VaultReport): void;
  setEngine(engine: EngineState): void;
  setEngineHeldByOldTab(held: boolean): void;
  receiveKeys(listings: readonly EngineKeyListing[], appOnly?: readonly AppOnlyAccountListing[]): void;
  receiveEvent(event: EngineAppEvent): void;
  setOwner(id: string, owner: KeyOwner, detail?: OwnerDetail): void;
  noteKeyRemoval(): void;
  forgetUnlistedKeys(): void;
}

const EMPTY = { listings: [] as readonly EngineKeyListing[], keys: [] as readonly PresenceKey[], appOnlyAccounts: [] as readonly AppOnlyAccountListing[], pool: null, seats: new Map<string, string>(), overflow: new Set<string>(), sessions: {} as Readonly<Record<string, BrokerSessionState>>, views: {}, accounts: {}, owners: {} };

function holdsAccount(disabled: boolean, view: EngineKeyView | null, owner: KeyOwner): boolean {
  return !disabled && view?.type !== "disabled" && !(view?.type === "blocked" && view.reason === "in_use_elsewhere") && owner !== "elsewhere" && owner !== "taken_over";
}

function derive(listings: readonly EngineKeyListing[], views: KeyPresenceState["views"], accounts: KeyPresenceState["accounts"], owners: KeyPresenceState["owners"]): PresenceKey[] {
  return listings.map((listing) => {
    const view = views[listing.id] ?? null;
    const owner = owners[listing.id]?.owner ?? "pending";
    const disabled = listing.disabled === true;
    return {
      id: listing.id,
      broker: listing.broker,
      alias: listing.alias,
      view,
      owner,
      ownerDetail: owners[listing.id]?.detail ?? null,
      account: holdsAccount(disabled, view, owner) ? (accounts[listing.id] ?? null) : null,
      disabled,
    };
  });
}

function inferredOwner(view: EngineKeyView, current: OwnerRecord | undefined): KeyOwner | null {
  if (current !== undefined && current.inferred !== true && current.owner !== "pending") return null;
  switch (view.type) {
    case "ready":
    case "issuing":
    case "waiting":
      return "owned";
    case "blocked":
      return view.reason === "in_use_elsewhere" ? "elsewhere" : "owned";
    case "disabled":
      return current?.inferred ? "pending" : null;
    case "unsupported":
      return null;
  }
}

const only = <T,>(record: Readonly<Record<string, T>>, ids: ReadonlySet<string>): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));

export const useKeyPresenceStore = create<KeyPresenceState>()((set) => ({
  vault: VAULT_UNKNOWN,
  engine: "off",
  engineHeldByOldTab: false,
  knownKeyIds: new Set<string>(),
  keyRemovals: 0,
  ...EMPTY,
  setVault: (vault) => set({ vault }),
  setEngine: (engine) => set(engine === "ready" || engine === "starting" ? { engine } : { engine, ...EMPTY }),
  setEngineHeldByOldTab: (engineHeldByOldTab) => set({ engineHeldByOldTab }),
  receiveKeys: (listings, appOnly = []) =>
    set((state) => {
      const knownKeyIds = new Set([...listings, ...appOnly].map((key) => key.id));
      if (listings.length === 0) return { ...EMPTY, appOnlyAccounts: appOnly, knownKeyIds };
      const ids = new Set(listings.map((listing) => listing.id));
      const views = only(state.views, ids);
      const accounts = only(state.accounts, ids);
      const owners = only(state.owners, ids);
      const sessions = only(state.sessions, ids);
      return { listings, knownKeyIds, views, accounts, owners, sessions, appOnlyAccounts: appOnly, keys: derive(listings, views, accounts, owners) };
    }),
  receiveEvent: (event) =>
    set((state) => {
      switch (event.type) {
        case "key": {
          const views = { ...state.views, [event.key]: event.view };
          const inferred = inferredOwner(event.view, state.owners[event.key]);
          const owners = inferred === null ? state.owners : { ...state.owners, [event.key]: { owner: inferred, detail: null, inferred: true } };
          const sessions = event.view.type !== "ready" && event.key in state.sessions ? withoutKey(state.sessions, event.key) : state.sessions;
          return { views, owners, sessions, keys: derive(state.listings, views, state.accounts, owners) };
        }
        case "key_account": {
          const accounts = { ...state.accounts, [event.key]: event.account };
          return { accounts, keys: derive(state.listings, state.views, accounts, state.owners) };
        }
        case "seats": {
          const seats = new Map(state.seats);
          for (const [symbol] of event.release) seats.delete(symbol);
          for (const [symbol, key] of event.subscribe) seats.set(symbol, key);
          return { seats, overflow: new Set(event.overflow), pool: event.pool };
        }
        case "session":
          return state.sessions[event.key] === event.state
            ? state
            : { sessions: { ...state.sessions, [event.key]: event.state } };
      }
    }),
  setOwner: (id, owner, detail) =>
    set((state) => {
      const owners = { ...state.owners, [id]: { owner, detail: detail ?? null } };
      return { owners, keys: derive(state.listings, state.views, state.accounts, owners) };
    }),
  noteKeyRemoval: () => set((state) => ({ keyRemovals: state.keyRemovals + 1 })),
  forgetUnlistedKeys: () => set((state) => ({ knownKeyIds: new Set([...state.listings, ...state.appOnlyAccounts].map((key) => key.id)) })),
}));

const withoutKey = <T,>(record: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const next = { ...record };
  delete next[key];
  return next;
};

const SEAT_BROKER: Readonly<Record<PresenceKey["broker"], boolean>> = {
  kiwoom: true,
  kis: false,
  toss: true,
};

export const countsAsSeatKey = (key: Pick<PresenceKey, "broker" | "owner" | "disabled">): boolean =>
  SEAT_BROKER[key.broker] && key.owner === "owned" && !key.disabled;

const isOwnedReadyKey = (key: Pick<PresenceKey, "owner" | "view" | "disabled">): boolean =>
  !key.disabled && key.owner === "owned" && key.view?.type === "ready";

const keySeatReady = (key: Pick<PresenceKey, "broker" | "owner" | "view" | "disabled">): boolean =>
  SEAT_BROKER[key.broker] && isOwnedReadyKey(key);

const isEngineReady = (state: Pick<KeyPresenceState, "engine">): boolean => state.engine === "ready";

const isPoolRunning = (state: Pick<KeyPresenceState, "engine" | "pool">): boolean =>
  isEngineReady(state) && (state.pool === null || state.pool.type === "running");

const brokerPoolReady = (state: Pick<KeyPresenceState, "engine" | "pool">, broker: PresenceKey["broker"]): boolean => {
  switch (broker) {
    case "kiwoom":
      return isPoolRunning(state);
    case "toss":
      return isEngineReady(state);
    case "kis":
      return false;
  }
};

const keyDirectReady = (
  state: Pick<KeyPresenceState, "engine" | "pool">,
  key: Pick<PresenceKey, "broker" | "owner" | "view" | "disabled">,
): boolean => brokerPoolReady(state, key.broker) && keySeatReady(key);

const sessionLive = (session: BrokerSessionState | undefined): boolean => session === undefined || session === "connected";

export const startsKiwoomReconnect = (state: Pick<KeyPresenceState, "listings" | "sessions">, event: EngineAppEvent): boolean =>
  event.type === "session" &&
  event.state === "reconnecting" &&
  state.sessions[event.key] === "connected" &&
  state.listings.some((listing) => listing.id === event.key && listing.broker === "kiwoom");

export const kiwoomSeatReadyCount = (state: Pick<KeyPresenceState, "engine" | "pool" | "keys">): number =>
  isPoolRunning(state) ? state.keys.filter((key) => key.broker === "kiwoom" && isOwnedReadyKey(key)).length : 0;

export const tossSeatReadyCount = (state: Pick<KeyPresenceState, "engine" | "keys">): number =>
  isEngineReady(state) ? state.keys.filter((key) => key.broker === "toss" && isOwnedReadyKey(key)).length : 0;

export const usableDirectKeyCount = (state: Pick<KeyPresenceState, "engine" | "pool" | "keys">): number =>
  state.keys.filter((key) => keyDirectReady(state, key)).length;

export const directUsable = (state: Pick<KeyPresenceState, "engine" | "pool" | "keys">): boolean =>
  usableDirectKeyCount(state) > 0;

export const tossDirectOnly = (state: Pick<KeyPresenceState, "engine" | "pool" | "keys">): boolean =>
  kiwoomSeatReadyCount(state) === 0 && tossSeatReadyCount(state) > 0;

export function watchlistSymbolCap(
  state: Pick<KeyPresenceState, "engine" | "pool" | "keys">,
  publicMode: boolean,
): number | null {
  if (!publicMode) return null;
  const kiwoom = kiwoomSeatReadyCount(state);
  if (kiwoom > 0) return WATCH_SYMBOLS_PER_KEY * kiwoom;
  return tossSeatReadyCount(state) > 0 ? TOSS_WATCH_SYMBOLS_LIMIT : null;
}

export function useWatchlistSymbolCap(): number | null {
  const publicMode = usePublicMode();
  return useKeyPresenceStore((state) => watchlistSymbolCap(state, publicMode));
}

export const directKiwoomUsable = (state: Pick<KeyPresenceState, "engine" | "pool" | "keys">): boolean =>
  kiwoomSeatReadyCount(state) > 0;

export function seatDirectLive(
  state: Pick<KeyPresenceState, "engine" | "pool" | "keys" | "seats" | "sessions">,
  symbol: string,
): boolean {
  const keyId = state.seats.get(symbol);
  if (keyId === undefined) return false;
  const key = state.keys.find((candidate) => candidate.id === keyId);
  return key !== undefined && keyDirectReady(state, key) && sessionLive(state.sessions[keyId]);
}

export const directFeedLive = (state: Pick<KeyPresenceState, "engine" | "pool" | "keys" | "sessions">): boolean =>
  state.keys.some((key) => keyDirectReady(state, key) && sessionLive(state.sessions[key.id]));

export function liveDirectSeats(
  state: Pick<KeyPresenceState, "engine" | "pool" | "keys" | "seats" | "sessions">,
): Set<string> {
  const readyKeys = new Set(state.keys.filter((key) => keyDirectReady(state, key)).map((key) => key.id));
  const live = new Set<string>();
  for (const [symbol, keyId] of state.seats) {
    if (readyKeys.has(keyId) && sessionLive(state.sessions[keyId])) live.add(symbol);
  }
  return live;
}

const keyAccountRefOf = (key: Pick<PresenceKey, "broker" | "account">): string | null => (key.account === null ? null : accountRefOf({ broker: key.broker, brokerAccount: key.account }));

const presenceAccountRefs = (state: Pick<KeyPresenceState, "keys"> & Partial<Pick<KeyPresenceState, "appOnlyAccounts">>): string[] => [
  ...state.keys.flatMap((key) => keyAccountRefOf(key) ?? []),
  ...(state.appOnlyAccounts ?? []).flatMap((item) => (item.brokerAccount === null ? [] : [accountRefOf({ broker: item.broker, brokerAccount: item.brokerAccount })])),
];

export const accountSignatureOf = (state: Pick<KeyPresenceState, "keys"> & Partial<Pick<KeyPresenceState, "appOnlyAccounts">>): string => presenceAccountRefs(state).join("|");

export const hasDirectAccount = (state: Pick<KeyPresenceState, "keys">): boolean =>
  state.keys.some((key) => key.account !== null && isBrokerDirectHere(key.broker));

export const accountNeedsReconnect = (state: Pick<KeyPresenceState, "keys">, accountRef: string | null): boolean => {
  const holders = state.keys.filter((key) => keyAccountRefOf(key) === accountRef);
  return holders.length > 0 && holders.every((key) => key.view?.type === "blocked");
};

const SETTLED_KEY_VIEWS: ReadonlySet<EngineKeyView["type"]> = new Set(["blocked", "disabled", "unsupported", "waiting"]);

export function presenceAccountsSettling(state: Pick<KeyPresenceState, "vault" | "engine" | "keys" | "appOnlyAccounts">): boolean {
  if (state.vault.type === "silent") return false;
  if (state.vault.type === "keys" && state.vault.count === 0) return false;
  if (state.engine === "unavailable") return false;
  if (state.engine === "off") return state.vault.type === "unknown" || (state.vault.type === "keys" && state.vault.count > 0);
  if (state.engine !== "ready") return true;
  if (state.keys.length === 0 && state.appOnlyAccounts.length === 0) return true;
  return state.keys.some((key) => {
    if (key.disabled || takesKeyField(key.broker, "account_no") || !isBrokerDirectHere(key.broker) || key.account !== null) return false;
    if (key.owner === "elsewhere" || key.owner === "taken_over") return false;
    if (key.owner === "pending" && key.view?.type === "disabled") return true;
    return key.view === null || !SETTLED_KEY_VIEWS.has(key.view.type);
  });
}

export const presenceHasAccount = (state: Pick<KeyPresenceState, "keys" | "appOnlyAccounts">, accountRef: string): boolean => presenceAccountRefs(state).includes(accountRef);

export const isKeyIpBlocked = (key: PresenceKey): boolean => conditionOfKey(key) === "ip_blocked";

export const ipRegistrationNeeded = (state: Pick<KeyPresenceState, "pool" | "keys">): boolean =>
  state.pool?.type === "ip_registration_needed" || state.keys.some(isKeyIpBlocked);

export const directFeedIpBlocked = (state: Pick<KeyPresenceState, "engine" | "pool" | "keys">): boolean =>
  state.pool?.type === "ip_registration_needed" || (!directUsable(state) && state.keys.some(isKeyIpBlocked));

export const useDirectUsable = (): boolean => useKeyPresenceStore(directUsable);

export const useIpRegistrationNeeded = (): boolean =>
  useKeyPresenceStore(ipRegistrationNeeded) && readDirectEnabled();

export const useDirectFeedIpBlocked = (): boolean =>
  useKeyPresenceStore(directFeedIpBlocked) && readDirectEnabled();
