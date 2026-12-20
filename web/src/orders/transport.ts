import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayAccount } from "../api/generated/contract/GatewayAccount";
import type { AccountUpdate } from "../api/generated/contract/AccountUpdate";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayError } from "../api/generated/contract/GatewayError";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import { BROKER_PROFILE } from "../api/generated/brokerProfiles";
import { capabilitiesOf } from "./order/orderCapabilities";
import type { EnginePort, EngineReply } from "../feed/enginePort";
import { isBrokerAppOnlyHere } from "../shell";
import { ORDER_WAIT_MS } from "../vault/engine/orderBudget";
import type { DeskEvent, EngineAccountQuery, EngineAccountTarget } from "../vault/engine/types";
import { OrderUnanswered } from "./unanswered";
import type { OrderCaller, OrderCallOptions } from "./orders";

export const QUERY_WAIT_MS = 15_000;
export const HISTORY_WAIT_MS = 60_000;
export { ORDER_WAIT_MS };

export type EngineChannel = Pick<EnginePort, "request" | "subscribe"> & { readonly isMeasuring?: boolean };

export interface EngineAnswer {
  readonly outcome: GatewayOutcome;
  readonly text?: string;
}

export interface TransportDeps {
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

type PendingKind = "query" | "order";

interface Pending {
  readonly kind: PendingKind;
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

  constructor(
    private readonly channel: EngineChannel,
    private readonly deps: TransportDeps,
  ) {
    channel.subscribe({ reply: (reply) => this.receive(reply) });
  }

  query(target: EngineAccountTarget, query: EngineAccountQuery): Promise<EngineAnswer> {
    return this.send("query", { type: "query", target, query }, query.type === "fills_range" || query.type === "order_events" ? HISTORY_WAIT_MS : QUERY_WAIT_MS, false);
  }

  order(order: SignedOrder, confirmHighValue = false): Promise<EngineAnswer> {
    const tClick = this.channel.isMeasuring ? performance.timeOrigin + performance.now() : undefined;
    return this.send(
      "order",
      {
        type: "order",
        order,
        ...(tClick === undefined ? {} : { tClick }),
        ...(confirmHighValue ? { confirmHighValue: true } : {}),
      },
      ORDER_WAIT_MS,
      true,
    );
  }

  heard(version: number): void {
    this.channel.request({ type: "order_ledger_heard", version });
  }

  withdraw(idempotencyKey: string): void {
    this.channel.request({ type: "order_withdraw", key: idempotencyKey });
  }

  onEvent(handler: (event: DeskEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  private send(kind: PendingKind, message: Record<string, unknown>, waitMs: number, sentOnTimeout: boolean): Promise<EngineAnswer> {
    const id = this.channel.request(message);
    if (id === null) return Promise.reject(new OrderUnanswered(false));
    return new Promise((resolve, reject) => {
      const timer = this.deps.setTimer(() => {
        this.pending.delete(id);
        reject(new OrderUnanswered(sentOnTimeout));
      }, waitMs);
      this.pending.set(id, { kind, sentOnTimeout, resolve, timer });
    });
  }

  private settle(id: unknown, kinds: readonly PendingKind[], answer: () => EngineAnswer): boolean {
    if (typeof id !== "number") return false;
    const pending = this.pending.get(id);
    if (!pending || !kinds.includes(pending.kind)) return false;
    this.pending.delete(id);
    this.deps.clearTimer(pending.timer);
    pending.resolve(answer());
    return true;
  }

  private receive(reply: EngineReply): void {
    switch (reply.type) {
      case "query_result": {
        const outcome = isOutcome(reply.outcome) ? reply.outcome : failure("unknown");
        this.settle(reply.id, ["query"], () => (typeof reply.text === "string" ? { outcome, text: reply.text } : { outcome }));
        return;
      }
      case "order_result": {
        const outcome = isOutcome(reply.outcome) ? reply.outcome : failure("unknown");
        this.settle(reply.id, ["order"], () => (typeof reply.text === "string" ? { outcome, text: reply.text } : { outcome }));
        return;
      }
      case "failed":
        this.settle(reply.id, ["query", "order"], () => ({ outcome: failure(VAULT_FAILURE_CODES[String(reply.code)] ?? "unknown") }));
        return;
      case "order_event":
        return this.event(reply.event);
    }
  }

  private event(value: unknown): void {
    if (!isRecord(value) || typeof value.type !== "string") return;
    const event = value as unknown as DeskEvent;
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
}

const unsupported = (): GatewayOutcome => failure("unsupported");
const done: GatewayOutcome = { status: "ok", reply: { type: "done" } };
const accountKey = (target: EngineAccountTarget): string => `${target.broker}:${target.brokerAccount}`;
export class EngineCaller implements OrderCaller {
  private readonly notes = new Map<string, string>();
  private readonly queryNotes = new Map<string, string>();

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

  takeQueryNote(key: string): string | undefined {
    const note = this.queryNotes.get(key);
    this.queryNotes.delete(key);
    return note;
  }

  watch(target: BrokerAccountRef, onUpdate: (update: AccountUpdate) => void): () => void {
    return this.transport.onEvent((event) => {
      if (event.type === "account" && accountKey(event.target) === accountKey(target)) onUpdate(event.update);
    });
  }

  withdraw(idempotencyKey: string): void {
    this.transport.withdraw(idempotencyKey);
  }

  private async runQuery(target: BrokerAccountRef, query: EngineAccountQuery): Promise<GatewayOutcome> {
    const key = `${accountKey(target)}|${query.type}`;
    this.queryNotes.delete(key);
    const answer = await this.transport.query(target, query);
    if (answer.text !== undefined) this.queryNotes.set(key, answer.text);
    return answer.outcome;
  }

  async call(call: GatewayCall, options?: OrderCallOptions): Promise<GatewayOutcome> {
    switch (call.type) {
      case "balance":
      case "holdings":
      case "open_orders":
      case "fills":
      case "funds":
        return this.runQuery(call.target, { type: call.type });
      case "buying_power":
        return this.runQuery(call.target, { type: "buying_power", symbol: call.symbol, price: call.price });
      case "credit_buying_power":
        return this.runQuery(call.target, { type: "credit_buying_power", symbol: call.symbol, price: call.price });
      case "order": {
        const answer = await this.transport.order(call.order, options?.confirmHighValue === true);
        if (answer.text !== undefined) this.notes.set(call.order.idempotencyKey, answer.text);
        return answer.outcome;
      }
      case "order_switch":
      case "resolve_order":
        return unsupported();
      case "fills_range":
        return this.runQuery(call.target, { type: "fills_range", from: call.from, to: call.to });
      case "order_events":
        return this.runQuery(call.target, { type: "order_events", day: call.day });
      case "accounts":
        return { status: "ok", reply: { type: "accounts", items: this.items(), orderSwitch: true } };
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
    case "credit_buying_power":
    case "funds":
    case "fills":
    case "fills_range":
    case "order_events":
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

export class DirectCaller implements OrderCaller {
  constructor(private readonly deps: DirectCallerDeps) {}

  async call(call: GatewayCall, options?: OrderCallOptions): Promise<GatewayOutcome> {
    const engine = this.deps.engine();
    const ready = engine !== null && (this.deps.engineReady ? this.deps.engineReady() : true);
    switch (call.type) {
      case "accounts":
        return this.accounts(engine);
      case "order_switch":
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
        return engine.call(call, options);
      }
    }
  }

  withdraw(idempotencyKey: string): void {
    this.deps.engine()?.withdraw(idempotencyKey);
  }

  private isAppOnlyFallback(target: BrokerAccountRef): boolean {
    const key = accountKey(target);
    return (this.deps.appOnlyRows?.() ?? []).some((row) => isWebAppOnly(row.target.broker) && accountKey(row.target) === key);
  }

  private accounts(engine: EngineCaller | null): GatewayOutcome {
    const own = engine?.rows() ?? [];
    const extra = this.deps.appOnlyRows?.() ?? [];
    const engineItems = own.map((row): GatewayAccount => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
    const seen = new Set(engineItems.map((item) => accountKey(item.target)));
    const extraItems = extra
      .filter((row) => isWebAppOnly(row.target.broker) && !seen.has(accountKey(row.target)))
      .map((row): GatewayAccount => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
    return { status: "ok", reply: { type: "accounts", items: [...engineItems, ...extraItems], orderSwitch: true } };
  }
}

let installed: EngineCaller | null = null;

export function installEngineCaller(caller: EngineCaller | null): void {
  installed = caller;
}

export const installedEngineCaller = (): EngineCaller | null => installed;
