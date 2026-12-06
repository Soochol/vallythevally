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
import type { EngineAuditCall, VaultFailure, VaultReply } from "../protocol";
import type { EngineOrderEvent, EngineOrderWire } from "./types";

export const JOURNAL_WINDOW_MS = 24 * 3_600_000;
export const JOURNAL_MAX_RECORDS = 2_000;
export const AUDIT_TIMEOUT_MS = 15_000;
const MAX_OUTBOX = 200;

export interface JournalRecord {
  readonly key: string;
  readonly command: OrderCommand;
  readonly atMs: number;
  readonly outcome?: GatewayOutcome;
  readonly text?: string;
}

export interface OrderJournal {
  get(key: string): Promise<JournalRecord | undefined>;
  put(record: JournalRecord): Promise<void>;
  settle(key: string, outcome: GatewayOutcome, text?: string): Promise<void>;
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

export interface AuditAnswer {
  readonly status: number;
  readonly body: unknown;
}

export interface PortAuditDeps {
  readonly post: (id: number, call: EngineAuditCall) => void;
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

export class PortAudit implements OrderAudit {
  private nextId = 1;
  private readonly pending = new Map<number, { settle: (answer: AuditAnswer) => void; timer: unknown }>();

  constructor(private readonly deps: PortAuditDeps) {}

  answer(id: number, answer: AuditAnswer): void {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    this.deps.clearTimer(waiting.timer);
    waiting.settle(answer);
  }

  abandon(): void {
    for (const [id, waiting] of [...this.pending]) {
      this.pending.delete(id);
      this.deps.clearTimer(waiting.timer);
      waiting.settle({ status: 0, body: null });
    }
  }

  private ask(call: EngineAuditCall): Promise<AuditAnswer> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = this.deps.setTimer(() => this.answer(id, { status: 0, body: null }), AUDIT_TIMEOUT_MS);
      this.pending.set(id, { settle: resolve, timer });
      this.deps.post(id, call);
    });
  }

  async intent(request: OrderIntentRequest): Promise<IntentAnswer> {
    const { status, body } = await this.ask({ kind: "intent", request });
    if (status === 200 && isRecord(body) && (body.state === "recorded" || body.state === "duplicate")) return { ok: true, state: body.state };
    const code = isRecord(body) && typeof body.code === "string" ? INTENT_REFUSALS[body.code] : undefined;
    return { ok: false, code: code ?? "not_connected" };
  }

  async result(request: OrderAuditResultRequest): Promise<boolean> {
    const { status } = await this.ask({ kind: "result", request });
    return status === 204 || status === 200;
  }

  async switchChanged(signed: SignedOrderSwitch): Promise<boolean> {
    const { status } = await this.ask({ kind: "switch", signed });
    return status === 204 || status === 200;
  }

  async unresolved(): Promise<OrderIntentOpenList | null> {
    const { status, body } = await this.ask({ kind: "unresolved" });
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

interface Tracked {
  readonly command: OrderCommand;
  readonly ids: number[];
  text?: string;
}

export interface OrderDeskDeps {
  readonly now: () => number;
  readonly engineReady: () => boolean;
  readonly send: (command: EngineOrderWire) => void;
  readonly audit: OrderAudit;
  readonly journal: OrderJournal;
  readonly switchStore: OrderSwitchStore;
  readonly reply: (message: VaultReply) => void;
  readonly done: (id: number) => void;
  readonly fail: (id: number, code: VaultFailure) => void;
}

export class OrderDesk {
  private switchOn = false;
  private readonly tracked = new Map<string, Tracked>();
  private readonly unsettled = new Set<string>();
  private readonly resolutions = new Map<string, { readonly id: number; readonly resolution: SignedOrderResolution }>();
  private outbox: OrderAuditResultRequest[] = [];

  constructor(private readonly deps: OrderDeskDeps) {}

  async place(id: number, order: SignedOrder): Promise<void> {
    const key = order.idempotencyKey;
    if (!this.deps.engineReady()) return this.answer(id, key, failure("not_connected"));
    const inflight = this.tracked.get(key);
    if (inflight) {
      if (!sameCommand(inflight.command, order.command)) return this.answer(id, key, failure("idempotency_conflict"));
      inflight.ids.push(id);
      return;
    }
    const prior = await this.deps.journal.get(key);
    if (prior) {
      if (!sameCommand(prior.command, order.command)) return this.answer(id, key, failure("idempotency_conflict"));
      if (prior.outcome) return this.answer(id, key, asDuplicate(prior.outcome), prior.text);
      return this.answer(id, key, failure("unknown", true));
    }
    if (!this.switchOn) return this.answer(id, key, failure("order_switch_off"));
    await this.flushOutbox();
    const intent = await this.deps.audit.intent({ order, origin: "web" });
    if (!intent.ok) return this.answer(id, key, failure(intent.code));
    if (intent.state === "duplicate") return this.answer(id, key, failure("unknown", true));
    await this.deps.journal.put({ key, command: order.command, atMs: this.deps.now() });
    this.tracked.set(key, { command: order.command, ids: [id] });
    this.deps.send({ type: "place_order", key, command: order.command });
  }

  async setSwitch(id: number, signed: SignedOrderSwitch): Promise<void> {
    if (!this.deps.engineReady()) return this.deps.fail(id, "unsupported");
    const audited = await this.deps.audit.switchChanged(signed);
    if (signed.enabled && !audited) return this.deps.fail(id, "rejected");
    await this.deps.switchStore.save({ enabled: signed.enabled, signedAtMs: signed.signedAtMs });
    this.switchOn = signed.enabled;
    this.deps.send({ type: "set_order_switch", enabled: signed.enabled, signedAtMs: signed.signedAtMs });
    this.deps.done(id);
  }

  resolve(id: number, resolution: SignedOrderResolution): void {
    if (!this.deps.engineReady()) return this.deps.fail(id, "unsupported");
    const key = resolution.idempotencyKey;
    this.resolutions.set(key, { id, resolution });
    this.deps.send({ type: "resolve_order", key, orderNo: resolution.orderNo ?? null });
  }

  async ready(): Promise<void> {
    const stored = await this.deps.switchStore.load();
    this.switchOn = stored?.enabled ?? false;
    if (stored) this.deps.send({ type: "set_order_switch", enabled: stored.enabled, signedAtMs: stored.signedAtMs });
    await this.flushOutbox();
    const open = await this.deps.audit.unresolved();
    if (!open || open.orders.length + open.claimed.length === 0) return;
    for (const order of open.orders) this.unsettled.add(order.idempotencyKey);
    this.deps.send({ type: "revive_orders", orders: open.orders.map((order) => ({ key: order.idempotencyKey, command: order.command, atMs: order.atMs })), claimed: open.claimed });
  }

  lock(): void {
    this.switchOn = false;
    this.tracked.clear();
    this.unsettled.clear();
    this.resolutions.clear();
    this.outbox = [];
  }

  async onEvent(event: EngineOrderEvent): Promise<void> {
    switch (event.type) {
      case "order_refusal": {
        const tracked = this.tracked.get(event.key);
        if (tracked) tracked.text = event.text;
        return;
      }
      case "order_result":
        return this.settled(event.key, event.outcome);
      case "order_unresolved":
        this.unsettled.add(event.key);
        return this.deps.reply({ type: "engine_order_event", event });
      case "order_manual":
        return this.deps.reply({ type: "engine_order_event", event });
      case "order_resolved":
        return this.resolved(event);
      case "order_switch":
        this.switchOn = event.enabled;
        return this.deps.reply({ type: "engine_order_event", event });
      case "account":
        return this.deps.reply({ type: "engine_order_event", event });
    }
  }

  private answer(id: number, key: string, outcome: GatewayOutcome, text?: string): void {
    this.deps.reply(text === undefined ? { type: "engine_order_result", id, key, outcome } : { type: "engine_order_result", id, key, outcome, text });
  }

  private async settled(key: string, outcome: GatewayOutcome): Promise<void> {
    const resolution = this.resolutions.get(key);
    if (resolution && !this.tracked.has(key)) {
      this.resolutions.delete(key);
      return this.deps.fail(resolution.id, "rejected");
    }
    const tracked = this.tracked.get(key);
    if (!tracked) return;
    this.tracked.delete(key);
    for (const id of tracked.ids) this.answer(id, key, outcome, tracked.text);
    await this.deps.journal.settle(key, outcome, tracked.text);
    if (auditResultOf(outcome).result === "unknown") this.unsettled.add(key);
    await this.report({ idempotencyKey: key, result: auditResultOf(outcome) });
  }

  private async resolved(event: Extract<EngineOrderEvent, { type: "order_resolved" }>): Promise<void> {
    const { key } = event;
    const pending = this.resolutions.get(key);
    this.resolutions.delete(key);
    const outcome: GatewayOutcome = event.orderNo === null ? failure("broker_unavailable") : { status: "ok", reply: { type: "order_accepted", orderNo: event.orderNo, duplicate: false } };
    this.deps.reply({ type: "engine_order_event", event });
    if (pending) this.deps.done(pending.id);
    const mine = this.unsettled.delete(key) || pending !== undefined;
    if (!mine) return;
    await this.deps.journal.settle(key, outcome);
    const result: OrderAuditResult = event.orderNo === null ? { result: "resolved", by: event.by } : { result: "resolved", orderNo: event.orderNo, by: event.by };
    if (event.by === "user" && !pending) return;
    await this.report(pending ? { idempotencyKey: key, result, resolution: pending.resolution } : { idempotencyKey: key, result });
  }

  private async report(request: OrderAuditResultRequest): Promise<void> {
    if (await this.deps.audit.result(request)) return;
    this.outbox = [...this.outbox, request].slice(-MAX_OUTBOX);
  }

  private async flushOutbox(): Promise<void> {
    const waiting = this.outbox;
    this.outbox = [];
    for (const request of waiting) await this.report(request);
  }
}
