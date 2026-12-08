import type { FillDay } from "../api/generated/contract/FillDay";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayAccount } from "../api/generated/contract/GatewayAccount";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayError } from "../api/generated/contract/GatewayError";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { SignedOrderSwitch } from "../api/generated/contract/SignedOrderSwitch";
import { BROKER_PROFILE } from "../api/generated/brokerProfiles";
import { capabilitiesOf } from "../features/order/orderCapabilities";
import type { EnginePort, EngineReply } from "../feed/enginePort";
import { KST_OFFSET_SECONDS } from "../lib/kst";
import { isBrokerAppOnlyHere } from "../shell";
import { ORDER_WAIT_MS } from "../vault/engine/orderBudget";
import type { DeskEvent, EngineAccountQuery, EngineAccountTarget } from "../vault/engine/types";
import { GatewayUnanswered } from "./client";
import type { GatewayCaller } from "./orders";

export const QUERY_WAIT_MS = 15_000;
export const HISTORY_WAIT_MS = 60_000;
export { ORDER_WAIT_MS };
const KST_OFFSET_MS = KST_OFFSET_SECONDS * 1000;

export type EngineChannel = Pick<EnginePort, "request" | "subscribe"> & { readonly isMeasuring?: boolean };

export interface EngineAnswer {
  readonly outcome: GatewayOutcome;
  readonly text?: string;
}

export interface TransportDeps {
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

type PendingKind = "query" | "order" | "switch";

interface Pending {
  readonly kind: PendingKind;
  readonly enabled: boolean;
  readonly sentOnTimeout: boolean;
  readonly resolve: (answer: EngineAnswer) => void;
  readonly timer: unknown;
}

const failure = (code: GatewayError["code"]): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired: false } });

const VAULT_FAILURE_CODES: Readonly<Record<string, GatewayError["code"]>> = { unsupported: "not_connected", no_keys: "not_connected", rejected: "broker_unavailable", busy: "rate_limited" };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isOutcome = (value: unknown): value is GatewayOutcome => isRecord(value) && (value.status === "ok" || value.status === "err");

export class EngineTransport {
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Set<(event: DeskEvent) => void>();
  private switchState: boolean | null = null;

  constructor(
    private readonly channel: EngineChannel,
    private readonly deps: TransportDeps,
  ) {
    channel.subscribe({ reply: (reply) => this.receive(reply) });
  }

  get orderSwitch(): boolean | null {
    return this.switchState;
  }

  query(target: EngineAccountTarget, query: EngineAccountQuery): Promise<EngineAnswer> {
    return this.send("query", { type: "query", target, query }, query.type === "fills_range" ? HISTORY_WAIT_MS : QUERY_WAIT_MS, false);
  }

  order(order: SignedOrder): Promise<EngineAnswer> {
    const tClick = this.channel.isMeasuring ? performance.timeOrigin + performance.now() : undefined;
    return this.send("order", tClick === undefined ? { type: "order", order } : { type: "order", order, tClick }, ORDER_WAIT_MS, true);
  }

  orderSwitchTo(signed: SignedOrderSwitch): Promise<EngineAnswer> {
    return this.send("switch", { type: "order_switch", signed }, ORDER_WAIT_MS, true, signed.enabled);
  }

  heard(version: number): void {
    this.channel.request({ type: "order_ledger_heard", version });
  }

  onEvent(handler: (event: DeskEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  private send(kind: PendingKind, message: Record<string, unknown>, waitMs: number, sentOnTimeout: boolean, enabled = false): Promise<EngineAnswer> {
    const id = this.channel.request(message);
    if (id === null) return Promise.reject(new GatewayUnanswered(false));
    return new Promise((resolve, reject) => {
      const timer = this.deps.setTimer(() => {
        this.pending.delete(id);
        reject(new GatewayUnanswered(sentOnTimeout));
      }, waitMs);
      this.pending.set(id, { kind, enabled, sentOnTimeout, resolve, timer });
    });
  }

  private settle(id: unknown, kinds: readonly PendingKind[], answer: (pending: Pending) => EngineAnswer): boolean {
    if (typeof id !== "number") return false;
    const pending = this.pending.get(id);
    if (!pending || !kinds.includes(pending.kind)) return false;
    this.pending.delete(id);
    this.deps.clearTimer(pending.timer);
    pending.resolve(answer(pending));
    return true;
  }

  private receive(reply: EngineReply): void {
    switch (reply.type) {
      case "query_result":
        this.settle(reply.id, ["query"], () => ({ outcome: isOutcome(reply.outcome) ? reply.outcome : failure("unknown") }));
        return;
      case "order_result": {
        const outcome = isOutcome(reply.outcome) ? reply.outcome : failure("unknown");
        this.settle(reply.id, ["order"], () => (typeof reply.text === "string" ? { outcome, text: reply.text } : { outcome }));
        return;
      }
      case "done":
        this.settle(reply.id, ["switch"], (pending) => ({ outcome: { status: "ok", reply: { type: "order_switch", enabled: pending.enabled } } }));
        return;
      case "failed":
        this.settle(reply.id, ["query", "order", "switch"], () => ({ outcome: failure(VAULT_FAILURE_CODES[String(reply.code)] ?? "unknown") }));
        return;
      case "order_event":
        return this.event(reply.event);
    }
  }

  private event(value: unknown): void {
    if (!isRecord(value) || typeof value.type !== "string") return;
    const event = value as unknown as DeskEvent;
    if (event.type === "order_switch") this.switchState = event.enabled;
    for (const handler of [...this.handlers]) handler(event);
  }
}

export function browserTransportDeps(): TransportDeps {
  return { setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) };
}

export interface EngineAccountRow {
  readonly target: BrokerAccountRef;
  readonly label: string;
}

export interface EngineCallerDeps {
  readonly rows: () => readonly EngineAccountRow[];
  readonly now: () => number;
}

const unsupported = (): GatewayOutcome => failure("unsupported");
const done: GatewayOutcome = { status: "ok", reply: { type: "done" } };
const accountKey = (target: EngineAccountTarget): string => `${target.broker}:${target.brokerAccount}`;
const compactDay = (utcMs: number): string => new Date(utcMs).toISOString().slice(0, 10).replaceAll("-", "");
const kstCompact = (atMs: number): string => compactDay(atMs + KST_OFFSET_MS);
const utcMsOf = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)));

interface DaySpan {
  readonly from: string;
  readonly to: string;
}

function weekdaysNewestFirst({ from, to }: DaySpan): DaySpan[] {
  const spans: DaySpan[] = [];
  for (let at = utcMsOf(to); at >= utcMsOf(from); at -= 86_400_000) {
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) spans.push({ from: compactDay(at), to: compactDay(at) });
  }
  return spans;
}

function historySpans(broker: BrokerAccountRef["broker"], span: DaySpan): DaySpan[] {
  if (span.from > span.to) return [];
  return broker === "kiwoom" ? weekdaysNewestFirst(span) : [span];
}

export class EngineCaller implements GatewayCaller {
  private readonly notes = new Map<string, string>();

  constructor(
    readonly transport: EngineTransport,
    private readonly deps: EngineCallerDeps,
  ) {}

  rows(): readonly EngineAccountRow[] {
    return this.deps.rows();
  }

  knows(target: BrokerAccountRef): boolean {
    return this.deps.rows().some((row) => accountKey(row.target) === accountKey(target));
  }

  takeNote(idempotencyKey: string): string | undefined {
    const note = this.notes.get(idempotencyKey);
    this.notes.delete(idempotencyKey);
    return note;
  }

  watch(target: BrokerAccountRef, onUpdate: () => void): () => void {
    return this.transport.onEvent((event) => {
      if (event.type === "account" && accountKey(event.target) === accountKey(target)) onUpdate();
    });
  }

  async call(call: GatewayCall): Promise<GatewayOutcome> {
    switch (call.type) {
      case "balance":
      case "holdings":
      case "open_orders":
      case "fills":
        return (await this.transport.query(call.target, { type: call.type })).outcome;
      case "buying_power":
        return (await this.transport.query(call.target, { type: "buying_power", symbol: call.symbol, price: call.price })).outcome;
      case "order": {
        const answer = await this.transport.order(call.order);
        if (answer.text !== undefined) this.notes.set(call.order.idempotencyKey, answer.text);
        return answer.outcome;
      }
      case "order_switch":
        return (await this.transport.orderSwitchTo(call.switch)).outcome;
      case "resolve_order":
        return unsupported();
      case "fills_range":
        return this.fillsRange(call);
      case "accounts":
        return { status: "ok", reply: { type: "accounts", items: this.items(), orderSwitch: this.transport.orderSwitch ?? false } };
      case "watch_account":
      case "unwatch_account":
        return done;
      case "lease":
      case "bars":
      case "detach":
        return unsupported();
    }
  }

  private items(): GatewayAccount[] {
    return this.deps.rows().map((row) => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
  }

  private async fillsRange(call: Extract<GatewayCall, { type: "fills_range" }>): Promise<GatewayOutcome> {
    const today = kstCompact(this.deps.now());
    const days: FillDay[] = [];
    let unservedBefore: string | undefined;
    for (const span of historySpans(call.target.broker, { from: call.from, to: call.to < today ? call.to : today })) {
      if (unservedBefore !== undefined && span.to < unservedBefore) break;
      const answer = (await this.transport.query(call.target, { type: "fills_range", ...span })).outcome;
      if (answer.status === "err") return answer;
      if (answer.reply.type !== "fills_range") return failure("unknown");
      days.push(...answer.reply.days);
      unservedBefore = answer.reply.unservedBefore ?? unservedBefore;
    }
    days.sort((a, b) => a.day.localeCompare(b.day));
    return { status: "ok", reply: { type: "fills_range", days, ...(unservedBefore === undefined ? {} : { unservedBefore }) } };
  }
}

const isWebAppOnly = (broker: BrokerAccountRef["broker"]): boolean => BROKER_PROFILE[broker].placement.web === "app_only";

function targetOfCall(call: GatewayCall): BrokerAccountRef | null {
  switch (call.type) {
    case "balance":
    case "holdings":
    case "open_orders":
    case "watch_account":
    case "unwatch_account":
    case "buying_power":
    case "fills":
    case "fills_range":
      return call.target;
    case "order":
      return call.order.command.target;
    default:
      return null;
  }
}

export interface DirectCallerDeps {
  readonly engine: () => EngineCaller | null;
  readonly engineReady?: () => boolean;
  readonly appOnlyRows?: () => readonly EngineAccountRow[];
}

export class DirectCaller implements GatewayCaller {
  constructor(private readonly deps: DirectCallerDeps) {}

  async call(call: GatewayCall): Promise<GatewayOutcome> {
    const engine = this.deps.engine();
    const ready = engine !== null && (this.deps.engineReady ? this.deps.engineReady() : true);
    switch (call.type) {
      case "accounts":
        return this.accounts(engine);
      case "order_switch":
        return ready ? engine.call(call) : failure("not_connected");
      case "resolve_order":
      case "lease":
      case "bars":
      case "detach":
        return unsupported();
      default: {
        const target = targetOfCall(call);
        if (target === null || isBrokerAppOnlyHere(target.broker)) return unsupported();
        if (!ready) return failure("not_connected");
        if (!engine.knows(target) && this.isAppOnlyFallback(target)) return unsupported();
        return engine.call(call);
      }
    }
  }

  private isAppOnlyFallback(target: BrokerAccountRef): boolean {
    const key = accountKey(target);
    return (this.deps.appOnlyRows?.() ?? []).some((row) => isWebAppOnly(row.target.broker) && accountKey(row.target) === key);
  }

  private accounts(engine: EngineCaller | null): GatewayOutcome {
    const own = engine?.rows() ?? [];
    const extra = this.deps.appOnlyRows?.() ?? [];
    const orderSwitch = engine?.transport.orderSwitch ?? false;
    const engineItems = own.map((row): GatewayAccount => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
    const seen = new Set(engineItems.map((item) => accountKey(item.target)));
    const extraItems = extra
      .filter((row) => isWebAppOnly(row.target.broker) && !seen.has(accountKey(row.target)))
      .map((row): GatewayAccount => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
    return { status: "ok", reply: { type: "accounts", items: [...engineItems, ...extraItems], orderSwitch } };
  }
}

let installed: EngineCaller | null = null;

export function installEngineCaller(caller: EngineCaller | null): void {
  installed = caller;
}

export const installedEngineCaller = (): EngineCaller | null => installed;
