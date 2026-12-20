import type { OrderDiagnosticRequest } from "../../api/generated/contract/OrderDiagnosticRequest";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { OrderLedgerView } from "../../api/generated/contract/OrderLedgerView";
import type { EngineSink } from "../../feed/enginePort";
import { closedResultOf, createOrderFence, holdsOrders, linesOf, RECHECK_MS, settledKey, useUnresolvedStore, type OrderFence } from "../../orders/order/unresolved";
import { DirectOrders, memoryCommands, NOT_PLACED_TEXT, type CommandStore } from "../../orders/orders";
import { EngineCaller, EngineTransport, type EngineChannel } from "../../orders/transport";
import { watchLedger, type LedgerWatch } from "../../orders/unresolvedWatch";
import { parseVaultAccountId } from "../config";
import type { StoredKey } from "../store";
import { EngineHost, type HostDeps } from "./host";
import { resultText, type IntentVerdict, type OrderAudit, type ResultVerdict, type SendStartVerdict } from "./orderAudit";
import { FakeLedgerServer } from "./orderAuditFake";
import { INTENT_TIMEOUT_MS, LEDGER_TIMEOUT_MS, MARK_TIMEOUT_MS, RESOLVE_TIMEOUT_MS } from "./orderBudget";
import { ORDER_WINDOW_MS, resultUnknown } from "./orderLedger";
import type { WorkerToApp, WorkerToControl } from "./portProtocol";
import { EngineService, type AppPort, type ControlPort, type VaultSignal, type WorkerStore } from "./service";
import { FakeSocket } from "./testkit";
import type { EngineCommandWire, EngineEvent, EngineLike } from "./types";

export const CROSS_START_MS = Date.UTC(2026, 11, 7, 1, 0, 0);
export const CROSS_ACCOUNT = "5000000100";
export const CROSS_REF = "kiwoom:" + CROSS_ACCOUNT;
const TARGET = { broker: "kiwoom", brokerAccount: CROSS_ACCOUNT } as const;
const STORED: StoredKey = { broker: "kiwoom", label: "주", appKey: "SYNTH-CROSS-APPKEY", appSecret: "SYNTH-CROSS-SECRET", accountNo: CROSS_ACCOUNT };
const ENDPOINTS = { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" };
const PRICE = 70_000;
const KST_MS = 9 * 3_600_000;
const QUIET_MS = 150_000;
const CLAIM_LAG_MS = 15_000;
const TOKEN_BODY = '{"expires_dt":"20991231235959","token_type":"bearer","token":"SYNTH-CROSS-TOKEN","return_code":0,"return_msg":"정상적으로 처리되었습니다"}';
const ACCOUNT_BODY = '{"acctNo":"' + CROSS_ACCOUNT + '","return_code":0,"return_msg":"정상"}';
const REJECT_BODY = '{"return_code":20,"return_msg":"NXT 주문 불가 종목입니다. 종목코드=005930[1904:NXT 주문 불가 종목입니다. 종목코드=005930]"}';
const NO_FILLS = '{"acnt_ord_cntr_prps_dtl":[],"return_code":0,"return_msg":"정상"}';
const LOGIN_OK = '{"trnm":"LOGIN","return_code":0,"return_msg":""}';
const REG_OK = '{"trnm":"REG","return_code":0,"return_msg":""}';

export type CrossStep =
  | { readonly type: "place" }
  | { readonly type: "advance"; readonly ms: number }
  | { readonly type: "lock" }
  | { readonly type: "unlock" }
  | { readonly type: "restart_tab" }
  | { readonly type: "restart_worker" }
  | { readonly type: "app_order" }
  | { readonly type: "hts_twin" }
  | { readonly type: "expire" }
  | { readonly type: "beat" }
  | { readonly type: "visible" }
  | { readonly type: "confirm" };

export interface CrossDeps {
  readonly engine: (nowMs: number) => EngineLike;
  readonly advance: (ms: number) => Promise<void>;
  readonly jump?: (ms: number) => void;
  readonly trace?: boolean;
  readonly workerAudit?: (server: FakeLedgerServer) => OrderAudit;
  readonly brokerMs?: number;
}

export interface CrossReport {
  readonly seed: number;
  readonly violations: readonly string[];
  readonly trace: readonly string[];
  readonly placed: number;
}

export function rngOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const later = <T,>(ms: number, value: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms));

type Weather = "calm" | "rough";

class Net {
  weather: Weather = "rough";
  constructor(private readonly rng: () => number) {}

  call<T>(timeoutMs: number, effect: () => Promise<T>, failed: T, delivered?: (value: T) => void): Promise<T> {
    const roll = this.weather === "calm" ? 0 : this.rng();
    const mode = roll < 0.8 ? "fast" : roll < 0.89 ? "slow" : roll < 0.95 ? "lost_after" : "lost_before";
    const delay = mode === "slow" ? 1_500 + Math.floor(this.rng() * 9_000) : 5 + Math.floor((this.weather === "calm" ? 0.5 : this.rng()) * 60);
    const wait = Math.min(delay, timeoutMs);
    if (mode === "lost_before") return later(wait, failed);
    const answer = effect();
    return answer.then((value) => {
      const lost = mode === "lost_after" || delay > timeoutMs;
      return later(wait, lost ? failed : value).then((got) => {
        if (!lost) delivered?.(value);
        return got;
      });
    });
  }
}

class CrossServer extends FakeLedgerServer {
  readonly workerPosts = new Map<string, number>();
  readonly resultVersion = new Map<string, number>();
  log: ((line: string) => void) | null = null;

  sync(): void {
    this.nowMs = Date.now();
    this.lapse();
  }

  override intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    this.sync();
    return super.intent(request);
  }

  override async sendStarted(key: string): Promise<SendStartVerdict> {
    this.sync();
    const verdict = await super.sendStarted(key);
    this.log?.("server send-started " + key + " -> " + verdict + " v" + this.version);
    return verdict;
  }

  override async result(request: OrderAuditResultRequest): Promise<ResultVerdict> {
    this.sync();
    const verdict = await super.result(request);
    if (verdict.kind === "recorded") this.resultVersion.set(request.idempotencyKey, this.version);
    this.log?.("server result " + request.idempotencyKey + " " + resultText(request.result) + " -> " + verdict.kind + " v" + this.version);
    return verdict;
  }

  override async ledger(keys: readonly string[] = []): Promise<OrderLedgerView | null> {
    this.sync();
    const view = await super.ledger(keys);
    if (keys.length > 0 && this.log !== null) this.log("server ledger asked " + keys.join(",") + " answered " + (view?.results.map((row) => row.idempotencyKey + "=" + resultText(row.result)).join(",") ?? "-") + " v" + view?.version);
    return view;
  }
}

class NetAudit implements OrderAudit {
  constructor(
    private readonly server: CrossServer,
    private readonly net: Net,
    private readonly worker: boolean,
  ) {}

  intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    return this.net.call(INTENT_TIMEOUT_MS, () => this.server.intent(request), { kind: "unreachable" });
  }

  sendStarted(key: string): Promise<SendStartVerdict> {
    return this.net.call(MARK_TIMEOUT_MS, () => this.server.sendStarted(key), "unreachable");
  }

  result(request: OrderAuditResultRequest): Promise<ResultVerdict> {
    const count = (verdict: ResultVerdict) => {
      if (!this.worker || verdict.kind === "retry" || verdict.kind === "resign") return;
      const tag = request.idempotencyKey + " " + resultText(request.result);
      this.server.workerPosts.set(tag, (this.server.workerPosts.get(tag) ?? 0) + 1);
    };
    return this.net.call(RESOLVE_TIMEOUT_MS, () => this.server.result(request), { kind: "retry" }, count);
  }

  ledger(keys?: readonly string[]): Promise<OrderLedgerView | null> {
    return this.net.call(LEDGER_TIMEOUT_MS, () => this.server.ledger(keys), null);
  }

  diagnostic(request: OrderDiagnosticRequest): Promise<boolean> {
    return this.net.call(RESOLVE_TIMEOUT_MS, () => this.server.diagnostic(request), false);
  }
}

interface BrokerOrder {
  readonly orderNo: string;
  readonly key: string | null;
  readonly quantity: number;
  readonly placedAtMs: number;
}

const kstDay = (atMs: number): string => new Date(atMs + KST_MS).toISOString().slice(0, 10);
const kstClock = (atMs: number): string => new Date(atMs + KST_MS).toISOString().slice(11, 19).replaceAll(":", "");

type Response = { readonly status: number; text(): Promise<string> };

class FakeKiwoom {
  weather: Weather = "rough";
  readonly orders: BrokerOrder[] = [];
  readonly issued = new Set<string>();
  readonly keyOfQuantity = new Map<number, string>();
  readonly changeCalls: string[] = [];
  readonly writes: { readonly api: string; readonly atMs: number }[] = [];
  latencyMs: number | null = null;
  tokenCalls = 0;
  lookupCalls = 0;
  changeLimited = false;
  changeSilent = false;
  placeAnswer: string | null = null;
  changeHold: Promise<void> | null = null;
  readHold: Promise<void> | null = null;
  private nextNo = 1_000;

  constructor(
    private readonly rng: () => number,
    private readonly log: (line: string) => void,
    private readonly placing: (key: string) => void,
  ) {}

  orderOf(key: string): BrokerOrder | undefined {
    return this.orders.find((order) => order.key === key);
  }

  create(key: string | null, quantity: number): BrokerOrder {
    const order = { orderNo: String(this.nextNo++).padStart(7, "0"), key, quantity, placedAtMs: Date.now() };
    this.orders.push(order);
    return order;
  }

  fetch: HostDeps["fetch"] = (_url, init) => {
    const api = init.headers["api-id"] ?? "";
    if (api.startsWith("kt1000")) this.writes.push({ api, atMs: Date.now() });
    switch (api) {
      case "au10001":
        this.tokenCalls += 1;
        return this.answer(init.signal, 5, TOKEN_BODY);
      case "ka00001":
        return this.answer(init.signal, 5, ACCOUNT_BODY);
      case "kt10000":
      case "kt10001":
        return this.order(init.signal, init.body ?? "", api === "kt10000");
      case "ka10075":
        this.lookupCalls += 1;
        if (this.readHold !== null) return this.readHold.then(() => this.read(init.signal, this.openBody()));
        return this.read(init.signal, this.openBody());
      case "kt10002":
      case "kt10003":
        return this.change(init.signal, api);
      case "kt00007":
        return this.read(init.signal, NO_FILLS);
      default:
        return this.answer(init.signal, 5, '{"return_code":0,"return_msg":"정상"}');
    }
  };

  private openBody(): string {
    const today = kstDay(Date.now());
    const rows = this.orders
      .filter((order) => kstDay(order.placedAtMs) === today && order.quantity > 0)
      .map((order) => '{"ord_no":"' + order.orderNo + '","stk_cd":"005930","ord_qty":"' + order.quantity + '","ord_pric":"' + PRICE + '","oso_qty":"' + order.quantity + '","io_tp_nm":"-매수","trde_tp":"보통","tm":"' + kstClock(order.placedAtMs) + '","stex_tp":"1"}');
    return '{"oso":[' + rows.join(",") + '],"return_code":0,"return_msg":"정상"}';
  }

  private async change(signal: AbortSignal, api: string): Promise<Response> {
    this.changeCalls.push(api);
    const order = this.create(null, 0);
    this.log("kiwoom " + api + " " + order.orderNo);
    if (this.changeHold !== null) await this.changeHold;
    if (this.changeSilent) return this.silent(signal);
    if (this.changeLimited) return { status: 429, text: () => Promise.resolve('{"return_code":5,"return_msg":"허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=kt10003]"}') };
    return this.answer(signal, 5, '{"ord_no":"' + order.orderNo + '","return_code":0,"return_msg":"정상적으로 처리되었습니다"}');
  }

  private read(signal: AbortSignal, body: string): Promise<Response> {
    if (this.weather === "rough" && this.rng() < 0.15) return this.refuse(signal, 5);
    return this.answer(signal, 20, body);
  }

  private order(signal: AbortSignal, body: string, place: boolean): Promise<Response> {
    const quantity = Number((JSON.parse(body) as { ord_qty?: string }).ord_qty);
    const key = this.keyOfQuantity.get(quantity) ?? null;
    if (key !== null && place) this.placing(key);
    if (key !== null) this.issued.add(key);
    if (place && this.placeAnswer !== null) return this.answer(signal, 15, this.placeAnswer);
    const roll = this.weather === "calm" ? 0 : this.rng();
    const ack = (order: BrokerOrder) => '{"ord_no":"' + order.orderNo + '","return_code":0,"return_msg":"주문이 완료되었습니다"}';
    if (roll < 0.6) {
      const order = this.create(key, quantity);
      this.log("kiwoom ack " + key + " " + order.orderNo);
      return this.answer(signal, 15, ack(order));
    }
    if (roll < 0.7) {
      this.log("kiwoom reject " + key);
      return this.answer(signal, 15, REJECT_BODY);
    }
    if (roll < 0.82) {
      const order = this.create(key, quantity);
      this.log("kiwoom accepted-then-silent " + key + " " + order.orderNo);
      return this.silent(signal);
    }
    if (roll < 0.92) {
      this.log("kiwoom lost-before " + key);
      return this.refuse(signal, 5);
    }
    const order = this.create(key, quantity);
    const delay = 3_000 + Math.floor(this.rng() * 9_000);
    this.log("kiwoom slow-ack " + key + " " + order.orderNo + " " + delay);
    return this.answer(signal, delay, ack(order));
  }

  private answer(signal: AbortSignal, ms: number, body: string): Promise<Response> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ status: 200, text: () => Promise.resolve(body) }), this.latencyMs ?? ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    });
  }

  private refuse(signal: AbortSignal, ms: number): Promise<Response> {
    return new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("connect")), ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    });
  }

  private silent(signal: AbortSignal): Promise<Response> {
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  }
}

class KiwoomSocket extends FakeSocket {
  override send(text: string): void {
    super.send(text);
    if (text.includes('"LOGIN"')) setTimeout(() => this.receive(LOGIN_OK), 5);
    else if (text.includes('"REG"')) setTimeout(() => this.receive(REG_OK), 5);
  }
}

class Fifo {
  private readonly queue: (() => void)[] = [];
  private draining = false;

  push(run: () => void): void {
    this.queue.push(run);
    if (this.draining) return;
    this.draining = true;
    setTimeout(() => {
      this.draining = false;
      for (const next of this.queue.splice(0)) next();
    }, 0);
  }
}

class RigPort implements AppPort {
  alive = true;
  private readonly fifo = new Fifo();
  constructor(private readonly deliver: (message: WorkerToApp) => void) {}

  postMessage(message: WorkerToApp): void {
    this.fifo.push(() => {
      if (this.alive) this.deliver(message);
    });
  }
}

interface TabOutcome {
  state: string;
  reason?: string | null;
  readonly tab?: unknown;
}

class Tab {
  readonly sinks = new Set<EngineSink>();
  port: RigPort;
  readonly transport: EngineTransport;
  readonly watch: LedgerWatch;
  readonly orders: DirectOrders;
  private readonly caller: EngineCaller;
  private nextId = 1;
  private readonly requests = new Fifo();
  private ready = false;
  deskVersion: number | null = null;
  log: ((line: string) => void) | null = null;

  constructor(
    private service: EngineService,
    server: OrderAudit,
    commands: CommandStore,
  ) {
    this.port = new RigPort((message) => this.receive(message));
    const channel: EngineChannel = {
      request: (message) => {
        const id = this.nextId++;
        const port = this.port;
        const service = this.service;
        this.requests.push(() => {
          if (port.alive) void service.receiveApp(port, { ...message, id });
        });
        return id;
      },
      subscribe: (sink) => {
        this.sinks.add(sink);
        return () => this.sinks.delete(sink);
      },
    };
    this.transport = new EngineTransport(channel, { setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) });
    const caller = new EngineCaller(this.transport, { rows: () => [{ target: TARGET, label: "주" }] });
    this.caller = caller;
    this.watch = watchLedger({
      events: (handler) => this.transport.onEvent(handler),
      audit: server,
      heard: (version) => this.transport.heard(version),
      now: () => Date.now(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle as number),
    });
    this.orders = new DirectOrders({
      gateway: caller,
      commands,
      signer: { publicKey: () => Promise.resolve(new Uint8Array(32).fill(7)), sign: () => Promise.resolve(new Uint8Array(64).fill(9)) },
      now: () => Date.now(),
      nameOf: (code) => Promise.resolve(code),
      fence: this.liveOnly(createOrderFence({ engineRoute: () => true, ask: (key) => void this.watch.refresh([key]), apply: (ledger) => this.watch.apply(ledger), now: () => Date.now() })),
      audit: server,
    });
  }

  heard: (type: string) => void = () => undefined;

  private liveOnly(fence: OrderFence): OrderFence {
    return {
      ...fence,
      ask: (key) => {
        if (this.port.alive) fence.ask(key);
      },
      settled: (key, result, ledger) => {
        if (this.port.alive) fence.settled(key, result, ledger);
      },
    };
  }

  private receive(message: WorkerToApp): void {
    if (message.type === "ready" || message.type === "locked" || message.type === "unavailable") this.heard(message.type);
    switch (message.type) {
      case "ready":
        if (!this.ready) {
          this.ready = true;
          this.watch.engineUp(true);
        }
        return;
      case "locked":
      case "unavailable":
        this.ready = false;
        this.watch.engineUp(false);
        return;
      case "order_event": {
        const event = message.event as { type: string; ledger?: { version: number } };
        if (event.type === "order_ledger" && event.ledger !== undefined) this.deskVersion = event.ledger.version;
        if (this.log !== null && (event.type === "order_view" || event.type === "order_closed")) this.log("tab got " + JSON.stringify(event));
        for (const sink of [...this.sinks]) sink.reply?.(message as never);
        return;
      }
      case "order_result":
      case "query_result":
      case "failed":
        for (const sink of [...this.sinks]) sink.reply?.(message as never);
        return;
      default:
        return;
    }
  }

  rebind(service: EngineService): void {
    this.port.alive = false;
    this.service = service;
    this.port = new RigPort((message) => this.receive(message));
    this.deskVersion = null;
    if (this.ready) {
      this.ready = false;
      this.watch.engineUp(false);
    }
  }

  withdraw(idempotencyKey: string): void {
    this.caller.withdraw(idempotencyKey);
  }

  close(): void {
    this.port.alive = false;
    this.watch.stop();
    void this.service.receiveApp(this.port, { type: "bye" });
  }
}

class Gate {
  dead = false;
}

class GatedAudit implements OrderAudit {
  constructor(
    private readonly inner: OrderAudit,
    private readonly gate: Gate,
  ) {}

  private pass<T>(work: () => Promise<T>): Promise<T> {
    return this.gate.dead ? new Promise<T>(() => undefined) : work().then((value) => (this.gate.dead ? new Promise<T>(() => undefined) : value));
  }

  intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    return this.pass(() => this.inner.intent(request));
  }

  result(request: OrderAuditResultRequest): Promise<ResultVerdict> {
    return this.pass(() => this.inner.result(request));
  }

  sendStarted(key: string): Promise<SendStartVerdict> {
    return this.pass(() => this.inner.sendStarted(key));
  }

  ledger(keys?: readonly string[]): Promise<OrderLedgerView | null> {
    return this.pass(() => this.inner.ledger(keys));
  }

  diagnostic(request: OrderDiagnosticRequest): Promise<boolean> {
    return this.pass(() => this.inner.diagnostic(request));
  }
}

const isNumbered = (result: OrderAuditResult | null | undefined): result is OrderAuditResult & { readonly orderNo: string } =>
  result !== null && result !== undefined && (result.result === "accepted" || (result.result === "resolved" && result.orderNo !== undefined));

const settles = (result: OrderAuditResult | null | undefined): boolean => result !== null && result !== undefined && result.result !== "unknown" && result.result !== "duplicate";

export class CrossRun {
  readonly trace: string[] = [];
  readonly violations: string[] = [];
  readonly rng: () => number;
  readonly sideRng: () => number;
  readonly net: Net;
  readonly server = new CrossServer();
  readonly kiwoom: FakeKiwoom;
  service!: EngineService;
  control!: ControlPort;
  private gate = new Gate();
  readonly commands = memoryCommands();
  readonly outcomes = new Map<string, TabOutcome>();
  readonly everClosed = new Set<string>();
  readonly closedAt = new Map<string, number>();
  readonly tabHeard: { readonly version: number; readonly atMs: number }[] = [];
  readonly engineFenced: string[] = [];
  readonly appResults = new Map<string, string>();
  readonly refusedBy = new Map<string, number>();
  lastSync: { readonly claimed: readonly string[]; readonly orders: readonly { readonly key: string }[] } | null = null;
  private readonly ownUnknown = new Set<string>();
  announceOwed = false;
  generation = 0;
  tab: Tab;
  locked = false;
  placed = 0;
  private readonly tracing: boolean;
  private vaultSignal: (signal: VaultSignal) => void = () => undefined;
  private stopStore: () => void;

  constructor(
    readonly seed: number,
    private readonly deps: CrossDeps,
  ) {
    this.tracing = deps.trace === true;
    this.rng = rngOf(seed);
    this.sideRng = rngOf(seed ^ 0x3c6ef372);
    this.server.log = this.tracing ? (line) => this.note(line) : null;
    this.net = new Net(rngOf(seed ^ 0x5bd1e995));
    this.kiwoom = new FakeKiwoom(rngOf(seed ^ 0x27d4eb2d), this.tracing ? (line) => this.note(line) : () => undefined, (key) => {
      if (this.server.rows.get(key)?.sendStartedAtMs === undefined) this.fail("kiwoom: (ix) 서버에 보냄 시작 표시가 확정되기 전에 " + key + "를 증권사로 보냈다");
    });
    this.kiwoom.latencyMs = deps.brokerMs ?? null;
    this.startWorker();
    useUnresolvedStore.getState().reset();
    this.stopStore = useUnresolvedStore.subscribe((state) => {
      const version = state.ledger?.version;
      if (version !== undefined && (this.tabHeard.length === 0 || version > this.tabHeard.at(-1)!.version)) {
        this.tabHeard.push({ version, atMs: Date.now() });
      }
      for (const key of [...Object.keys(state.closed), ...[...this.server.rows.keys()].filter((known) => closedResultOf(known) !== undefined)]) {
        this.everClosed.add(key);
        if (!this.closedAt.has(key)) this.closedAt.set(key, Date.now());
      }
      for (const [key, outcome] of this.outcomes) if (outcome.state === "unanswered" && settledKey(state, key)) this.everClosed.add(key);
    });
    this.tab = this.openTab();
  }

  private startWorker(): void {
    this.generation += 1;
    const store: WorkerStore = {
      keys: () => Promise.resolve([STORED]),
      engineDisabledKeys: () => Promise.resolve([]),
      setEngineKeyDisabled: () => Promise.resolve(),
      dropOrderJournal: () => Promise.resolve(),
      dropOrderSwitch: () => Promise.resolve(),
      dropAccumulateState: () => Promise.resolve(),
    };
    const gate = new Gate();
    this.gate = gate;
    this.lastSync = null;
    this.ownUnknown.clear();
    const workerAudit = new GatedAudit(this.deps.workerAudit?.(this.server) ?? new NetAudit(this.server, this.net, true), gate);
    const setTimer = (run: () => void, ms: number) => setTimeout(() => {
      if (!gate.dead) run();
    }, ms);
    this.service = new EngineService({
      now: () => Date.now(),
      epochNow: () => Date.now(),
      ownEngine: () => Promise.resolve(true),
      setTimer,
      clearTimer: (handle) => clearTimeout(handle as number),
      openStore: () => Promise.resolve(store),
      createAudit: () => workerAudit,
      onVaultChange: (onSignal) => {
        this.vaultSignal = onSignal;
        return () => undefined;
      },
      startEngine: (_bytes, endpoints, onEvent, onMarket, hooks) => {
        const deps = this.deps;
        const host = new EngineHost(
          {
            engine: deps.engine(Date.now()),
            endpoints,
            fetch: this.kiwoom.fetch,
            openSocket: (url) => {
              const socket = new KiwoomSocket(url);
              setTimeout(() => socket.open(), 5);
              return socket;
            },
            now: () => Date.now(),
            setTimer,
            clearTimer: (handle) => clearTimeout(handle as number),
            beforeOrderSend: hooks.beforeOrderSend,
          },
          (event) => {
            if (gate.dead) return;
            this.engineEvent(event);
            onEvent(event);
          },
          onMarket,
        );
        return Promise.resolve({
          command: (command: EngineCommandWire) => {
            if (command.type === "sync_orders" && !gate.dead) {
              this.lastSync = { claimed: command.claimed, orders: command.orders };
              this.checkRevived(command.orders);
              if (command.announce === true) this.announceOwed = false;
            }
            host.command(command);
          },
          setBridges: (kis, toss) => host.setBridges(kis, toss),
          dispose: () => host.dispose(),
        });
      },
    });
    const service = this.service;
    const control: ControlPort = {
      postMessage: (message: WorkerToControl) => {
        if (message.type === "need_module") setTimer(() => void service.receiveControl(control, { type: "module", bytes: new ArrayBuffer(8) }), 0);
      },
    };
    this.control = control;
  }

  note(line: string): void {
    if (!this.tracing) return;
    this.trace.push(Math.round((Date.now() - CROSS_START_MS) / 100) / 10 + "s " + line);
  }

  private fail(text: string): void {
    this.note("VIOLATION " + text);
    this.violations.push(text);
  }

  private engineEvent(event: EngineEvent): void {
    const typed = event as { type: string; key?: string; outcome?: { status: string; error?: { code: string } }; orderNo?: string | null; by?: string };
    if (this.tracing && typed.type.startsWith("order_")) this.note("engine " + typed.type + " " + (typed.key ?? "") + (typed.outcome ? " " + (typed.outcome.status === "ok" ? "ok" : typed.outcome.error?.code) : "") + (typed.orderNo !== undefined ? " no=" + typed.orderNo : ""));
    if (typed.type === "order_result" && typed.outcome?.error?.code === "unknown" && typed.key !== undefined) this.ownUnknown.add(typed.key);
    if (typed.type === "order_result" && typed.outcome?.error?.code === "unknown_pending" && typed.key !== undefined && !this.engineHoldsAnother(typed.key)) this.engineFenced.push(typed.key);
    if (typed.type === "order_resolved" && typeof typed.orderNo === "string" && typed.key !== undefined && this.refusedBy.get(typed.key) === this.generation) this.fail("engine: (iv) 이 워커가 보내지 않았다고 답한 " + typed.key + "에 엔진이 주문번호 " + typed.orderNo + "를 붙였다");
  }

  private engineHoldsAnother(fenced: string): boolean {
    const synced = this.lastSync?.orders.some((order) => order.key !== fenced) ?? false;
    return synced || [...this.ownUnknown].some((key) => key !== fenced && this.server.rows.get(key)?.result === null);
  }

  private checkRevived(orders: readonly { readonly key: string }[]): void {
    for (const { key } of orders) {
      const row = this.server.rows.get(key);
      if (row === undefined || row.result !== null || this.ownUnknown.has(key)) continue;
      if (!resultUnknown({ atMs: row.atMs, unknownReported: row.unknownReported === true }, Date.now())) this.fail("sync: (xv) 아직 진행 중인 " + key + "를 엔진에 되살렸다");
    }
  }

  private openTab(): Tab {
    const tab = new Tab(this.service, new NetAudit(this.server, this.net, false), this.commands);
    tab.log = this.tracing ? (line) => this.note(line) : null;
    tab.heard = this.tracing ? (type) => this.note("tab got " + type) : () => undefined;
    if (!this.locked) this.attach(tab);
    return tab;
  }

  private attach(tab: Tab): void {
    void this.service.receiveControl(this.control, { type: "attach_app", account: parseVaultAccountId("acct-cross")!, endpoints: ENDPOINTS, auditOrigin: "https://app.synthetic.test" }, tab.port);
  }

  async start(): Promise<void> {
    this.net.weather = "calm";
    this.kiwoom.weather = "calm";
    await this.deps.advance(2_000);
    this.net.weather = "rough";
    this.kiwoom.weather = "rough";
  }

  pick(): CrossStep {
    const roll = this.rng();
    if (roll < 0.2) return { type: "place" };
    if (roll < 0.5) return { type: "advance", ms: 50 + Math.floor(this.rng() * 20_000) };
    if (roll < 0.54) return this.locked ? { type: "unlock" } : { type: "lock" };
    if (roll < 0.58) return this.locked ? { type: "unlock" } : { type: "advance", ms: 500 };
    if (roll < 0.62) return { type: "restart_tab" };
    if (roll < 0.67) return { type: "app_order" };
    if (roll < 0.73) return { type: "hts_twin" };
    if (roll < 0.745) return { type: "expire" };
    if (roll < 0.77) return { type: "restart_worker" };
    if (roll < 0.81) return { type: "beat" };
    if (roll < 0.84) return { type: "visible" };
    return { type: "confirm" };
  }

  async step(step: CrossStep): Promise<void> {
    if (this.tracing) this.note("step " + JSON.stringify(step));
    switch (step.type) {
      case "place": {
        const quantity = this.place();
        if (this.sideRng() < 0.12) await this.restartMidSend(quantity);
        break;
      }
      case "advance":
        await this.deps.advance(step.ms);
        return;
      case "lock":
        this.lockVault();
        if (this.sideRng() < 0.3) {
          await this.deps.advance(Math.floor(this.sideRng() * 30));
          this.note("step unlock (잠근 직후 다시 열기)");
          this.locked = false;
          this.announceOwed = true;
          this.attach(this.tab);
        }
        break;
      case "unlock":
        this.locked = false;
        this.announceOwed = true;
        this.attach(this.tab);
        break;
      case "restart_tab":
        this.tab.close();
        useUnresolvedStore.getState().reset();
        this.tab = this.openTab();
        break;
      case "restart_worker":
        this.restartWorker();
        if (this.sideRng() < 0.3) {
          await this.deps.advance(Math.floor(this.sideRng() * 60));
          this.note("step place (재기동 직후)");
          this.place();
        }
        break;
      case "app_order":
        await this.appOrder();
        break;
      case "hts_twin": {
        const last = this.placed;
        if (last > 0) this.note("hts twin " + this.kiwoom.create(null, last).orderNo + " qty " + last);
        break;
      }
      case "expire":
        if (this.deps.jump !== undefined) {
          await this.deps.advance(QUIET_MS);
          this.deps.jump(ORDER_WINDOW_MS - QUIET_MS);
          await this.deps.advance(60_000);
          return;
        }
        await this.deps.advance(ORDER_WINDOW_MS + 60_000);
        return;
      case "beat":
        this.server.sync();
        this.tab.watch.versionHeard(this.server.version);
        if (this.sideRng() < 0.3) {
          const held = useUnresolvedStore.getState().ledger;
          if (held !== null) {
            this.note("tab replay v" + held.version);
            this.tab.watch.apply(held);
            this.tab.transport.heard(held.version);
          }
        }
        break;
      case "visible":
        void this.tab.watch.refresh();
        break;
      case "confirm":
        this.confirmOne();
        break;
    }
    await this.deps.advance(Math.floor(this.rng() * 400));
  }

  lockVault(): void {
    this.locked = true;
    this.vaultSignal({ type: "lock" });
  }

  private restartWorker(): void {
    this.gate.dead = true;
    this.startWorker();
    this.locked = false;
    this.announceOwed = true;
    this.tab.rebind(this.service);
    this.attach(this.tab);
  }

  private async restartMidSend(quantity: number): Promise<void> {
    await this.deps.advance(Math.floor(this.sideRng() * 120));
    this.note("hts twin " + this.kiwoom.create(null, quantity).orderNo + " qty " + quantity + " (재기동 직전)");
    this.note("step restart_worker (보내는 중)");
    this.restartWorker();
  }

  private place(): number {
    this.placed += 1;
    const quantity = this.placed;
    const key = "cross-" + this.seed + "-" + String(quantity).padStart(4, "0") + "-pad";
    this.kiwoom.keyOfQuantity.set(quantity, key);
    const outcome: TabOutcome = { state: "waiting", tab: this.tab };
    this.outcomes.set(key, outcome);
    this.note("tab place " + key);
    this.tab.orders.place({ account: CROSS_REF, commandId: key, code: "005930", side: "buy", quantity, price: PRICE, venue: "krx", confirmHighValue: false }).then(
      (command) => {
        if (command.state === "rejected" && command.reason !== "unknown_pending") this.refusedBy.set(key, this.generation);
        if (command.state === "rejected" && command.reason === "unknown_pending") {
          const ledger = useUnresolvedStore.getState().ledger;
          const stale = (ledger?.open ?? []).filter((row) => row.command.type === "place" && row.atMs < Date.now() - ORDER_WINDOW_MS);
          if (stale.length > 0) this.fail("place: (viii) 24시간이 지난 열린 행 " + stale.map((row) => row.idempotencyKey).join(",") + "이 " + key + "를 막았다");
        }
        outcome.state = command.state;
        outcome.reason = command.reason;
        this.note("tab answer " + key + " " + command.state + " " + (command.reason ?? "") + " " + (command.orderNo ?? ""));
      },
      (error: unknown) => {
        outcome.state = (error as { code?: string }).code === "network" ? "unanswered" : "failed";
        this.note("tab error " + key + " " + outcome.state);
      },
    );
    return quantity;
  }

  private async appOrder(): Promise<void> {
    const quantity = this.placed > 0 && this.rng() < 0.7 ? this.placed : 900 + Math.floor(this.rng() * 50);
    const key = "app-" + this.seed + "-" + Math.floor(this.rng() * 1e9) + "-pad";
    const command: OrderCommand = { type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: PRICE }, quantity };
    const verdict = await this.server.intent({ order: { deviceKey: "A".repeat(43), command, idempotencyKey: key, signedAtMs: Date.now(), signature: "S".repeat(86) }, origin: "app" });
    this.note("app intent " + key + " " + verdict.kind);
    if (verdict.kind !== "recorded") return;
    const order = this.kiwoom.create(key, quantity);
    if (this.rng() < 0.85) {
      setTimeout(() => {
        void this.server.result({ idempotencyKey: key, result: { result: "accepted", orderNo: order.orderNo } }).then((got) => this.note("app result " + key + " " + got.kind));
      }, 1_000 + Math.floor(this.rng() * 30_000));
      this.appResults.set(key, order.orderNo);
    }
  }

  private confirmOne(): void {
    const lines = linesOf(useUnresolvedStore.getState(), CROSS_REF).filter((line) => line.stage === "manual" || line.stage === "outside");
    const line = lines[Math.floor(this.rng() * lines.length)];
    if (line === undefined) return;
    const truth = line.stage === "outside" || this.rng() < 0.3 ? null : (this.kiwoom.orderOf(line.key)?.orderNo ?? null);
    this.note("user confirm " + line.key + " " + truth);
    void this.tab.orders.resolveUnresolved(line.key, truth).then((ok) => this.note("user confirm done " + line.key + " " + ok));
  }

  async quiet(): Promise<void> {
    this.net.weather = "calm";
    this.kiwoom.weather = "calm";
    await this.deps.advance(1_000);
    this.server.sync();
    this.tab.watch.versionHeard(this.server.version);
    await this.deps.advance(QUIET_MS);
    this.server.sync();
    this.tab.watch.versionHeard(this.server.version);
    await this.deps.advance(10_000);
  }

  rough(): void {
    this.net.weather = "rough";
    this.kiwoom.weather = "rough";
  }

  check(label: string): void {
    this.server.sync();
    const server = this.server.snapshot();
    const state = useUnresolvedStore.getState();
    const serverOpen = server.open.map((row) => row.idempotencyKey).join(",");
    const tabOpen = (state.ledger?.open ?? []).map((row) => row.idempotencyKey).join(",");
    if (serverOpen !== tabOpen) this.fail(label + ": (i) 탭 장부 open [" + tabOpen + "] != 서버 open [" + serverOpen + "] (탭 v" + state.ledger?.version + ", 서버 v" + server.version + ")");
    if (!this.locked && this.tab.deskVersion !== server.version) this.fail(label + ": (i) 워커 장부 v" + this.tab.deskVersion + " != 서버 v" + server.version);
    const serverHolds = server.open.some((row) => row.command.type === "place" && resultUnknown(row, Date.now()));
    if (holdsOrders(state, CROSS_REF) !== serverHolds) this.fail(label + ": (i) 탭 울타리 " + holdsOrders(state, CROSS_REF) + " != 서버 " + serverHolds);
    const lines = linesOf(state, CROSS_REF);
    for (const row of server.open) {
      const line = lines.find((candidate) => candidate.key === row.idempotencyKey && candidate.stage !== "resolved");
      if (line === undefined) this.fail(label + ": (ii) 서버에 열린 " + row.idempotencyKey + "의 줄이 탭에 없다");
      else if (line.stage !== "manual" && line.stage !== "outside") this.fail(label + ": (ii) " + row.idempotencyKey + "가 조용한 뒤에도 " + line.stage + "에 머문다(수동 확정 단추 없음)");
    }
    const commands = this.commands.load(CROSS_REF);
    for (const [key, row] of this.server.rows) {
      const result = row.result;
      if (isNumbered(result)) {
        const shown = state.closed[key]?.view.kind === "not_placed" || closedResultOf(key)?.kind === "not_placed" || commands.some((command) => command.commandId === key && command.note === NOT_PLACED_TEXT);
        if (shown) this.fail(label + ": (iii) " + key + "는 서버에 주문번호 " + result.orderNo + "가 있는데 탭은 '주문되지 않음'");
        if (key.startsWith("cross-") && !this.kiwoom.issued.has(key)) this.note("note: 증권사로 보내지 않은 " + key + "에 주문번호 " + result.orderNo + "가 붙었다");
        const owner = this.kiwoom.orders.find((order) => order.orderNo === result.orderNo);
        const shownAs = closedResultOf(key);
        const closedAt = this.closedAt.get(key);
        const numberedIn = this.server.resultVersion.get(key);
        const heardAt = numberedIn === undefined ? undefined : this.tabHeard.find((heard) => heard.version >= numberedIn)?.atMs;
        if (shownAs !== undefined && closedAt !== undefined && heardAt !== undefined && heardAt - closedAt <= RECHECK_MS - 60_000 && !(shownAs.kind === "placed" && shownAs.orderNo === result.orderNo)) this.fail(label + ": (xiii) 서버는 " + key + "에 주문번호 " + result.orderNo + "를 가졌는데 탭은 " + JSON.stringify(shownAs) + "로 보인다");
        if (key.startsWith("cross-") && owner !== undefined && owner.key !== key) {
          const reached = this.kiwoom.orderOf(key) !== undefined;
          const settledAt = row.settledAtMs ?? Number.POSITIVE_INFINITY;
          const claimedEarlier = [...this.server.rows.values()].find((other) => other.key !== key && isNumbered(other.result) && other.result.orderNo === result.orderNo && other.settledAtMs !== undefined && other.settledAtMs <= settledAt - CLAIM_LAG_MS);
          if (reached || claimedEarlier !== undefined) this.fail(label + ": (xii) " + key + "에 다른 주문 " + result.orderNo + "(" + owner.key + ")가 붙었다" + (reached ? "(이 주문은 증권사에 닿았다)" : "(" + claimedEarlier!.key + "가 먼저 가진 번호)"));
          else this.note("note: 증권사에 닿지 않은 표시된 " + key + "에 닮은 주문 " + result.orderNo + "(" + owner.key + ")가 붙었다(받아들인 위험)");
        }
      }
      if (key.startsWith("cross-") && row.sendStartedAtMs === undefined && isNumbered(result) && !(result.result === "resolved" && result.by === "user")) this.fail(label + ": (x) 보냄 시작 표시가 없는 " + key + "에 주문번호 " + result.orderNo + "가 붙었다(" + resultText(result) + ")");
      const outcome = this.outcomes.get(key);
      if (outcome?.state === "unanswered" && outcome.tab === this.tab && settles(result) && !this.everClosed.has(key) && !settledKey(state, key)) this.fail(label + ": (vi) 답을 못 받은 " + key + "가 서버에서 닫혔는데(" + resultText(result!) + ") 탭 확정 줄이 한 번도 서지 않았다");
    }
    for (const [tag, count] of this.server.workerPosts) if (count > 1) this.fail(label + ": (v) 워커가 같은 결과를 " + count + "번 보냈다: " + tag);
    if (!this.locked && this.announceOwed && !label.startsWith("step")) this.fail(label + ": (xiv) 다시 연 데스크가 장부를 읽고도 엔진에 announce를 싣지 않았다");
    if (!this.locked && this.lastSync !== null) {
      const missing = this.server.claimed().filter((orderNo) => !this.lastSync!.claimed.includes(orderNo));
      if (missing.length > 0) this.fail(label + ": (xi) 엔진이 받은 claimed에 서버가 가진 주문번호 " + missing.join(",") + "가 없다");
    }
    for (const key of this.engineFenced.splice(0)) this.fail(label + ": (vii) 쥔 결과 모름 주문이 없는데 엔진이 " + key + "를 unknown_pending으로 막았다");
  }

  async drain(): Promise<void> {
    if (this.locked) await this.step({ type: "unlock" });
    await this.quiet();
    this.check("drain");
    for (let round = 0; round < 3; round += 1) {
      const lines = linesOf(useUnresolvedStore.getState(), CROSS_REF).filter((line) => line.stage === "manual" || line.stage === "outside");
      for (const line of lines) {
        const truth = line.stage === "outside" ? null : (this.kiwoom.orderOf(line.key)?.orderNo ?? null);
        this.note("drain confirm " + line.key + " " + truth);
        void this.tab.orders.resolveUnresolved(line.key, truth).then((ok) => this.note("drain confirm done " + line.key + " " + ok));
      }
      await this.quiet();
    }
    this.server.sync();
    const left = this.server.snapshot().open.map((row) => row.idempotencyKey);
    if (left.length > 0) this.fail("drain: (ii) 모두 확정한 뒤에도 서버에 열린 행 " + left.join(","));
    if (holdsOrders(useUnresolvedStore.getState(), CROSS_REF)) this.fail("drain: (ii) 모두 확정한 뒤에도 탭이 계좌를 막는다");
    this.check("final");
  }

  dispose(): void {
    this.tab.close();
    this.stopStore();
    useUnresolvedStore.getState().reset();
  }
}

export async function runCross(seed: number, steps: number, deps: CrossDeps, checkEvery = 12): Promise<CrossReport> {
  const run = new CrossRun(seed, deps);
  try {
    await run.start();
    for (let index = 0; index < steps; index += 1) {
      await run.step(run.pick());
      if ((index + 1) % checkEvery === 0) {
        await run.quiet();
        run.check("step " + (index + 1));
        run.rough();
      }
    }
    await run.drain();
  } finally {
    run.dispose();
  }
  return { seed, violations: run.violations, trace: run.trace, placed: run.placed };
}
