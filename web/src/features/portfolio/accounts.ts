import type { BrokerAccountRef } from "../../api/generated/contract/BrokerAccountRef";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import type { OrderSide } from "../../api/generated/OrderSide";
import { GatewayRefused, targetOf } from "../../gateway/orders";
import { isBrokerAppOnlyHere } from "../../shell";
import { brokerTagAmong } from "../system-settings/brokers";

export const REFETCH_COALESCE_MS = 250;
export const FAILURE_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000];
export const DEPOSIT_PROBE = { code: "005930", price: 1000 } as const;

export interface PortfolioOrders {
  status(): Promise<OrdersStatus>;
  balance(account: string | null): Promise<TradingBalance>;
  orderable(account: string | null, code: string, side: OrderSide, price: number): Promise<TradingOrderable>;
}

export interface PortfolioDeps {
  readonly orders: () => PortfolioOrders | null;
  readonly watch: (target: BrokerAccountRef, onUpdate: () => void) => () => void;
  readonly directOn: () => boolean;
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface AccountView {
  readonly ref: string;
  readonly target: BrokerAccountRef;
  readonly keyId: string;
  readonly alias: string;
  readonly tail: string | null;
  readonly broker: OrdersAccount["broker"];
  readonly brokerTag: string | null;
  readonly appOnly: boolean;
  readonly balance: TradingBalance | null;
  readonly deposit: number | null;
  readonly fetchedAt: number | null;
  readonly failed: boolean;
  readonly unsupported: boolean;
}

export interface PortfolioSnapshot {
  readonly phase: "loading" | "ready" | "failed";
  readonly accounts: readonly AccountView[];
}

const LOADING: PortfolioSnapshot = { phase: "loading", accounts: [] };

const isUnsupported = (error: unknown): boolean => error instanceof GatewayRefused && error.error.code === "unsupported";

const freshView = (account: OrdersAccount, target: BrokerAccountRef, appOnly: boolean, brokerTag: string | null): AccountView => ({
  ref: account.accountRef!,
  target,
  keyId: account.keyId,
  alias: account.alias,
  tail: account.accountTail,
  broker: account.broker,
  brokerTag,
  appOnly,
  balance: null,
  deposit: null,
  fetchedAt: null,
  failed: false,
  unsupported: false,
});

export class PortfolioAccounts {
  private snapshot: PortfolioSnapshot = LOADING;
  private readonly listeners = new Set<() => void>();
  private readonly watchers = new Map<string, () => void>();
  private readonly timers = new Map<string, unknown>();
  private readonly retryTimers = new Map<string, unknown>();
  private readonly failures = new Map<string, number>();
  private readonly inFlight = new Map<string, boolean>();
  private generation = 0;
  private runId = 0;
  private running = false;

  constructor(private readonly deps: PortfolioDeps) {}

  getSnapshot = (): PortfolioSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  async start(): Promise<void> {
    this.running = true;
    await this.reload();
  }

  stop(): void {
    this.running = false;
    this.generation += 1;
    this.runId += 1;
    for (const handle of [...this.timers.values(), ...this.retryTimers.values()]) this.deps.clearTimer(handle);
    this.timers.clear();
    this.retryTimers.clear();
    this.failures.clear();
    this.unwatchAll();
    this.snapshot = LOADING;
  }

  async reload(): Promise<void> {
    const orders = this.deps.orders();
    const generation = ++this.generation;
    if (orders === null) return this.emit({ phase: "failed", accounts: [] });
    let status: OrdersStatus;
    try {
      status = await orders.status();
    } catch {
      if (this.running && generation === this.generation) this.emit({ phase: this.snapshot.accounts.length > 0 ? "ready" : "failed", accounts: this.snapshot.accounts });
      return;
    }
    if (!this.running || generation !== this.generation) return;
    const known = new Map(this.snapshot.accounts.map((view) => [view.ref, view]));
    const accounts: AccountView[] = [];
    for (const account of status.accounts) {
      const target = account.accountRef === null ? null : targetOf(account.accountRef);
      if (target === null || account.accountRef === null) continue;
      const appOnly = isBrokerAppOnlyHere(account.broker) && this.deps.directOn();
      const before = known.get(account.accountRef);
      const brokerTag = brokerTagAmong(account.broker, status.accounts);
      const unchanged = before !== undefined && before.alias === account.alias && before.appOnly === appOnly && before.brokerTag === brokerTag;
      accounts.push(before === undefined ? freshView(account, target, appOnly, brokerTag) : unchanged ? before : { ...before, alias: account.alias, appOnly, brokerTag });
    }
    this.emit({ phase: "ready", accounts });
    this.rewatch();
    const present = new Set(accounts.map((view) => view.ref));
    for (const ref of [...this.timers.keys()]) {
      if (present.has(ref)) continue;
      this.deps.clearTimer(this.timers.get(ref));
      this.timers.delete(ref);
    }
    for (const ref of [...this.retryTimers.keys()]) {
      if (present.has(ref)) continue;
      this.deps.clearTimer(this.retryTimers.get(ref));
      this.retryTimers.delete(ref);
    }
    for (const ref of [...this.failures.keys()]) {
      if (!present.has(ref)) this.failures.delete(ref);
    }
    const toFetch = accounts.filter((view) => !known.has(view.ref) || view.failed || (view.fetchedAt === null && !view.unsupported && !this.inFlight.has(view.ref)));
    for (const view of toFetch) {
      const retry = this.retryTimers.get(view.ref);
      if (retry !== undefined) {
        this.deps.clearTimer(retry);
        this.retryTimers.delete(view.ref);
      }
      this.failures.delete(view.ref);
    }
    await Promise.allSettled(toFetch.map((view) => this.fetch(view.ref)));
  }

  private emit(snapshot: PortfolioSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of [...this.listeners]) listener();
  }

  private patch(ref: string, change: Partial<AccountView>): void {
    if (!this.snapshot.accounts.some((view) => view.ref === ref)) return;
    this.emit({ ...this.snapshot, accounts: this.snapshot.accounts.map((view) => (view.ref === ref ? { ...view, ...change } : view)) });
  }

  private unwatchAll(): void {
    for (const stop of this.watchers.values()) stop();
    this.watchers.clear();
  }

  private rewatch(): void {
    this.unwatchAll();
    for (const view of this.snapshot.accounts) {
      if (view.appOnly) continue;
      this.watchers.set(view.ref, this.deps.watch(view.target, () => this.schedule(view.ref)));
    }
  }

  private schedule(ref: string): void {
    if (!this.running || this.timers.has(ref)) return;
    this.failures.delete(ref);
    this.timers.set(ref, this.deps.setTimer(() => {
      this.timers.delete(ref);
      void this.fetch(ref);
    }, REFETCH_COALESCE_MS));
  }

  private retryLater(ref: string): void {
    const failed = this.failures.get(ref) ?? 0;
    const delay = FAILURE_RETRY_DELAYS_MS[failed];
    if (delay === undefined || this.retryTimers.has(ref)) return;
    this.failures.set(ref, failed + 1);
    this.retryTimers.set(ref, this.deps.setTimer(() => {
      this.retryTimers.delete(ref);
      void this.fetch(ref);
    }, delay));
  }

  private async fetch(ref: string): Promise<void> {
    if (!this.running) return;
    if (this.inFlight.has(ref)) {
      this.inFlight.set(ref, true);
      return;
    }
    this.inFlight.set(ref, false);
    const runId = this.runId;
    try {
      const orders = this.deps.orders();
      if (orders === null) return;
      let balance: TradingBalance | null = null;
      let unsupported = false;
      try {
        balance = await orders.balance(ref);
      } catch (error) {
        unsupported = isUnsupported(error);
      }
      if (balance === null) {
        if (this.running && runId === this.runId && this.snapshot.accounts.some((view) => view.ref === ref)) {
          this.patch(ref, { failed: !unsupported, unsupported });
          if (!unsupported) this.retryLater(ref);
        }
        return;
      }
      const probe = balance.holdings.find((holding) => holding.currentPrice > 0);
      const deposit = await orders.orderable(ref, probe?.code ?? DEPOSIT_PROBE.code, "buy", probe?.currentPrice ?? DEPOSIT_PROBE.price).then((power) => power.deposit, () => null);
      if (!this.running || runId !== this.runId) return;
      const before = this.snapshot.accounts.find((view) => view.ref === ref);
      if (!before) return;
      this.failures.delete(ref);
      this.patch(ref, { balance, deposit: deposit ?? before.deposit ?? null, fetchedAt: this.deps.now(), failed: false, unsupported: false });
    } finally {
      const again = this.inFlight.get(ref) === true;
      this.inFlight.delete(ref);
      if (again && this.running && runId === this.runId) await this.fetch(ref);
    }
  }
}
