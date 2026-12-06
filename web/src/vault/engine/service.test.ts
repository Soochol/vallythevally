import { describe, expect, test } from "vitest";
import type { PageToWorker, WorkerKey, WorkerToPage } from "./portProtocol";
import { EngineService, type RunningEngine } from "./service";
import { FakeClock } from "./testkit";
import type { EngineCommandWire, EngineEvent } from "./types";

const ENDPOINTS = { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" };
const KEY_A = "A".repeat(43);
const KEY_B = "B".repeat(43);

function workerKey(id: string, disabled = false): WorkerKey {
  return { id, key: { broker: "kiwoom", label: id.slice(0, 1), appKey: `SYNTH-APPKEY-${id.slice(0, 1)}`, appSecret: "SYNTH-SECRET" }, disabled };
}

class Port {
  readonly got: WorkerToPage[] = [];
  postMessage(message: WorkerToPage): void {
    this.got.push(message);
  }
  types(): string[] {
    return this.got.map((message) => message.type);
  }
}

function rig(options: { owns?: boolean; failLoad?: boolean } = {}) {
  const clock = new FakeClock();
  const commands: EngineCommandWire[] = [];
  let onEvent: (event: EngineEvent) => void = () => undefined;
  let starts = 0;
  let disposed = false;
  const service = new EngineService({
    ownEngine: () => Promise.resolve(options.owns ?? true),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    startEngine: (_bytes, endpoints, handler) => {
      starts += 1;
      expect(endpoints).toEqual(ENDPOINTS);
      onEvent = handler;
      if (options.failLoad) return Promise.reject(new Error("bad module"));
      const engine: RunningEngine = { command: (command) => commands.push(command), dispose: () => { disposed = true; } };
      return Promise.resolve(engine);
    },
  });
  const send = (port: Port, message: PageToWorker) => service.receive(port, message);
  const start = async (port: Port) => {
    await send(port, { type: "hello", endpoints: ENDPOINTS });
    await send(port, { type: "module", bytes: new ArrayBuffer(8) });
  };
  return { service, clock, commands, send, start, emit: (event: EngineEvent) => onEvent(event), starts: () => starts, disposed: () => disposed };
}

describe("엔진 서비스 주문 길", () => {
  test("주문 명령은 실행 중인 엔진에만 가고, 주문 사건은 모든 포트에 알리되 나중 포트에 되풀이하지 않는다", async () => {
    const r = rig();
    const a = new Port();
    const b = new Port();
    await r.send(a, { type: "order", command: { type: "set_order_switch", enabled: true, signedAtMs: 1 } });
    expect(r.commands).toEqual([]);
    await r.start(a);
    await r.send(a, { type: "order", command: { type: "set_order_switch", enabled: true, signedAtMs: 2 } });
    expect(r.commands).toEqual([{ type: "set_order_switch", enabled: true, signedAtMs: 2 }]);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS });
    r.emit({ type: "order_unresolved", key: "order-key-0000000001" } as EngineEvent);
    r.emit({ type: "order_result", key: "order-key-0000000001", outcome: { status: "err", error: { code: "unknown", manualActionRequired: true } } } as EngineEvent);
    expect(a.got.filter((message) => message.type === "order_event").map((message) => (message as { event: { type: string } }).event.type)).toEqual(["order_unresolved", "order_result"]);
    expect(b.got.filter((message) => message.type === "order_event")).toHaveLength(2);
    const late = new Port();
    await r.send(late, { type: "hello", endpoints: ENDPOINTS });
    expect(late.types()).toEqual(["ready"]);
  });

  test("수동으로 넘긴 주문은 늦게 들어온 창에 다시 알리고 확정되면 더는 알리지 않는다", async () => {
    const r = rig();
    const a = new Port();
    await r.start(a);
    r.emit({ type: "order_unresolved", key: "order-key-0000000001" } as EngineEvent);
    r.emit({ type: "order_manual", key: "order-key-0000000001" } as EngineEvent);
    const late = new Port();
    await r.send(late, { type: "hello", endpoints: ENDPOINTS });
    expect(late.got.filter((message) => message.type === "order_event")).toEqual([{ type: "order_event", event: { type: "order_manual", key: "order-key-0000000001" } }]);
    r.emit({ type: "order_resolved", key: "order-key-0000000001", orderNo: null, by: "user" } as EngineEvent);
    const later = new Port();
    await r.send(later, { type: "hello", endpoints: ENDPOINTS });
    expect(later.got.filter((message) => message.type === "order_event")).toEqual([]);
  });

  test("계좌 사건은 주문 사건으로 모든 포트에 알린다", async () => {
    const r = rig();
    const a = new Port();
    await r.start(a);
    r.emit({ type: "account", target: { broker: "kiwoom", brokerAccount: "5000000100" }, update: { type: "order_changed", orderNo: "0000123", filledQuantity: 3 } } as EngineEvent);
    expect(a.got.filter((message) => message.type === "order_event")).toEqual([{ type: "order_event", event: { type: "account", target: { broker: "kiwoom", brokerAccount: "5000000100" }, update: { type: "order_changed", orderNo: "0000123", filledQuantity: 3 } } }]);
  });

  test("키의 계좌 알림은 나중에 온 포트에도 되풀이하고, 잠그면 지운다", async () => {
    const r = rig();
    const a = new Port();
    await r.start(a);
    r.emit({ type: "key_account", key: KEY_A, account: "5000000100" } as EngineEvent);
    const late = new Port();
    await r.send(late, { type: "hello", endpoints: ENDPOINTS });
    expect(late.got.filter((message) => message.type === "event")).toEqual([{ type: "event", event: { type: "key_account", key: KEY_A, account: "5000000100" } }]);
    await r.send(a, { type: "lock" });
    const after = new Port();
    await r.send(after, { type: "hello", endpoints: ENDPOINTS });
    expect(after.got.filter((message) => message.type === "event")).toEqual([]);
  });

  test("잠긴 뒤에는 주문 명령을 엔진에 넣지 않는다", async () => {
    const r = rig();
    const a = new Port();
    await r.start(a);
    await r.send(a, { type: "lock" });
    await r.send(a, { type: "order", command: { type: "resolve_order", key: "order-key-0000000001", orderNo: null } });
    expect(r.commands.filter((command) => command.type === "resolve_order")).toEqual([]);
  });
});

describe("엔진 서비스(워커 안)", () => {
  test("첫 인사에는 모듈을 요구하고, 모듈을 받으면 준비됐다고 알린다. 둘째 탭은 모듈을 다시 요구하지 않는다", async () => {
    const r = rig();
    const first = new Port();
    const second = new Port();
    await r.start(first);
    expect(first.types()).toEqual(["need_module", "ready"]);
    await r.send(second, { type: "hello", endpoints: ENDPOINTS });
    expect(second.types()).toEqual(["ready"]);
    expect(r.starts()).toBe(1);
  });

  test("다른 엔진이 락을 쥐고 있으면 불가 사유를 알리고 엔진을 띄우지 않는다", async () => {
    const r = rig({ owns: false });
    const port = new Port();
    await r.send(port, { type: "hello", endpoints: ENDPOINTS });
    expect(port.got).toEqual([{ type: "unavailable", reason: "other_engine" }]);
    expect(r.starts()).toBe(0);
  });

  test("모듈을 못 읽으면 load_failed를 알리고, 다음 인사에 다시 시도한다", async () => {
    const r = rig({ failLoad: true });
    const port = new Port();
    await r.start(port);
    expect(port.got.at(-1)).toEqual({ type: "unavailable", reason: "load_failed" });
    await r.send(port, { type: "hello", endpoints: ENDPOINTS });
    expect(port.types().filter((type) => type === "need_module")).toHaveLength(2);
  });

  test("키는 set_key_disabled를 먼저 보낸 뒤 add_key하고, 같은 키를 두 탭이 가져도 한 번만 넣는다", async () => {
    const r = rig();
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(a, { type: "keys", keys: [workerKey(KEY_A), workerKey(KEY_B, true)] });
    await r.send(b, { type: "hello", endpoints: ENDPOINTS });
    await r.send(b, { type: "keys", keys: [workerKey(KEY_A)] });
    expect(r.commands.map((command) => command.type + (command.type === "add_key" || command.type === "set_key_disabled" ? `:${command.id.slice(0, 1)}` : ""))).toEqual([
      "set_key_disabled:A",
      "add_key:A",
      "set_key_disabled:B",
      "add_key:B",
    ]);
    expect(r.commands.filter((command) => command.type === "set_key_disabled").map((command) => (command as { disabled: boolean }).disabled)).toEqual([false, true]);
  });

  test("탭이 떠나면 그 탭만 쥐던 키를 빼고, 다른 탭이 쥔 키는 남긴다", async () => {
    const r = rig();
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS });
    await r.send(a, { type: "keys", keys: [workerKey(KEY_A), workerKey(KEY_B)] });
    await r.send(b, { type: "keys", keys: [workerKey(KEY_A)] });
    r.commands.length = 0;
    await r.send(a, { type: "bye" });
    expect(r.commands).toEqual([{ type: "remove_key", id: KEY_B }]);
    await r.send(b, { type: "bye" });
    expect(r.commands).toEqual([{ type: "remove_key", id: KEY_B }, { type: "remove_key", id: KEY_A }]);
  });

  test("이 기기에서 쓰지 않기로 바뀐 키는 set_key_disabled만 보낸다", async () => {
    const r = rig();
    const port = new Port();
    await r.start(port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    r.commands.length = 0;
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A, true)] });
    expect(r.commands).toEqual([{ type: "set_key_disabled", id: KEY_A, disabled: true }]);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A, true)] });
    expect(r.commands).toHaveLength(1);
  });

  test("원하는 종목은 탭들의 합집합을 중복 없이 한 번에 넣고, 바뀔 때만 다시 보낸다", async () => {
    const r = rig();
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS });
    r.commands.length = 0;
    await r.send(a, { type: "command", command: { type: "want_symbols", symbols: ["005930", "000660"] } });
    await r.send(b, { type: "command", command: { type: "want_symbols", symbols: ["000660", "035420"] } });
    await r.send(b, { type: "command", command: { type: "want_symbols", symbols: ["000660", "035420"] } });
    expect(r.commands).toEqual([
      { type: "want_symbols", symbols: ["005930", "000660"] },
      { type: "want_symbols", symbols: ["005930", "000660", "035420"] },
    ]);
  });

  test("다른 기기 사용·재시도·재연결 명령은 엔진에 그대로 전달한다", async () => {
    const r = rig();
    const port = new Port();
    await r.start(port);
    r.commands.length = 0;
    await r.send(port, { type: "command", command: { type: "key_in_use_elsewhere", id: KEY_A } });
    await r.send(port, { type: "command", command: { type: "retry_key", id: KEY_A } });
    await r.send(port, { type: "command", command: { type: "reconnect" } });
    expect(r.commands).toEqual([{ type: "key_in_use_elsewhere", id: KEY_A }, { type: "retry_key", id: KEY_A }, { type: "reconnect" }]);
  });

  test("엔진 이벤트는 키·자리·세션만 탭에 알리고, 늦게 온 탭에는 마지막 상태를 다시 보낸다", async () => {
    const r = rig();
    const a = new Port();
    await r.start(a);
    r.emit({ type: "key", key: KEY_A, view: { type: "ready" } } as EngineEvent);
    r.emit({ type: "account", target: "x" } as unknown as EngineEvent);
    r.emit({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 5 } } as EngineEvent);
    r.emit({ type: "key", key: KEY_A, view: { type: "blocked", reason: "token_rejected", sinceMs: 9 } } as EngineEvent);
    expect(a.got.filter((message) => message.type === "event").map((message) => (message as { event: { type: string } }).event.type)).toEqual(["key", "seats", "key"]);
    const late = new Port();
    await r.send(late, { type: "hello", endpoints: ENDPOINTS });
    expect(late.got.map((message) => (message.type === "event" ? message.event.type : message.type))).toEqual(["ready", "key", "seats"]);
    expect((late.got[1] as { event: { view: { type: string } } }).event.view.type).toBe("blocked");
  });

  test("시세는 16ms 묶음으로 모든 탭에 보내고, 같은 종목의 호가는 마지막 것만 남긴다", async () => {
    const r = rig();
    const a = new Port();
    const b = new Port();
    await r.start(a);
    await r.send(b, { type: "hello", endpoints: ENDPOINTS });
    const book = (atMs: number) => ({ type: "book", symbol: "005930", venue: "combined", state: { atMs, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } });
    const trade = (atMs: number) => ({ type: "trades", symbol: "005930", venue: "combined", prints: [{ atMs, price: 70_000, quantity: 1, side: "buy", venue: "krx" }] });
    r.emit({ type: "market", key: KEY_A, data: [book(1), trade(1)] } as unknown as EngineEvent);
    r.emit({ type: "market", key: KEY_A, data: [book(2), trade(2)] } as unknown as EngineEvent);
    expect(a.types()).not.toContain("market");
    r.clock.advance(15);
    expect(a.types()).not.toContain("market");
    r.clock.advance(1);
    const market = a.got.find((message) => message.type === "market") as unknown as { data: { type: string; state?: { atMs: number } }[] };
    expect(market.data.map((item) => (item.type === "book" ? `book${item.state!.atMs}` : item.type))).toEqual(["trades", "book2", "trades"]);
    expect(b.got.filter((message) => message.type === "market")).toHaveLength(1);
  });

  test("잠금하면 모든 키를 빼고, 잠금 뒤 키 동기화는 다음 인사까지 무시한다", async () => {
    const r = rig();
    const port = new Port();
    await r.start(port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A), workerKey(KEY_B)] });
    r.commands.length = 0;
    await r.send(port, { type: "lock" });
    expect(r.commands).toEqual([{ type: "remove_key", id: KEY_A }, { type: "remove_key", id: KEY_B }]);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    expect(r.commands).toHaveLength(2);
    await r.send(port, { type: "hello", endpoints: ENDPOINTS });
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    expect(r.commands.at(-1)).toEqual({ type: "add_key", id: KEY_A, key: workerKey(KEY_A).key });
  });
});


describe("엔진 서비스 claim 먼저 문", () => {
  const claimStart = async (r: ReturnType<typeof rig>, port: Port) => {
    await r.send(port, { type: "hello", endpoints: ENDPOINTS, claimFirst: true });
    await r.send(port, { type: "module", bytes: new ArrayBuffer(8) });
  };
  const summary = (r: ReturnType<typeof rig>) => r.commands.map((command) => (command.type === "set_key_disabled" ? `disabled:${command.disabled}` : command.type));

  test("claimFirst 인사 뒤의 키는 add_key 전에 꺼진 채로 들어간다", async () => {
    const r = rig();
    const port = new Port();
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    expect(summary(r)).toEqual(["disabled:true", "add_key"]);
  });

  test("key_owner owned가 오면 꺼짐이 풀린다", async () => {
    const r = rig();
    const port = new Port();
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    r.commands.length = 0;
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: true } });
    expect(r.commands).toEqual([{ type: "set_key_disabled", id: KEY_A, disabled: false }]);
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: true } });
    expect(r.commands).toHaveLength(1);
  });

  test("key_owner owned:false이면 key_in_use_elsewhere를 한 번 보내고 꺼진 채로 둔다", async () => {
    const r = rig();
    const port = new Port();
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    r.commands.length = 0;
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: false } });
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: false } });
    expect(r.commands).toEqual([{ type: "key_in_use_elsewhere", id: KEY_A }]);
  });

  test("owned:false가 키보다 먼저 와도 키를 넣은 뒤 key_in_use_elsewhere를 보낸다", async () => {
    const r = rig();
    const port = new Port();
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: false } });
    await claimStart(r, port);
    expect(summary(r)).toEqual(["disabled:true", "add_key", "key_in_use_elsewhere"]);
  });

  test("다른 곳이 주인이던 키가 주인이 되면 꺼짐을 풀고 다시 시도한다", async () => {
    const r = rig();
    const port = new Port();
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: false } });
    r.commands.length = 0;
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: true } });
    expect(r.commands).toEqual([{ type: "set_key_disabled", id: KEY_A, disabled: false }, { type: "retry_key", id: KEY_A }]);
  });

  test("저장된 쓰지 않기 키는 주인이어도 꺼져 있다", async () => {
    const r = rig();
    const port = new Port();
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A, true)] });
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: true } });
    expect(summary(r)).toEqual(["disabled:true", "add_key"]);
  });

  test("잠그면 주인 상태가 사라져 다음에 들어오는 같은 키도 꺼진 채 들어간다", async () => {
    const r = rig();
    const port = new Port();
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: true } });
    await r.send(port, { type: "lock" });
    r.commands.length = 0;
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    expect(summary(r)).toEqual(["disabled:true", "add_key"]);
  });

  test("목록에서 빠졌다 다시 들어온 키는 다시 주인이 아니다", async () => {
    const r = rig();
    const port = new Port();
    await claimStart(r, port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    await r.send(port, { type: "command", command: { type: "key_owner", id: KEY_A, owned: true } });
    await r.send(port, { type: "keys", keys: [] });
    r.commands.length = 0;
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    expect(summary(r)).toEqual(["disabled:true", "add_key"]);
  });

  test("claimFirst 없는 인사는 지금처럼 바로 켜진 채 넣고 key_owner에도 달라지지 않는다", async () => {
    const r = rig();
    const port = new Port();
    await r.start(port);
    await r.send(port, { type: "keys", keys: [workerKey(KEY_A)] });
    expect(summary(r)).toEqual(["disabled:false", "add_key"]);
  });
});

describe("엔진 서비스 자리 재생", () => {
  test("늦게 온 탭에는 지금까지 받은 자리를 모아 한 번에 되풀이한다", async () => {
    const r = rig();
    const a = new Port();
    await r.start(a);
    const seats = (subscribe: [string, string][], release: [string, string][], overflow: string[]) => ({ type: "seats", subscribe, release, overflow, pool: { type: "running" } }) as EngineEvent;
    r.emit(seats([["005930", KEY_A], ["000660", KEY_B]], [], []));
    r.emit(seats([["035420", KEY_A]], [["000660", KEY_B]], ["068270"]));
    const late = new Port();
    await r.send(late, { type: "hello", endpoints: ENDPOINTS });
    const replayed = late.got.filter((message) => message.type === "event").map((message) => (message as { event: unknown }).event);
    expect(replayed).toEqual([{ type: "seats", subscribe: [["005930", KEY_A], ["035420", KEY_A]], release: [], overflow: ["068270"], pool: { type: "running" } }]);
  });
});
