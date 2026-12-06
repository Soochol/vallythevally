import type { GatewayErrorCode } from "../../api/generated/contract/GatewayErrorCode";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpenList } from "../../api/generated/contract/OrderIntentOpenList";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { OrderResolvedBy } from "../../api/generated/contract/OrderResolvedBy";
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
export const RESULT_RETRY_MS = 5_000;
export const RESULT_RETRY_MAX_MS = 60_000;
export const ORDER_SEND_DEADLINE_MS = 20_000;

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

export type ResultAnswer = "recorded" | "retry" | "resign";

export interface OrderAudit {
  intent(request: OrderIntentRequest): Promise<IntentAnswer>;
  result(request: OrderAuditResultRequest): Promise<ResultAnswer>;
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
  device_key_required: "bad_signature",
};

const RESIGN_CODES: ReadonlySet<string> = new Set(["stale_signature", "bad_signature", "device_key_required"]);

const codeOf = (body: unknown): string | null => (isRecord(body) && typeof body.code === "string" ? body.code : null);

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
    const refusal = codeOf(body);
    const code = refusal === null ? undefined : INTENT_REFUSALS[refusal];
    return { ok: false, code: code ?? "not_connected" };
  }

  async result(request: OrderAuditResultRequest): Promise<ResultAnswer> {
    const { status, body } = await this.call("POST", "/v1/orders/result", request);
    if (status === 204 || status === 200 || status === 404) return "recorded";
    const code = codeOf(body);
    if (status === 409 && code === "result_conflict") return "recorded";
    return code !== null && RESIGN_CODES.has(code) ? "resign" : "retry";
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
  readonly deadlineMs: number;
  stage: "claimed" | "permitted" | "sent";
  aborted: boolean;
  text?: string;
  timing?: { tClick?: number; tWorker: number; tAuditStart?: number; tAuditEnd?: number; tEngineSend?: number };
}

type QueuedAction<TPort extends OrderTarget> =
  | { readonly kind: "place"; readonly port: TPort; readonly id: number; readonly order: SignedOrder; readonly tClick?: number; readonly arrivedMs: number; readonly timer: unknown }
  | { readonly kind: "switch"; readonly port: TPort; readonly id: number; readonly signed: SignedOrderSwitch; readonly timer: unknown }
  | { readonly kind: "resolve"; readonly port: TPort; readonly id: number; readonly resolution: SignedOrderResolution; readonly timer: unknown };

export type LineStage = "probing" | "manual" | "signing" | "deciding" | "outside";

export type LineState = LineStage | "absent" | "closed";

export type LineEventType = "unresolved" | "revive" | "manual" | "outside" | "disowned" | "decided" | "unsigned" | "settled" | "reported" | "cleared" | "confirm" | "confirm_failed";

export type LineNotice = "order_unresolved" | "order_manual" | "order_outside_engine" | "order_result" | "order_resolved" | "order_cleared";

export type LineAction = "revive_in_engine" | "resolve_in_engine" | "report_record" | "report_outside" | "answer_closed" | "answer_rejected";

export type ConfirmFate = "keep" | "done" | "rejected";

export interface LineStep {
  readonly next: LineState;
  readonly notify: readonly LineNotice[];
  readonly act: LineAction | null;
  readonly confirm: ConfirmFate;
}

export const LINE_STATES: readonly LineState[] = ["absent", "closed", "probing", "manual", "signing", "deciding", "outside"];

export const LINE_EVENTS: readonly LineEventType[] = ["unresolved", "revive", "manual", "outside", "disowned", "decided", "unsigned", "settled", "reported", "cleared", "confirm", "confirm_failed"];

const step = (next: LineState, notify: readonly LineNotice[] = [], act: LineAction | null = null, confirm: ConfirmFate = "keep"): LineStep => ({ next, notify, act, confirm });

const OPENED: Readonly<Partial<Record<LineEventType, LineStep>>> = {
  unresolved: step("probing", ["order_unresolved"]),
  revive: step("probing", ["order_unresolved"], "revive_in_engine"),
  manual: step("manual", ["order_unresolved", "order_manual"]),
  outside: step("outside", ["order_unresolved", "order_outside_engine"]),
  decided: step("deciding", ["order_unresolved"]),
  unsigned: step("signing", ["order_unresolved", "order_manual"]),
};

const CONFIRM_ACT: Readonly<Record<LineStage, LineAction>> = {
  probing: "resolve_in_engine",
  manual: "resolve_in_engine",
  signing: "report_record",
  deciding: "report_record",
  outside: "report_outside",
};

export function stepLine(state: LineState, event: LineEventType): LineStep {
  if (state === "closed") return step("closed", [], event === "confirm" ? "answer_closed" : null);
  if (event === "confirm_failed") return step(state, [], null, "rejected");
  if (event === "settled") return step("absent", ["order_result"], null, "rejected");
  if (event === "reported") return step("absent", ["order_resolved"], null, "done");
  if (state === "absent") {
    if (event === "confirm") return step("absent", [], "answer_rejected");
    return OPENED[event] ?? step("absent");
  }
  if (event === "cleared") return step("absent", ["order_cleared"], null, "rejected");
  if (event === "confirm") return step(state, [], CONFIRM_ACT[state]);
  if (state === "outside") return step("outside");
  switch (event) {
    case "outside":
    case "disowned":
      return step("outside", ["order_outside_engine"], null, "rejected");
    case "revive":
      return step(state, [], state === "probing" || state === "manual" ? "revive_in_engine" : null);
    case "manual":
      return state === "probing" ? step("manual", ["order_manual"]) : step(state);
    case "decided":
      return step("deciding");
    case "unsigned":
      return state === "manual" || state === "signing" ? step("signing", [], null, "rejected") : step("signing", ["order_manual"], null, "rejected");
    default:
      return step(state);
  }
}

interface Confirm<TPort extends OrderTarget> {
  resolution: SignedOrderResolution;
  readonly waiters: Waiter<TPort>[];
  readonly epoch: number;
}

interface OpenLine<TPort extends OrderTarget> {
  stage: LineStage;
  command?: OrderCommand;
  atMs?: number;
  confirm?: Confirm<TPort>;
}

type LineEvent<TPort extends OrderTarget> =
  | { readonly type: "unresolved" | "manual" | "outside" | "decided" | "unsigned"; readonly command?: OrderCommand }
  | { readonly type: "revive"; readonly command: OrderCommand; readonly atMs: number }
  | { readonly type: "settled"; readonly outcome: GatewayOutcome }
  | { readonly type: "reported"; readonly orderNo: string | null; readonly by: OrderResolvedBy }
  | { readonly type: "cleared" | "confirm_failed" | "disowned" }
  | { readonly type: "confirm"; readonly port: TPort; readonly id: number; readonly resolution: SignedOrderResolution };

type ResolvedResult = Extract<OrderAuditResult, { result: "resolved" }>;

const accountKeyOf = (target: OrderCommand["target"]): string => `${target.broker}:${target.brokerAccount}`;

const isManualUnknown = (outcome: GatewayOutcome): boolean => outcome.status === "err" && outcome.error.code === "unknown" && outcome.error.manualActionRequired;

const needsSignature = (result: OrderAuditResult): boolean => result.result === "resolved" && result.by === "user";

const decidedResultOf = (record: JournalRecord | undefined): OrderAuditResult | null => {
  if (!record || (record.state !== "settled" && record.state !== "reported")) return null;
  const result = record.auditResult ?? (record.outcome ? auditResultOf(record.outcome) : null);
  return result !== null && result.result !== "unknown" ? result : null;
};

const resolvedOf = (orderNo: string | null | undefined, by: OrderResolvedBy): ResolvedResult => (orderNo === null || orderNo === undefined ? { result: "resolved", by } : { result: "resolved", orderNo, by });

export class OrderDesk<TPort extends OrderTarget = OrderTarget> {
  private stage: DeskStage = "idle";
  private epoch = 0;
  private switchOn = false;
  private switchKnown = false;
  private draining = false;
  private readonly records = new Map<string, JournalRecord>();
  private readonly inFlight = new Map<string, InFlight<TPort>>();
  private readonly lines = new Map<string, OpenLine<TPort>>();
  private readonly reporting = new Map<string, Promise<void>>();
  private startupQueue: QueuedAction<TPort>[] = [];
  private activeSendFlight: InFlight<TPort> | null = null;
  private reviving: { readonly epoch: number; readonly run: Promise<void> } | null = null;
  private retryTimer: unknown = null;
  private retryDelayMs = RESULT_RETRY_MS;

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

  replayEvents(): EngineOrderEvent[] {
    const events: EngineOrderEvent[] = [];
    for (const [key, line] of this.lines) {
      events.push(line.command ? { type: "order_unresolved", key, command: line.command } : { type: "order_unresolved", key });
      if (line.stage === "outside") events.push({ type: "order_outside_engine", key });
      else if (line.stage === "manual" || line.stage === "signing") events.push({ type: "order_manual", key });
    }
    return events;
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
    if (this.epoch !== myEpoch) return;
    void this.flushSettled();
    await this.reviveFromAudit(myEpoch);
    if (this.epoch !== myEpoch) return;
    this.stage = "ready";
    await this.drainQueue(myEpoch);
  }

  place(port: TPort, id: number, order: SignedOrder, tClick?: number): Promise<void> {
    return this.admit(port, id, order, tClick, this.deps.now());
  }

  async setSwitch(port: TPort, id: number, signed: SignedOrderSwitch): Promise<void> {
    if (this.stage === "idle" || this.stage === "locked") return this.fail(port, id, "unsupported");
    if (this.stage === "starting" || this.draining) return this.enqueueSwitch(port, id, signed);
    return this.applySwitch(port, id, signed);
  }

  resolve(port: TPort, id: number, resolution: SignedOrderResolution): void {
    if (this.stage === "idle" || this.stage === "locked") return this.fail(port, id, "unsupported");
    if (this.stage === "starting" || this.draining) return this.enqueueResolve(port, id, resolution);
    this.resolveNow(port, id, resolution);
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
    for (const line of this.lines.values()) {
      const waiters = line.confirm?.waiters;
      if (!waiters) continue;
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i]!.port === port) waiters.splice(i, 1);
      }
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
      if (flight.stage === "sent" && flight.command.type === "place") this.transition(flight.key, { type: "unresolved", command: flight.command }, this.epoch);
    }
    for (const line of this.lines.values()) {
      const confirm = line.confirm;
      if (!confirm) continue;
      delete line.confirm;
      for (const waiter of confirm.waiters) this.fail(waiter.port, waiter.id, "unsupported");
    }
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
        const command = event.command ?? this.lines.get(event.key)?.command ?? this.records.get(event.key)?.command;
        this.transition(event.key, command ? { type: "unresolved", command } : { type: "unresolved" }, this.epoch);
        return;
      }
      case "order_manual":
        this.transition(event.key, { type: "manual" }, this.epoch);
        return;
      case "order_outside_engine":
        this.transition(event.key, { type: "disowned" }, this.epoch);
        return;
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

  private stateOf(key: string): LineState {
    const line = this.lines.get(key);
    if (line) return line.stage;
    const record = this.records.get(key);
    return record?.state === "reported" && decidedResultOf(record) !== null ? "closed" : "absent";
  }

  private transition(key: string, event: LineEvent<TPort>, epoch: number): LineStep | null {
    if (epoch !== this.epoch) {
      if (event.type === "confirm") this.fail(event.port, event.id, "unsupported");
      return null;
    }
    const line = this.lines.get(key);
    const outcome = stepLine(this.stateOf(key), event.type);
    const command = ("command" in event ? event.command : undefined) ?? line?.command;
    const confirm = line?.confirm;
    if (outcome.next === "absent" || outcome.next === "closed") {
      if (line) this.lines.delete(key);
    } else if (line) {
      line.stage = outcome.next;
      if (command) line.command = command;
      if (event.type === "revive") line.atMs = event.atMs;
    } else {
      this.lines.set(key, { stage: outcome.next, ...(command ? { command } : {}), ...(event.type === "revive" ? { atMs: event.atMs } : {}) });
    }
    if (confirm && outcome.confirm !== "keep" && (outcome.confirm === "done" || confirm.epoch === epoch)) {
      if (this.lines.get(key) === line) delete line!.confirm;
      for (const waiter of confirm.waiters) {
        if (outcome.confirm === "done") this.done(waiter.port, waiter.id);
        else this.fail(waiter.port, waiter.id, "rejected");
      }
    }
    for (const notice of outcome.notify) this.deps.broadcast(this.noticeOf(notice, key, event, command));
    if (event.type === "confirm") this.confirmAct(key, outcome.act, event, epoch);
    return outcome;
  }

  private noticeOf(notice: LineNotice, key: string, event: LineEvent<TPort>, command: OrderCommand | undefined): EngineOrderEvent {
    switch (notice) {
      case "order_unresolved":
        return command ? { type: "order_unresolved", key, command } : { type: "order_unresolved", key };
      case "order_result":
        return { type: "order_result", key, outcome: event.type === "settled" ? event.outcome : failure("unknown", true) };
      case "order_resolved":
        return event.type === "reported" ? { type: "order_resolved", key, orderNo: event.orderNo, by: event.by } : { type: "order_cleared", key };
      case "order_manual":
      case "order_outside_engine":
      case "order_cleared":
        return { type: notice, key };
    }
  }

  private confirmAct(key: string, act: LineAction | null, event: Extract<LineEvent<TPort>, { type: "confirm" }>, epoch: number): void {
    const { port, id, resolution } = event;
    const orderNo = resolution.orderNo ?? null;
    if (act === "answer_rejected" || act === null) return this.fail(port, id, "rejected");
    if (act === "answer_closed") {
      const decided = decidedResultOf(this.records.get(key));
      if (decided?.result !== "resolved" || (decided.by === "user" && (decided.orderNo ?? null) !== orderNo)) return this.fail(port, id, "rejected");
      this.deps.broadcast({ type: "order_resolved", key, orderNo: decided.orderNo ?? null, by: decided.by });
      return this.done(port, id);
    }
    const line = this.lines.get(key)!;
    if (line.confirm) {
      if ((line.confirm.resolution.orderNo ?? null) !== orderNo) return this.fail(port, id, "rejected");
      line.confirm.resolution = resolution;
      line.confirm.waiters.push({ port, id });
      if (act === "report_record") this.reportDecided(key, resolution);
      return;
    }
    if (act === "report_record") {
      const decided = decidedResultOf(this.records.get(key));
      if (decided?.result !== "resolved" || (decided.by === "user" && (decided.orderNo ?? null) !== orderNo)) return this.fail(port, id, "rejected");
    }
    line.confirm = { resolution, waiters: [{ port, id }], epoch };
    switch (act) {
      case "resolve_in_engine":
        return this.deps.send({ type: "resolve_order", key, orderNo });
      case "report_record":
        return this.reportDecided(key, resolution);
      case "report_outside":
        void this.reportOutside(key, resolution, epoch);
        return;
      case "revive_in_engine":
        return;
    }
  }

  private reportDecided(key: string, resolution: SignedOrderResolution): void {
    const record = this.records.get(key);
    if (!record) return;
    const decided = decidedResultOf(record);
    if (decided?.result !== "resolved" || decided.by !== "user") {
      void this.reportRecord(record);
      return;
    }
    const signed: JournalRecord = { ...record, resolution };
    this.records.set(key, signed);
    void this.deps.journal.put(signed).then(() => this.reportRecord(signed));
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

  private enqueuePlace(port: TPort, id: number, order: SignedOrder, tClick: number | undefined, arrivedMs: number): void {
    const item: QueuedAction<TPort> = {
      kind: "place",
      port,
      id,
      order,
      ...(tClick === undefined ? {} : { tClick }),
      arrivedMs,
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
  private async drainQueue(myEpoch: number): Promise<void> {
    while (this.epoch === myEpoch && this.startupQueue.length > 0) {
      const item = this.startupQueue.shift()!;
      this.deps.clearTimer(item.timer);
      if (item.kind === "place") {
        void this.admit(item.port, item.id, item.order, item.tClick, item.arrivedMs);
      } else if (item.kind === "resolve") {
        this.resolveNow(item.port, item.id, item.resolution);
      } else {
        this.draining = true;
        try {
          await this.applySwitch(item.port, item.id, item.signed);
        } finally {
          this.draining = false;
        }
      }
    }
  }

  private admit(port: TPort, id: number, order: SignedOrder, tClick: number | undefined, arrivedMs: number): Promise<void> {
    this.pruneExpired();
    const key = order.idempotencyKey;
    if (this.stage === "idle" || this.stage === "locked") {
      this.answer(port, id, key, failure("not_connected"));
      return Promise.resolve();
    }
    if (this.stage === "starting" || this.draining) {
      this.enqueuePlace(port, id, order, tClick, arrivedMs);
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
    const flight: InFlight<TPort> = { key, command: order.command, atMs, waiters: [{ port, id }], deadlineMs: arrivedMs + ORDER_SEND_DEADLINE_MS, stage: "claimed", aborted: false, ...(timing === undefined ? {} : { timing }) };
    this.inFlight.set(key, flight);
    return this.runClaim(flight, order, claimed);
  }

  private async applySwitch(port: TPort, id: number, signed: SignedOrderSwitch): Promise<void> {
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

  private resolveNow(port: TPort, id: number, resolution: SignedOrderResolution): void {
    const key = resolution.idempotencyKey;
    if (!this.lines.has(key)) this.adoptFromJournal(key);
    this.transition(key, { type: "confirm", port, id, resolution }, this.epoch);
  }

  private adoptFromJournal(key: string): void {
    const record = this.records.get(key);
    if (!record || record.command.type !== "place") return;
    if (record.state === "sent") {
      this.transition(key, { type: "unresolved", command: record.command }, this.epoch);
      return;
    }
    const decided = record.state === "settled" ? decidedResultOf(record) : null;
    if (decided?.result === "resolved") this.transition(key, { type: decided.by === "user" && !record.resolution ? "unsigned" : "decided", command: record.command }, this.epoch);
  }

  private async reportOutside(key: string, resolution: SignedOrderResolution, epoch: number): Promise<void> {
    const result = resolvedOf(resolution.orderNo, "user");
    const answer = await this.deps.audit.result({ idempotencyKey: key, result, resolution });
    if (answer === "recorded") {
      this.transition(key, { type: "reported", orderNo: result.orderNo ?? null, by: "user" }, this.epoch);
      return;
    }
    this.transition(key, { type: "confirm_failed" }, epoch);
  }

  private async rejectIntent(flight: InFlight<TPort>, code: GatewayErrorCode): Promise<void> {
    this.inFlight.delete(flight.key);
    this.records.delete(flight.key);
    await this.deps.journal.remove(flight.key);
    this.answerWaiters(flight, failure(code));
    if (code === "unknown_pending" && !this.holdsAccount(flight.command.target)) {
      void this.reviveFromAudit(this.epoch);
    }
  }

  private holdsAccount(target: OrderCommand["target"]): boolean {
    const account = accountKeyOf(target);
    for (const line of this.lines.values()) {
      if (line.stage !== "outside" && line.command?.type === "place" && accountKeyOf(line.command.target) === account) return true;
    }
    return false;
  }

  private reviveFromAudit(expectedEpoch: number): Promise<void> {
    if (this.reviving?.epoch === expectedEpoch) return this.reviving.run;
    const run = (async () => {
      const open = await this.deps.audit.unresolved();
      if (this.epoch !== expectedEpoch || !open) return;
      const listed = new Set(open.orders.map((order) => order.idempotencyKey));
      for (const key of [...this.lines.keys()]) {
        if (!listed.has(key) && !this.inFlight.has(key)) this.transition(key, { type: "cleared" }, expectedEpoch);
      }
      const forEngine: { readonly key: string; readonly command: OrderCommand; readonly atMs: number }[] = [];
      for (const order of open.orders) {
        if (order.command.type !== "place") continue;
        const key = order.idempotencyKey;
        const moved = this.transition(key, this.listedEvent(order), expectedEpoch);
        if (moved?.act === "revive_in_engine") forEngine.push({ key, command: order.command, atMs: order.atMs });
      }
      if (this.epoch !== expectedEpoch) return;
      if (forEngine.length + open.claimed.length > 0) {
        this.deps.send({ type: "revive_orders", orders: forEngine, claimed: open.claimed });
      }
    })().finally(() => {
      if (this.reviving?.run === run) this.reviving = null;
    });
    this.reviving = { epoch: expectedEpoch, run };
    return run;
  }

  private listedEvent(order: OrderIntentOpenList["orders"][number]): LineEvent<TPort> {
    const { idempotencyKey: key, command } = order;
    const record = this.records.get(key);
    const decided = decidedResultOf(record);
    if (record && decided) {
      if (decided.result === "resolved") return { type: decided.by === "user" && !record.resolution ? "unsigned" : "decided", command };
      return { type: "settled", outcome: record.outcome ?? failure("not_connected") };
    }
    if (order.origin === "app" || order.origin === "gateway") return { type: "outside", command };
    return { type: "revive", command, atMs: order.atMs };
  }

  private pruneExpired(): void {
    const cutoff = this.deps.now() - JOURNAL_WINDOW_MS;
    for (const [key, record] of [...this.records]) {
      if (record.atMs <= cutoff && !this.inFlight.has(key)) this.records.delete(key);
    }
  }

  private kickRetry(): void {
    if (this.retryTimer === null) return;
    this.deps.clearTimer(this.retryTimer);
    this.retryTimer = null;
    void this.flushSettled();
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(delay * 2, RESULT_RETRY_MAX_MS);
    this.retryTimer = this.deps.setTimer(() => {
      this.retryTimer = null;
      void this.flushSettled();
    }, delay);
  }

  private pastDeadline(flight: InFlight<TPort>): boolean {
    return this.deps.now() >= flight.deadlineMs;
  }

  private async abandonUnsent(flight: InFlight<TPort>): Promise<void> {
    this.inFlight.delete(flight.key);
    this.answerWaiters(flight, failure("not_connected"));
    await this.markNotSentAndReport(flight);
  }

  private async runClaim(flight: InFlight<TPort>, order: SignedOrder, claimed: JournalRecord): Promise<void> {
    const { key } = flight;
    this.kickRetry();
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
      if (this.pastDeadline(flight)) return this.abandonUnsent(flight);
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
        return this.abandonUnsent(flight);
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
      if (flight.command.type === "place") this.transition(key, { type: "outside", command: flight.command }, this.epoch);
      return;
    }
    if (!permitted) return;
    if (this.pastDeadline(flight)) return this.abandonUnsent(flight);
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
    const flight = this.inFlight.get(key);
    const existing = this.records.get(key);
    if (!flight && existing?.state !== "sent") {
      this.transition(key, { type: "confirm_failed" }, this.epoch);
      return;
    }
    this.inFlight.delete(key);
    const text = flight?.text;
    if (flight) this.answerWaiters(flight, outcome, text);
    const command = flight?.command ?? existing!.command;
    const atMs = flight?.atMs ?? existing!.atMs;
    if (isManualUnknown(outcome)) {
      this.deps.broadcast({ type: "order_result", key, outcome });
      if (command.type === "place") this.transition(key, { type: "unresolved", command }, this.epoch);
    } else {
      this.transition(key, { type: "settled", outcome }, this.epoch);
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
    const line = this.lines.get(key);
    const auditResult = resolvedOf(event.orderNo, event.by);
    const signature = event.by === "user" ? line?.confirm?.resolution : undefined;
    const existing = this.records.get(key);
    const command = existing?.command ?? line?.command;
    const reported = { type: "reported", orderNo: event.orderNo, by: event.by } as const;
    if (!command) {
      if (!signature) {
        this.transition(key, reported, this.epoch);
        return;
      }
      const epoch = this.epoch;
      const answer = await this.deps.audit.result({ idempotencyKey: key, result: auditResult, resolution: signature });
      this.transition(key, answer === "recorded" ? reported : { type: "confirm_failed" }, answer === "recorded" ? this.epoch : epoch);
      return;
    }
    const outcome: GatewayOutcome = event.orderNo === null ? failure("broker_unavailable") : { status: "ok", reply: { type: "order_accepted", orderNo: event.orderNo, duplicate: false } };
    const settled: JournalRecord = {
      key,
      command,
      atMs: existing?.atMs ?? line?.atMs ?? this.deps.now(),
      state: "settled",
      outcome,
      auditResult,
      ...(signature ? { resolution: signature } : {}),
    };
    this.records.set(key, settled);
    this.transition(key, { type: event.by === "user" && !signature ? "unsigned" : "decided", command }, this.epoch);
    await this.deps.journal.put(settled);
    await this.reportRecord(settled);
  }

  private flushSettled(): Promise<void> {
    const settled = [...this.records.values()].filter((record) => record.state === "settled");
    return Promise.all(settled.map((record) => this.reportRecord(record))).then(() => undefined);
  }

  private reportRecord(record: JournalRecord): Promise<void> {
    const current = this.reporting.get(record.key);
    if (current) return current;
    const auditResult: OrderAuditResult = record.auditResult ?? (record.outcome ? auditResultOf(record.outcome) : { result: "refused", code: "not_connected" });
    const signed = needsSignature(auditResult);
    if (signed && !record.resolution) return Promise.resolve();
    const request: OrderAuditResultRequest = signed && record.resolution
      ? { idempotencyKey: record.key, result: auditResult, resolution: record.resolution }
      : { idempotencyKey: record.key, result: auditResult };
    const epoch = this.epoch;
    const run = (async () => {
      const answer = await this.deps.audit.result(request);
      const latest = this.records.get(record.key);
      const sameResult = latest !== undefined && latest.state === "settled" && latest.auditResult === record.auditResult;
      if (answer === "recorded") {
        this.retryDelayMs = RESULT_RETRY_MS;
        if (!latest || !sameResult) return;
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
        if (auditResult.result === "resolved") this.transition(record.key, { type: "reported", orderNo: auditResult.orderNo ?? null, by: auditResult.by }, this.epoch);
        return;
      }
      const superseded = latest !== undefined && latest !== record && latest.state === "settled";
      if (auditResult.result === "resolved" && !superseded) this.transition(record.key, { type: "confirm_failed" }, epoch);
      if (answer === "resign" && signed) {
        if (!latest || !sameResult || latest.resolution !== record.resolution) return;
        const { resolution: _stale, ...unsigned } = latest;
        this.records.set(record.key, unsigned);
        this.transition(record.key, { type: "unsigned", command: latest.command }, this.epoch);
        await this.deps.journal.put(unsigned);
        return;
      }
      this.scheduleRetry();
    })().finally(() => {
      this.reporting.delete(record.key);
      const latest = this.records.get(record.key);
      if (latest && latest !== record && latest.state === "settled" && (latest.auditResult !== record.auditResult || latest.resolution !== record.resolution)) {
        void this.reportRecord(latest);
      }
    });
    this.reporting.set(record.key, run);
    return run;
  }
}
