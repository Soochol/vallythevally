import type { GatewayErrorCode } from "../../api/generated/contract/GatewayErrorCode";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpenList } from "../../api/generated/contract/OrderIntentOpenList";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import type { VaultFailure } from "../protocol";
import type { OrderTiming } from "./portProtocol";
import type { EngineOrderEvent, EngineOrderWire } from "./types";

export const JOURNAL_WINDOW_MS = 24 * 3_600_000;
export const JOURNAL_MAX_RECORDS = 2_000;
export const AUDIT_TIMEOUT_MS = 15_000;
export const DESK_READY_WAIT_MS = 10_000;

export type JournalState = "claimed" | "permitted" | "sent" | "settled" | "reported";

export interface JournalRecord {
  readonly key: string;
  readonly command: OrderCommand;
  readonly atMs: number;
  readonly state: JournalState;
  readonly outcome?: GatewayOutcome;
  readonly text?: string;
  readonly auditResult?: OrderAuditResult;
  readonly resolution?: SignedOrderResolution;
}

export interface OrderJournal {
  load(): Promise<JournalRecord[]>;
  put(record: JournalRecord): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface OrderSwitchState {
  readonly enabled: boolean;
  readonly signedAtMs: number;
}

export interface OrderSwitchStore {
  load(): Promise<OrderSwitchState | null>;
  save(state: OrderSwitchState): Promise<void>;
}

export type IntentAnswer = { readonly ok: true; readonly state: "recorded" | "duplicate" } | { readonly ok: false; readonly code: GatewayErrorCode };

export interface OrderAudit {
  intent(request: OrderIntentRequest): Promise<IntentAnswer>;
  result(request: OrderAuditResultRequest): Promise<boolean>;
  switchChanged(signed: SignedOrderSwitch): Promise<boolean>;
  unresolved(): Promise<OrderIntentOpenList | null>;
}

export interface DirectAuditDeps {
  readonly baseUrl: string;
  readonly fetch: (input: string, init?: RequestInit) => Promise<Pick<Response, "status" | "text">>;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const INTENT_REFUSALS: Readonly<Record<string, GatewayErrorCode>> = {
  unknown_pending: "unknown_pending",
  idempotency_conflict: "idempotency_conflict",
  bad_signature: "bad_signature",
  stale_signature: "stale_signature",
};

function isOpenList(value: unknown): value is OrderIntentOpenList {
  return isRecord(value) && Array.isArray(value.orders) && Array.isArray(value.claimed) && value.orders.every((order) => isRecord(order) && typeof order.idempotencyKey === "string" && isRecord(order.command) && Number.isSafeInteger(order.atMs)) && value.claimed.every((no) => typeof no === "string");
}

export class DirectAudit implements OrderAudit {
  private readonly base: string;

  constructor(private readonly deps: DirectAuditDeps) {
    this.base = deps.baseUrl.replace(/\/+$/, "");
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    const controller = new AbortController();
    const timer = this.deps.setTimer(() => controller.abort(), AUDIT_TIMEOUT_MS);
    try {
      const init: RequestInit = {
        method,
        credentials: "include",
        signal: controller.signal,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      };
      const response = await this.deps.fetch(`${this.base}${path}`, init);
      const text = await response.text();
      let parsed: unknown = null;
      if (text !== "") {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      return { status: response.status, body: parsed };
    } catch {
      return { status: 0, body: null };
    } finally {
      this.deps.clearTimer(timer);
    }
  }

  async intent(request: OrderIntentRequest): Promise<IntentAnswer> {
    const { status, body } = await this.call("POST", "/v1/orders/intent", request);
    if (status === 200 && isRecord(body) && (body.state === "recorded" || body.state === "duplicate")) return { ok: true, state: body.state };
    const code = isRecord(body) && typeof body.code === "string" ? INTENT_REFUSALS[body.code] : undefined;
    return { ok: false, code: code ?? "not_connected" };
  }

  async result(request: OrderAuditResultRequest): Promise<boolean> {
    const { status } = await this.call("POST", "/v1/orders/result", request);
    return status === 204 || status === 200 || status === 404;
  }

  async switchChanged(signed: SignedOrderSwitch): Promise<boolean> {
    const { status } = await this.call("POST", "/v1/orders/switch", signed);
    return status === 204 || status === 200;
  }

  async unresolved(): Promise<OrderIntentOpenList | null> {
    const { status, body } = await this.call("GET", "/v1/orders/unresolved");
    return status === 200 && isOpenList(body) ? body : null;
  }
}

function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(sortedJson).join(",") + "]";
  if (isRecord(value)) {
    return "{" + Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => JSON.stringify(key) + ":" + sortedJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

export const sameCommand = (a: OrderCommand, b: OrderCommand): boolean => sortedJson(a) === sortedJson(b);

const failure = (code: GatewayErrorCode, manualActionRequired = false): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired } });

export function asDuplicate(outcome: GatewayOutcome): GatewayOutcome {
  return outcome.status === "ok" && outcome.reply.type === "order_accepted" ? { status: "ok", reply: { ...outcome.reply, duplicate: true } } : outcome;
}

export function auditResultOf(outcome: GatewayOutcome): OrderAuditResult {
  if (outcome.status === "ok") return outcome.reply.type === "order_accepted" ? { result: "accepted", orderNo: outcome.reply.orderNo } : { result: "duplicate" };
  return outcome.error.code === "unknown" && outcome.error.manualActionRequired ? { result: "unknown" } : { result: "refused", code: outcome.error.code };
}

export interface OrderTarget {
  orderResult(id: number, key: string, outcome: GatewayOutcome, text?: string, timing?: OrderTiming): void;
  done(id: number): void;
  failed(id: number, code: VaultFailure): void;
}

export interface OrderDeskDeps<TPort extends OrderTarget = OrderTarget> {
  readonly now: () => number;
  readonly send: (command: EngineOrderWire) => void;
  readonly audit: OrderAudit;
  readonly journal: OrderJournal;
  readonly switchStore: OrderSwitchStore;
  readonly broadcast: (event: EngineOrderEvent) => void;
  readonly isLive?: (port: TPort) => boolean;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly measure?: () => boolean;
  readonly epochNow?: () => number;
}

type DeskStage = "idle" | "starting" | "ready" | "locked";

interface Waiter<TPort extends OrderTarget> {
  readonly port: TPort;
  readonly id: number;
}

interface InFlight<TPort extends OrderTarget> {
  readonly key: string;
  readonly command: OrderCommand;
  readonly atMs: number;
  readonly waiters: Waiter<TPort>[];
  stage: "claimed" | "permitted" | "sent";
  aborted: boolean;
  text?: string;
  timing?: { tClick?: number; tWorker: number; tAuditStart?: number; tAuditEnd?: number; tEngineSend?: number };
}

type QueuedAction<TPort extends OrderTarget> =
  | { readonly kind: "place"; readonly port: TPort; readonly id: number; readonly order: SignedOrder; readonly tClick?: number; readonly timer: unknown }
  | { readonly kind: "switch"; readonly port: TPort; readonly id: number; readonly signed: SignedOrderSwitch; readonly timer: unknown }
  | { readonly kind: "resolve"; readonly port: TPort; readonly id: number; readonly resolution: SignedOrderResolution; readonly timer: unknown };

const accountKeyOf = (target: OrderCommand["target"]): string => `${target.broker}:${target.brokerAccount}`;

export class OrderDesk<TPort extends OrderTarget = OrderTarget> {
  private stage: DeskStage = "idle";
  private epoch = 0;
  private switchOn = false;
  private switchKnown = false;
  private readonly records = new Map<string, JournalRecord>();
  private readonly inFlight = new Map<string, InFlight<TPort>>();
  private readonly revived = new Map<string, { readonly command: OrderCommand; readonly atMs: number }>();
  private readonly activeUnresolved = new Map<string, string>();
  private readonly resolutions = new Map<string, { readonly port: TPort; readonly id: number; readonly resolution: SignedOrderResolution }>();
  private readonly reporting = new Map<string, Promise<void>>();
  private startupQueue: QueuedAction<TPort>[] = [];
  private activeSendFlight: InFlight<TPort> | null = null;
  private reviving: Promise<void> | null = null;

  constructor(private readonly deps: OrderDeskDeps<TPort>) {}

  noteOrderSend(atMs: number): void {
    if (this.activeSendFlight?.timing) this.activeSendFlight.timing.tEngineSend = atMs;
  }

  get currentSwitch(): boolean | null {
    return this.switchKnown ? this.switchOn : null;
  }

  get currentStage(): DeskStage {
    return this.stage;
  }

  beginStarting(): void {
    this.stage = "starting";
  }

  async start(): Promise<void> {
    const myEpoch = ++this.epoch;
    this.stage = "starting";
    const loaded = await this.deps.journal.load();
    if (this.epoch !== myEpoch) return;
    this.records.clear();
    for (const record of loaded) this.records.set(record.key, record);
    const stored = await this.deps.switchStore.load();
    if (this.epoch !== myEpoch) return;
    this.switchOn = stored?.enabled ?? false;
    this.switchKnown = true;
    if (stored) this.deps.send({ type: "set_order_switch", enabled: stored.enabled, signedAtMs: stored.signedAtMs });
    for (const record of [...this.records.values()]) {
      if ((record.state === "claimed" || record.state === "permitted") && !this.inFlight.has(record.key)) {
        const settled: JournalRecord = {
          key: record.key,
          command: record.command,
          atMs: record.atMs,
          state: "settled",
          outcome: failure("not_connected"),
          auditResult: { result: "refused", code: "not_connected" },
        };
        this.records.set(record.key, settled);
        await this.deps.journal.put(settled);
      }
    }
    await this.flushSettled();
    if (this.epoch !== myEpoch) return;
    await this.reviveFromAudit(myEpoch, false);
    if (this.epoch !== myEpoch) return;
    this.stage = "ready";
    this.drainQueue();
  }

  place(port: TPort, id: number, order: SignedOrder, tClick?: number): Promise<void> {
    this.pruneExpired();
    const key = order.idempotencyKey;
    if (this.stage === "idle" || this.stage === "locked") {
      this.answer(port, id, key, failure("not_connected"));
      return Promise.resolve();
    }
    if (this.stage === "starting") {
      this.enqueuePlace(port, id, order, tClick);
      return Promise.resolve();
    }
    const inflight = this.inFlight.get(key);
    if (inflight) {
      if (!sameCommand(inflight.command, order.command)) this.answer(port, id, key, failure("idempotency_conflict"));
      else inflight.waiters.push({ port, id });
      return Promise.resolve();
    }
    const prior = this.records.get(key);
    if (prior) {
      if (!sameCommand(prior.command, order.command)) {
        this.answer(port, id, key, failure("idempotency_conflict"));
        return Promise.resolve();
      }
      if (prior.state === "settled" || prior.state === "reported") {
        this.answer(port, id, key, prior.outcome ? asDuplicate(prior.outcome) : failure("unknown", true), prior.text);
        return Promise.resolve();
      }
      this.answer(port, id, key, failure("unknown", true));
      return Promise.resolve();
    }
    if (!this.switchOn) {
      this.answer(port, id, key, failure("order_switch_off"));
      return Promise.resolve();
    }
    const atMs = this.deps.now();
    const claimed: JournalRecord = { key, command: order.command, atMs, state: "claimed" };
    this.records.set(key, claimed);
    const timing = this.deps.measure?.() && this.deps.epochNow ? { ...(tClick === undefined ? {} : { tClick }), tWorker: this.deps.epochNow() } : undefined;
    const flight: InFlight<TPort> = { key, command: order.command, atMs, waiters: [{ port, id }], stage: "claimed", aborted: false, ...(timing === undefined ? {} : { timing }) };
    this.inFlight.set(key, flight);
    return this.runClaim(flight, order, claimed);
  }

  async setSwitch(port: TPort, id: number, signed: SignedOrderSwitch): Promise<void> {
    if (this.stage === "idle" || this.stage === "locked") return this.fail(port, id, "unsupported");
    if (this.stage === "starting") return this.enqueueSwitch(port, id, signed);
    const myEpoch = this.epoch;
    const audited = await this.deps.audit.switchChanged(signed);
    if (this.epoch !== myEpoch) return this.fail(port, id, "unsupported");
    if (signed.enabled && !audited) return this.fail(port, id, "rejected");
    await this.deps.switchStore.save({ enabled: signed.enabled, signedAtMs: signed.signedAtMs });
    if (this.epoch !== myEpoch) return this.fail(port, id, "unsupported");
    this.switchOn = signed.enabled;
    this.switchKnown = true;
    this.deps.send({ type: "set_order_switch", enabled: signed.enabled, signedAtMs: signed.signedAtMs });
    this.done(port, id);
  }

  resolve(port: TPort, id: number, resolution: SignedOrderResolution): void {
    if (this.stage === "idle" || this.stage === "locked") return this.fail(port, id, "unsupported");
    if (this.stage === "starting") return this.enqueueResolve(port, id, resolution);
    const key = resolution.idempotencyKey;
    this.resolutions.set(key, { port, id, resolution });
    this.deps.send({ type: "resolve_order", key, orderNo: resolution.orderNo ?? null });
  }

  drop(port: TPort): void {
    const remaining: QueuedAction<TPort>[] = [];
    for (const item of this.startupQueue) {
      if (item.port === port) this.deps.clearTimer(item.timer);
      else remaining.push(item);
    }
    this.startupQueue = remaining;
    for (const flight of this.inFlight.values()) {
      for (let i = flight.waiters.length - 1; i >= 0; i -= 1) {
        if (flight.waiters[i]!.port === port) flight.waiters.splice(i, 1);
      }
    }
    for (const [key, res] of [...this.resolutions]) {
      if (res.port === port) this.resolutions.delete(key);
    }
  }

  lock(): void {
    this.epoch += 1;
    this.stage = "locked";
    this.switchOn = false;
    const queued = this.startupQueue;
    this.startupQueue = [];
    for (const item of queued) {
      this.deps.clearTimer(item.timer);
      if (item.kind === "place") this.answer(item.port, item.id, item.order.idempotencyKey, failure("not_connected"));
      else this.fail(item.port, item.id, "unsupported");
    }
    for (const flight of [...this.inFlight.values()]) {
      flight.aborted = true;
      this.inFlight.delete(flight.key);
      const outcome = flight.stage === "sent" ? failure("unknown", true) : failure("not_connected");
      const waiters = flight.waiters.splice(0);
      for (const waiter of waiters) this.answer(waiter.port, waiter.id, flight.key, outcome);
    }
    const resolutions = [...this.resolutions.values()];
    this.resolutions.clear();
    this.activeUnresolved.clear();
    this.revived.clear();
    for (const res of resolutions) this.fail(res.port, res.id, "unsupported");
  }

  async onEvent(event: EngineOrderEvent): Promise<void> {
    switch (event.type) {
      case "order_refusal": {
        const flight = this.inFlight.get(event.key);
        if (flight) flight.text = event.text;
        return;
      }
      case "order_result":
        return this.settled(event.key, event.outcome);
      case "order_unresolved": {
        const command = event.command ?? this.revived.get(event.key)?.command ?? this.records.get(event.key)?.command;
        if (command?.type === "place") this.activeUnresolved.set(event.key, accountKeyOf(command.target));
        return this.deps.broadcast(command ? { type: "order_unresolved", key: event.key, command } : event);
      }
      case "order_manual":
        return this.deps.broadcast(event);
      case "order_outside_engine":
        return this.outsideEngine(event.key);
      case "order_resolved":
        return this.resolved(event);
      case "order_switch":
        this.switchOn = event.enabled;
        this.switchKnown = true;
        return this.deps.broadcast(event);
      case "account":
        return this.deps.broadcast(event);
    }
  }

  private isLive(port: TPort): boolean {
    return this.deps.isLive ? this.deps.isLive(port) : true;
  }

  private answer(port: TPort, id: number, key: string, outcome: GatewayOutcome, text?: string, timing?: OrderTiming): void {
    if (this.isLive(port)) port.orderResult(id, key, outcome, text, timing);
  }

  private done(port: TPort, id: number): void {
    if (this.isLive(port)) port.done(id);
  }

  private fail(port: TPort, id: number, code: VaultFailure): void {
    if (this.isLive(port)) port.failed(id, code);
  }

  private enqueuePlace(port: TPort, id: number, order: SignedOrder, tClick?: number): void {
    const item: QueuedAction<TPort> = {
      kind: "place",
      port,
      id,
      order,
      ...(tClick === undefined ? {} : { tClick }),
      timer: this.deps.setTimer(() => {
        const index = this.startupQueue.indexOf(item);
        if (index < 0) return;
        this.startupQueue.splice(index, 1);
        this.answer(port, id, order.idempotencyKey, failure("not_connected"));
      }, DESK_READY_WAIT_MS),
    };
    this.startupQueue.push(item);
  }

  private enqueueSwitch(port: TPort, id: number, signed: SignedOrderSwitch): void {
    const item: QueuedAction<TPort> = {
      kind: "switch",
      port,
      id,
      signed,
      timer: this.deps.setTimer(() => {
        const index = this.startupQueue.indexOf(item);
        if (index < 0) return;
        this.startupQueue.splice(index, 1);
        this.fail(port, id, "unsupported");
      }, DESK_READY_WAIT_MS),
    };
    this.startupQueue.push(item);
  }

  private enqueueResolve(port: TPort, id: number, resolution: SignedOrderResolution): void {
    const item: QueuedAction<TPort> = {
      kind: "resolve",
      port,
      id,
      resolution,
      timer: this.deps.setTimer(() => {
        const index = this.startupQueue.indexOf(item);
        if (index < 0) return;
        this.startupQueue.splice(index, 1);
        this.fail(port, id, "unsupported");
      }, DESK_READY_WAIT_MS),
    };
    this.startupQueue.push(item);
  }

  private drainQueue(): void {
    const queued = this.startupQueue;
    this.startupQueue = [];
    for (const item of queued) {
      this.deps.clearTimer(item.timer);
      if (item.kind === "place") void this.place(item.port, item.id, item.order, item.tClick);
      else if (item.kind === "switch") void this.setSwitch(item.port, item.id, item.signed);
      else this.resolve(item.port, item.id, item.resolution);
    }
  }

  private pruneExpired(): void {
    const cutoff = this.deps.now() - JOURNAL_WINDOW_MS;
    for (const [key, record] of [...this.records]) {
      if (record.atMs <= cutoff && !this.inFlight.has(key)) this.records.delete(key);
    }
  }

  private async runClaim(flight: InFlight<TPort>, order: SignedOrder, claimed: JournalRecord): Promise<void> {
    const { key } = flight;
    if (this.hasSettled()) {
      await this.flushSettled();
      if (flight.aborted) {
        this.records.delete(key);
        return;
      }
    }
    if (flight.timing && this.deps.epochNow) flight.timing.tAuditStart = this.deps.epochNow();
    const [, firstIntent] = await Promise.all([this.deps.journal.put(claimed), this.deps.audit.intent({ order, origin: "web" })]);
    if (flight.timing && this.deps.epochNow) flight.timing.tAuditEnd = this.deps.epochNow();
    if (flight.aborted) {
      if ((firstIntent.ok && firstIntent.state === "recorded") || (!firstIntent.ok && firstIntent.code === "not_connected")) {
        await this.markNotSentAndReport(flight);
      } else {
        this.records.delete(key);
        await this.deps.journal.remove(key);
      }
      return;
    }
    let permitted = firstIntent.ok && firstIntent.state === "recorded";
    if (!firstIntent.ok && firstIntent.code === "not_connected") {
      const retryIntent = await this.deps.audit.intent({ order, origin: "web" });
      if (flight.aborted) {
        if (retryIntent.ok || retryIntent.code === "not_connected") await this.markNotSentAndReport(flight);
        else {
          this.records.delete(key);
          await this.deps.journal.remove(key);
        }
        return;
      }
      if (retryIntent.ok) {
        permitted = true;
      } else if (retryIntent.code === "not_connected") {
        this.inFlight.delete(key);
        this.answerWaiters(flight, failure("not_connected"));
        await this.markNotSentAndReport(flight);
        return;
      } else {
        await this.rejectIntent(flight, retryIntent.code);
        return;
      }
    } else if (!firstIntent.ok) {
      await this.rejectIntent(flight, firstIntent.code);
      return;
    } else if (firstIntent.state === "duplicate") {
      this.inFlight.delete(key);
      this.records.delete(key);
      await this.deps.journal.remove(key);
      this.answerWaiters(flight, failure("unknown", true));
      return;
    }
    if (!permitted) return;
    flight.stage = "permitted";
    const sentRecord: JournalRecord = { key, command: order.command, atMs: flight.atMs, state: "sent" };
    this.records.set(key, sentRecord);
    await this.deps.journal.put(sentRecord);
    if (flight.aborted) {
      await this.markNotSentAndReport(flight);
      return;
    }
    flight.stage = "sent";
    this.activeSendFlight = flight;
    try {
      this.deps.send({ type: "place_order", key, command: order.command });
    } finally {
      this.activeSendFlight = null;
    }
  }

  private async rejectIntent(flight: InFlight<TPort>, code: GatewayErrorCode): Promise<void> {
    this.inFlight.delete(flight.key);
    this.records.delete(flight.key);
    await this.deps.journal.remove(flight.key);
    this.answerWaiters(flight, failure(code));
    if (code === "unknown_pending" && !this.hasActiveUnresolvedFor(flight.command.target)) {
      void this.reviveFromAudit(this.epoch, true);
    }
  }

  private hasActiveUnresolvedFor(target: OrderCommand["target"]): boolean {
    const account = accountKeyOf(target);
    for (const heldAccount of this.activeUnresolved.values()) {
      if (heldAccount === account) return true;
    }
    return false;
  }

  private reviveFromAudit(expectedEpoch: number, notify: boolean): Promise<void> {
    if (this.reviving) return this.reviving;
    const run = (async () => {
      const open = await this.deps.audit.unresolved();
      if (this.epoch !== expectedEpoch || !open) return;
      const forEngine: { readonly key: string; readonly command: OrderCommand; readonly atMs: number }[] = [];
      const outside: { readonly key: string; readonly command: OrderCommand }[] = [];
      for (const order of open.orders) {
        if (order.command.type !== "place") continue;
        if (order.origin === "app" || order.origin === "gateway") {
          outside.push({ key: order.idempotencyKey, command: order.command });
          continue;
        }
        this.revived.set(order.idempotencyKey, { command: order.command, atMs: order.atMs });
        this.activeUnresolved.set(order.idempotencyKey, accountKeyOf(order.command.target));
        forEngine.push({ key: order.idempotencyKey, command: order.command, atMs: order.atMs });
      }
      if (forEngine.length + open.claimed.length > 0) {
        this.deps.send({ type: "revive_orders", orders: forEngine, claimed: open.claimed });
      }
      if (notify) {
        for (const order of forEngine) {
          this.deps.broadcast({ type: "order_unresolved", key: order.key, command: order.command });
        }
      }
      for (const order of outside) {
        this.deps.broadcast({ type: "order_unresolved", key: order.key, command: order.command });
        this.deps.broadcast({ type: "order_outside_engine", key: order.key });
      }
    })().finally(() => {
      if (this.reviving === run) this.reviving = null;
    });
    this.reviving = run;
    return run;
  }

  private outsideEngine(key: string): void {
    this.activeUnresolved.delete(key);
    this.revived.delete(key);
    const pending = this.resolutions.get(key);
    this.resolutions.delete(key);
    this.deps.broadcast({ type: "order_outside_engine", key });
    if (pending) this.fail(pending.port, pending.id, "rejected");
  }

  private async markNotSentAndReport(flight: InFlight<TPort>): Promise<void> {
    const settled: JournalRecord = {
      key: flight.key,
      command: flight.command,
      atMs: flight.atMs,
      state: "settled",
      outcome: failure("not_connected"),
      auditResult: { result: "refused", code: "not_connected" },
    };
    this.records.set(flight.key, settled);
    await this.deps.journal.put(settled);
    await this.reportRecord(settled);
  }

  private answerWaiters(flight: InFlight<TPort>, outcome: GatewayOutcome, text?: string): void {
    const waiters = flight.waiters.splice(0);
    for (const waiter of waiters) this.answer(waiter.port, waiter.id, flight.key, outcome, text, flight.timing);
  }

  private async settled(key: string, outcome: GatewayOutcome): Promise<void> {
    const resolution = this.resolutions.get(key);
    const flight = this.inFlight.get(key);
    if (resolution && !flight && this.records.get(key)?.state !== "sent") {
      this.resolutions.delete(key);
      return this.fail(resolution.port, resolution.id, "rejected");
    }
    const existing = this.records.get(key);
    if (!flight && existing?.state !== "sent") return;
    this.inFlight.delete(key);
    const text = flight?.text;
    if (flight) this.answerWaiters(flight, outcome, text);
    this.deps.broadcast({ type: "order_result", key, outcome });
    const command = flight?.command ?? existing!.command;
    const atMs = flight?.atMs ?? existing!.atMs;
    if (outcome.status === "err" && outcome.error.code === "unknown" && outcome.error.manualActionRequired && command.type === "place") {
      this.activeUnresolved.set(key, accountKeyOf(command.target));
    }
    const auditResult = auditResultOf(outcome);
    const settled: JournalRecord = {
      key,
      command,
      atMs,
      state: "settled",
      outcome,
      ...(text === undefined ? {} : { text }),
      auditResult,
    };
    this.records.set(key, settled);
    await this.deps.journal.put(settled);
    await this.reportRecord(settled);
  }

  private async resolved(event: Extract<EngineOrderEvent, { type: "order_resolved" }>): Promise<void> {
    const { key } = event;
    const pending = this.resolutions.get(key);
    this.resolutions.delete(key);
    this.activeUnresolved.delete(key);
    const outcome: GatewayOutcome = event.orderNo === null ? failure("broker_unavailable") : { status: "ok", reply: { type: "order_accepted", orderNo: event.orderNo, duplicate: false } };
    this.deps.broadcast(event);
    if (pending) this.done(pending.port, pending.id);
    if (event.by === "user" && !pending) return;
    const existing = this.records.get(key);
    const revived = this.revived.get(key);
    this.revived.delete(key);
    if (!existing && !revived && !pending) return;
    const auditResult: OrderAuditResult = event.orderNo === null ? { result: "resolved", by: event.by } : { result: "resolved", orderNo: event.orderNo, by: event.by };
    const command = existing?.command ?? revived?.command;
    const atMs = existing?.atMs ?? revived?.atMs ?? this.deps.now();
    if (!command) {
      await this.deps.audit.result(pending ? { idempotencyKey: key, result: auditResult, resolution: pending.resolution } : { idempotencyKey: key, result: auditResult });
      return;
    }
    const settled: JournalRecord = {
      key,
      command,
      atMs,
      state: "settled",
      outcome,
      auditResult,
      ...(pending ? { resolution: pending.resolution } : {}),
    };
    this.records.set(key, settled);
    await this.deps.journal.put(settled);
    await this.reportRecord(settled);
  }

  private hasSettled(): boolean {
    for (const record of this.records.values()) {
      if (record.state === "settled") return true;
    }
    return false;
  }

  private async flushSettled(): Promise<void> {
    const settled = [...this.records.values()].filter((record) => record.state === "settled");
    for (const record of settled) await this.reportRecord(record);
  }

  private reportRecord(record: JournalRecord): Promise<void> {
    const current = this.reporting.get(record.key);
    if (current) return current;
    const auditResult: OrderAuditResult = record.auditResult ?? (record.outcome ? auditResultOf(record.outcome) : { result: "refused", code: "not_connected" });
    const request: OrderAuditResultRequest = record.resolution
      ? { idempotencyKey: record.key, result: auditResult, resolution: record.resolution }
      : { idempotencyKey: record.key, result: auditResult };
    const run = (async () => {
      const ok = await this.deps.audit.result(request);
      if (!ok) return;
      const latest = this.records.get(record.key);
      if (!latest || latest.state !== "settled" || latest.auditResult !== record.auditResult) return;
      const reported: JournalRecord = {
        key: latest.key,
        command: latest.command,
        atMs: latest.atMs,
        state: "reported",
        ...(latest.outcome === undefined ? {} : { outcome: latest.outcome }),
        ...(latest.text === undefined ? {} : { text: latest.text }),
        ...(latest.auditResult === undefined ? {} : { auditResult: latest.auditResult }),
      };
      this.records.set(record.key, reported);
      await this.deps.journal.put(reported);
    })().finally(() => {
      this.reporting.delete(record.key);
      const latest = this.records.get(record.key);
      if (latest && latest.state === "settled" && latest.auditResult !== record.auditResult) {
        void this.reportRecord(latest);
      }
    });
    this.reporting.set(record.key, run);
    return run;
  }
}
