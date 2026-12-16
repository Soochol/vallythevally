import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { AccumulateRunReply } from "../api/generated/contract/AccumulateRunReply";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayErrorCode } from "../api/generated/contract/GatewayErrorCode";
import type { OrderAuditResult } from "../api/generated/contract/OrderAuditResult";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { AccumulateHook, AccumulateHost, AccumulateOrderOutcome } from "../vault/engine/accumulateHook";
import type { DeskEvent } from "../vault/engine/types";
import type { EnginePlace } from "../vault/protocol";
import { AppRpc } from "./appRpc";
import { Backoff } from "./backoff";
import { keyAvailability } from "./keyAvailability";
import {
  DEFAULT_CONFIRM_WON,
  DEFAULT_DAILY_LIMIT_WON,
  isRecord,
  type AccumulateCalendarSync,
  type AccumulateMarketContext,
  type AccumulateMarketReplyPayload,
  type AccumulateNextRunView,
  type AccumulateSettingsState,
  type AccumulateSignReplyPayload,
  type AccumulateWorkerEvent,
  type AccumulateWorkerSnapshot,
} from "./protocol";
import { parsePersistedState, type PendingOrderState, type PendingRecordState, type PersistedAccumulateState, type UnresolvedOrderState } from "./persistedState";
import { AccumulateRunApi } from "./runApi";
import { readFills, settlePendingOrders } from "./settlement";
import { initAccumulateWasm, wasmAccumulateCore, type AccumulateCoreBindings, type EvaluateResult } from "./wasmCore";

export { initAccumulateWasm };

const MIN_WAKE_MS = 1_000;
const MAX_WAKE_MS = 60_000;
const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;
const EOD_SETTLE_MINUTES = 15 * 60 + 40;
const UNRESOLVABLE_AFTER_DAYS = 2;
const NO_MARKET_CONTEXT: AccumulateMarketContext = { currentWon: null, bestAskWon: null, halted: false, viActive: false };

type PlaceOrderDecision = Extract<EvaluateResult, { kind: "place_order" }>;
type RuleOutcome = "done" | "transient";

export interface AccumulateSchedulerDeps {
  readonly core?: AccumulateCoreBindings;
  readonly fetch?: typeof fetch;
  readonly confirmWon?: number;
}

function kstMinuteOfDay(nowMs: number): number {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  return kst.getUTCHours() * 60 + kst.getUTCMinutes();
}

function runKey(ruleId: string, runDate: string): string {
  return `${ruleId}|${runDate}`;
}

function dayNumber(yyyymmdd: string): number {
  return Date.UTC(Number(yyyymmdd.slice(0, 4)), Number(yyyymmdd.slice(4, 6)) - 1, Number(yyyymmdd.slice(6, 8))) / DAY_MS;
}

const PERMANENT_ACCOUNT_ERRORS: ReadonlySet<GatewayErrorCode> = new Set([
  "unknown_broker_account",
  "invalid_keys",
  "auth_blocked",
  "unsupported",
  "key_in_use",
]);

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

export class AccumulateScheduler implements AccumulateHook {
  private readonly core: AccumulateCoreBindings;
  private readonly api: AccumulateRunApi;
  private readonly confirmWon: number;
  private ready = false;
  private disposed = false;
  private runsLoaded = false;
  private stateLoaded = false;
  private stateLoading: Promise<boolean> | null = null;
  private rules: readonly SignedAccumulateRule[] = [];
  private settings: AccumulateSettingsState = { paused: false, dailyLimitWon: DEFAULT_DAILY_LIMIT_WON };
  private closedDays: string[] = [];
  private openOverrides: string[] = [];
  private extraClosedDays: string[] = [];
  private readonly recordedRuns = new Map<string, AccumulateRunRecord>();
  private readonly claimedToday = new Set<string>();
  private readonly pendingOrders = new Map<string, PendingOrderState>();
  private readonly unresolvedOrders = new Map<string, UnresolvedOrderState>();
  private readonly pendingRecords = new Map<string, PendingRecordState>();
  private readonly closedOrderQueue: { readonly key: string; readonly result: OrderAuditResult }[] = [];
  private lastTradingDay: string | null = null;
  private todayLiveSpentWon = 0;
  private nextWakeMs: number | null = null;
  private nextRuns: readonly AccumulateNextRunView[] = [];
  private wakeTimer: unknown = null;
  private tickChain: Promise<void> | null = null;
  private rescanNeeded = false;
  private reconcileRequested = false;
  private readonly stateBackoff = new Backoff();
  private readonly runsBackoff = new Backoff();
  private readonly fillsBackoff = new Backoff();
  private readonly transientBackoff = new Backoff();
  private readonly recordBackoff = new Backoff();
  private readonly tickBackoff = new Backoff();
  private readonly marketRpc: AppRpc<AccumulateMarketContext>;
  private readonly signRpc: AppRpc<SignedOrder>;

  constructor(
    private readonly host: AccumulateHost,
    deps: AccumulateSchedulerDeps = {},
  ) {
    this.core = deps.core ?? wasmAccumulateCore;
    this.api = new AccumulateRunApi(host.auditOrigin, deps.fetch ?? ((input, init) => fetch(input, init)));
    this.confirmWon = deps.confirmWon ?? DEFAULT_CONFIRM_WON;
    this.marketRpc = new AppRpc(host);
    this.signRpc = new AppRpc(host);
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
    this.tickBackoff.reset();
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
        if (!(await this.ensureStateLoaded()) || this.disposed) throw new Error("accumulate state unavailable");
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
          this.marketRpc.answer(reply.requestId, reply.context ?? null);
        }
        return { ok: true };
      }
      case "sign_order_reply": {
        if (isRecord(payload) && typeof payload.requestId === "number") {
          const reply = payload as unknown as AccumulateSignReplyPayload;
          this.signRpc.answer(reply.requestId, reply.order ?? null);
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

  private isSlotClosed(ruleId: string, runDate: string): boolean {
    const key = runKey(ruleId, runDate);
    if (this.recordedRuns.has(key) || this.claimedToday.has(key)) return true;
    for (const item of this.unresolvedOrders.values()) {
      if (item.ruleId === ruleId && item.runDate === runDate) return true;
    }
    return false;
  }

  private ensureStateLoaded(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (this.stateLoaded) return Promise.resolve(true);
    if (this.stateLoading !== null) return this.stateLoading;
    const loading = this.host
      .loadState()
      .then(
        (raw) => {
          if (this.disposed) return false;
          this.restore(parsePersistedState(raw));
          this.stateLoaded = true;
          return true;
        },
        () => false,
      )
      .finally(() => {
        if (this.stateLoading === loading) this.stateLoading = null;
      });
    this.stateLoading = loading;
    return loading;
  }

  private restore(persisted: PersistedAccumulateState | null): void {
    if (persisted === null) return;
    this.settings = persisted.settings;
    this.lastTradingDay = persisted.tradingDay;
    this.todayLiveSpentWon = persisted.todayLiveSpentWon;
    for (const pending of persisted.pendingOrders) {
      const slotKey = runKey(pending.ruleId, pending.runDate);
      this.pendingOrders.set(slotKey, { ...pending });
      this.claimedToday.add(slotKey);
    }
    for (const unresolved of persisted.unresolvedOrders) {
      this.unresolvedOrders.set(unresolved.idempotencyKey, unresolved);
      this.claimedToday.add(runKey(unresolved.ruleId, unresolved.runDate));
    }
    for (const record of persisted.pendingRecords) {
      const slotKey = runKey(record.ruleId, record.runDate);
      this.pendingRecords.set(slotKey, record);
      this.claimedToday.add(slotKey);
    }
  }

  private async persistState(): Promise<boolean> {
    if (this.disposed || !this.stateLoaded) return false;
    try {
      await this.host.saveState({
        version: 1,
        settings: this.settings,
        tradingDay: this.lastTradingDay,
        todayLiveSpentWon: this.todayLiveSpentWon,
        pendingOrders: [...this.pendingOrders.values()],
        unresolvedOrders: [...this.unresolvedOrders.values()],
        pendingRecords: [...this.pendingRecords.values()],
      });
      return true;
    } catch {
      return false;
    }
  }

  private snapshot(): AccumulateWorkerSnapshot {
    return {
      active: this.isAppActive() && this.stateLoaded,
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
    if (this.disposed) return;
    this.host.broadcast(event);
  }

  private clearTimer(): void {
    if (this.wakeTimer !== null) {
      this.host.clearTimer(this.wakeTimer);
      this.wakeTimer = null;
    }
  }

  private wakeIn(ms: number): void {
    this.wakeTimer = this.host.setTimer(() => {
      this.wakeTimer = null;
      void this.scheduleTick();
    }, ms);
  }

  private cancelRpcs(): void {
    this.marketRpc.cancel();
    this.signRpc.cancel();
  }

  private scheduleTick(): Promise<void> {
    if (this.tickChain !== null) {
      this.rescanNeeded = true;
      return this.tickChain;
    }
    let finished = false;
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        do {
          this.rescanNeeded = false;
          await this.runTick();
          this.tickBackoff.reset();
        } while (this.rescanNeeded && this.isAppActive());
      } catch (error) {
        console.warn("모으기 tick 실행 실패", error);
        this.rescanNeeded = false;
        if (this.isAppActive()) {
          this.wakeIn(this.tickBackoff.fail(this.host.now()));
          this.broadcastSnapshot();
        }
      } finally {
        finished = true;
        if (this.tickChain === run) this.tickChain = null;
      }
    })();
    if (!finished) this.tickChain = run;
    return run;
  }

  private async runTick(): Promise<void> {
    if (!this.isAppActive()) return;
    this.clearTimer();
    if (!(await this.prepareTick())) return;

    const initialPlan = this.planDay(this.host.now());
    const tradingDay = initialPlan.tradingDay;
    if (this.lastTradingDay !== tradingDay) await this.startDay(tradingDay);

    await this.processClosedOrders(tradingDay);
    await this.flushRecords();
    if (!this.isAppActive()) return;

    for (const ruleId of initialPlan.missed) {
      if (!this.isAppActive()) return;
      await this.closeSlot(ruleId, tradingDay, { type: "skipped", reason: "missed" }, "missed");
    }

    const byId = new Map(this.rules.map((entry) => [entry.rule.id, entry]));
    let deferredTransient = false;
    for (const ruleId of initialPlan.dueNow) {
      if (!this.isAppActive()) return;
      const signed = byId.get(ruleId);
      if (!signed) continue;
      if ((await this.executeDueRule(signed, tradingDay)) === "transient") deferredTransient = true;
    }
    if (deferredTransient) this.transientBackoff.fail(this.host.now());
    else if (initialPlan.dueNow.length > 0) this.transientBackoff.reset();

    const triggeredReconcile = this.reconcileRequested;
    this.reconcileRequested = false;
    const reconcileNowMs = this.host.now();
    const eodDue = this.pendingOrders.size > 0 && kstMinuteOfDay(reconcileNowMs) >= EOD_SETTLE_MINUTES;
    if (this.pendingOrders.size > 0 && (triggeredReconcile || (eodDue && this.fillsBackoff.ready(reconcileNowMs)))) {
      await this.reconcilePending(eodDue);
    }

    if (!this.isAppActive()) return;
    this.scheduleNextWake();
  }

  private async prepareTick(): Promise<boolean> {
    const loaded = await this.ensureStateLoaded();
    if (!this.isAppActive()) return false;
    if (!loaded) {
      this.wakeIn(this.stateBackoff.fail(this.host.now()));
      this.broadcastSnapshot();
      return false;
    }
    this.stateBackoff.reset();
    if (this.runsLoaded) return true;
    await this.loadRuns();
    if (!this.isAppActive()) return false;
    if (!this.runsLoaded) {
      this.wakeIn(this.runsBackoff.fail(this.host.now()));
      this.broadcastSnapshot();
      return false;
    }
    this.runsBackoff.reset();
    return true;
  }

  private async startDay(tradingDay: string): Promise<void> {
    const hadPreviousDay = this.lastTradingDay !== null;
    this.lastTradingDay = tradingDay;
    if (hadPreviousDay) {
      this.todayLiveSpentWon = 0;
      this.claimedToday.clear();
      this.fillsBackoff.reset();
      this.transientBackoff.reset();
      for (const [slotKey, pending] of [...this.pendingOrders]) {
        if (pending.runDate !== tradingDay) this.pendingOrders.delete(slotKey);
      }
      for (const [idKey, unresolved] of [...this.unresolvedOrders]) {
        if (dayNumber(tradingDay) - dayNumber(unresolved.runDate) < UNRESOLVABLE_AFTER_DAYS) continue;
        this.unresolvedOrders.delete(idKey);
        this.queueRecord(unresolved.ruleId, unresolved.runDate, { type: "refused", error: { code: "unknown", manualActionRequired: false } });
      }
    }
    await this.persistState();
  }

  private scheduleNextWake(): void {
    const nowMs = this.host.now();
    const plan = this.planDay(nowMs);
    this.nextRuns = plan.nextRuns;
    this.nextWakeMs = plan.nextWakeMs;
    this.broadcastSnapshot();
    if (this.rules.length === 0 && this.pendingOrders.size === 0 && this.pendingRecords.size === 0) return;

    let wakeAtMs = plan.nextWakeMs;
    const fillsRetryAt = this.pendingOrders.size > 0 ? this.fillsBackoff.retryAt : null;
    if (fillsRetryAt !== null) wakeAtMs = Math.max(wakeAtMs, fillsRetryAt);
    if (this.transientBackoff.retryAt !== null) wakeAtMs = Math.max(wakeAtMs, this.transientBackoff.retryAt);
    const recordRetryAt = this.pendingRecords.size > 0 ? this.recordBackoff.retryAt : null;
    if (recordRetryAt !== null) wakeAtMs = Math.min(wakeAtMs, recordRetryAt);
    this.wakeIn(Math.min(MAX_WAKE_MS, Math.max(MIN_WAKE_MS, wakeAtMs - nowMs)));
  }

  private async processClosedOrders(tradingDay: string): Promise<void> {
    if (this.closedOrderQueue.length === 0) return;
    const events = this.closedOrderQueue.splice(0);
    for (const event of events) {
      const unresolved = this.unresolvedOrders.get(event.key);
      if (!unresolved) continue;
      const { result } = event;
      if (result.result === "unknown" || result.result === "duplicate") continue;
      this.unresolvedOrders.delete(event.key);
      const orderNo = result.result === "accepted" || result.result === "resolved" ? result.orderNo : undefined;
      if (typeof orderNo === "string" && orderNo.length > 0) {
        if (unresolved.runDate === tradingDay) {
          this.trackFills(unresolved, unresolved.amountWon, orderNo);
          this.reconcileRequested = true;
        }
        await this.closeSlot(unresolved.ruleId, unresolved.runDate, { type: "accepted", orderNo, duplicate: false });
        continue;
      }
      const code = result.result === "refused" ? result.code : "unknown";
      await this.closeSlot(unresolved.ruleId, unresolved.runDate, { type: "refused", error: { code, manualActionRequired: false } });
    }
  }

  private trackFills(order: Omit<UnresolvedOrderState, "idempotencyKey">, amountWon: number, orderNo: string): void {
    this.todayLiveSpentWon += amountWon;
    this.pendingOrders.set(runKey(order.ruleId, order.runDate), {
      ruleId: order.ruleId,
      runDate: order.runDate,
      target: order.target,
      orderNo,
      orderedQuantity: order.orderedQuantity,
      basis: order.basis,
      budgetWon: order.budgetWon,
      filledQuantity: 0,
      filledAmountWon: 0,
    });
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

  private keyReady(target: BrokerAccountRef): boolean {
    return keyAvailability(this.host, target) === "ready";
  }

  private async executeDueRule(signed: SignedAccumulateRule, tradingDay: string): Promise<RuleOutcome> {
    const rule = signed.rule;
    if (this.isSlotClosed(rule.id, tradingDay)) return "done";

    const availability = keyAvailability(this.host, rule.target);
    if (availability === "pending" && !this.settings.paused) return "done";
    const accountAvailable = availability === "ready";
    let context = NO_MARKET_CONTEXT;

    if (!this.settings.paused && accountAvailable) {
      const answered = await this.requestMarketContext(rule.symbol, rule.orderKind === "best_limit");
      if (!this.isAppActive()) return "done";
      if (answered === null) return "transient";
      context = answered;
    }

    const evaluate = (available: boolean, buyingPowerWon: number) =>
      this.core.evaluate({
        signed,
        settings: this.settings,
        todayLiveSpentWon: this.effectiveTodaySpentWon(tradingDay),
        currentWon: context.currentWon,
        bestAskWon: context.bestAskWon,
        accountAvailable: available,
        buyingPowerWon,
        confirmWon: this.confirmWon,
        halted: context.halted,
        viActive: context.viActive,
        tradingDay,
      });

    const preEval = evaluate(accountAvailable, Number.MAX_SAFE_INTEGER);
    if (preEval.kind === "skip") {
      await this.closeSlot(rule.id, tradingDay, { type: "skipped", reason: preEval.contractSkip }, preEval.reason);
      return "done";
    }

    const power = await this.queryBuyingPower(rule.target, rule.symbol, preEval.priceWon);
    if (!this.isAppActive()) return "done";
    if (power.kind === "transient") return "transient";

    const decision = evaluate(power.kind === "ok", power.kind === "ok" ? power.cashWon : 0);
    if (decision.kind === "skip") {
      await this.closeSlot(rule.id, tradingDay, { type: "skipped", reason: decision.contractSkip }, decision.reason);
      return "done";
    }

    const beforeSign = keyAvailability(this.host, rule.target);
    if (beforeSign === "pending") return "done";
    if (beforeSign !== "ready") {
      await this.closeSlot(rule.id, tradingDay, { type: "skipped", reason: "order_switch_off" }, "account_unavailable");
      return "done";
    }

    const signedOrder = await this.requestOrderSignature(decision.command, decision.idempotencyKey, this.host.now());
    if (signedOrder === null || signedOrder.idempotencyKey !== decision.idempotencyKey) return "done";
    if (!this.isAppActive() || !this.keyReady(rule.target)) return "done";

    return this.claimAndPlace(rule, tradingDay, decision, signedOrder);
  }

  private async claimAndPlace(rule: SignedAccumulateRule["rule"], tradingDay: string, decision: PlaceOrderDecision, signedOrder: SignedOrder): Promise<RuleOutcome> {
    const key = runKey(rule.id, tradingDay);
    const claim = await this.api.claim(rule.id, tradingDay, decision.plan);
    if (this.disposed) return "done";
    if (claim.kind === "conflict") {
      this.claimedToday.add(key);
      return "done";
    }
    if (claim.kind === "retryable_error") return "transient";
    const stillPlaceable = () => this.isAppActive() && this.keyReady(rule.target);
    if (!stillPlaceable() || claim.reply.idempotencyKey !== signedOrder.idempotencyKey) {
      await this.api.release(rule.id, tradingDay);
      return "done";
    }

    const inFlight: UnresolvedOrderState = {
      ruleId: rule.id,
      runDate: tradingDay,
      target: rule.target,
      idempotencyKey: signedOrder.idempotencyKey,
      orderedQuantity: decision.quantity,
      amountWon: decision.amountWon,
      basis: rule.basis,
      budgetWon: rule.basis.kind === "amount" ? rule.basis.won : 0,
    };
    this.unresolvedOrders.set(inFlight.idempotencyKey, inFlight);
    const saved = await this.persistState();
    if (this.disposed) return "done";
    if (!saved || !stillPlaceable()) {
      this.unresolvedOrders.delete(inFlight.idempotencyKey);
      await this.persistState();
      await this.api.release(rule.id, tradingDay);
      return saved ? "done" : "transient";
    }

    this.claimedToday.add(key);
    const placed = await this.host.placeOrder(signedOrder);
    if (this.disposed) return "done";
    await this.settlePlacement(inFlight, placed.outcome);
    return "done";
  }

  private async settlePlacement(inFlight: UnresolvedOrderState, outcome: AccumulateOrderOutcome["outcome"]): Promise<void> {
    if (outcome.status === "err" && outcome.error.code === "unknown") {
      this.broadcastSnapshot();
      return;
    }
    this.unresolvedOrders.delete(inFlight.idempotencyKey);
    if (outcome.status === "err") {
      await this.closeSlot(inFlight.ruleId, inFlight.runDate, { type: "refused", error: outcome.error });
      return;
    }
    if (outcome.reply.type !== "order_accepted") {
      await this.persistState();
      return;
    }
    const { orderNo, duplicate } = outcome.reply;
    this.trackFills(inFlight, inFlight.amountWon, orderNo);
    await this.closeSlot(inFlight.ruleId, inFlight.runDate, { type: "accepted", orderNo, duplicate });
  }

  private async queryBuyingPower(target: BrokerAccountRef, symbol: string, price: number): Promise<{ readonly kind: "ok"; readonly cashWon: number } | { readonly kind: "unavailable" } | { readonly kind: "transient" }> {
    const outcome = await this.host.query(target, { type: "buying_power", symbol, price });
    if (outcome.status === "ok" && outcome.reply.type === "buying_power") {
      return { kind: "ok", cashWon: outcome.reply.power.cashWon };
    }
    if (outcome.status === "err" && PERMANENT_ACCOUNT_ERRORS.has(outcome.error.code)) {
      return { kind: "unavailable" };
    }
    return { kind: "transient" };
  }

  private async reconcilePending(finalizeEod: boolean): Promise<void> {
    const fills = await readFills(this.host.query, this.pendingOrders.values());
    if (this.disposed) return;
    if (fills.failed) this.fillsBackoff.fail(this.host.now());
    else this.fillsBackoff.reset();
    const settled = settlePendingOrders(this.core, this.pendingOrders, fills, finalizeEod);
    for (const event of settled) this.emit(event);
    if (settled.length > 0) await this.persistState();
    this.broadcastSnapshot();
  }

  private async loadRuns(): Promise<void> {
    const rows = await this.api.runs();
    if (rows === null || this.disposed) return;
    for (const row of rows) this.recordedRuns.set(runKey(row.ruleId, row.runDate), row);
    this.runsLoaded = true;
  }

  private queueRecord(ruleId: string, runDate: string, reply: AccumulateRunReply, detailReason?: string): string {
    const key = runKey(ruleId, runDate);
    if (this.recordedRuns.has(key)) return key;
    this.pendingRecords.set(key, detailReason === undefined ? { ruleId, runDate, reply } : { ruleId, runDate, reply, detailReason });
    this.claimedToday.add(key);
    return key;
  }

  private async closeSlot(ruleId: string, runDate: string, reply: AccumulateRunReply, detailReason?: string): Promise<void> {
    const key = this.queueRecord(ruleId, runDate, reply, detailReason);
    await this.persistState();
    await this.deliverRecord(key);
  }

  private async flushRecords(): Promise<void> {
    if (!this.recordBackoff.ready(this.host.now())) return;
    for (const key of [...this.pendingRecords.keys()]) {
      if (!this.isAppActive()) return;
      await this.deliverRecord(key);
    }
  }

  private async deliverRecord(key: string): Promise<void> {
    if (this.disposed) return;
    const queued = this.pendingRecords.get(key);
    if (!queued) return;
    const result = await this.api.record(queued);
    if (this.disposed) return;
    const refusedForGood = result.kind === "rejected" && queued.reply.type === "skipped";
    if (result.kind === "recorded") {
      this.recordedRuns.set(key, result.record);
      this.emit(queued.detailReason === undefined ? { kind: "run_recorded", record: result.record } : { kind: "run_recorded", record: result.record, detailReason: queued.detailReason });
    } else if (result.kind !== "conflict" && !refusedForGood) {
      this.recordBackoff.fail(this.host.now());
      return;
    }
    this.pendingRecords.delete(key);
    if (this.pendingRecords.size === 0) this.recordBackoff.reset();
    await this.persistState();
  }

  private requestMarketContext(symbol: string, needOrderBook: boolean): Promise<AccumulateMarketContext | null> {
    return this.marketRpc.ask((requestId) => this.emit({ kind: "market_context_request", requestId, symbol, needOrderBook }));
  }

  private requestOrderSignature(command: OrderCommand, idempotencyKey: string, signedAtMs: number): Promise<SignedOrder | null> {
    return this.signRpc.ask((requestId) => this.emit({ kind: "sign_order_request", requestId, command, idempotencyKey, signedAtMs }));
  }
}

export function createAccumulateScheduler(host: AccumulateHost, deps?: AccumulateSchedulerDeps): AccumulateScheduler {
  return new AccumulateScheduler(host, deps);
}
