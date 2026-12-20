import { isBroker, isBrokerAccount, takesKeyField } from "../brokerKeys";
import type { EngineKeyListing } from "../protocol";
import type { AppOnlyAccountListing, EngineWorkerKey } from "./keys";
import type { RunningEngine } from "./serviceTypes";
import type { EngineAppEvent } from "./types";

interface AppliedKey {
  readonly disabled: boolean;
  readonly credential: string;
}

const credentialOf = (key: EngineWorkerKey["key"]): string => JSON.stringify([key.broker, key.label, key.appKey, key.appSecret, key.htsId ?? null, key.accountNo ?? null]);

const isSettledKeyView = (view: string): boolean => view === "blocked" || view === "disabled" || view === "unsupported" || view === "waiting";

export class KeyRoster {
  private readonly heldKeys = new Map<string, EngineWorkerKey>();
  private listing: readonly EngineKeyListing[] = [];
  private appOnlyAccounts: readonly AppOnlyAccountListing[] = [];
  private readonly applied = new Map<string, AppliedKey>();
  private claimFirst = false;
  private readonly owned = new Set<string>();
  private readonly elsewhere = new Set<string>();
  private readonly notifiedElsewhere = new Set<string>();
  private readonly keyViews = new Map<string, EngineAppEvent>();
  private readonly sessionViews = new Map<string, EngineAppEvent>();
  private readonly accountViews = new Map<string, EngineAppEvent>();
  private seatsView: EngineAppEvent | null = null;
  private readonly seatMap = new Map<string, string>();

  keys(): readonly EngineKeyListing[] {
    return this.listing;
  }

  appOnly(): readonly AppOnlyAccountListing[] {
    return this.appOnlyAccounts;
  }

  replayEvents(): EngineAppEvent[] {
    return [...this.keyViews.values(), ...this.accountViews.values(), ...(this.seatsView ? [this.seatsView] : []), ...this.sessionViews.values()];
  }

  accountOf(keyId: string): string | null {
    const view = this.accountViews.get(keyId);
    return view?.type === "key_account" ? view.account : null;
  }

  isKeyOwned(keyId: string): boolean {
    return this.owned.has(keyId);
  }

  isKeyOwnershipPending(keyId: string): boolean {
    return this.claimFirst && !this.owned.has(keyId) && !this.elsewhere.has(keyId);
  }

  isKeyAccountPending(keyId: string, open: boolean): boolean {
    if (!open) return false;
    const held = this.heldKeys.get(keyId);
    if (!held || held.disabled || !isBroker(held.key.broker) || takesKeyField(held.key.broker, "account_no")) return false;
    if (this.accountViews.get(keyId)?.type === "key_account") return false;
    if (this.elsewhere.has(keyId)) return false;
    const keyView = this.keyViews.get(keyId);
    if (keyView?.type === "key" && isSettledKeyView(keyView.view.type)) return false;
    return true;
  }

  claimFirstEnabled(): boolean {
    return this.claimFirst;
  }

  enableClaimFirst(): boolean {
    if (this.claimFirst) return false;
    this.claimFirst = true;
    return true;
  }

  applyKeySet(
    workerKeys: readonly EngineWorkerKey[],
    listing: readonly EngineKeyListing[],
    appOnlyAccounts: readonly AppOnlyAccountListing[],
    engine: RunningEngine | null,
  ): EngineAppEvent[] {
    this.heldKeys.clear();
    for (const key of workerKeys) this.heldKeys.set(key.id, key);
    this.listing = listing;
    this.appOnlyAccounts = appOnlyAccounts;
    this.reconcile(engine);
    return this.syncKnownAccounts();
  }

  keyOwner(id: string, owned: boolean, engine: RunningEngine | null): void {
    if (!owned) {
      this.owned.delete(id);
      this.elsewhere.add(id);
      this.reconcile(engine);
      return;
    }
    const wasBlocked = this.notifiedElsewhere.delete(id);
    this.elsewhere.delete(id);
    this.owned.add(id);
    this.reconcile(engine);
    if (wasBlocked && engine !== null && this.applied.has(id)) {
      this.keyViews.delete(id);
      engine.command({ type: "retry_key", id });
    }
  }

  clearOnLock(engine: RunningEngine | null): void {
    this.owned.clear();
    this.elsewhere.clear();
    this.notifiedElsewhere.clear();
    this.heldKeys.clear();
    this.listing = [];
    this.appOnlyAccounts = [];
    this.reconcile(engine);
    this.keyViews.clear();
    this.sessionViews.clear();
    this.accountViews.clear();
    this.seatsView = null;
    this.seatMap.clear();
  }

  reconcile(engine: RunningEngine | null): void {
    const held = this.heldKeys;
    for (const id of new Set([...this.owned, ...this.elsewhere])) {
      if (held.has(id)) continue;
      this.owned.delete(id);
      this.elsewhere.delete(id);
      this.notifiedElsewhere.delete(id);
    }
    if (!engine) return;
    for (const id of [...this.applied.keys()]) {
      if (held.has(id)) continue;
      engine.command({ type: "remove_key", id });
      this.applied.delete(id);
      this.keyViews.delete(id);
      this.accountViews.delete(id);
    }
    for (const [id, heldKey] of held) {
      const disabled = heldKey.disabled || (this.claimFirst && !this.owned.has(id));
      const credential = credentialOf(heldKey.key);
      const known = this.applied.get(id);
      if (known !== undefined && known.credential !== credential) {
        engine.command({ type: "remove_key", id });
        this.applied.delete(id);
        this.keyViews.delete(id);
        this.accountViews.delete(id);
        this.notifiedElsewhere.delete(id);
      }
      const applied = this.applied.get(id);
      if (applied === undefined) {
        engine.command({ type: "set_key_disabled", id, disabled });
        engine.command({ type: "add_key", id, key: heldKey.key });
        this.applied.set(id, { disabled, credential });
      } else if (applied.disabled !== disabled) {
        if (!disabled) this.keyViews.delete(id);
        engine.command({ type: "set_key_disabled", id, disabled });
        this.applied.set(id, { disabled, credential });
      }
      if (this.elsewhere.has(id) && !this.notifiedElsewhere.has(id)) {
        engine.command({ type: "key_in_use_elsewhere", id });
        this.notifiedElsewhere.add(id);
      }
    }
  }

  recordEvent(appEvent: EngineAppEvent): boolean {
    if (appEvent.type === "key") {
      this.keyViews.set(appEvent.key, appEvent);
      return isSettledKeyView(appEvent.view.type);
    }
    if (appEvent.type === "key_account") {
      this.accountViews.set(appEvent.key, appEvent);
      return true;
    }
    if (appEvent.type === "session") {
      this.sessionViews.set(appEvent.key, appEvent);
      return false;
    }
    this.seatsView = this.accumulateSeats(appEvent);
    return false;
  }

  private syncKnownAccounts(): EngineAppEvent[] {
    for (const id of [...this.accountViews.keys()]) {
      if (!this.heldKeys.has(id)) this.accountViews.delete(id);
    }
    const added: EngineAppEvent[] = [];
    for (const [id, heldKey] of this.heldKeys) {
      const accountNo = heldKey.key.accountNo;
      if (!accountNo || !isBrokerAccount(accountNo)) continue;
      const existing = this.accountViews.get(id);
      if (existing?.type === "key_account" && existing.account === accountNo) continue;
      const event: EngineAppEvent = { type: "key_account", key: id, account: accountNo };
      this.accountViews.set(id, event);
      added.push(event);
    }
    return added;
  }

  private accumulateSeats(event: Extract<EngineAppEvent, { type: "seats" }>): EngineAppEvent {
    for (const [symbol] of event.release) this.seatMap.delete(symbol);
    for (const [symbol, key] of event.subscribe) this.seatMap.set(symbol, key);
    return { type: "seats", subscribe: [...this.seatMap], release: [], overflow: event.overflow, pool: event.pool };
  }
}
