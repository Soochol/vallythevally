import type { AccumulatePlan } from "../api/generated/contract/AccumulatePlan";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { AccumulateRunReply } from "../api/generated/contract/AccumulateRunReply";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { OrderAuditResult } from "../api/generated/contract/OrderAuditResult";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { AccumulateHook, AccumulateHost } from "../vault/engine/accumulateHook";
import type { DeskEvent } from "../vault/engine/types";
import type { EnginePlace } from "../vault/protocol";
import {
  DEFAULT_CONFIRM_WON,
  DEFAULT_DAILY_LIMIT_WON,
  type AccumulateCalendarSync,
  type AccumulateMarketContext,
  type AccumulateMarketReplyPayload,
  type AccumulateNextRunView,
  type AccumulateSettingsState,
  type AccumulateSignReplyPayload,
  type AccumulateWorkerEvent,
  type AccumulateWorkerSnapshot,
} from "./protocol";
import { initAccumulateWasm, wasmAccumulateCore, type AccumulateCoreBindings, type SettleFillEntry } from "./wasmCore";

export { initAccumulateWasm };

const MIN_WAKE_MS = 1_000;
const MAX_WAKE_MS = 60_000;
const FILLS_BACKOFF_BASE_MS = 5_000;
const FILLS_BACKOFF_MAX_MS = 60_000;
const APP_RPC_TIMEOUT_MS = 10_000;
const KST_OFFSET_MS = 9 * 3_600_000;
const EOD_SETTLE_MINUTES = 15 * 60 + 40;

interface PendingOrderState {
  readonly ruleId: string;
  readonly runDate: string;
  readonly target: BrokerAccountRef;
  readonly orderNo: string;
  readonly orderedQuantity: number;
  readonly basis: SignedAccumulateRule["rule"]["basis"];
  readonly budgetWon: number;
  filledQuantity: number;
  filledAmountWon: number;
}

interface UnresolvedOrderState {
  readonly ruleId: string;
  readonly runDate: string;
  readonly target: BrokerAccountRef;
  readonly idempotencyKey: string;
  readonly orderedQuantity: number;
  readonly amountWon: number;
  readonly basis: SignedAccumulateRule["rule"]["basis"];
  readonly budgetWon: number;
}

interface PersistedAccumulateState {
  readonly version: 1;
  readonly settings: AccumulateSettingsState;
  readonly tradingDay: string | null;
  readonly todayLiveSpentWon: number;
  readonly pendingOrders: readonly PendingOrderState[];
  readonly unresolvedOrders: readonly UnresolvedOrderState[];
}

interface PendingRpc<T> {
  readonly resolve: (value: T) => void;
  readonly timer: unknown;
}

interface ClaimReply {
  readonly ruleId: string;
  readonly runDate: string;
  readonly plan: AccumulatePlan;
  readonly idempotencyKey: string;
}

export interface AccumulateSchedulerDeps {
  readonly core?: AccumulateCoreBindings;
  readonly fetch?: typeof fetch;
  readonly confirmWon?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function kstMinuteOfDay(nowMs: number): number {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  return kst.getUTCHours() * 60 + kst.getUTCMinutes();
}

function runKey(ruleId: string, runDate: string): string {
  return `${ruleId}|${runDate}`;
}

function targetKey(target: BrokerAccountRef): string {
  return `${target.broker}:${target.brokerAccount}`;
}

function validStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function parseRules(value: unknown): SignedAccumulateRule[] {
  if (!Array.isArray(value)) return [];
  const rules: SignedAccumulateRule[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !isRecord(entry.rule) || typeof entry.rule.id !== "string") continue;
    rules.push(entry as unknown as SignedAccumulateRule);
  }
  return rules;
}

function isTarget(value: unknown): value is BrokerAccountRef {
  return isRecord(value) && (value.broker === "kiwoom" || value.broker === "kis") && typeof value.brokerAccount === "string";
}

function isBasis(value: unknown): value is SignedAccumulateRule["rule"]["basis"] {
  if (!isRecord(value)) return false;
  if (value.kind === "amount") return typeof value.won === "number" && Number.isSafeInteger(value.won) && value.won > 0;
  if (value.kind === "quantity") return typeof value.shares === "number" && Number.isSafeInteger(value.shares) && value.shares > 0;
  return false;
}

function parsePendingOrder(value: unknown): PendingOrderState | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.ruleId !== "string" ||
    typeof value.runDate !== "string" ||
    !isTarget(value.target) ||
    typeof value.orderNo !== "string" ||
    typeof value.orderedQuantity !== "number" ||
    !Number.isSafeInteger(value.orderedQuantity) ||
    value.orderedQuantity <= 0 ||
    !isBasis(value.basis) ||
    typeof value.budgetWon !== "number" ||
    !Number.isSafeInteger(value.budgetWon) ||
    value.budgetWon < 0 ||
    typeof value.filledQuantity !== "number" ||
    !Number.isSafeInteger(value.filledQuantity) ||
    value.filledQuantity < 0 ||
    typeof value.filledAmountWon !== "number" ||
    !Number.isSafeInteger(value.filledAmountWon) ||
    value.filledAmountWon < 0
  ) {
    return null;
  }
  return {
    ruleId: value.ruleId,
    runDate: value.runDate,
    target: value.target,
    orderNo: value.orderNo,
    orderedQuantity: value.orderedQuantity,
    basis: value.basis,
    budgetWon: value.budgetWon,
    filledQuantity: value.filledQuantity,
    filledAmountWon: value.filledAmountWon,
  };
}

function parseUnresolvedOrder(value: unknown): UnresolvedOrderState | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.ruleId !== "string" ||
    typeof value.runDate !== "string" ||
    !isTarget(value.target) ||
    typeof value.idempotencyKey !== "string" ||
    typeof value.orderedQuantity !== "number" ||
    !Number.isSafeInteger(value.orderedQuantity) ||
    value.orderedQuantity <= 0 ||
    typeof value.amountWon !== "number" ||
    !Number.isSafeInteger(value.amountWon) ||
    value.amountWon < 0 ||
    !isBasis(value.basis) ||
    typeof value.budgetWon !== "number" ||
    !Number.isSafeInteger(value.budgetWon) ||
    value.budgetWon < 0
  ) {
    return null;
  }
  return {
    ruleId: value.ruleId,
    runDate: value.runDate,
    target: value.target,
    idempotencyKey: value.idempotencyKey,
    orderedQuantity: value.orderedQuantity,
    amountWon: value.amountWon,
    basis: value.basis,
    budgetWon: value.budgetWon,
  };
}

function parsePersistedState(raw: unknown): PersistedAccumulateState | null {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.settings)) return null;
  const paused = typeof raw.settings.paused === "boolean" ? raw.settings.paused : false;
  const dailyLimitWon =
    typeof raw.settings.dailyLimitWon === "number" && Number.isSafeInteger(raw.settings.dailyLimitWon) && raw.settings.dailyLimitWon >= 1_000
      ? raw.settings.dailyLimitWon
      : DEFAULT_DAILY_LIMIT_WON;
  const tradingDay = typeof raw.tradingDay === "string" ? raw.tradingDay : null;
  const todayLiveSpentWon =
    typeof raw.todayLiveSpentWon === "number" && Number.isSafeInteger(raw.todayLiveSpentWon) && raw.todayLiveSpentWon >= 0
      ? raw.todayLiveSpentWon
      : 0;
  const pendingOrders = Array.isArray(raw.pendingOrders)
    ? raw.pendingOrders.map(parsePendingOrder).filter((item): item is PendingOrderState => item !== null)
    : [];
  const unresolvedOrders = Array.isArray(raw.unresolvedOrders)
    ? raw.unresolvedOrders.map(parseUnresolvedOrder).filter((item): item is UnresolvedOrderState => item !== null)
    : [];
  return {
    version: 1,
    settings: { paused, dailyLimitWon },
    tradingDay,
    todayLiveSpentWon,
    pendingOrders,
    unresolvedOrders,
  };
}

export class AccumulateScheduler implements AccumulateHook {
  private readonly core: AccumulateCoreBindings;
  private readonly fetcher: typeof fetch;
  private readonly confirmWon: number;
  private ready = false;
  private disposed = false;
  private runsLoaded = false;
  private stateLoaded = false;
  private stateLoadPromise: Promise<void> | null = null;
  private rules: readonly SignedAccumulateRule[] = [];
  private settings: AccumulateSettingsState = { paused: false, dailyLimitWon: DEFAULT_DAILY_LIMIT_WON };
  private closedDays: string[] = [];
  private openOverrides: string[] = [];
  private extraClosedDays: string[] = [];
  private readonly recordedRuns = new Map<string, AccumulateRunRecord>();
  private readonly claimedToday = new Set<string>();
  private readonly pendingOrders = new Map<string, PendingOrderState>();
  private readonly unresolvedOrders = new Map<string, UnresolvedOrderState>();
  private readonly closedOrderQueue: { readonly key: string; readonly result: OrderAuditResult }[] = [];
  private lastTradingDay: string | null = null;
  private todayLiveSpentWon = 0;
  private nextWakeMs: number | null = null;
  private nextRuns: readonly AccumulateNextRunView[] = [];
  private wakeTimer: unknown = null;
  private tickChain: Promise<void> | null = null;
  private rescanNeeded = false;
  private reconcileRequested = false;
  private fillsFailureCount = 0;
  private nextFillsRetryMs: number | null = null;
  private nextRpcId = 1;
  private readonly marketRpcs = new Map<number, PendingRpc<AccumulateMarketContext | null>>();
  private readonly signRpcs = new Map<number, PendingRpc<SignedOrder | null>>();

  constructor(
    private readonly host: AccumulateHost,
    deps: AccumulateSchedulerDeps = {},
  ) {
    this.core = deps.core ?? wasmAccumulateCore;
    this.fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
    this.confirmWon = deps.confirmWon ?? DEFAULT_CONFIRM_WON;
  }

  onReady(): void {
    this.ready = true;
    void this.ensureStateLoaded().then(() => {
      if (!this.disposed) this.broadcastSnapshot();
    });
    this.broadcastSnapshot();
    if (this.isAppActive()) void this.scheduleTick();
  }

  onLocked(): void {
    this.ready = false;
    this.clearTimer();
    this.cancelRpcs();
    this.broadcastSnapshot();
  }

  onPlaceChanged(place: EnginePlace): void {
    if (place !== "app") {
      this.clearTimer();
      this.cancelRpcs();
      this.broadcastSnapshot();
      return;
    }
    this.broadcastSnapshot();
    if (this.ready) void this.scheduleTick();
  }

  onKeysChanged(): void {
    this.broadcastSnapshot();
    if (this.isAppActive()) void this.scheduleTick();
  }

  onKeyOwnerChanged(): void {
    this.broadcastSnapshot();
    if (this.isAppActive()) void this.scheduleTick();
  }

  onOrderEvent(event: DeskEvent): void {
    if (!this.isAppActive()) return;
    if (event.type === "order_switch") {
      this.broadcastSnapshot();
      void this.scheduleTick();
      return;
    }
    if (event.type === "order_closed") {
      this.closedOrderQueue.push({ key: event.key, result: event.result });
      void this.scheduleTick();
      return;
    }
    if (event.type === "account" && this.pendingOrders.size > 0) {
      this.reconcileRequested = true;
      void this.scheduleTick();
    }
  }

  replay(): readonly AccumulateWorkerEvent[] {
    return [{ kind: "snapshot", snapshot: this.snapshot() }];
  }

  dispose(): void {
    this.disposed = true;
    this.ready = false;
    this.clearTimer();
    this.cancelRpcs();
  }

  async onMessage(action: string, payload: unknown): Promise<unknown> {
    switch (action) {
      case "status":
        await this.ensureStateLoaded();
        return this.snapshot();
      case "sync_rules": {
        this.rules = parseRules(isRecord(payload) ? payload.rules : payload);
        this.broadcastSnapshot();
        if (this.isAppActive()) await this.scheduleTick();
        return this.snapshot();
      }
      case "sync_calendar": {
        if (isRecord(payload)) {
          const sync = payload as AccumulateCalendarSync;
          if (sync.closedDays !== undefined) this.closedDays = validStrings(sync.closedDays);
          if (sync.openOverrides !== undefined) this.openOverrides = validStrings(sync.openOverrides);
          if (sync.extraClosedDays !== undefined) this.extraClosedDays = validStrings(sync.extraClosedDays);
        }
        if (this.isAppActive()) await this.scheduleTick();
        return this.snapshot();
      }
      case "set_settings": {
        await this.ensureStateLoaded();
        if (isRecord(payload)) {
          const paused = typeof payload.paused === "boolean" ? payload.paused : this.settings.paused;
          const dailyLimitWon =
            typeof payload.dailyLimitWon === "number" && Number.isSafeInteger(payload.dailyLimitWon) && payload.dailyLimitWon >= 1_000
              ? payload.dailyLimitWon
              : this.settings.dailyLimitWon;
          this.settings = { paused, dailyLimitWon };
          await this.persistState();
        }
        this.broadcastSnapshot();
        if (this.isAppActive()) await this.scheduleTick();
        return this.snapshot();
      }
      case "market_context_reply": {
        if (isRecord(payload) && typeof payload.requestId === "number") {
          const reply = payload as unknown as AccumulateMarketReplyPayload;
          const pending = this.marketRpcs.get(reply.requestId);
          if (pending) {
            this.marketRpcs.delete(reply.requestId);
            this.host.clearTimer(pending.timer);
            pending.resolve(reply.context ?? null);
          }
        }
        return { ok: true };
      }
      case "sign_order_reply": {
        if (isRecord(payload) && typeof payload.requestId === "number") {
          const reply = payload as unknown as AccumulateSignReplyPayload;
          const pending = this.signRpcs.get(reply.requestId);
          if (pending) {
            this.signRpcs.delete(reply.requestId);
            this.host.clearTimer(pending.timer);
            pending.resolve(reply.order ?? null);
          }
        }
        return { ok: true };
      }
      case "tick": {
        if (this.isAppActive()) await this.scheduleTick();
        return this.snapshot();
      }
      default:
        throw new Error(`unknown accumulate action: ${action}`);
    }
  }

  private isAppActive(): boolean {
    return !this.disposed && this.ready && this.host.place() === "app";
  }

  private effectiveTodaySpentWon(tradingDay: string | null): number {
    let total = this.todayLiveSpentWon;
    for (const item of this.unresolvedOrders.values()) {
      if (tradingDay === null || item.runDate === tradingDay) total += item.amountWon;
    }
    return total;
  }

  private hasUnresolvedForSlot(ruleId: string, runDate: string): boolean {
    for (const item of this.unresolvedOrders.values()) {
      if (item.ruleId === ruleId && item.runDate === runDate) return true;
    }
    return false;
  }

  private ensureStateLoaded(): Promise<void> {
    if (this.stateLoaded) return Promise.resolve();
    if (!this.host.loadState) {
      this.stateLoaded = true;
      return Promise.resolve();
    }
    if (this.stateLoadPromise !== null) return this.stateLoadPromise;
    const loading = this.host
      .loadState()
      .then((raw) => {
        const persisted = parsePersistedState(raw);
        if (persisted !== null) {
          this.settings = persisted.settings;
          this.lastTradingDay = persisted.tradingDay;
          this.todayLiveSpentWon = persisted.todayLiveSpentWon;
          for (const pending of persisted.pendingOrders) {
            const slotKey = runKey(pending.ruleId, pending.runDate);
            if (!this.pendingOrders.has(slotKey)) this.pendingOrders.set(slotKey, { ...pending });
            this.claimedToday.add(slotKey);
          }
          for (const unresolved of persisted.unresolvedOrders) {
            if (!this.unresolvedOrders.has(unresolved.idempotencyKey)) this.unresolvedOrders.set(unresolved.idempotencyKey, unresolved);
            this.claimedToday.add(runKey(unresolved.ruleId, unresolved.runDate));
          }
        }
        this.stateLoaded = true;
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.stateLoadPromise === loading) this.stateLoadPromise = null;
      });
    this.stateLoadPromise = loading;
    return loading;
  }

  private async persistState(): Promise<void> {
    if (!this.host.saveState) return;
    const payload: PersistedAccumulateState = {
      version: 1,
      settings: this.settings,
      tradingDay: this.lastTradingDay,
      todayLiveSpentWon: this.todayLiveSpentWon,
      pendingOrders: [...this.pendingOrders.values()],
      unresolvedOrders: [...this.unresolvedOrders.values()],
    };
    try {
      await this.host.saveState(payload);
    } catch {
      return;
    }
  }

  private snapshot(): AccumulateWorkerSnapshot {
    return {
      active: this.isAppActive(),
      paused: this.settings.paused,
      dailyLimitWon: this.settings.dailyLimitWon,
      ruleCount: this.rules.length,
      todaySpentWon: this.effectiveTodaySpentWon(this.lastTradingDay),
      nextWakeMs: this.nextWakeMs,
      nextRuns: this.nextRuns,
      pendingCount: this.pendingOrders.size + this.unresolvedOrders.size,
    };
  }

  private broadcastSnapshot(): void {
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
  }

  private emit(event: AccumulateWorkerEvent): void {
    this.host.broadcast(event);
  }

  private clearTimer(): void {
    if (this.wakeTimer !== null) {
      this.host.clearTimer(this.wakeTimer);
      this.wakeTimer = null;
    }
  }

  private cancelRpcs(): void {
    for (const pending of this.marketRpcs.values()) {
      this.host.clearTimer(pending.timer);
      pending.resolve(null);
    }
    this.marketRpcs.clear();
    for (const pending of this.signRpcs.values()) {
      this.host.clearTimer(pending.timer);
      pending.resolve(null);
    }
    this.signRpcs.clear();
  }

  private scheduleTick(): Promise<void> {
    if (this.tickChain !== null) {
      this.rescanNeeded = true;
      return this.tickChain;
    }
    const run = (async () => {
      do {
        this.rescanNeeded = false;
        await this.runTick();
      } while (this.rescanNeeded && this.isAppActive());
    })().finally(() => {
      if (this.tickChain === run) this.tickChain = null;
    });
    this.tickChain = run;
    return run;
  }

  private async runTick(): Promise<void> {
    if (!this.isAppActive()) return;
    this.clearTimer();
    await this.ensureStateLoaded();
    if (!this.isAppActive()) return;
    if (!this.runsLoaded) await this.loadRuns();
    if (!this.isAppActive()) return;

    const nowMs = this.host.now();
    const initialPlan = this.planDay(nowMs);
    if (this.lastTradingDay !== initialPlan.tradingDay) {
      const hadPreviousDay = this.lastTradingDay !== null;
      this.lastTradingDay = initialPlan.tradingDay;
      if (hadPreviousDay) {
        this.todayLiveSpentWon = 0;
        this.claimedToday.clear();
        this.fillsFailureCount = 0;
        this.nextFillsRetryMs = null;
        for (const [slotKey, pending] of [...this.pendingOrders]) {
          if (pending.runDate !== initialPlan.tradingDay) this.pendingOrders.delete(slotKey);
        }
        for (const [idKey, unresolved] of [...this.unresolvedOrders]) {
          if (unresolved.runDate !== initialPlan.tradingDay) this.unresolvedOrders.delete(idKey);
        }
      }
      await this.persistState();
    }

    await this.processClosedOrders(initialPlan.tradingDay);
    if (!this.isAppActive()) return;

    for (const ruleId of initialPlan.missed) {
      if (!this.isAppActive()) return;
      await this.recordRun(ruleId, initialPlan.tradingDay, { type: "skipped", reason: "missed" }, "missed");
    }

    const byId = new Map(this.rules.map((entry) => [entry.rule.id, entry]));
    for (const ruleId of initialPlan.dueNow) {
      if (!this.isAppActive()) return;
      const signed = byId.get(ruleId);
      if (!signed) continue;
      await this.executeDueRule(signed, initialPlan.tradingDay);
    }

    const triggeredReconcile = this.reconcileRequested;
    this.reconcileRequested = false;
    const reconcileNowMs = this.host.now();
    const eodDue = this.pendingOrders.size > 0 && kstMinuteOfDay(reconcileNowMs) >= EOD_SETTLE_MINUTES;
    const fillsRetryReady = this.nextFillsRetryMs === null || reconcileNowMs >= this.nextFillsRetryMs;
    if (this.pendingOrders.size > 0 && (triggeredReconcile || (eodDue && fillsRetryReady))) {
      await this.reconcilePending(eodDue);
    }

    if (!this.isAppActive()) return;
    const afterMs = this.host.now();
    const afterPlan = this.planDay(afterMs);
    this.nextRuns = afterPlan.nextRuns;
    this.nextWakeMs = afterPlan.nextWakeMs;
    this.broadcastSnapshot();

    if (this.rules.length > 0 || this.pendingOrders.size > 0) {
      let wakeAtMs = afterPlan.nextWakeMs;
      if (this.pendingOrders.size > 0 && this.nextFillsRetryMs !== null && wakeAtMs < this.nextFillsRetryMs) {
        wakeAtMs = this.nextFillsRetryMs;
      }
      const waitMs = Math.min(MAX_WAKE_MS, Math.max(MIN_WAKE_MS, wakeAtMs - afterMs));
      this.wakeTimer = this.host.setTimer(() => {
        this.wakeTimer = null;
        void this.scheduleTick();
      }, waitMs);
    }
  }

  private async processClosedOrders(tradingDay: string): Promise<void> {
    if (this.closedOrderQueue.length === 0) return;
    const events = this.closedOrderQueue.splice(0);
    for (const event of events) {
      const unresolved = this.unresolvedOrders.get(event.key);
      if (!unresolved) continue;
      if (event.result.result === "unknown" || event.result.result === "duplicate") continue;
      this.unresolvedOrders.delete(event.key);
      if (event.result.result === "accepted" || (event.result.result === "resolved" && typeof event.result.orderNo === "string" && event.result.orderNo.length > 0)) {
        const orderNo = event.result.orderNo!;
        const slotKey = runKey(unresolved.ruleId, unresolved.runDate);
        if (unresolved.runDate === tradingDay) {
          this.todayLiveSpentWon += unresolved.amountWon;
          this.pendingOrders.set(slotKey, {
            ruleId: unresolved.ruleId,
            runDate: unresolved.runDate,
            target: unresolved.target,
            orderNo,
            orderedQuantity: unresolved.orderedQuantity,
            basis: unresolved.basis,
            budgetWon: unresolved.budgetWon,
            filledQuantity: 0,
            filledAmountWon: 0,
          });
          this.reconcileRequested = true;
        }
        await this.persistState();
        await this.recordRun(unresolved.ruleId, unresolved.runDate, { type: "accepted", orderNo, duplicate: false });
        continue;
      }
      await this.persistState();
      if (event.result.result === "refused") {
        await this.recordRun(unresolved.ruleId, unresolved.runDate, { type: "refused", error: { code: event.result.code, manualActionRequired: false } });
      } else {
        await this.recordRun(unresolved.ruleId, unresolved.runDate, { type: "refused", error: { code: "unknown", manualActionRequired: false } });
      }
    }
  }

  private planDay(nowMs: number) {
    const kst = new Date(nowMs + KST_OFFSET_MS);
    const today = `${kst.getUTCFullYear()}${String(kst.getUTCMonth() + 1).padStart(2, "0")}${String(kst.getUTCDate()).padStart(2, "0")}`;
    const ranToday = new Set<string>();
    for (const record of this.recordedRuns.values()) {
      if (record.runDate === today) ranToday.add(record.ruleId);
    }
    for (const key of this.claimedToday) {
      const [id, date] = key.split("|");
      if (date === today && id) ranToday.add(id);
    }
    return this.core.planDay({
      rules: this.rules,
      ranToday: [...ranToday],
      hasPendingToday: [...this.pendingOrders.values()].some((item) => item.runDate === today),
      nowMs,
      closedDays: this.closedDays,
      openOverrides: this.openOverrides,
      extraClosedDays: this.extraClosedDays,
    });
  }

  private findReadyOwnedKey(target: BrokerAccountRef): string | null {
    if (!this.host.orderSwitchOn()) return null;
    for (const key of this.host.keys()) {
      if (key.disabled || key.broker !== target.broker) continue;
      if (this.host.accountOf(key.id) !== target.brokerAccount) continue;
      if (this.host.isKeyOwned(key.id)) return key.id;
    }
    return null;
  }

  private async executeDueRule(signed: SignedAccumulateRule, tradingDay: string): Promise<void> {
    const rule = signed.rule;
    const key = runKey(rule.id, tradingDay);
    if (this.recordedRuns.has(key) || this.claimedToday.has(key) || this.hasUnresolvedForSlot(rule.id, tradingDay)) return;

    const ownedKeyId = this.findReadyOwnedKey(rule.target);
    const accountAvailable = ownedKeyId !== null;
    let context: AccumulateMarketContext = { currentWon: null, bestAskWon: null, halted: false, viActive: false };

    if (!this.settings.paused && accountAvailable) {
      context = (await this.requestMarketContext(rule.symbol, rule.orderKind === "best_limit")) ?? context;
    }
    if (!this.isAppActive()) return;

    const spentWon = this.effectiveTodaySpentWon(tradingDay);
    const preEval = this.core.evaluate({
      signed,
      settings: this.settings,
      todayLiveSpentWon: spentWon,
      currentWon: context.currentWon,
      bestAskWon: context.bestAskWon,
      accountAvailable,
      buyingPowerWon: Number.MAX_SAFE_INTEGER,
      confirmWon: this.confirmWon,
      halted: context.halted,
      viActive: context.viActive,
      tradingDay,
    });

    if (preEval.kind === "skip") {
      await this.recordRun(rule.id, tradingDay, { type: "skipped", reason: preEval.contractSkip }, preEval.reason);
      return;
    }

    const buyingPower = await this.queryBuyingPower(rule.target, rule.symbol, preEval.priceWon);
    if (!this.isAppActive()) return;

    const decision = this.core.evaluate({
      signed,
      settings: this.settings,
      todayLiveSpentWon: this.effectiveTodaySpentWon(tradingDay),
      currentWon: context.currentWon,
      bestAskWon: context.bestAskWon,
      accountAvailable: buyingPower !== null,
      buyingPowerWon: buyingPower ?? 0,
      confirmWon: this.confirmWon,
      halted: context.halted,
      viActive: context.viActive,
      tradingDay,
    });

    if (decision.kind === "skip") {
      await this.recordRun(rule.id, tradingDay, { type: "skipped", reason: decision.contractSkip }, decision.reason);
      return;
    }

    if (this.findReadyOwnedKey(rule.target) === null) {
      await this.recordRun(rule.id, tradingDay, { type: "skipped", reason: "order_switch_off" }, "account_unavailable");
      return;
    }

    const signedOrder = await this.requestOrderSignature(decision.command, decision.idempotencyKey, this.host.now());
    if (signedOrder === null || signedOrder.idempotencyKey !== decision.idempotencyKey) return;
    if (!this.isAppActive() || this.findReadyOwnedKey(rule.target) === null) return;

    const claim = await this.claimRun(rule.id, tradingDay, decision.plan);
    if (claim.kind === "conflict") {
      this.claimedToday.add(key);
      return;
    }
    if (claim.kind === "retryable_error") return;
    if (!this.isAppActive() || this.findReadyOwnedKey(rule.target) === null || claim.reply.idempotencyKey !== signedOrder.idempotencyKey) {
      await this.releaseClaim(rule.id, tradingDay);
      return;
    }

    this.claimedToday.add(key);
    const placed = await this.host.placeOrder(signedOrder);
    if (placed.outcome.status === "ok" && placed.outcome.reply.type === "order_accepted") {
      this.todayLiveSpentWon += decision.amountWon;
      const orderNo = placed.outcome.reply.orderNo;
      this.pendingOrders.set(key, {
        ruleId: rule.id,
        runDate: tradingDay,
        target: rule.target,
        orderNo,
        orderedQuantity: decision.quantity,
        basis: rule.basis,
        budgetWon: rule.basis.kind === "amount" ? rule.basis.won : 0,
        filledQuantity: 0,
        filledAmountWon: 0,
      });
      await this.persistState();
      await this.recordRun(rule.id, tradingDay, { type: "accepted", orderNo, duplicate: placed.outcome.reply.duplicate });
      return;
    }

    if (placed.outcome.status === "err") {
      if (placed.outcome.error.code === "unknown") {
        this.unresolvedOrders.set(signedOrder.idempotencyKey, {
          ruleId: rule.id,
          runDate: tradingDay,
          target: rule.target,
          idempotencyKey: signedOrder.idempotencyKey,
          orderedQuantity: decision.quantity,
          amountWon: decision.amountWon,
          basis: rule.basis,
          budgetWon: rule.basis.kind === "amount" ? rule.basis.won : 0,
        });
        await this.persistState();
        this.broadcastSnapshot();
        return;
      }
      await this.recordRun(rule.id, tradingDay, { type: "refused", error: placed.outcome.error });
    }
  }

  private async queryBuyingPower(target: BrokerAccountRef, symbol: string, price: number): Promise<number | null> {
    const outcome = await this.host.query(target, { type: "buying_power", symbol, price });
    if (outcome.status === "ok" && outcome.reply.type === "buying_power") {
      return outcome.reply.power.cashWon;
    }
    return null;
  }

  private async reconcilePending(finalizeEod: boolean): Promise<void> {
    const targets = new Map<string, BrokerAccountRef>();
    for (const pending of this.pendingOrders.values()) targets.set(targetKey(pending.target), pending.target);
    const fillsByTarget = new Map<string, readonly SettleFillEntry[]>();
    let anyFailed = false;
    for (const [key, target] of targets) {
      const outcome = await this.host.query(target, { type: "fills" });
      if (outcome.status !== "ok" || outcome.reply.type !== "fills") {
        anyFailed = true;
        continue;
      }
      fillsByTarget.set(
        key,
        outcome.reply.items.map((item) => ({
          orderNo: item.orderNo,
          isBuy: item.side === "buy",
          quantity: item.quantity,
          priceWon: item.price,
        })),
      );
    }
    if (anyFailed) {
      this.fillsFailureCount += 1;
      const delay = Math.min(FILLS_BACKOFF_MAX_MS, FILLS_BACKOFF_BASE_MS * 2 ** Math.min(this.fillsFailureCount - 1, 6));
      this.nextFillsRetryMs = this.host.now() + delay;
    } else {
      this.fillsFailureCount = 0;
      this.nextFillsRetryMs = null;
    }
    let stateChanged = false;
    for (const [slotKey, pending] of [...this.pendingOrders]) {
      const fills = fillsByTarget.get(targetKey(pending.target));
      if (!fills) continue;
      const decision = this.core.settle({
        orderNo: pending.orderNo,
        orderedQuantity: pending.orderedQuantity,
        prevFilledQuantity: pending.filledQuantity,
        prevFilledAmountWon: pending.filledAmountWon,
        basis: pending.basis,
        carryEnabled: false,
        budgetWon: pending.budgetWon,
        fills,
        finalizeEod,
      });
      if (decision.kind === "filled") {
        pending.filledQuantity = decision.filled_quantity;
        pending.filledAmountWon = decision.filled_amount_won;
        this.pendingOrders.delete(slotKey);
        stateChanged = true;
        this.emit({ kind: "settlement", ruleId: pending.ruleId, runDate: pending.runDate, filledQuantity: decision.filled_quantity, filledAmountWon: decision.filled_amount_won, outcome: "filled" });
      } else if (decision.kind === "unfilled") {
        this.pendingOrders.delete(slotKey);
        stateChanged = true;
        this.emit({ kind: "settlement", ruleId: pending.ruleId, runDate: pending.runDate, filledQuantity: 0, filledAmountWon: 0, outcome: "unfilled" });
      } else if (decision.kind === "progress") {
        pending.filledQuantity = decision.filled_quantity;
        pending.filledAmountWon = decision.filled_amount_won;
        stateChanged = true;
        this.emit({ kind: "settlement", ruleId: pending.ruleId, runDate: pending.runDate, filledQuantity: decision.filled_quantity, filledAmountWon: decision.filled_amount_won, outcome: "progress" });
      }
    }
    if (stateChanged) await this.persistState();
    this.broadcastSnapshot();
  }

  private async loadRuns(): Promise<void> {
    try {
      const response = await this.fetcher(`${this.host.auditOrigin}/v1/accumulate/runs`, { credentials: "include" });
      if (!response.ok) return;
      const rows = (await response.json()) as AccumulateRunRecord[];
      if (!Array.isArray(rows)) return;
      for (const row of rows) this.recordedRuns.set(runKey(row.ruleId, row.runDate), row);
      this.runsLoaded = true;
    } catch {
      return;
    }
  }

  private async claimRun(ruleId: string, runDate: string, plan: AccumulatePlan): Promise<{ readonly kind: "claimed"; readonly reply: ClaimReply } | { readonly kind: "conflict" } | { readonly kind: "retryable_error" }> {
    try {
      const response = await this.fetcher(`${this.host.auditOrigin}/v1/accumulate/claims`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ origin: "app", ruleId, runDate, plan }),
      });
      if (response.status === 409) return { kind: "conflict" };
      if (!response.ok) return { kind: "retryable_error" };
      const reply = (await response.json()) as ClaimReply;
      return { kind: "claimed", reply };
    } catch {
      return { kind: "retryable_error" };
    }
  }

  private async releaseClaim(ruleId: string, runDate: string): Promise<void> {
    try {
      await this.fetcher(`${this.host.auditOrigin}/v1/accumulate/claims`, {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ origin: "app", ruleId, runDate }),
      });
    } catch {
      return;
    }
  }

  private async recordRun(ruleId: string, runDate: string, reply: AccumulateRunReply, detailReason?: string): Promise<void> {
    const key = runKey(ruleId, runDate);
    if (this.recordedRuns.has(key)) return;
    try {
      const response = await this.fetcher(`${this.host.auditOrigin}/v1/accumulate/runs`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ origin: "app", ruleId, runDate, reply }),
      });
      if (response.ok) {
        const record = (await response.json()) as AccumulateRunRecord;
        this.recordedRuns.set(key, record);
        this.emit(detailReason === undefined ? { kind: "run_recorded", record } : { kind: "run_recorded", record, detailReason });
      } else if (response.status === 409) {
        this.claimedToday.add(key);
      }
    } catch {
      return;
    }
  }

  private requestMarketContext(symbol: string, needOrderBook: boolean): Promise<AccumulateMarketContext | null> {
    const requestId = this.nextRpcId++;
    return new Promise((resolve) => {
      const timer = this.host.setTimer(() => {
        this.marketRpcs.delete(requestId);
        resolve(null);
      }, APP_RPC_TIMEOUT_MS);
      this.marketRpcs.set(requestId, { resolve, timer });
      this.emit({ kind: "market_context_request", requestId, symbol, needOrderBook });
    });
  }

  private requestOrderSignature(command: OrderCommand, idempotencyKey: string, signedAtMs: number): Promise<SignedOrder | null> {
    const requestId = this.nextRpcId++;
    return new Promise((resolve) => {
      const timer = this.host.setTimer(() => {
        this.signRpcs.delete(requestId);
        resolve(null);
      }, APP_RPC_TIMEOUT_MS);
      this.signRpcs.set(requestId, { resolve, timer });
      this.emit({ kind: "sign_order_request", requestId, command, idempotencyKey, signedAtMs });
    });
  }
}

export function createAccumulateScheduler(host: AccumulateHost, deps?: AccumulateSchedulerDeps): AccumulateScheduler {
  return new AccumulateScheduler(host, deps);
}
