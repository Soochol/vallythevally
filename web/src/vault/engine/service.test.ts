import { describe, expect, test } from "vitest";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpenList } from "../../api/generated/contract/OrderIntentOpenList";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import { toBase64url } from "../bytes";
import { keyFingerprint, type StoredKey } from "../store";
import type { IntentAnswer, JournalRecord, OrderAudit, OrderSwitchState } from "./orders";
import type { PageToWorker, WorkerToPage } from "./portProtocol";
import { EngineService, type RunningEngine, type WorkerStore } from "./service";
import { FakeClock } from "./testkit";
import type { EngineCommandWire, EngineEvent } from "./types";

const ENDPOINTS = { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" };
const AUDIT_ORIGIN = "https://app.synthetic.test";
const STORED_A: StoredKey = { broker: "kiwoom", label: "주", appKey: "SYNTH-APPKEY-A", appSecret: "SYNTH-SECRET-A" };
const STORED_B: StoredKey = { broker: "kiwoom", label: "보조", appKey: "SYNTH-APPKEY-B", appSecret: "SYNTH-SECRET-B" };
const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const PLACE: OrderCommand = { type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70_000 }, quantity: 3 };
const KEY_ORDER = "order-key-0000000001";
const signed = (key = KEY_ORDER): SignedOrder => ({ deviceKey: "D".repeat(43), command: PLACE, idempotencyKey: key, signedAtMs: 1_700_000_000_000, signature: "S".repeat(86) });
const signedSwitch = (enabled: boolean): SignedOrderSwitch => ({ deviceKey: "D".repeat(43), enabled, signedAtMs: 10, signature: "S".repeat(86) });
const accepted = (orderNo: string): GatewayOutcome => ({ status: "ok", reply: { type: "order_accepted", orderNo, duplicate: false } });

const idOf = async (key: StoredKey) => toBase64url(await keyFingerprint(key));

class Port {
  readonly got: WorkerToPage[] = [];
  postMessage(message: WorkerToPage): void {
    this.got.push(message);
  }
  types(): string[] {
    return this.got.map((message) => message.type);
  }
}

class MemoryStore implements WorkerStore {
  storedKeys: StoredKey[] = [];
  disabled: string[] = [];
  journal: JournalRecord[] = [];
  switchState: OrderSwitchState | null = null;
  keys = () => Promise.resolve([...this.storedKeys]);
  engineDisabledKeys = () => Promise.resolve([...this.disabled]);
  saveEngineDisabledKeys = (fingerprints: readonly string[]) => {
    this.disabled = [...fingerprints];
    return Promise.resolve();
  };
  orderJournal = () => Promise.resolve([...this.journal]);
  saveOrderJournal = (records: readonly JournalRecord[]) => {
    this.journal = [...records];
    return Promise.resolve();
  };
  engineOrderSwitch = () => Promise.resolve(this.switchState);
  saveEngineOrderSwitch = (state: OrderSwitchState) => {
    this.switchState = state;
    return Promise.resolve();
  };
}

class FakeAudit implements OrderAudit {
  readonly intents: string[] = [];
  readonly results: { key: string; result: unknown }[] = [];
  readonly switches: boolean[] = [];
  intentAnswer: IntentAnswer = { ok: true, state: "recorded" };
  resultOk = true;
  open: OrderIntentOpenList | null = { orders: [], claimed: [] };
  intent = (req: Parameters<OrderAudit["intent"]>[0]) => {
    this.intents.push(req.order.idempotencyKey);
    return Promise.resolve(this.intentAnswer);
  };
  result = (req: Parameters<OrderAudit["result"]>[0]) => {
    this.results.push({ key: req.idempotencyKey, result: req.result });
    return Promise.resolve(this.resultOk);
  };
  switchChanged = (sw: SignedOrderSwitch) => {
    this.switches.push(sw.enabled);
    return Promise.resolve(true);
  };
  unresolved = () => Promise.resolve(this.open);
}

function rig(options: { owns?: boolean; failLoad?: boolean; keys?: StoredKey[]; disabled?: string[]; switchOn?: boolean } = {}) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  store.storedKeys = [...(options.keys ?? [])];
  store.disabled = [...(options.disabled ?? [])];
  if (options.switchOn) store.switchState = { enabled: true, signedAtMs: 5 };
  const audit = new FakeAudit();
  const commands: EngineCommandWire[] = [];
  let onEvent: (event: EngineEvent) => void = () => undefined;
  let starts = 0;
  let triggerVaultChange: () => void = () => undefined;
  const tabWatchers = new Map<string, { onGone: () => void; cancelled: boolean }>();
  const service = new EngineService({
    now: () => clock.nowMs,
    ownEngine: () => Promise.resolve(options.owns ?? true),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    openStore: () => Promise.resolve(store),
    createAudit: () => audit,
    watchTab: (lockName, onGone) => {
      const entry = { onGone, cancelled: false };
      tabWatchers.set(lockName, entry);
      return () => {
        entry.cancelled = true;
      };
    },
    onVaultChange: (reload) => {
      triggerVaultChange = reload;
      return () => undefined;
    },
    startEngine: (_bytes, endpoints, handler) => {
      starts += 1;
      expect(endpoints).toEqual(ENDPOINTS);
      onEvent = handler;
      if (options.failLoad) return Promise.reject(new Error("bad module"));
      const engine: RunningEngine = { command: (command) => commands.push(command), dispose: () => undefined };
      return Promise.resolve(engine);
    },
  });
  const send = (port: Port, message: PageToWorker) => service.receive(port, message);
  const start = async (port: Port, extra: { claimFirst?: boolean; tabLock?: string } = {}) => {
    await send(port, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN, ...extra });
    await send(port, { type: "module", bytes: new ArrayBuffer(8) });
    await flushMicrotasks();
  };
  return {
    service,
    clock,
    store,
    audit,
    commands,
    send,
    start,
    emit: (event: EngineEvent) => onEvent(event),
    starts: () => starts,
    vaultChanged: async () => {
      triggerVaultChange();
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
    releaseTab: (lockName: string) => {
      const entry = tabWatchers.get(lockName);
      if (entry && !entry.cancelled) entry.onGone();
    },
    tabWatchers,
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

describe("엔진 서비스: 워커 단일 소유", () => {
  test("탭 A가 주문한 뒤 닫혀도 워커가 결과를 감사에 보고하고 탭 B에 방송한다", async () => {
    const r = rig({ keys: [STORED_A], switchOn: true });
    const a = new Port();
    const b = new Port();
    await r.start(a, { tabLock: "tikk-engine-tab:a" });
    await r.send(b, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN, tabLock: "tikk-engine-tab:b" });
    await r.send(a, { type: "order", id: 1, order: signed() });
    await r.send(a, { type: "bye" });
    r.emit({ type: "order_result", key: KEY_ORDER, outcome: accepted("0000999") } as EngineEvent);
    await flushMicrotasks();
    expect(r.audit.results).toEqual([{ key: KEY_ORDER, result: { result: "accepted", orderNo: "0000999" } }]);
    expect(b.got).toContainEqual({ type: "order_event", event: { type: "order_result", key: KEY_ORDER, outcome: accepted("0000999") } });
    expect(a.got.filter((message) => message.type === "order_result")).toEqual([]);
  });

  test("한 탭이 잠그면 모든 포트에 locked를 알리고 진행 중 주문과 조회를 즉시 끝내며 settled 보고는 지우지 않는다", async () => {
    const r = rig({ keys: [STORED_A], switchOn: true });
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    await r.send(a, { type: "order", id: 10, order: signed() });
    await r.send(b, { type: "query", id: 11, target: TARGET, query: { type: "balance" } });
    await r.send(b, { type: "lock" });
    expect(a.got).toContainEqual({ type: "locked" });
    expect(b.got).toContainEqual({ type: "locked" });
    expect(a.got).toContainEqual({ type: "order_result", id: 10, key: KEY_ORDER, outcome: { status: "err", error: { code: "unknown", manualActionRequired: true } } });
    expect(b.got).toContainEqual({ type: "query_result", id: 11, outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } });
    expect(r.store.journal[0]?.state).toBe("sent");
    await r.send(a, { type: "order", id: 12, order: signed("order-key-0000000002") });
    expect(a.got).toContainEqual({ type: "order_result", id: 12, key: "order-key-0000000002", outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } });
  });

  test("늦게 온 접수도 워커가 감사에 보고하고 모든 포트에 방송한다", async () => {
    const r = rig({ keys: [STORED_A], switchOn: true });
    const a = new Port();
    await r.start(a);
    await r.send(a, { type: "order", id: 1, order: signed() });
    r.clock.advance(45_000);
    r.emit({ type: "order_result", key: KEY_ORDER, outcome: accepted("0000555") } as EngineEvent);
    await flushMicrotasks();
    expect(a.got).toContainEqual({ type: "order_event", event: { type: "order_result", key: KEY_ORDER, outcome: accepted("0000555") } });
    expect(r.audit.results).toEqual([{ key: KEY_ORDER, result: { result: "accepted", orderNo: "0000555" } }]);
  });

  test("탭 생존 잠금이 풀리면 그 포트를 내리고 그 탭만 원하던 종목을 빼며, 저장소 키는 유지한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new Port();
    const b = new Port();
    await r.start(a, { tabLock: "tikk-engine-tab:a" });
    await r.send(b, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN, tabLock: "tikk-engine-tab:b" });
    await r.send(a, { type: "command", command: { type: "want_symbols", symbols: ["005930", "000660"] } });
    await r.send(b, { type: "command", command: { type: "want_symbols", symbols: ["000660"] } });
    r.commands.length = 0;
    r.releaseTab("tikk-engine-tab:a");
    expect(r.commands).toEqual([{ type: "want_symbols", symbols: ["000660"] }]);
    expect(r.commands.filter((command) => command.type === "remove_key")).toEqual([]);
  });

  test("워커는 금고 저장소에서 키를 직접 읽고, 바뀜 알림이 오면 다시 읽어 모든 포트에 방송한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    expect(r.commands.filter((command) => command.type === "add_key")).toHaveLength(1);
    r.store.storedKeys = [STORED_A, STORED_B];
    await r.vaultChanged();
    const lastA = a.got.filter((message) => message.type === "keys").at(-1) as Extract<WorkerToPage, { type: "keys" }>;
    const lastB = b.got.filter((message) => message.type === "keys").at(-1) as Extract<WorkerToPage, { type: "keys" }>;
    expect(lastA.keys.map((key) => key.alias)).toEqual(["주", "보조"]);
    expect(lastB.keys.map((key) => key.alias)).toEqual(["주", "보조"]);
  });

  test("set_key_disabled는 워커가 저장소에 쓰고 엔진과 모든 포트에 반영한다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new Port();
    await r.start(a);
    const id = await idOf(STORED_A);
    r.commands.length = 0;
    await r.send(a, { type: "command", command: { type: "set_key_disabled", id, disabled: true } });
    expect(r.store.disabled).toEqual([id]);
    expect(r.commands).toEqual([{ type: "set_key_disabled", id, disabled: true }]);
    const lastKeys = a.got.filter((message) => message.type === "keys").at(-1) as Extract<WorkerToPage, { type: "keys" }>;
    expect(lastKeys.keys[0]?.disabled).toBe(true);
  });

  test("첫 인사에는 모듈을 요구하고, 둘째 탭은 모듈 없이 준비·키·스위치·수동 대상을 되풀이받는다", async () => {
    const r = rig({ keys: [STORED_A], switchOn: true });
    const first = new Port();
    await r.start(first);
    expect(first.types().slice(0, 3)).toEqual(["need_module", "ready", "keys"]);
    r.emit({ type: "order_manual", key: KEY_ORDER } as EngineEvent);
    const second = new Port();
    await r.send(second, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    expect(second.types().slice(0, 2)).toEqual(["ready", "keys"]);
    expect(second.got).toContainEqual({ type: "order_event", event: { type: "order_switch", enabled: true } });
    expect(second.got).toContainEqual({ type: "order_event", event: { type: "order_manual", key: KEY_ORDER } });
    expect(r.starts()).toBe(1);
  });

  test("다른 엔진이 락을 쥐고 있으면 불가 사유를 알리고, 모듈을 못 읽으면 다음 인사에 다시 시도한다", async () => {
    const blocked = rig({ owns: false });
    const p1 = new Port();
    await blocked.send(p1, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    expect(p1.got).toEqual([{ type: "unavailable", reason: "other_engine" }]);
    expect(blocked.starts()).toBe(0);

    const broken = rig({ failLoad: true });
    const p2 = new Port();
    await broken.start(p2);
    expect(p2.got.at(-1)).toEqual({ type: "unavailable", reason: "load_failed" });
    await broken.send(p2, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    expect(p2.types().filter((type) => type === "need_module")).toHaveLength(2);
  });

  test("시세는 16ms 묶음으로 모든 탭에 보내고, 같은 종목의 호가는 마지막 것만 남긴다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    const id = await idOf(STORED_A);
    const book = (atMs: number) => ({ type: "book", symbol: "005930", venue: "combined", state: { atMs, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } });
    const trade = (atMs: number) => ({ type: "trades", symbol: "005930", venue: "combined", prints: [{ atMs, price: 70_000, quantity: 1, side: "buy", venue: "krx" }] });
    r.emit({ type: "market", key: id, data: [book(1), trade(1)] } as unknown as EngineEvent);
    r.emit({ type: "market", key: id, data: [book(2), trade(2)] } as unknown as EngineEvent);
    expect(a.types()).not.toContain("market");
    r.clock.advance(16);
    const market = a.got.find((message) => message.type === "market") as unknown as { data: { type: string; state?: { atMs: number } }[] };
    expect(market.data.map((item) => (item.type === "book" ? `book${item.state!.atMs}` : item.type))).toEqual(["trades", "book2", "trades"]);
    expect(b.got.filter((message) => message.type === "market")).toHaveLength(1);
  });

  test("claimFirst 인사 뒤의 키는 꺼진 채 들어가고 key_owner로 풀리며, 잠그면 다시 꺼진 채로 돌아간다", async () => {
    const r = rig({ keys: [STORED_A] });
    const port = new Port();
    const id = await idOf(STORED_A);
    await r.start(port, { claimFirst: true });
    expect(r.commands.slice(0, 2)).toEqual([
      { type: "set_key_disabled", id, disabled: true },
      { type: "add_key", id, key: STORED_A },
    ]);
    r.commands.length = 0;
    await r.send(port, { type: "command", command: { type: "key_owner", id, owned: false } });
    expect(r.commands).toEqual([{ type: "key_in_use_elsewhere", id }]);
    r.commands.length = 0;
    await r.send(port, { type: "command", command: { type: "key_owner", id, owned: true } });
    expect(r.commands).toEqual([{ type: "set_key_disabled", id, disabled: false }, { type: "retry_key", id }]);
    await r.send(port, { type: "lock" });
    r.commands.length = 0;
    await r.send(port, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN, claimFirst: true });
    expect(r.commands.slice(0, 2)).toEqual([
      { type: "set_key_disabled", id, disabled: true },
      { type: "add_key", id, key: STORED_A },
    ]);
  });

  test("스위치·조회 명령이 워커에서 처리되고 계좌 조회 답은 물은 포트에만 간다", async () => {
    const r = rig({ keys: [STORED_A] });
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    await r.send(a, { type: "order_switch", id: 1, signed: signedSwitch(true) });
    expect(a.got).toContainEqual({ type: "done", id: 1 });
    await r.send(a, { type: "query", id: 2, target: TARGET, query: { type: "balance" } });
    const queryWire = r.commands.find((command) => command.type === "query_account") as Extract<EngineCommandWire, { type: "query_account" }>;
    r.emit({ type: "account_query_result", request: queryWire.request, outcome: { status: "ok", reply: { type: "done" } } } as EngineEvent);
    expect(a.got).toContainEqual({ type: "query_result", id: 2, outcome: { status: "ok", reply: { type: "done" } } });
    expect(b.got.filter((message) => message.type === "query_result")).toEqual([]);
  });

  test("늦게 온 탭에는 지금까지 받은 자리를 모아 한 번에 되풀이한다", async () => {
    const r = rig({ keys: [STORED_A, STORED_B] });
    const a = new Port();
    await r.start(a);
    const idA = await idOf(STORED_A);
    const idB = await idOf(STORED_B);
    const seats = (subscribe: [string, string][], release: [string, string][], overflow: string[]) => ({ type: "seats", subscribe, release, overflow, pool: { type: "running" } }) as EngineEvent;
    r.emit(seats([["005930", idA], ["000660", idB]], [], []));
    r.emit(seats([["035420", idA]], [["000660", idB]], ["068270"]));
    const late = new Port();
    await r.send(late, { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN });
    const replayed = late.got.filter((message) => message.type === "event").map((message) => (message as { event: unknown }).event);
    expect(replayed).toEqual([{ type: "seats", subscribe: [["005930", idA], ["035420", idA]], release: [], overflow: ["068270"], pool: { type: "running" } }]);
  });
});
