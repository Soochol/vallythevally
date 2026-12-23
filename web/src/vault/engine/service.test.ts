import { describe, expect, test, vi } from "vitest";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { OrderLedgerView } from "../../api/generated/contract/OrderLedgerView";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import { ORDER_UNSENT_TEXT } from "../../features/order/unresolvedText";
import { toBase64url } from "../bytes";
import { parseVaultAccountId, type VaultAccountId } from "../config";
import { ENGINE_VERSION } from "../protocol";
import { keyFingerprint, type StoredKey } from "../store";
import { MARKET_COALESCE_MS, type BatcherTiming } from "./batcher";
import { decodeMarketBatch } from "./marketWire";
import { encodeMarketBatch } from "./marketWireEncode.testkit";
import type { IntentVerdict } from "./orderAudit";
import { FakeLedgerServer } from "./orderAuditFake";
import type { ControlToWorker, WorkerToApp, WorkerToControl } from "./portProtocol";
import { EngineService, type AppPort, type ControlPort, type EngineStartHooks, type RunningEngine, type VaultSignal, type WorkerStore } from "./service";
import { FakeClock } from "./testkit";
import type { EngineCommandWire, EngineEvent, EngineMarketData } from "./types";

const ENDPOINTS = { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" };
const AUDIT_ORIGIN = "https://app.synthetic.test";
const ACCOUNT_A = parseVaultAccountId("acct-A")!;
const ACCOUNT_B = parseVaultAccountId("acct-B")!;
const STORED_A: StoredKey = { broker: "kiwoom", label: "주", appKey: "SYNTH-APPKEY-A", appSecret: "SYNTH-SECRET-A" };
const STORED_B: StoredKey = { broker: "kiwoom", label: "보조", appKey: "SYNTH-APPKEY-B", appSecret: "SYNTH-SECRET-B" };
const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const PLACE: OrderCommand = { type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70_000 }, quantity: 3 };
const KEY_ORDER = "order-key-0000000001";
const signed = (key = KEY_ORDER): SignedOrder => ({ deviceKey: "D".repeat(43), command: PLACE, idempotencyKey: key, signedAtMs: 1_700_000_000_000, signature: "S".repeat(86) });
const accepted = (orderNo: string): GatewayOutcome => ({ status: "ok", reply: { type: "order_accepted", orderNo, duplicate: false } });

const idOf = async (key: StoredKey) => toBase64url(await keyFingerprint(key));

class FakeControl implements ControlPort {
  readonly got: WorkerToControl[] = [];
  postMessage(message: WorkerToControl): void {
    this.got.push(message);
  }
}

class FakeAppPort implements AppPort {
  readonly got: WorkerToApp[] = [];
  readonly transfers: (readonly Transferable[] | undefined)[] = [];
  postMessage(message: WorkerToApp, transfer?: Transferable[]): void {
    this.got.push(message);
    this.transfers.push(transfer);
  }
  types(): string[] {
    return this.got.map((message) => message.type);
  }
}

class MemoryStore implements WorkerStore {
  storedKeys: StoredKey[] = [];
  disabled: string[] = [];
  journalDrops = 0;
  switchDrops = 0;
  keys = () => Promise.resolve([...this.storedKeys]);
  engineDisabledKeys = () => Promise.resolve([...this.disabled]);
  setEngineKeyDisabled = (id: string, disabled: boolean) => {
    if (disabled) {
      if (!this.disabled.includes(id)) this.disabled = [...this.disabled, id];
    } else {
      this.disabled = this.disabled.filter((item) => item !== id);
    }
    return Promise.resolve();
  };
  dropOrderJournal = () => {
    this.journalDrops += 1;
    return Promise.resolve();
  };
  dropOrderSwitch = () => {
    this.switchDrops += 1;
    return Promise.resolve();
  };
  dropAccumulateState = () => Promise.resolve();
}

class FakeAudit extends FakeLedgerServer {
  intentOverride: IntentVerdict | null = null;
  ledgerGate: Promise<void> | null = null;

  get intents(): string[] {
    return this.calls.filter((call) => call.path === "intent").map((call) => (call.body as OrderIntentRequest).order.idempotencyKey);
  }

  get results(): { key: string; result: unknown }[] {
    return this.calls.filter((call) => call.path === "result").map((call) => {
      const body = call.body as { idempotencyKey: string; result: unknown };
      return { key: body.idempotencyKey, result: body.result };
    });
  }

  override async intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    if (this.intentOverride === null) return super.intent(request);
    this.calls.push({ path: "intent", body: request });
    return this.intentOverride;
  }

  override async ledger(keys: readonly string[] = []): Promise<OrderLedgerView | null> {
    if (this.ledgerGate !== null) await this.ledgerGate;
    return super.ledger(keys);
  }
}

function rig(options: {
  owns?: boolean;
  failLoad?: boolean;
  failStoreTimes?: number;
  engineGate?: Promise<void>;
  keys?: StoredKey[];
  disabled?: string[];
  storesByAccount?: ReadonlyMap<VaultAccountId, MemoryStore>;
} = {}) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  store.storedKeys = [...(options.keys ?? [])];
  store.disabled = [...(options.disabled ?? [])];
  const audit = new FakeAudit();
  const commands: EngineCommandWire[] = [];
  let onEvent: (event: EngineEvent) => void = () => undefined;
  let onMarket: (batch: Uint8Array, timing?: BatcherTiming) => void = () => undefined;
  let hooks: EngineStartHooks | null = null;
  let starts = 0;
  let disposed = 0;
  let storeOpens = 0;
  let triggerVaultSignal: (signal: VaultSignal) => void = () => undefined;
  const tabWatchers = new Map<string, { onGone: () => void; cancelled: boolean }>();
  const service = new EngineService({
    now: () => clock.nowMs,
    epochNow: () => clock.nowMs,
    ownEngine: () => Promise.resolve(options.owns ?? true),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    openStore: (account) => {
      storeOpens += 1;
      if (storeOpens <= (options.failStoreTimes ?? 0)) return Promise.reject(new Error("store"));
      return Promise.resolve(options.storesByAccount?.get(account) ?? store);
    },
    createAudit: () => audit,
    watchTab: (lockName, onGone) => {
      const entry = { onGone, cancelled: false };
      tabWatchers.set(lockName, entry);
      return () => {
        entry.cancelled = true;
      };
    },
    onVaultChange: (onSignal) => {
      triggerVaultSignal = onSignal;
      return () => undefined;
    },
    startEngine: (_bytes, endpoints, handler, marketHandler, startHooks) => {
      starts += 1;
      expect(endpoints).toEqual(ENDPOINTS);
      onEvent = handler;
      onMarket = marketHandler;
      hooks = startHooks;
      if (options.failLoad) return Promise.reject(new Error("bad module"));
      const engine: RunningEngine = {
        command: (command) => commands.push(command),
        setBridges: () => undefined,
        dispose: () => {
          disposed += 1;
        },
      };
      return (options.engineGate ?? Promise.resolve()).then(() => engine);
    },
  });
  const sendControl = (control: FakeControl, message: ControlToWorker, app?: FakeAppPort) => service.receiveControl(control, message, app);
  const sendApp = (port: FakeAppPort, raw: unknown) => service.receiveApp(port, raw);
  const attach = async (
    control: FakeControl,
    app: FakeAppPort,
    extra: { account?: VaultAccountId; claimFirst?: boolean; measure?: boolean; tabLock?: string } = {},
  ) => {
    const { account = ACCOUNT_A, ...rest } = extra;
    await sendControl(control, { type: "attach_app", account, endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN, ...rest }, app);
  };
  const start = async (
    app: FakeAppPort,
    extra: { account?: VaultAccountId; claimFirst?: boolean; measure?: boolean; tabLock?: string } = {},
  ) => {
    const control = new FakeControl();
    await attach(control, app, extra);
    await sendControl(control, { type: "module", bytes: new ArrayBuffer(8) });
    await flushMicrotasks();
    return control;
  };
  return {
    service,
    clock,
    store,
    audit,
    commands,
    sendControl,
    sendApp,
    attach,
    start,
    emit: (event: EngineEvent) => onEvent(event),
    emitMarket: (data: readonly EngineMarketData[], timing?: BatcherTiming) => onMarket(new Uint8Array(encodeMarketBatch(data)), timing),
    emitRawMarket: (bytes: Uint8Array, timing?: BatcherTiming) => onMarket(bytes, timing),
    beforeOrderSend: (key: string) => hooks!.beforeOrderSend(key),
    starts: () => starts,
    disposed: () => disposed,
    storeOpens: () => storeOpens,
    vaultSignal: async (signal: VaultSignal) => {
      triggerVaultSignal(signal);
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
    releaseTab: (lockName: string) => {
      const entry = tabWatchers.get(lockName);
      if (entry && !entry.cancelled) entry.onGone();
    },
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };

describe("엔진 서비스: 워커 단일 소유와 직통 앱 포트", () => {
  test("탭 A가 주문한 뒤 닫혀도 워커가 결과를 감사에 보고하고 탭 B에 방송한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const b = new FakeAppPort();
    await r.start(a, { tabLock: "tikk-engine-tab:a" });
    await r.attach(new FakeControl(), b, { tabLock: "tikk-engine-tab:b" });
    await r.sendApp(a, { type: "order", id: 1, order: signed() });
    await r.sendApp(a, { type: "bye" });
    r.emit({ type: "order_result", key: KEY_ORDER, outcome: accepted("0000999") } as EngineEvent);
    await flushMicrotasks();
    expect(r.audit.results).toEqual([{ key: KEY_ORDER, result: { result: "accepted", orderNo: "0000999" } }]);
    expect(b.got).toContainEqual({ type: "order_event", event: { type: "order_ledger", ledger: r.audit.snapshot() } });
    expect(r.audit.snapshot().open).toEqual([]);
    expect(a.got.filter((message) => message.type === "order_result")).toEqual([]);
  });

  test("앱 포트 입구에서 모르는 명령과 깨진 모양을 거절하고 엔진에 넣지 않는다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    await r.start(a);
    r.commands.length = 0;
    await r.sendApp(a, { type: "command", id: 10, command: { type: "add_key", id: "A".repeat(43), key: {} } });
    await r.sendApp(a, { type: "attach_app", id: 11 });
    await r.sendApp(a, { type: "lock", id: 12 });
    await r.sendApp(a, { type: "order", id: 13, order: { bad: true } });
    await r.sendApp(a, "garbage");
    expect(a.got.filter((message) => message.type === "failed")).toEqual([
      { type: "failed", id: 10, code: "unknown_command" },
      { type: "failed", id: 11, code: "unknown_command" },
      { type: "failed", id: 12, code: "unknown_command" },
      { type: "failed", id: 13, code: "unknown_command" },
    ]);
    expect(r.commands).toEqual([]);
  });

  test("한 탭이 잠그면 모든 포트에 locked를 알리고 진행 중 주문과 조회를 즉시 끝낸다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const b = new FakeAppPort();
    const controlA = await r.start(a);
    await r.attach(new FakeControl(), b);
    await r.sendApp(a, { type: "order", id: 10, order: signed() });
    await r.sendApp(b, { type: "query", id: 11, target: TARGET, query: { type: "balance" } });
    await r.sendControl(controlA, { type: "lock" });
    expect(a.got).toContainEqual({ type: "locked" });
    expect(b.got).toContainEqual({ type: "locked" });
    expect(a.got).toContainEqual({ type: "order_result", id: 10, key: KEY_ORDER, outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } }, text: ORDER_UNSENT_TEXT });
    expect(await r.beforeOrderSend(KEY_ORDER)).toBe(false);
    expect(b.got).toContainEqual({ type: "query_result", id: 11, outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } });
    expect(r.audit.rows.get(KEY_ORDER)?.result).toBeNull();
    await r.sendApp(a, { type: "order", id: 12, order: signed("order-key-0000000002") });
    expect(a.got).toContainEqual({ type: "order_result", id: 12, key: "order-key-0000000002", outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } });
  });

  test("Q251 엔진의 주문 전송 문은 데스크의 보냄 시작 표시에 묶이고, 표시가 확정된 뒤에 잠기면 결과 모름으로 답한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    await r.start(a);
    await settle();
    expect(await r.beforeOrderSend(KEY_ORDER)).toBe(false);
    await r.sendApp(a, { type: "order", id: 10, order: signed() });
    await flushMicrotasks();
    expect(r.commands.some((command) => command.type === "place_order")).toBe(true);
    expect(await r.beforeOrderSend(KEY_ORDER)).toBe(true);
    expect(r.audit.rows.get(KEY_ORDER)?.sendStartedAtMs).toBeDefined();
    await r.vaultSignal({ type: "lock" });
    expect(a.got).toContainEqual({ type: "order_result", id: 10, key: KEY_ORDER, outcome: { status: "err", error: { code: "unknown", manualActionRequired: true } } });
  });

  test("새로 붙은 포트에는 서버 장부 스냅샷과 엔진 보기를 되풀이하고, 닫힌 주문은 장부에서 빠진다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    await r.start(a);
    await settle();
    await r.sendApp(a, { type: "order", id: 1, order: signed() });
    await flushMicrotasks();
    r.emit({ type: "order_result", key: KEY_ORDER, outcome: { status: "err", error: { code: "unknown", manualActionRequired: true } } } as EngineEvent);
    r.emit({ type: "order_unresolved", key: KEY_ORDER } as EngineEvent);
    r.emit({ type: "order_manual", key: KEY_ORDER } as EngineEvent);
    await flushMicrotasks();
    const late = new FakeAppPort();
    await r.attach(new FakeControl(), late);
    expect(late.got[0]).toEqual({ type: "ready", version: ENGINE_VERSION });
    expect(r.store.switchDrops).toBe(1);
    const lateEvents = late.got.filter((message) => message.type === "order_event");
    expect(lateEvents).toEqual([
      { type: "order_event", event: { type: "order_ledger", ledger: r.audit.snapshot() } },
      { type: "order_event", event: { type: "order_view", key: KEY_ORDER, view: "manual" } },
    ]);
    r.emit({ type: "order_resolved", key: KEY_ORDER, orderNo: null, by: "probe" } as EngineEvent);
    await flushMicrotasks();
    const later = new FakeAppPort();
    await r.attach(new FakeControl(), later);
    expect(later.got.filter((message) => message.type === "order_event")).toEqual([
      { type: "order_event", event: { type: "order_ledger", ledger: { version: r.audit.version, open: [], claimed: [] } } },
    ]);
  });

  test("탭 생존 잠금이 풀리면 그 포트를 내리고 그 탭만 원하던 종목을 뺀다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const b = new FakeAppPort();
    await r.start(a, { tabLock: "tikk-engine-tab:a" });
    await r.attach(new FakeControl(), b, { tabLock: "tikk-engine-tab:b" });
    await r.sendApp(a, { type: "command", command: { type: "want_symbols", symbols: ["005930", "000660"] } });
    await r.sendApp(b, { type: "command", command: { type: "want_symbols", symbols: ["000660"] } });
    r.commands.length = 0;
    r.releaseTab("tikk-engine-tab:a");
    expect(r.commands).toEqual([{ type: "want_symbols", symbols: ["000660"], windows: 0 }]);
  });

  test("보는 종목을 모든 탭에서 먼저 모으고, 놓은 종목과 가린 탭의 종목은 뒷순위로 붙잡아 시세도 계속 보낸다", async () => {
    const r = rig({ keys: [STORED_A] });
    const hidden = new FakeAppPort();
    const shown = new FakeAppPort();
    await r.start(hidden);
    await r.attach(new FakeControl(), shown);
    await r.sendApp(hidden, { type: "command", command: { type: "want_symbols", symbols: ["005930", "000660"], hidden: true } });
    r.commands.length = 0;
    await r.sendApp(shown, { type: "command", command: { type: "want_symbols", symbols: ["000660"], held: ["035420"] } });
    expect(r.commands).toEqual([{ type: "want_symbols", symbols: ["000660"], held: ["005930", "035420"], windows: 0 }]);
    r.clock.advance(10);
    r.emitMarket([{ type: "program", symbol: "005930", rows: [] }]);
    expect(hidden.got.filter((message) => message.type === "market_bin")).toHaveLength(1);
    expect(shown.got.filter((message) => message.type === "market_bin")).toHaveLength(0);
  });

  test("창 종목은 가린 탭 것까지 모든 탭의 관심종목보다 앞세우고, 보이는 탭의 창을 가린 탭의 창보다 앞세운다", async () => {
    const r = rig({ keys: [STORED_A] });
    const hidden = new FakeAppPort();
    const shown = new FakeAppPort();
    await r.start(hidden);
    await r.attach(new FakeControl(), shown);
    await r.sendApp(hidden, { type: "command", command: { type: "want_symbols", symbols: ["000001", "000002"], windows: 1, hidden: true } });
    r.commands.length = 0;
    await r.sendApp(shown, { type: "command", command: { type: "want_symbols", symbols: ["000003", "000004"], windows: 1 } });
    expect(r.commands).toEqual([{ type: "want_symbols", symbols: ["000003", "000001", "000004"], held: ["000002"], windows: 2 }]);
  });

  test("저장소 키 바뀜 신호가 오면 다시 읽어 모든 포트에 방송하고, 잠금 신호도 반영한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const b = new FakeAppPort();
    await r.start(a);
    await r.attach(new FakeControl(), b);
    r.store.storedKeys = [STORED_A, STORED_B];
    await r.vaultSignal({ type: "changed", reason: "key_saved", account: ACCOUNT_A });
    const lastA = a.got.filter((message) => message.type === "keys").at(-1) as Extract<WorkerToApp, { type: "keys" }>;
    const lastB = b.got.filter((message) => message.type === "keys").at(-1) as Extract<WorkerToApp, { type: "keys" }>;
    expect(lastA.keys.map((key) => key.alias)).toEqual(["주", "보조"]);
    expect(lastB.keys.map((key) => key.alias)).toEqual(["주", "보조"]);
    await r.vaultSignal({ type: "lock" });
    expect(a.got).toContainEqual({ type: "locked" });
    expect(b.got).toContainEqual({ type: "locked" });
  });

  test("한가한 첫 시세는 즉시 나가고 창 안 둘째는 4ms 끝에 나가며, 측정 표시가 없으면 timing 칸이 없다", async () => {
    const r = rig({ keys: [STORED_A] });
    const plain = new FakeAppPort();
    const timed = new FakeAppPort();
    await r.start(plain);
    await r.attach(new FakeControl(), timed, { measure: true });
    await r.sendApp(plain, { type: "command", command: { type: "want_symbols", symbols: ["005930"] } });
    await r.sendApp(timed, { type: "command", command: { type: "want_symbols", symbols: ["005930"] } });
    const book = (atMs: number): EngineMarketData => ({ type: "book", symbol: "005930", venue: "combined", state: { atMs, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } });
    const trade = (atMs: number): EngineMarketData => ({ type: "trades", symbol: "005930", venue: "combined", prints: [{ atMs, price: 70_000, quantity: 1, side: "buy", venue: "krx" }] });

    r.clock.advance(10);
    const t3 = r.clock.nowMs;
    r.emitMarket([book(1)], { t1: 8, t2: 9 });
    const plainMarkets = plain.got.filter((message): message is Extract<WorkerToApp, { type: "market_bin" }> => message.type === "market_bin");
    const timedMarkets = timed.got.filter((message): message is Extract<WorkerToApp, { type: "market_bin" }> => message.type === "market_bin");
    expect(plainMarkets).toHaveLength(1);
    expect("timing" in plainMarkets[0]!).toBe(false);
    expect(timedMarkets[0]).toMatchObject({ type: "market_bin", timing: { t1: 8, t2: 9, t3 } });
    expect(plainMarkets[0]!.buffer).not.toBe(timedMarkets[0]!.buffer);
    expect(plain.transfers[plain.got.indexOf(plainMarkets[0]!)]).toEqual([plainMarkets[0]!.buffer]);
    expect(timed.transfers[timed.got.indexOf(timedMarkets[0]!)]).toEqual([timedMarkets[0]!.buffer]);
    expect(decodeMarketBatch(plainMarkets[0]!.buffer)).toEqual([book(1)]);
    expect(decodeMarketBatch(timedMarkets[0]!.buffer)).toEqual([book(1)]);

    r.clock.advance(1);
    r.emitMarket([book(2), trade(2)], { t1: 10.5, t2: 11 });
    expect(plain.got.filter((message) => message.type === "market_bin")).toHaveLength(1);
    r.clock.advance(MARKET_COALESCE_MS - 1);
    const secondPlain = plain.got.filter((message): message is Extract<WorkerToApp, { type: "market_bin" }> => message.type === "market_bin");
    expect(secondPlain).toHaveLength(2);
    expect(decodeMarketBatch(secondPlain[1]!.buffer)).toEqual([book(2), trade(2)]);
  });

  test("A2: 시세 묶음은 해당 종목을 구독한 탭에만 보내고 빈·숨긴 탭은 건너뛴다", async () => {
    const r = rig({ keys: [STORED_A] });
    const tabA = new FakeAppPort();
    const tabB = new FakeAppPort();
    const tabHidden = new FakeAppPort();
    const tabSameAsA = new FakeAppPort();
    await r.start(tabA);
    await r.attach(new FakeControl(), tabB);
    await r.attach(new FakeControl(), tabHidden);
    await r.attach(new FakeControl(), tabSameAsA);
    await r.sendApp(tabA, { type: "command", command: { type: "want_symbols", symbols: ["005930", "035420"] } });
    await r.sendApp(tabB, { type: "command", command: { type: "want_symbols", symbols: ["000660"] } });
    await r.sendApp(tabHidden, { type: "command", command: { type: "want_symbols", symbols: [] } });
    await r.sendApp(tabSameAsA, { type: "command", command: { type: "want_symbols", symbols: ["035420", "005930"] } });

    const book = (symbol: string, atMs: number): EngineMarketData => ({ type: "book", symbol, venue: "combined", state: { atMs, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } });
    const trade = (symbol: string, atMs: number): EngineMarketData => ({ type: "trades", symbol, venue: "combined", prints: [{ atMs, price: 70_000, quantity: 1, side: "buy", venue: "krx" }] });
    const marketsOf = (port: FakeAppPort) => port.got.filter((message): message is Extract<WorkerToApp, { type: "market_bin" }> => message.type === "market_bin");

    r.clock.advance(10);
    r.emitMarket([book("005930", 1)]);
    expect(marketsOf(tabA)).toHaveLength(1);
    expect(marketsOf(tabSameAsA)).toHaveLength(1);
    expect(marketsOf(tabB)).toHaveLength(0);
    expect(marketsOf(tabHidden)).toHaveLength(0);
    expect(decodeMarketBatch(marketsOf(tabA)[0]!.buffer)).toEqual([book("005930", 1)]);
    expect(decodeMarketBatch(marketsOf(tabSameAsA)[0]!.buffer)).toEqual([book("005930", 1)]);

    r.clock.advance(10);
    r.emitMarket([book("005930", 2), trade("000660", 2), book("005111", 2)]);
    expect(marketsOf(tabA)).toHaveLength(2);
    expect(marketsOf(tabSameAsA)).toHaveLength(2);
    expect(marketsOf(tabB)).toHaveLength(1);
    expect(marketsOf(tabHidden)).toHaveLength(0);
    expect(decodeMarketBatch(marketsOf(tabA)[1]!.buffer)).toEqual([book("005930", 2)]);
    expect(decodeMarketBatch(marketsOf(tabSameAsA)[1]!.buffer)).toEqual([book("005930", 2)]);
    expect(decodeMarketBatch(marketsOf(tabB)[0]!.buffer)).toEqual([trade("000660", 2)]);

    r.clock.advance(10);
    r.emitMarket([book("005111", 3)]);
    expect(marketsOf(tabA)).toHaveLength(2);
    expect(marketsOf(tabB)).toHaveLength(1);
    expect(marketsOf(tabHidden)).toHaveLength(0);

    await r.sendApp(tabHidden, { type: "command", command: { type: "want_symbols", symbols: ["000660"] } });
    r.clock.advance(10);
    r.emitMarket([trade("000660", 4)]);
    expect(marketsOf(tabHidden)).toHaveLength(1);
    expect(decodeMarketBatch(marketsOf(tabHidden)[0]!.buffer)).toEqual([trade("000660", 4)]);
  });

  test("A2: 같은 묶음을 받는 탭끼리는 encodeMarketBatch를 한 번만 호출한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const tabA = new FakeAppPort();
    const tabB = new FakeAppPort();
    const tabC = new FakeAppPort();
    await r.start(tabA);
    await r.attach(new FakeControl(), tabB);
    await r.attach(new FakeControl(), tabC);
    await r.sendApp(tabA, { type: "command", command: { type: "want_symbols", symbols: ["005930", "000660"] } });
    await r.sendApp(tabB, { type: "command", command: { type: "want_symbols", symbols: ["000660", "005930"] } });
    await r.sendApp(tabC, { type: "command", command: { type: "want_symbols", symbols: ["035420"] } });
    const book = (symbol: string, atMs: number): EngineMarketData => ({ type: "book", symbol, venue: "combined", state: { atMs, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } });

    const encodeSpy = vi.spyOn(ArrayBuffer.prototype, "slice");
    try {
      r.clock.advance(10);
      r.emitMarket([book("005930", 1), book("000660", 2)]);
      expect(encodeSpy).toHaveBeenCalledTimes(1);
      expect(tabA.got.filter((m) => m.type === "market_bin")).toHaveLength(1);
      expect(tabB.got.filter((m) => m.type === "market_bin")).toHaveLength(1);
      expect(tabC.got.filter((m) => m.type === "market_bin")).toHaveLength(0);
    } finally {
      encodeSpy.mockRestore();
    }
  });

  test("skimMarketBatch 실패 묶음은 버리고 faults를 올리며 65535 초과 배치는 나눠 보낸다", async () => {
    const r = rig({ keys: [STORED_A] });
    const tab = new FakeAppPort();
    await r.start(tab);
    await r.sendApp(tab, { type: "command", command: { type: "want_symbols", symbols: ["005930"] } });

    r.clock.advance(10);
    r.emitRawMarket(new Uint8Array([99, 0, 0]));
    expect(r.service.faults()).toBe(1);
    expect(tab.got.filter((m) => m.type === "market_bin")).toHaveLength(0);

    r.clock.advance(10);
    r.emitMarket([{ type: "program", symbol: "005930", rows: [] }]);
    const halfA = encodeMarketBatch(Array.from({ length: 40_000 }, () => ({ type: "program", symbol: "005930", rows: [] })));
    const halfB = encodeMarketBatch(Array.from({ length: 26_000 }, () => ({ type: "program", symbol: "005930", rows: [] })));
    r.clock.advance(1);
    r.emitRawMarket(new Uint8Array(halfA));
    r.clock.advance(1);
    r.emitRawMarket(new Uint8Array(halfB));
    r.clock.advance(MARKET_COALESCE_MS);
    const sent = tab.got.filter((m): m is Extract<WorkerToApp, { type: "market_bin" }> => m.type === "market_bin");
    expect(sent).toHaveLength(3);
    expect(decodeMarketBatch(sent[1]!.buffer)).toHaveLength(65_535);
    expect(decodeMarketBatch(sent[2]!.buffer)).toHaveLength(465);
  });

  test("set_key_disabled·claimFirst·조회 명령이 워커에서 동작한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const port = new FakeAppPort();
    const id = await idOf(STORED_A);
    await r.start(port, { claimFirst: true });
    expect(r.commands.slice(0, 2)).toEqual([
      { type: "set_key_disabled", id, disabled: true },
      { type: "add_key", id, key: STORED_A },
    ]);
    await r.sendApp(port, { type: "command", command: { type: "key_owner", id, owned: true } });
    await r.sendApp(port, { type: "command", command: { type: "set_key_disabled", id, disabled: true } });
    expect(r.store.disabled).toEqual([id]);
    await r.sendApp(port, { type: "query", id: 2, target: TARGET, query: { type: "balance" } });
    const queryWire = r.commands.find((command) => command.type === "query_account") as Extract<EngineCommandWire, { type: "query_account" }>;
    r.emit({ type: "account_query_result", request: queryWire.request, outcome: { status: "ok", reply: { type: "done" } } } as EngineEvent);
    expect(port.got).toContainEqual({ type: "query_result", id: 2, outcome: { status: "ok", reply: { type: "done" } } });
  });

  test("같은 앱키의 시크릿·이름을 고쳐 저장하면 엔진에서 빼고 새 자격으로 다시 넣는다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    await r.start(a);
    const id = await idOf(STORED_A);
    r.commands.length = 0;
    const fixed: StoredKey = { ...STORED_A, label: "주2", appSecret: "SYNTH-SECRET-A2" };
    r.store.storedKeys = [fixed];
    await r.vaultSignal({ type: "changed", reason: "key_saved", account: ACCOUNT_A });
    await vi.waitFor(() => expect(r.commands).toEqual([
      { type: "remove_key", id },
      { type: "set_key_disabled", id, disabled: false },
      { type: "add_key", id, key: fixed },
    ]));
    r.commands.length = 0;
    await r.vaultSignal({ type: "changed", reason: "key_saved", account: ACCOUNT_A });
    expect(r.commands).toEqual([]);
  });

  test("한 탭이 잠근 뒤 다른 탭이 다시 열면 먼저 있던 탭에도 키를 다시 알리고 주문을 받는다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const b = new FakeAppPort();
    const controlA = await r.start(a);
    await r.attach(new FakeControl(), b);
    await settle();
    await r.sendControl(controlA, { type: "lock" });
    const lockedAt = a.got.length;
    expect(a.got.at(-1)).toEqual({ type: "locked" });
    await r.attach(new FakeControl(), b);
    await settle();
    const relisted = a.got.slice(lockedAt).filter((message) => message.type === "keys") as Extract<WorkerToApp, { type: "keys" }>[];
    expect(relisted.at(-1)?.keys.map((key) => key.alias)).toEqual(["주"]);
    await r.sendApp(a, { type: "order", id: 5, order: signed() });
    await settle();
    expect(r.commands).toContainEqual({ type: "place_order", key: KEY_ORDER, command: PLACE });
  });

  test("다시 여는 중에 붙은 탭은 키를 다 읽은 뒤에야 ready를 받는다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const controlA = await r.start(a);
    await r.sendControl(controlA, { type: "lock" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const readKeys = r.store.keys;
    r.store.keys = () => gate.then(readKeys);
    const b = new FakeAppPort();
    const c = new FakeAppPort();
    const attachB = r.attach(new FakeControl(), b);
    const attachC = r.attach(new FakeControl(), c);
    await flushMicrotasks();
    expect(b.types()).not.toContain("ready");
    expect(c.types()).not.toContain("ready");
    release();
    await Promise.all([attachB, attachC]);
    for (const port of [b, c]) {
      const readyAt = port.types().indexOf("ready");
      expect(readyAt).toBeGreaterThanOrEqual(0);
      const replayed = port.got.slice(readyAt).find((message) => message.type === "keys") as Extract<WorkerToApp, { type: "keys" }>;
      expect(replayed.keys.map((key) => key.alias)).toEqual(["주"]);
    }
  });

  test("엔진을 싣는 중에 잠기면 주문 데스크를 열지 않아 의도를 남기지 않고 연결 안 됨으로 답한다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const r = rig({ keys: [STORED_A], engineGate: gate });
    const a = new FakeAppPort();
    const control = new FakeControl();
    await r.attach(control, a);
    const loading = r.sendControl(control, { type: "module", bytes: new ArrayBuffer(8) });
    await r.sendControl(control, { type: "lock" });
    release();
    await loading;
    await settle();
    await r.sendApp(a, { type: "order", id: 3, order: signed() });
    await settle();
    expect(r.audit.intents).toEqual([]);
    expect(a.got).toContainEqual({ type: "order_result", id: 3, key: KEY_ORDER, outcome: NOT_CONNECTED });
  });

  test("엔진이 키를 읽는 중에 잠기고 다른 탭이 바로 다시 열어도 그 탭은 키와 함께 ready를 받고 주문이 된다", async () => {
    const r = rig({ keys: [STORED_A] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const readKeys = r.store.keys;
    r.store.keys = () => gate.then(readKeys);
    const a = new FakeAppPort();
    const control = new FakeControl();
    await r.attach(control, a);
    const loading = r.sendControl(control, { type: "module", bytes: new ArrayBuffer(8) });
    await flushMicrotasks();
    await r.sendControl(control, { type: "lock" });
    const b = new FakeAppPort();
    const reopening = r.attach(new FakeControl(), b);
    release();
    await Promise.all([loading, reopening]);
    await settle();
    const readyAt = b.types().indexOf("ready");
    expect(readyAt).toBeGreaterThanOrEqual(0);
    const replayed = b.got.slice(readyAt).find((message) => message.type === "keys") as Extract<WorkerToApp, { type: "keys" }>;
    expect(replayed.keys.map((key) => key.alias)).toEqual(["주"]);
    await r.sendApp(b, { type: "order", id: 4, order: signed() });
    await settle();
    expect(r.commands).toContainEqual({ type: "place_order", key: KEY_ORDER, command: PLACE });
  });

  test("엔진을 띄운 뒤 키를 읽는 사이에 잠기면 기다리던 탭에 ready를 보내지 않고, 다른 탭이 다시 열 때 함께 ready를 보낸다", async () => {
    const r = rig({ keys: [STORED_A] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const readKeys = r.store.keys;
    r.store.keys = () => gate.then(readKeys);
    const a = new FakeAppPort();
    const control = new FakeControl();
    await r.attach(control, a);
    const loading = r.sendControl(control, { type: "module", bytes: new ArrayBuffer(8) });
    await flushMicrotasks();
    await r.sendControl(control, { type: "lock" });
    release();
    await loading;
    await settle();
    expect(a.types()).toContain("locked");
    expect(a.types()).not.toContain("ready");
    const b = new FakeAppPort();
    await r.attach(new FakeControl(), b);
    await settle();
    expect(a.types().slice(a.types().indexOf("locked"))).toContain("ready");
    const readyAt = a.types().lastIndexOf("ready");
    const replayed = a.got.slice(readyAt).find((message) => message.type === "keys") as Extract<WorkerToApp, { type: "keys" }>;
    expect(replayed.keys.map((key) => key.alias)).toEqual(["주"]);
  });

  test("엔진을 띄우는 중에 첫 탭이 떠나도 둘째 탭에 모듈을 다시 청하지 않고 엔진을 한 번만 띄운다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const r = rig({ keys: [STORED_A], engineGate: gate });
    const a = new FakeAppPort();
    const b = new FakeAppPort();
    const controlA = new FakeControl();
    const controlB = new FakeControl();
    await r.attach(controlA, a);
    await r.attach(controlB, b);
    const loading = r.sendControl(controlA, { type: "module", bytes: new ArrayBuffer(8) });
    await r.sendControl(controlA, { type: "bye" });
    await r.sendApp(a, { type: "bye" });
    expect(controlB.got).toEqual([]);
    const second = r.sendControl(controlB, { type: "module", bytes: new ArrayBuffer(8) });
    release();
    await Promise.all([loading, second]);
    await settle();
    expect(r.starts()).toBe(1);
    expect(r.disposed()).toBe(0);
    expect(b.types()).toContain("ready");
  });

  test("첫 탭이 모듈을 읽지 못하면 다음 탭에 모듈을 청하고, 남은 탭이 없으면 불가를 알린 뒤 다음 인사에서 다시 싣는다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const b = new FakeAppPort();
    const controlA = new FakeControl();
    const controlB = new FakeControl();
    await r.attach(controlA, a);
    await r.attach(controlB, b);
    expect(controlA.got).toEqual([{ type: "need_module" }]);
    expect(controlB.got).toEqual([]);
    await r.sendControl(controlA, { type: "module_failed" });
    expect(controlB.got).toEqual([{ type: "need_module" }]);
    await r.sendControl(controlB, { type: "module_failed" });
    expect(b.got).toContainEqual({ type: "unavailable", reason: "load_failed" });
    const c = new FakeAppPort();
    const controlC = new FakeControl();
    await r.attach(controlC, c);
    expect(controlC.got).toEqual([{ type: "need_module" }]);
  });

  test("저장소를 열지 못하면 띄운 엔진을 정리하고 다음 시도에서 저장소를 다시 연다", async () => {
    const r = rig({ keys: [STORED_A], failStoreTimes: 1 });
    const a = new FakeAppPort();
    const control = new FakeControl();
    await r.attach(control, a);
    await r.sendControl(control, { type: "module", bytes: new ArrayBuffer(8) });
    expect(a.got).toContainEqual({ type: "unavailable", reason: "load_failed" });
    expect(r.disposed()).toBe(1);
    const b = new FakeAppPort();
    const controlB = new FakeControl();
    await r.attach(controlB, b);
    await r.sendControl(controlB, { type: "module", bytes: new ArrayBuffer(8) });
    await settle();
    expect(b.types()).toContain("ready");
    expect(r.storeOpens()).toBe(2);
  });

  const failReads = (store: MemoryStore, times: number) => {
    const readKeys = store.keys;
    let left = times;
    store.keys = () => {
      if (left === 0) return readKeys();
      left -= 1;
      return Promise.reject(new Error("read"));
    };
  };

  test("잠긴 뒤 다시 붙을 때 키를 읽지 못하면 빈 키 목록 대신 불가를 알리고, 다음 인사에서 다시 읽어 키를 전한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const controlA = await r.start(new FakeAppPort());
    await r.sendControl(controlA, { type: "lock" });
    failReads(r.store, 1);
    const b = new FakeAppPort();
    const c = new FakeAppPort();
    await Promise.all([r.attach(new FakeControl(), b), r.attach(new FakeControl(), c)]);
    await settle();
    for (const port of [b, c]) expect(port.got).toEqual([{ type: "unavailable", reason: "load_failed" }]);
    const d = new FakeAppPort();
    await r.attach(new FakeControl(), d);
    await settle();
    expect(d.types()).toContain("ready");
    const listings = d.got.filter((message) => message.type === "keys") as Extract<WorkerToApp, { type: "keys" }>[];
    expect(listings.map((message) => message.keys.map((key) => key.alias))).not.toContainEqual([]);
    expect(listings.at(-1)?.keys.map((key) => key.alias)).toEqual(["주"]);
    await r.sendApp(d, { type: "order", id: 6, order: signed() });
    await settle();
    expect(r.commands).toContainEqual({ type: "place_order", key: KEY_ORDER, command: PLACE });
  });

  test("엔진을 처음 띄운 뒤 키를 읽지 못해도 빈 키 목록 대신 불가를 알리고, 다음 인사에서 엔진을 다시 띄우지 않고 키를 전한다", async () => {
    const r = rig({ keys: [STORED_A] });
    failReads(r.store, 1);
    const a = new FakeAppPort();
    await r.start(a);
    await settle();
    expect(a.got).toEqual([{ type: "unavailable", reason: "load_failed" }]);
    const b = new FakeAppPort();
    await r.attach(new FakeControl(), b);
    await settle();
    expect(b.types()).toContain("ready");
    const listings = b.got.filter((message) => message.type === "keys") as Extract<WorkerToApp, { type: "keys" }>[];
    expect(listings.at(-1)?.keys.map((key) => key.alias)).toEqual(["주"]);
    expect(r.starts()).toBe(1);
  });

  test("키가 실제로 0개면 다시 붙을 때 ready와 함께 빈 키 목록을 전한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const controlA = await r.start(new FakeAppPort());
    await r.sendControl(controlA, { type: "lock" });
    r.store.storedKeys = [];
    const b = new FakeAppPort();
    await r.attach(new FakeControl(), b);
    await settle();
    expect(b.types()).toContain("ready");
    expect(b.got.slice(b.types().indexOf("ready"))).toContainEqual({ type: "keys", keys: [] });
  });

  test("F50 잠긴 사이 서버에서 풀린 주문은 다시 열 때 재생되지 않고, 모든 탭이 더 높은 장부 스냅샷으로 푼다 (불변식 d)", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const controlA = await r.start(a);
    await settle();
    r.audit.open(KEY_ORDER, PLACE);
    await r.sendApp(a, { type: "order_ledger_heard", version: r.audit.version });
    await settle();
    r.emit({ type: "order_unresolved", key: KEY_ORDER, command: PLACE } as EngineEvent);
    await flushMicrotasks();
    await r.sendControl(controlA, { type: "lock" });
    await r.audit.result({ idempotencyKey: KEY_ORDER, result: { result: "resolved", by: "probe" } });
    const b = new FakeAppPort();
    await r.attach(new FakeControl(), b);
    await settle();
    expect(b.types()).toContain("ready");
    expect(b.got.filter((message) => message.type === "order_event" && message.event.type === "order_view")).toEqual([]);
    const closed = { type: "order_event", event: { type: "order_ledger", ledger: { version: r.audit.version, open: [], claimed: [] } } };
    expect(a.got).toContainEqual(closed);
    expect(b.got).toContainEqual(closed);
    expect(r.commands).toContainEqual({ type: "sync_orders", orders: [], claimed: [], announce: true });
  });

  test("F62·F69 ready는 서버 장부 읽기를 기다리지 않는다 (불변식 e)", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    const controlA = await r.start(a);
    await settle();
    await r.sendControl(controlA, { type: "lock" });
    let release!: () => void;
    r.audit.ledgerGate = new Promise<void>((resolve) => (release = resolve));
    const b = new FakeAppPort();
    await r.attach(new FakeControl(), b);
    await settle();
    expect(b.types()).toContain("ready");
    await r.sendApp(b, { type: "order", id: 2, order: signed() });
    await settle();
    expect(r.commands).toContainEqual({ type: "place_order", key: KEY_ORDER, command: PLACE });
    release();
  });

  test("F66 엔진이 키를 읽는 사이 잠기고 바로 다시 열리면 적재는 ready를 보내지 않고, 다시 연 쪽이 키와 서버 목록을 다 읽은 뒤 모두에게 보낸다", async () => {
    const r = rig({ keys: [STORED_A] });
    const readKeys = r.store.keys;
    let control!: FakeControl;
    let reopening: Promise<void> | null = null;
    const b = new FakeAppPort();
    r.store.keys = () =>
      readKeys().then(async (keys) => {
        if (reopening === null) {
          await r.sendControl(control, { type: "lock" });
          reopening = r.attach(new FakeControl(), b);
        }
        return keys;
      });
    const a = new FakeAppPort();
    control = new FakeControl();
    await r.attach(control, a);
    await r.sendControl(control, { type: "module", bytes: new ArrayBuffer(8) });
    await reopening;
    await settle();
    for (const port of [a, b]) {
      const readyAt = port.types().indexOf("ready");
      expect(readyAt).toBeGreaterThanOrEqual(0);
      const keys = port.got.slice(readyAt).find((message) => message.type === "keys") as Extract<WorkerToApp, { type: "keys" }>;
      expect(keys.keys.map((key) => key.alias)).toEqual(["주"]);
    }
  });

  test("F70 409 응답에 실린 스냅샷을 모든 탭에 넘기고 엔진을 맞추며, 새로 붙은 탭도 그 스냅샷을 받는다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new FakeAppPort();
    await r.start(a);
    await settle();
    const revivedKey = "order-key-0000000091";
    r.audit.openUnknown(revivedKey, PLACE);
    await r.sendApp(a, { type: "order", id: 1, order: signed() });
    await settle();
    expect(a.got).toContainEqual({ type: "order_result", id: 1, key: KEY_ORDER, outcome: { status: "err", error: { code: "unknown_pending", manualActionRequired: false } } });
    expect(r.commands).toContainEqual({ type: "sync_orders", orders: [{ key: revivedKey, command: PLACE, atMs: 1_000, sendStarted: false }], claimed: [] });
    expect(r.audit.calls.filter((call) => call.path === "ledger")).toHaveLength(1);
    const late = new FakeAppPort();
    await r.attach(new FakeControl(), late);
    expect(late.got).toContainEqual({ type: "order_event", event: { type: "order_ledger", ledger: r.audit.snapshot() } });
  });

  test("B2: other_engine 판정 뒤 소유 락을 얻으면 새 앱 연결 시 로딩으로 넘어가 엔진을 띄운다", async () => {
    let owns = false;
    let grantWait!: (value: boolean) => void;
    const waited = new Promise<boolean>((resolve) => {
      grantWait = resolve;
    });
    const clock = new FakeClock();
    const store = new MemoryStore();
    store.storedKeys = [STORED_A];
    const audit = new FakeAudit();
    const service = new EngineService({
      now: () => clock.nowMs,
      epochNow: () => clock.nowMs,
      ownEngine: () => Promise.resolve(owns),
      waitEngineOwnership: () => waited,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      openStore: () => Promise.resolve(store),
      createAudit: () => audit,
      startEngine: async () => ({ command: () => {}, setBridges: () => {}, dispose: () => {} }),
    });

    const first = new FakeAppPort();
    const control1 = new FakeControl();
    await service.receiveControl(control1, { type: "attach_app", account: ACCOUNT_A, endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN }, first);
    expect(first.got).toContainEqual({ type: "unavailable", reason: "other_engine" });
    expect(control1.got).toEqual([]);

    owns = true;
    grantWait(true);
    await flushMicrotasks();

    const second = new FakeAppPort();
    const control2 = new FakeControl();
    await service.receiveControl(control2, { type: "attach_app", account: ACCOUNT_A, endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN }, second);
    expect(control2.got).toEqual([{ type: "need_module" }]);
    await service.receiveControl(control2, { type: "module", bytes: new ArrayBuffer(8) });
    await flushMicrotasks();
    expect(second.types()).toContain("ready");
  });

  test("계정이 A에서 B로 바뀌면 A 키를 제거하고 A 포트를 분리하며 데스크 상태를 초기화한 뒤 B 저장소만 읽는다", async () => {
    const storeA = new MemoryStore();
    storeA.storedKeys = [STORED_A];
    const storeB = new MemoryStore();
    storeB.storedKeys = [STORED_B];
    storeB.disabled = [await idOf(STORED_B)];

    const r = rig({
      storesByAccount: new Map([
        [ACCOUNT_A, storeA],
        [ACCOUNT_B, storeB],
      ]),
    });

    const portA = new FakeAppPort();
    await r.start(portA, { account: ACCOUNT_A });
    await settle();

    r.audit.openUnknown(KEY_ORDER, PLACE);
    await r.sendApp(portA, { type: "order_ledger_heard", version: r.audit.version });
    await settle();
    expect(portA.got.some((msg) => msg.type === "order_event" && msg.event.type === "order_ledger")).toBe(true);

    const idA = await idOf(STORED_A);
    const idB = await idOf(STORED_B);
    r.commands.length = 0;
    const portACountBeforeSwitch = portA.got.length;

    const portB = new FakeAppPort();
    await r.attach(new FakeControl(), portB, { account: ACCOUNT_B });
    await settle();

    expect(r.commands).toContainEqual({ type: "remove_key", id: idA });
    expect(r.commands).toContainEqual({ type: "set_key_disabled", id: idB, disabled: true });
    expect(r.commands).toContainEqual({ type: "add_key", id: idB, key: STORED_B });

    const portAAfterSwitch = portA.got.slice(portACountBeforeSwitch);
    expect(portAAfterSwitch).toEqual([{ type: "locked" }]);

    const readyAtB = portB.types().indexOf("ready");
    expect(readyAtB).toBeGreaterThanOrEqual(0);
    const replayedB = portB.got.slice(readyAtB).find((msg) => msg.type === "keys") as Extract<WorkerToApp, { type: "keys" }>;
    expect(replayedB.keys).toEqual([{ id: idB, broker: "kiwoom", alias: "보조", disabled: true }]);

    const portALenAfterSwitch = portA.got.length;
    await r.vaultSignal({ type: "changed", reason: "key_saved", account: ACCOUNT_B });
    expect(portA.got.length).toBe(portALenAfterSwitch);
  });

  test("account null 또는 다른 계정의 changed 방송이 오면 즉시 잠그고 포트를 분리한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const portA = new FakeAppPort();
    await r.start(portA, { account: ACCOUNT_A });
    await settle();
    const idA = await idOf(STORED_A);
    r.commands.length = 0;

    await r.vaultSignal({ type: "account", account: null });
    expect(r.commands).toContainEqual({ type: "remove_key", id: idA });
    expect(portA.got.at(-1)).toEqual({ type: "locked" });

    const lenAfterNull = portA.got.length;
    await r.sendApp(portA, { type: "order", id: 9, order: signed() });
    expect(portA.got.length).toBe(lenAfterNull);

    const portA2 = new FakeAppPort();
    await r.attach(new FakeControl(), portA2, { account: ACCOUNT_A });
    await settle();
    await r.vaultSignal({ type: "changed", reason: "key_saved", account: ACCOUNT_B });
    expect(portA2.got.at(-1)).toEqual({ type: "locked" });
  });

  test("계정 전환 뒤 이전 계정 주문의 지연 WASM 결과는 감사 보고나 새 계정 방송 없이 무시된다", async () => {
    const storeA = new MemoryStore();
    storeA.storedKeys = [STORED_A];
    const storeB = new MemoryStore();
    storeB.storedKeys = [STORED_B];
    const r = rig({
      storesByAccount: new Map([
        [ACCOUNT_A, storeA],
        [ACCOUNT_B, storeB],
      ]),
    });

    const portA = new FakeAppPort();
    await r.start(portA, { account: ACCOUNT_A });
    await r.sendApp(portA, { type: "order", id: 1, order: signed(KEY_ORDER) });
    await settle();

    r.commands.length = 0;
    const resultsBefore = r.audit.results.length;

    const portB = new FakeAppPort();
    await r.attach(new FakeControl(), portB, { account: ACCOUNT_B });
    await settle();

    expect(r.commands).toContainEqual({ type: "sync_orders", orders: [], claimed: [], announce: false });
    const portBEventsBefore = portB.got.length;

    r.emit({ type: "order_result", key: KEY_ORDER, outcome: accepted("0009999") } as EngineEvent);
    r.emit({ type: "order_resolved", key: KEY_ORDER, orderNo: "0009999", by: "probe" } as EngineEvent);
    await flushMicrotasks();

    expect(r.audit.results.length).toBe(resultsBefore);
    expect(portB.got.slice(portBEventsBefore)).toEqual([]);
  });
});
