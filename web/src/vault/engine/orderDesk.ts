import type { GatewayErrorCode } from "../../api/generated/contract/GatewayErrorCode";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import type { VaultFailure } from "../protocol";
import type { OrderAudit } from "./orderAudit";
import { LEDGER_POLL_MS, RESEND_WAIT_MAX_MS, SEND_DEADLINE_MS } from "./orderBudget";
import { accountRefOfTarget, answerDueMs, engineSyncOf, OrderLedgerCache, resultUnknown } from "./orderLedger";
import { OrderReporter, type ReportEnd } from "./orderReporter";
import type { OrderSwitchStorage } from "./orderSwitch";
import { advanceView, ORDER_UNSENT_TEXT, type EngineView } from "./orderView";
import type { OrderTiming } from "./portProtocol";
import type { DeskEvent, EngineOrderEvent, EngineOrderWire } from "./types";
import { sendDiagnosis } from "./orderDiagnosis";

export interface OrderTarget {
  orderResult(id: number, key: string, outcome: GatewayOutcome, text?: string, timing?: OrderTiming): void;
  done(id: number): void;
  failed(id: number, code: VaultFailure): void;
}

export interface OrderDeskDeps<TPort extends OrderTarget = OrderTarget> {
  readonly now: () => number;
  readonly send: (command: EngineOrderWire) => void;
  readonly audit: OrderAudit;
  readonly switches: OrderSwitchStorage;
  readonly broadcast: (event: DeskEvent) => void;
  readonly isLive?: (port: TPort) => boolean;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly measure?: () => boolean;
  readonly epochNow?: () => number;
  readonly origin?: "web" | "app";
}

interface Waiter<TPort extends OrderTarget> {
  readonly port: TPort;
  readonly id: number;
}

interface Flight<TPort extends OrderTarget> {
  readonly key: string;
  readonly command: OrderCommand;
  readonly accountRef: string;
  readonly deadlineMs: number;
  readonly waiters: Waiter<TPort>[];
  readonly alreadyOpen: boolean;
  stage: "claimed" | "sent";
  aborted: boolean;
  marked: boolean;
  unsent: boolean;
  text?: string;
  timing?: { tClick?: number; tWorker: number; tAuditStart?: number; tAuditEnd?: number; tMarkStart?: number; tMarkEnd?: number; tEngineSend?: number };
}

export const failure = (code: GatewayErrorCode, manualActionRequired = false): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired } });

const NOT_SENT: OrderAuditResult = { result: "refused", code: "not_connected" };

export function auditResultOf(outcome: GatewayOutcome, command: OrderCommand | null): OrderAuditResult {
  if (outcome.status === "ok") return outcome.reply.type === "order_accepted" ? { result: "accepted", orderNo: outcome.reply.orderNo } : { result: "duplicate" };
  const { code, manualActionRequired } = outcome.error;
  const refusedPlace = !manualActionRequired && command?.type === "place";
  return code === "unknown" && !refusedPlace ? { result: "unknown" } : { result: "refused", code };
}

export function duplicateOutcomeOf(result: OrderAuditResult | null): GatewayOutcome {
  if (result === null) return failure("unknown", true);
  switch (result.result) {
    case "accepted":
      return { status: "ok", reply: { type: "order_accepted", orderNo: result.orderNo, duplicate: true } };
    case "resolved":
      return result.orderNo === undefined ? failure("broker_unavailable") : { status: "ok", reply: { type: "order_accepted", orderNo: result.orderNo, duplicate: true } };
    case "refused":
      return failure(result.code);
    case "duplicate":
    case "unknown":
      return failure("unknown", true);
  }
}

const isManualUnknown = (outcome: GatewayOutcome): boolean => outcome.status === "err" && outcome.error.code === "unknown" && outcome.error.manualActionRequired;

export class OrderDesk<TPort extends OrderTarget = OrderTarget> {
  private running = false;
  private epoch = 0;
  private switchOn = false;
  private switchKnown = false;
  private switchLoad: Promise<void> | null = null;
  private reading: Promise<void> | null = null;
  private rereading = false;
  private readRetry: unknown = null;
  private readonly ledger = new OrderLedgerCache();
  private readonly views = new Map<string, EngineView>();
  private readonly engineHeld = new Set<string>();
  private dueSync: unknown = null;
  private readonly flights = new Map<string, Flight<TPort>>();
  private readonly abandoned = new Set<string>();
  private readonly reporter: OrderReporter;
  private orderOrigin: "web" | "app";

  constructor(private readonly deps: OrderDeskDeps<TPort>) {
    this.orderOrigin = deps.origin ?? "web";
    this.reporter = new OrderReporter({ audit: deps.audit, setTimer: deps.setTimer, clearTimer: deps.clearTimer, ended: (key, end) => this.reportEnded(key, end) });
  }

  setOrigin(origin: "web" | "app"): void {
    if (this.orderOrigin === origin) return;
    this.orderOrigin = origin;
    if (this.running && this.ledger.snapshot !== null) this.syncEngine(false);
  }

  get currentSwitch(): boolean | null {
    return this.switchKnown ? this.switchOn : null;
  }

  get ledgerVersion(): number | null {
    return this.ledger.version;
  }

  noteOrderSend(key: string, atMs: number): void {
    const timing = this.flights.get(key)?.timing;
    if (timing && timing.tEngineSend === undefined) timing.tEngineSend = atMs;
  }

  async markSendStarted(key: string): Promise<boolean> {
    const flight = this.flights.get(key);
    if (!this.running || flight === undefined || flight.stage !== "sent" || flight.aborted) return false;
    if (this.deps.now() >= flight.deadlineMs + RESEND_WAIT_MAX_MS) return this.refuseSend(flight);
    const timing = flight.marked ? undefined : flight.timing;
    if (timing && this.deps.epochNow) timing.tMarkStart = this.deps.epochNow();
    const verdict = await this.deps.audit.sendStarted(key);
    if (timing && this.deps.epochNow) timing.tMarkEnd = this.deps.epochNow();
    if (flight.aborted || this.flights.get(key) !== flight) return false;
    if (verdict !== "marked") return this.refuseSend(flight);
    flight.marked = true;
    return true;
  }

  replayEvents(): DeskEvent[] {
    const events: DeskEvent[] = [];
    if (this.switchKnown) events.push({ type: "order_switch", enabled: this.switchOn });
    const snapshot = this.ledger.snapshot;
    if (snapshot !== null) events.push({ type: "order_ledger", ledger: snapshot });
    for (const [key, view] of this.views) events.push({ type: "order_view", key, view });
    return events;
  }

  open(): Promise<void> {
    const epoch = ++this.epoch;
    this.running = true;
    const load = (async () => {
      const stored = await this.deps.switches.engineOrderSwitch().catch(() => null);
      if (this.epoch !== epoch) return;
      this.switchOn = stored?.enabled ?? false;
      this.switchKnown = true;
      if (stored) this.deps.send({ type: "set_order_switch", enabled: stored.enabled, signedAtMs: stored.signedAtMs });
    })();
    this.switchLoad = load;
    void load.finally(() => {
      if (this.switchLoad === load) this.switchLoad = null;
    });
    void this.deps.switches.dropOrderJournal().catch(() => undefined);
    void this.readLedger();
    return load;
  }

  lock(): void {
    this.epoch += 1;
    this.running = false;
    this.switchOn = false;
    this.views.clear();
    this.dropDueSync();
    if (this.readRetry !== null) this.deps.clearTimer(this.readRetry);
    this.readRetry = null;
    for (const flight of [...this.flights.values()]) {
      flight.aborted = true;
      this.flights.delete(flight.key);
      if (flight.stage === "claimed" && !flight.alreadyOpen) this.abandoned.add(flight.key);
      if (flight.marked) this.answerWaiters(flight, failure("unknown", true));
      else if (flight.stage === "sent" && flight.command.type !== "place") this.answerWaiters(flight, failure("unknown"));
      else if (flight.stage === "sent") this.answerWaiters(flight, failure("not_connected"), ORDER_UNSENT_TEXT);
      else this.answerWaiters(flight, failure("not_connected"));
    }
  }

  drop(port: TPort): void {
    for (const flight of this.flights.values()) {
      for (let i = flight.waiters.length - 1; i >= 0; i -= 1) if (flight.waiters[i]!.port === port) flight.waiters.splice(i, 1);
    }
  }

  heard(version: number): void {
    if (this.running && this.ledger.behind(version)) void this.readLedger();
  }

  place(port: TPort, id: number, order: SignedOrder, tClick?: number): Promise<void> {
    const key = order.idempotencyKey;
    if (!this.running) return Promise.resolve(this.answer(port, id, key, failure("not_connected")));
    const flying = this.flights.get(key);
    if (flying) {
      if (JSON.stringify(flying.command) !== JSON.stringify(order.command)) this.answer(port, id, key, failure("idempotency_conflict"));
      else flying.waiters.push({ port, id });
      return Promise.resolve();
    }
    const arrivedMs = this.deps.now();
    const timing = this.deps.measure?.() && this.deps.epochNow ? { ...(tClick === undefined ? {} : { tClick }), tWorker: this.deps.epochNow() } : undefined;
    const flight: Flight<TPort> = {
      key,
      command: order.command,
      accountRef: accountRefOfTarget(order.command.target),
      deadlineMs: arrivedMs + SEND_DEADLINE_MS,
      waiters: [{ port, id }],
      alreadyOpen: this.openRow(key) !== undefined,
      stage: "claimed",
      aborted: false,
      marked: false,
      unsent: false,
      ...(timing === undefined ? {} : { timing }),
    };
    this.flights.set(key, flight);
    return this.claim(flight, order);
  }

  async setSwitch(port: TPort, id: number, signed: SignedOrderSwitch): Promise<void> {
    if (!this.running) return this.fail(port, id, "unsupported");
    const epoch = this.epoch;
    if (this.switchLoad !== null) await this.switchLoad;
    if (this.epoch !== epoch) return this.fail(port, id, "unsupported");
    const audited = await this.deps.audit.switchChanged(signed);
    if (this.epoch !== epoch) return this.fail(port, id, "unsupported");
    if (signed.enabled && !audited) return this.fail(port, id, "rejected");
    await this.deps.switches.saveEngineOrderSwitch({ enabled: signed.enabled, signedAtMs: signed.signedAtMs });
    if (this.epoch !== epoch) return this.fail(port, id, "unsupported");
    this.switchOn = signed.enabled;
    this.switchKnown = true;
    this.deps.send({ type: "set_order_switch", enabled: signed.enabled, signedAtMs: signed.signedAtMs });
    this.done(port, id);
  }

  onEvent(event: EngineOrderEvent): void {
    switch (event.type) {
      case "order_refusal": {
        const flight = this.flights.get(event.key);
        if (flight) flight.text = event.text;
        return;
      }
      case "order_result":
        return this.settled(event.key, event.outcome);
      case "order_unresolved":
        this.engineHeld.add(event.key);
        return this.setView(event.key, "probing");
      case "order_manual":
        this.engineHeld.add(event.key);
        return this.setView(event.key, "manual");
      case "order_diagnostic":
        return sendDiagnosis(this.deps, { idempotencyKey: event.key, diagnostic: event.diagnostic });
      case "order_resolved": {
        const result: OrderAuditResult = event.orderNo === null ? { result: "resolved", by: event.by } : { result: "resolved", orderNo: event.orderNo, by: event.by };
        this.reporter.report(event.key, this.accountOf(event.key, null), result);
        return this.setView(event.key, event.orderNo === null ? "decided" : "accepted");
      }
      case "order_switch":
        this.switchOn = event.enabled;
        this.switchKnown = true;
        return this.deps.broadcast(event);
      case "account":
        return this.deps.broadcast(event);
      case "order_outside_engine":
      case "account_query_result":
        return;
    }
  }

  private async claim(flight: Flight<TPort>, order: SignedOrder): Promise<void> {
    await this.sendIntent(flight, order);
    if (flight.aborted && this.abandoned.delete(flight.key)) this.syncEngine(false);
  }

  private async sendIntent(flight: Flight<TPort>, order: SignedOrder): Promise<void> {
    const { key } = flight;
    if (this.switchLoad !== null) await this.switchLoad;
    if (flight.aborted) return;
    if (!this.switchOn) {
      this.flights.delete(key);
      return this.answerWaiters(flight, failure("order_switch_off"));
    }
    this.reporter.flush(flight.accountRef);
    if (flight.timing && this.deps.epochNow) flight.timing.tAuditStart = this.deps.epochNow();
    const verdict = await this.deps.audit.intent({ order, origin: this.orderOrigin });
    if (flight.timing && this.deps.epochNow) flight.timing.tAuditEnd = this.deps.epochNow();
    if (flight.aborted) {
      if (verdict.kind === "recorded" || verdict.kind === "unreachable") this.reporter.report(key, flight.accountRef, NOT_SENT);
      else {
        const released = this.abandoned.delete(key);
        const synced = verdict.ledger !== null && this.applyLedger(verdict.ledger);
        if (released && !synced) this.syncEngine(false);
      }
      return;
    }
    switch (verdict.kind) {
      case "recorded":
        if (this.deps.now() >= flight.deadlineMs) return this.abandon(flight);
        this.applyLedger(verdict.ledger);
        flight.stage = "sent";
        this.deps.send({ type: "place_order", key, command: order.command });
        return;
      case "duplicate":
        this.flights.delete(key);
        this.applyLedger(verdict.ledger);
        return this.answerWaiters(flight, duplicateOutcomeOf(verdict.result));
      case "refused":
        this.flights.delete(key);
        if (verdict.ledger !== null) this.applyLedger(verdict.ledger);
        return this.answerWaiters(flight, failure(verdict.code));
      case "unreachable":
        return this.abandon(flight);
    }
  }

  private abandon(flight: Flight<TPort>): void {
    this.flights.delete(flight.key);
    this.answerWaiters(flight, failure("not_connected"), ORDER_UNSENT_TEXT);
    this.reporter.report(flight.key, flight.accountRef, NOT_SENT);
  }

  private refuseSend(flight: Flight<TPort>): false {
    flight.unsent = true;
    return false;
  }

  private settled(key: string, outcome: GatewayOutcome): void {
    const flight = this.flights.get(key);
    const unsent = flight?.unsent === true && !flight.marked && outcome.status === "err";
    if (flight) {
      this.flights.delete(key);
      if (unsent) this.answerWaiters(flight, failure("not_connected"), ORDER_UNSENT_TEXT);
      else this.answerWaiters(flight, outcome, flight.text);
    }
    const command = flight?.command ?? this.openRow(key)?.command ?? null;
    const result = unsent ? NOT_SENT : auditResultOf(outcome, command);
    this.reporter.report(key, this.accountOf(key, command), result);
    if (!isManualUnknown(outcome)) return this.setView(key, result.result === "accepted" ? "accepted" : "decided");
    if (!this.views.has(key)) this.setView(key, "probing");
  }

  private openRow(key: string): OrderLedgerSnapshot["open"][number] | undefined {
    return this.ledger.snapshot?.open.find((row) => row.idempotencyKey === key);
  }

  private accountOf(key: string, command: OrderCommand | null): string {
    const known = command ?? this.openRow(key)?.command ?? null;
    return known === null ? "" : accountRefOfTarget(known.target);
  }

  private setView(key: string, view: EngineView): void {
    if (!this.running) return;
    const held = this.views.get(key);
    const next = advanceView(held, view);
    if (next === held) return;
    this.views.set(key, next);
    this.deps.broadcast({ type: "order_view", key, view: next });
  }

  private reportEnded(key: string, end: ReportEnd): void {
    if (end.kind === "gone") return;
    if (end.result !== null) this.deps.broadcast({ type: "order_closed", key, result: end.result });
    if (end.ledger !== null) this.applyLedger(end.ledger);
  }

  private applyLedger(snapshot: OrderLedgerSnapshot, announce = false): boolean {
    if (!this.ledger.apply(snapshot)) {
      if (announce) this.syncEngine(announce);
      return announce;
    }
    const open = new Set(snapshot.open.map((row) => row.idempotencyKey));
    for (const key of [...this.views.keys()]) if (!open.has(key) && !this.flights.has(key)) this.views.delete(key);
    for (const key of [...this.engineHeld]) if (!open.has(key) && !this.flights.has(key)) this.engineHeld.delete(key);
    this.deps.broadcast({ type: "order_ledger", ledger: snapshot });
    this.syncEngine(announce);
    return true;
  }

  private syncEngine(announce: boolean): void {
    const snapshot = this.ledger.snapshot;
    if (!this.running || snapshot === null) return;
    const now = this.deps.now();
    const inProgress = new Map(snapshot.open.filter((row) => !resultUnknown(row, now) && !this.engineHeld.has(row.idempotencyKey)).map((row) => [row.idempotencyKey, row]));
    const sync = engineSyncOf(snapshot, (key) => inProgress.has(key) || this.flights.has(key) || this.abandoned.has(key) || this.reporter.settles(key), this.orderOrigin);
    this.syncWhenDue([...inProgress.values()].filter((row) => row.origin === this.orderOrigin), now);
    this.deps.send(announce ? { type: "sync_orders", orders: sync.orders, claimed: sync.claimed, announce } : { type: "sync_orders", orders: sync.orders, claimed: sync.claimed });
  }

  private syncWhenDue(rows: readonly OrderLedgerSnapshot["open"][number][], now: number): void {
    this.dropDueSync();
    if (rows.length === 0) return;
    this.dueSync = this.deps.setTimer(() => {
      this.dueSync = null;
      this.syncEngine(false);
    }, Math.max(0, Math.min(...rows.map(answerDueMs)) - now));
  }

  private dropDueSync(): void {
    if (this.dueSync !== null) this.deps.clearTimer(this.dueSync);
    this.dueSync = null;
  }

  private readLedger(): Promise<void> {
    if (this.reading !== null) {
      this.rereading = true;
      return this.reading;
    }
    const epoch = this.epoch;
    this.rereading = false;
    const run = (async () => {
      const view = await this.deps.audit.ledger();
      if (this.epoch !== epoch) return;
      if (view === null) return this.retryRead();
      this.applyLedger({ version: view.version, open: view.open, claimed: view.claimed }, true);
    })().finally(() => {
      if (this.reading !== run) return;
      this.reading = null;
      if (this.rereading && this.running) void this.readLedger();
    });
    this.reading = run;
    return run;
  }

  private retryRead(): void {
    if (!this.running || this.readRetry !== null) return;
    this.readRetry = this.deps.setTimer(() => {
      this.readRetry = null;
      if (this.running) void this.readLedger();
    }, LEDGER_POLL_MS);
  }

  private isLive(port: TPort): boolean {
    return this.deps.isLive ? this.deps.isLive(port) : true;
  }

  private answer(port: TPort, id: number, key: string, outcome: GatewayOutcome, text?: string, timing?: OrderTiming): void {
    if (this.isLive(port)) port.orderResult(id, key, outcome, text, timing);
  }

  private answerWaiters(flight: Flight<TPort>, outcome: GatewayOutcome, text?: string): void {
    for (const waiter of flight.waiters.splice(0)) this.answer(waiter.port, waiter.id, flight.key, outcome, text, flight.timing);
  }

  private done(port: TPort, id: number): void {
    if (this.isLive(port)) port.done(id);
  }

  private fail(port: TPort, id: number, code: VaultFailure): void {
    if (this.isLive(port)) port.failed(id, code);
  }
}
