import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayAccount } from "../api/generated/contract/GatewayAccount";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayError } from "../api/generated/contract/GatewayError";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { GatewayReply } from "../api/generated/contract/GatewayReply";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../api/generated/contract/SignedOrderSwitch";
import { BROKER_PROFILE } from "../api/generated/brokerProfiles";
import { capabilitiesOf } from "../features/order/orderCapabilities";
import type { EnginePort, EngineReply } from "../feed/enginePort";
import type { EngineAccountQuery, EngineAccountTarget, EngineOrderEvent } from "../vault/engine/types";
import { GatewayUnanswered } from "./client";
import type { GatewayCaller } from "./orders";

export const QUERY_WAIT_MS = 15_000;
export const ORDER_WAIT_MS = 30_000;
export const GATEWAY_ACCOUNTS_WAIT_MS = 3_000;
const KST_OFFSET_MS = 9 * 3_600_000;

export type EngineChannel = Pick<EnginePort, "request" | "subscribe"> & { readonly isMeasuring?: boolean };

export interface EngineAnswer {
  readonly outcome: GatewayOutcome;
  readonly text?: string;
}

export interface TransportDeps {
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

type PendingKind = "query" | "order" | "switch" | "resolve";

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
  private readonly handlers = new Set<(event: EngineOrderEvent) => void>();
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
    return this.send("query", { type: "query", target, query }, QUERY_WAIT_MS, false);
  }

  order(order: SignedOrder): Promise<EngineAnswer> {
    const tClick = this.channel.isMeasuring ? performance.timeOrigin + performance.now() : undefined;
    return this.send("order", tClick === undefined ? { type: "order", order } : { type: "order", order, tClick }, ORDER_WAIT_MS, true);
  }

  orderSwitchTo(signed: SignedOrderSwitch): Promise<EngineAnswer> {
    return this.send("switch", { type: "order_switch", signed }, ORDER_WAIT_MS, true, signed.enabled);
  }

  resolve(resolution: SignedOrderResolution): Promise<EngineAnswer> {
    return this.send("resolve", { type: "order_resolve", resolution }, ORDER_WAIT_MS, true);
  }

  onEvent(handler: (event: EngineOrderEvent) => void): () => void {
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
        const settled = this.settle(reply.id, ["order"], () => (typeof reply.text === "string" ? { outcome, text: reply.text } : { outcome }));
        if (!settled && typeof reply.key === "string" && isOutcome(reply.outcome)) this.event({ type: "order_result", key: reply.key, outcome: reply.outcome });
        return;
      }
      case "done":
        this.settle(reply.id, ["switch", "resolve"], (pending) => ({ outcome: pending.kind === "switch" ? { status: "ok", reply: { type: "order_switch", enabled: pending.enabled } } : { status: "ok", reply: { type: "done" } } }));
        return;
      case "failed":
        this.settle(reply.id, ["query", "order", "switch", "resolve"], () => ({ outcome: failure(VAULT_FAILURE_CODES[String(reply.code)] ?? "unknown") }));
        return;
      case "order_event":
        return this.event(reply.event);
    }
  }

  private event(value: unknown): void {
    if (!isRecord(value) || typeof value.type !== "string") return;
    const event = value as unknown as EngineOrderEvent;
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
const kstCompact = (atMs: number): string => new Date(atMs + KST_OFFSET_MS).toISOString().slice(0, 10).replaceAll("-", "");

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
        return (await this.transport.resolve(call.resolution)).outcome;
      case "fills_range":
        return this.fillsToday(call);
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

  private async fillsToday(call: Extract<GatewayCall, { type: "fills_range" }>): Promise<GatewayOutcome> {
    const today = kstCompact(this.deps.now());
    if (call.from > today || call.to < today) return unsupported();
    const answer = (await this.transport.query(call.target, { type: "fills" })).outcome;
    if (answer.status === "err") return answer;
    if (answer.reply.type !== "fills") return failure("unknown");
    return { status: "ok", reply: { type: "fills_range", days: [{ day: today, items: answer.reply.items }] } };
  }
}

export interface RoutedDeps {
  readonly engine: () => EngineCaller | null;
  readonly directOn: () => boolean;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

type Route = "engine" | "gateway";
type AccountsReply = Extract<GatewayReply, { type: "accounts" }>;

const appOnly = (broker: BrokerAccountRef["broker"]): boolean => BROKER_PROFILE[broker].placement.web === "app_only";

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
      case "resolve_order":
        return ready ? engine.call(call) : failure("not_connected");
      case "lease":
      case "bars":
      case "detach":
        return unsupported();
      default: {
        const target = targetOfCall(call);
        if (target === null || appOnly(target.broker)) return unsupported();
        return ready ? engine.call(call) : failure("not_connected");
      }
    }
  }

  private accounts(engine: EngineCaller | null): GatewayOutcome {
    const own = engine?.rows() ?? [];
    const extra = this.deps.appOnlyRows?.() ?? [];
    const orderSwitch = engine?.transport.orderSwitch ?? false;
    const engineItems = own.map((row): GatewayAccount => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
    const seen = new Set(engineItems.map((item) => accountKey(item.target)));
    const extraItems = extra
      .filter((row) => appOnly(row.target.broker) && !seen.has(accountKey(row.target)))
      .map((row): GatewayAccount => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
    return { status: "ok", reply: { type: "accounts", items: [...engineItems, ...extraItems], orderSwitch } };
  }
}

export class RoutedCaller implements GatewayCaller {
  private readonly routes = new Map<string, Route>();

  constructor(
    private readonly gateway: GatewayCaller,
    private readonly deps: RoutedDeps,
  ) {}

  async call(call: GatewayCall): Promise<GatewayOutcome> {
    if (!this.deps.directOn()) return this.gateway.call(call);
    const engine = this.deps.engine();
    switch (call.type) {
      case "accounts":
        return this.accounts(call, engine);
      case "order_switch":
        return engine ? engine.call(call) : failure("not_connected");
      case "resolve_order": {
        const route = this.routes.get(call.resolution.idempotencyKey) ?? (engine !== null && engine.rows().length > 0 ? "engine" : "gateway");
        return route === "engine" && engine ? engine.call(call) : this.gateway.call(call);
      }
      case "lease":
      case "bars":
      case "detach":
        return this.gateway.call(call);
      default:
        return this.byTarget(call, engine);
    }
  }

  private byTarget(call: GatewayCall, engine: EngineCaller | null): Promise<GatewayOutcome> {
    const target = targetOfCall(call);
    if (target === null) return this.gateway.call(call);
    const route: Route = engine?.knows(target) ? "engine" : "gateway";
    if (route === "gateway" && appOnly(target.broker)) return Promise.resolve(unsupported());
    if (call.type === "order") this.routes.set(call.order.idempotencyKey, route);
    return route === "engine" && engine ? engine.call(call) : this.gateway.call(call);
  }

  private async accounts(call: GatewayCall, engine: EngineCaller | null): Promise<GatewayOutcome> {
    const own = engine?.rows() ?? [];
    const orderSwitch = engine?.transport.orderSwitch ?? false;
    if (engine === null || own.length === 0) {
      const outcome = await this.gateway.call(call);
      return outcome.status === "ok" && outcome.reply.type === "accounts" ? { status: "ok", reply: { ...outcome.reply, orderSwitch } } : outcome;
    }
    const gateway = await this.gatewayAccounts(call);
    const engineItems = own.map((row): GatewayAccount => ({ target: row.target, label: row.label, capabilities: capabilitiesOf(row.target.broker) }));
    const seen = new Set(engineItems.map((item) => accountKey(item.target)));
    const items = [...engineItems, ...(gateway?.items ?? []).filter((item) => !seen.has(accountKey(item.target)))];
    return { status: "ok", reply: { type: "accounts", items, orderSwitch } };
  }

  private async gatewayAccounts(call: GatewayCall): Promise<AccountsReply | null> {
    const ask = this.gateway.call(call).then(
      (outcome) => (outcome.status === "ok" && outcome.reply.type === "accounts" ? outcome.reply : null),
      () => null,
    );
    let timer: unknown = null;
    const limit = new Promise<null>((resolve) => {
      timer = this.deps.setTimer(() => resolve(null), GATEWAY_ACCOUNTS_WAIT_MS);
    });
    const reply = await Promise.race([ask, limit]);
    this.deps.clearTimer(timer);
    return reply;
  }
}

let installed: EngineCaller | null = null;

export function installEngineCaller(caller: EngineCaller | null): void {
  installed = caller;
}

export const installedEngineCaller = (): EngineCaller | null => installed;
