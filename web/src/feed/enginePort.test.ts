import { afterEach, beforeEach, describe, expect, expectTypeOf, test, vi } from "vitest";
import { installEngineCaller, installedEngineCaller } from "../orders/transport";
import { STAGE_SHOW_AFTER_MS } from "../orders/order/orderStage";
import { linesOf, useUnresolvedStore } from "../orders/order/unresolved";
import { installLedgerWatch, installedLedgerWatch } from "../orders/unresolvedWatch";
import { encodeMarketBatch } from "../vault/engine/marketWireEncode.testkit";
import { ENGINE_VERSION, type EngineKeyListing, type VaultStatus } from "../vault/protocol";
import { installDirectControls, installedDirectControls } from "./direct/controls";
import { FakeLedgerServer } from "../vault/engine/orderAuditFake";
import { EngineService, type AppPort, type WorkerStore } from "../vault/engine/service";
import { parseVaultAccountId } from "../vault/config";
import type { StoredKey } from "../vault/store";
import { appOnlyOf, ENGINE_READY_WAIT_MS, EnginePort, type FrameMessageEvent, type MarketMeasureEntry, type OrderMeasureEntry, type WorkerPort } from "./enginePort";
import { startEnginePort } from "./start";
import { ANONYMOUS_ACCOUNT_BUCKET, createMemoryHistoryStore, wireHistoryCacheLifecycle } from "../journal/historyCache";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { NO_DEMAND } from "../vault/symbolDemand";
import { untilIdle, watchCryptoWork } from "../test/untilIdle";

const ORIGIN = "https://vault.synthetic.test";
const URL = `${ORIGIN}/vault.html`;
const KEY = "A".repeat(43);

class FakeWorkerPort implements WorkerPort {
  readonly posted: unknown[] = [];
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  started = false;
  closed = false;
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  start(): void {
    this.started = true;
  }
  close(): void {
    this.closed = true;
  }
  fromWorker(data: unknown): void {
    this.onmessage?.({ data });
  }
}

class Rig {
  readonly framePosted: { message: unknown; origin: string }[] = [];
  readonly workerPort = new FakeWorkerPort();
  readonly timers = new Map<number, { at: number; run: () => void }>();
  readonly measured: { kind: "market" | "order"; entry: MarketMeasureEntry | OrderMeasureEntry }[] = [];
  now = 100;
  frameMounted = 0;
  frameRemoved = 0;
  hidden = false;
  frameWindow = { postMessage: (message: unknown, origin: string) => this.framePosted.push({ message, origin }) };
  handler: ((event: FrameMessageEvent) => void) | null = null;
  visHandler: (() => void) | null = null;
  private nextTimer = 1;
  readonly port: EnginePort;

  constructor(options: { measure?: boolean; place?: "web" | "app"; readShellBridge?: () => Promise<{ readonly port: number; readonly ticket: string } | null> } = {}) {
    this.port = new EnginePort({
      vault: { url: URL, origin: ORIGIN },
      ...(options.place ? { place: options.place } : {}),
      ...(options.readShellBridge ? { readShellBridge: options.readShellBridge } : {}),
      mountFrame: () => {
        this.frameMounted += 1;
        return { contentWindow: this.frameWindow, remove: () => { this.frameRemoved += 1; } };
      },
      listen: (handler) => {
        this.handler = handler;
        return () => { this.handler = null; };
      },
      setTimer: (run, ms) => {
        const id = this.nextTimer++;
        this.timers.set(id, { at: this.now + ms, run });
        return id;
      },
      clearTimer: (handle) => { this.timers.delete(handle as number); },
      visibility: {
        hidden: () => this.hidden,
        onChange: (handler) => {
          this.visHandler = handler;
          return () => { this.visHandler = null; };
        },
      },
      ...(options.measure
        ? {
            measure: true,
            epochNow: () => this.now,
            recordMeasure: (kind, entry) => this.measured.push({ kind, entry }),
          }
        : {}),
    });
  }

  fromVault(data: unknown, origin = ORIGIN, source: unknown = this.frameWindow, ports?: readonly WorkerPort[]): void {
    this.handler?.({ origin, source: source as MessageEventSource | null, data, ...(ports ? { ports } : {}) });
  }

  handOff(version = ENGINE_VERSION): void {
    this.fromVault({ type: "engine_port", version }, ORIGIN, this.frameWindow, [this.workerPort]);
  }

  setHidden(value: boolean): void {
    this.hidden = value;
    this.visHandler?.();
  }

  advance(ms: number): void {
    this.now += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at > this.now) continue;
      this.timers.delete(id);
      timer.run();
    }
  }
}

const status = (brokers: readonly ("kiwoom" | "kis")[]): VaultStatus => ({ keys: brokers.length, brokers, connected: false });

describe("앱 쪽 엔진 포트(직통 MessagePort 브리지)", () => {
  test("키가 없으면 인사를 보내지 않고, 키가 생기면 인사를 보내 포트를 넘겨받은 뒤 워커와 직접 말한다", () => {
    const rig = new Rig();
    const states: string[] = [];
    rig.port.subscribe({ state: (state) => states.push(state) });
    rig.port.start();
    rig.fromVault({ type: "ready", status: status([]) });
    expect(rig.framePosted).toEqual([]);
    expect(rig.port.state).toBe("off");

    rig.fromVault({ type: "changed", reason: "key_saved", status: status(["kiwoom"]) });
    expect(rig.framePosted).toEqual([{ message: { type: "engine_hello", version: ENGINE_VERSION, claimFirst: true, id: 1 }, origin: ORIGIN }]);
    expect(rig.port.state).toBe("starting");

    rig.handOff();
    expect(rig.workerPort.started).toBe(true);
    rig.port.command({ type: "want_symbols", symbols: ["005930"] });
    rig.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
    expect(rig.port.state).toBe("ready");
    expect(states).toEqual(["off", "starting", "ready"]);
    expect(rig.framePosted).toHaveLength(1);
    expect(rig.workerPort.posted).toEqual([
      { type: "command", id: 2, command: { type: "want_symbols", symbols: ["005930"] } },
      { type: "command", id: 3, command: { type: "want_symbols", symbols: ["005930"] } },
    ]);
  });

  test("금고의 키 개수를 엔진을 켠 뒤에도 알리고, 답이 없으면 silent, 멈추면 unknown이다", () => {
    const rig = new Rig();
    const reports: unknown[] = [];
    rig.port.subscribe({ vault: (report) => reports.push(report) });
    rig.port.start();
    rig.advance(ENGINE_READY_WAIT_MS);
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.fromVault({ type: "changed", reason: "key_removed", status: status([]) });
    rig.port.stop();
    expect(reports).toEqual([{ type: "unknown" }, { type: "silent" }, { type: "keys", count: 1 }, { type: "keys", count: 0 }, { type: "unknown" }]);
  });

  test("판이 다르거나 포트가 없거나 시간 초과되면 unavailable로 돌아간다", () => {
    const mismatch = new Rig();
    mismatch.port.start();
    mismatch.fromVault({ type: "ready", status: status(["kiwoom"]) });
    mismatch.handOff(ENGINE_VERSION + 1);
    expect(mismatch.port.state).toBe("unavailable");

    const workerMismatch = new Rig();
    workerMismatch.port.start();
    workerMismatch.fromVault({ type: "ready", status: status(["kiwoom"]) });
    workerMismatch.handOff();
    workerMismatch.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION + 1 });
    expect(workerMismatch.port.state).toBe("unavailable");
    expect(workerMismatch.workerPort.closed).toBe(true);

    const timed = new Rig();
    timed.port.start();
    timed.fromVault({ type: "ready", status: status(["kiwoom"]) });
    timed.advance(ENGINE_READY_WAIT_MS);
    expect(timed.port.state).toBe("unavailable");
  });

  test("다른 출처·다른 창에서 온 금고 메시지는 무시한다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) }, "https://evil.synthetic.test");
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) }, ORIGIN, {});
    expect(rig.framePosted).toEqual([]);
    expect(rig.port.state).toBe("off");
  });

  test("탭을 가리면 종목을 그대로 두고 가렸다고만 알리며, 보이면 되돌린다", () => {
    const rig = new Rig();
    const delivered: unknown[] = [];
    rig.port.subscribe({ market: (data) => delivered.push(data) });
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.handOff();
    rig.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
    rig.port.setWants({ ...NO_DEMAND, windows: ["005930"], watched: ["000660"], held: ["035420"] });
    rig.workerPort.posted.length = 0;

    rig.setHidden(true);
    rig.advance(24 * 60 * 60_000);
    expect(rig.workerPort.posted).toEqual([{ type: "command", id: 3, command: { type: "want_symbols", symbols: ["005930", "000660"], held: ["035420"], windows: 1, hidden: true } }]);
    rig.workerPort.fromWorker({ type: "market_bin", buffer: encodeMarketBatch([{ type: "program", symbol: "000660", rows: [] }]) });
    expect(delivered).toHaveLength(1);

    rig.setHidden(false);
    expect(rig.workerPort.posted.at(-1)).toEqual({ type: "command", id: 4, command: { type: "want_symbols", symbols: ["005930", "000660"], held: ["035420"], windows: 1 } });
  });

  test("setWants와 want_symbols 명령은 venueBooks를 비교·전달하고 비면 생략한다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.handOff();
    rig.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });

    rig.port.setWants({ ...NO_DEMAND, windows: ["005930"], books: ["005930"], venueBooks: [{ symbol: "005930", venue: "krx" }] });
    rig.port.setWants({ ...NO_DEMAND, windows: ["005930"], books: ["005930"], venueBooks: [{ symbol: "005930", venue: "krx" }] });
    expect(rig.workerPort.posted).toEqual([
      {
        type: "command",
        id: 2,
        command: { type: "want_symbols", symbols: ["005930"], bookSymbols: ["005930"], venueBooks: [{ symbol: "005930", venue: "krx" }], windows: 1 },
      },
    ]);

    rig.port.command({
      type: "want_symbols",
      symbols: ["005930"],
      windows: 1,
      bookSymbols: ["005930"],
      venueBooks: [{ symbol: "005930", venue: "nxt" }],
    });
    expect(rig.workerPort.posted.at(-1)).toEqual({
      type: "command",
      id: 3,
      command: { type: "want_symbols", symbols: ["005930"], bookSymbols: ["005930"], venueBooks: [{ symbol: "005930", venue: "nxt" }], windows: 1 },
    });

    rig.port.setWants({ ...NO_DEMAND, windows: ["005930"], books: ["005930"] });
    expect(rig.workerPort.posted.at(-1)).toEqual({
      type: "command",
      id: 4,
      command: { type: "want_symbols", symbols: ["005930"], bookSymbols: ["005930"], windows: 1 },
    });
  });

  test("키 목록·사건·시세를 워커 포트에서 직접 받고, 측정 표시가 있을 때만 t4·t5를 기록한다", () => {
    const plain = new Rig();
    const got: unknown[] = [];
    plain.port.subscribe({ keys: (keys) => got.push(["keys", keys]), event: (event) => got.push(["event", event]), market: (data) => got.push(["market", data]) });
    plain.port.start();
    plain.fromVault({ type: "ready", status: status(["kiwoom"]) });
    plain.handOff();
    plain.workerPort.fromWorker({ type: "keys", keys: [{ id: KEY, broker: "kiwoom", alias: "주계좌", appKey: "SYNTH-APPKEY" }, { id: "short", broker: "kiwoom", alias: "x" }] });
    plain.workerPort.fromWorker({ type: "event", event: { type: "key", key: KEY, view: { type: "ready" } } });
    plain.workerPort.fromWorker({ type: "market_bin", buffer: encodeMarketBatch([{ type: "program", symbol: "005930", rows: [] }]) });
    expect(got).toEqual([
      ["keys", [{ id: KEY, broker: "kiwoom", alias: "주계좌", disabled: false }]],
      ["event", { type: "key", key: KEY, view: { type: "ready" } }],
      ["market", [{ type: "program", symbol: "005930", rows: [] }]],
    ]);
    expect(plain.measured).toEqual([]);

    const timed = new Rig({ measure: true });
    const delivered: unknown[] = [];
    timed.port.subscribe({ market: (data) => delivered.push(data) });
    timed.port.start();
    timed.fromVault({ type: "ready", status: status(["kiwoom"]) });
    expect(timed.framePosted[0]!.message).toMatchObject({ type: "engine_hello", measure: true });
    timed.handOff();
    timed.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
    timed.now = 120;
    timed.workerPort.fromWorker({
      type: "market_bin",
      buffer: encodeMarketBatch([{ type: "book", symbol: "005930", venue: "combined", state: { atMs: 1, asks: [{ price: 70_100, quantity: 10 }], bids: [], totalAskQuantity: 5100, totalBidQuantity: 4200, expected: null } }]),
      timing: { t1: 117, t2: 118, t3: 119 },
    });
    expect(delivered).toHaveLength(1);
    expect(timed.measured).toEqual([
      { kind: "market", entry: { t1: 117, t2: 118, t3: 119, t4: 120, t5: 120, markers: [{ kind: "book", symbol: "005930", totalAskQuantity: 5100 }] } },
    ]);
    timed.workerPort.fromWorker({ type: "market_bin", buffer: new ArrayBuffer(1), timing: { t1: 126, t2: 127, t3: 128 } });
    expect(delivered).toHaveLength(1);
  });

  test("앱으로 나가는 키 목록 형은 id·증권사·별칭·쓰지 않기 여부뿐이다", () => {
    expectTypeOf<keyof EngineKeyListing>().toEqualTypeOf<"id" | "broker" | "alias" | "disabled">();
  });

  test("엔진 요청은 직통 포트로, public_ip는 금고 창으로 가고, stop하면 워커 포트를 닫는다", () => {
    const rig = new Rig();
    const replies: unknown[] = [];
    rig.port.subscribe({ reply: (reply) => replies.push(reply) });
    rig.port.start();
    expect(rig.port.request({ type: "query" })).toBeNull();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.handOff();
    rig.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
    const qId = rig.port.request({ type: "query", query: { type: "balance" } });
    const ipId = rig.port.request({ type: "public_ip" });
    expect(rig.workerPort.posted.at(-1)).toEqual({ type: "query", query: { type: "balance" }, id: qId });
    expect(rig.framePosted.at(-1)).toEqual({ message: { type: "public_ip", id: ipId }, origin: ORIGIN });
    rig.workerPort.fromWorker({ type: "query_result", id: qId, outcome: { status: "ok", reply: { type: "done" } } });
    rig.fromVault({ type: "public_ip", id: ipId, ip: "203.0.113.7" });
    expect(replies.map((reply) => (reply as { type: string }).type)).toEqual(["query_result", "public_ip"]);

    rig.port.stop();
    expect(rig.workerPort.posted.at(-1)).toEqual({ type: "bye" });
    expect(rig.workerPort.closed).toBe(true);
    expect(rig.frameRemoved).toBe(1);
    expect(rig.port.state).toBe("off");
  });

  test("저장된 키가 0개여서 엔진이 off여도 금고가 준비되면 public_ip를 묻고 답을 받는다", () => {
    const rig = new Rig();
    const replies: unknown[] = [];
    rig.port.subscribe({ reply: (reply) => replies.push(reply) });
    expect(rig.port.request({ type: "public_ip" })).toBeNull();

    rig.port.start();
    expect(rig.port.request({ type: "public_ip" })).toBeNull();

    rig.fromVault({ type: "ready", status: status([]) });
    expect(rig.port.state).toBe("off");
    const ipId = rig.port.request({ type: "public_ip" });
    expect(ipId).not.toBeNull();
    expect(rig.framePosted.at(-1)).toEqual({ message: { type: "public_ip", id: ipId }, origin: ORIGIN });
    rig.fromVault({ type: "public_ip", id: ipId, ip: "203.0.113.7" });
    expect(replies).toEqual([{ type: "public_ip", id: ipId, ip: "203.0.113.7" }]);

    const silent = new Rig();
    silent.port.start();
    silent.fromVault({ type: "unavailable" });
    expect(silent.port.request({ type: "public_ip" })).toBeNull();
  });

  test("clear_keys는 금고 상태가 keys일 때만 전달되고, locked 수신 시 off로 돌아가 재등록 때 다시 연결된다", () => {
    const rig = new Rig();
    const reports: unknown[] = [];
    const replies: unknown[] = [];
    rig.port.subscribe({ vault: (report) => reports.push(report), reply: (reply) => replies.push(reply) });

    expect(rig.port.request({ type: "clear_keys" })).toBeNull();

    rig.port.start();
    expect(rig.port.request({ type: "clear_keys" })).toBeNull();

    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.handOff();
    rig.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
    expect(rig.port.state).toBe("ready");

    const id = rig.port.request({ type: "clear_keys" });
    expect(id).not.toBeNull();
    expect(rig.framePosted.at(-1)).toEqual({ message: { type: "clear_keys", id }, origin: ORIGIN });

    rig.workerPort.fromWorker({ type: "locked" });
    expect(rig.port.state).toBe("off");
    expect(rig.workerPort.closed).toBe(true);

    rig.fromVault({ type: "result", id, status: status([]) });
    expect(reports.at(-1)).toEqual({ type: "keys", count: 0 });
    expect(replies.at(-1)).toEqual({ type: "result", id, status: status([]) });

    const beforeResave = rig.framePosted.length;
    rig.fromVault({ type: "changed", reason: "key_saved", status: status(["kiwoom"]) });
    expect(rig.port.state).toBe("starting");
    expect(rig.framePosted.slice(beforeResave).some((item) => (item.message as { type?: string }).type === "engine_hello")).toBe(true);

    const silent = new Rig();
    silent.port.start();
    silent.fromVault({ type: "unavailable" });
    expect(silent.port.request({ type: "clear_keys" })).toBeNull();
  });

  const listed = [{ id: KEY, broker: "kiwoom", alias: "주계좌" }];

  const readyRig = () => {
    const rig = new Rig();
    const seen: string[] = [];
    rig.port.subscribe({
      keys: (keys) => seen.push(`keys:${keys.length}`),
      locked: () => seen.push("locked"),
      keysRemoved: () => seen.push("removed"),
    });
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.handOff();
    rig.workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
    return { rig, seen };
  };

  test("잠금은 키 목록을 비워 알리지 않고 잠겼다고만 알린다", () => {
    const { rig, seen } = readyRig();
    rig.workerPort.fromWorker({ type: "keys", keys: listed });
    rig.workerPort.fromWorker({ type: "locked" });
    expect(seen).toEqual(["keys:1", "locked"]);
    expect(rig.port.state).toBe("off");
  });

  test("금고가 키를 지웠다고 알리면 남은 키 수와 상관없이 키 삭제로 전한다", () => {
    const { rig, seen } = readyRig();
    rig.fromVault({ type: "changed", reason: "key_removed", status: status(["kiwoom"]) });
    rig.fromVault({ type: "changed", reason: "key_removed", status: status([]) });
    expect(seen).toEqual(["removed", "removed"]);
  });

  test("모두 지우기의 답이 0개면 키 삭제로 전한다", () => {
    const { rig, seen } = readyRig();
    const id = rig.port.request({ type: "clear_keys" });
    rig.fromVault({ type: "result", id, status: status([]) });
    expect(seen).toEqual(["removed"]);
  });

  test("세션이 아직 없어 0개로 알리는 것은 키 삭제가 아니다", () => {
    const { rig, seen } = readyRig();
    const ipId = rig.port.request({ type: "public_ip" });
    rig.fromVault({ type: "result", id: ipId, status: status([]) });
    rig.fromVault({ type: "ready", status: status([]) });
    rig.fromVault({ type: "changed", reason: "key_saved", status: status([]) });
    expect(seen).toEqual([]);
  });

  test("startEnginePort는 잠겼다 같은 키로 다시 붙어도 알고 있던 키를 유지하고, 엔진이 끊긴 사이 키를 지우면 남은 키가 있어도 저장된 체결을 지운다", async () => {
    const store = new Map<string, string>();
    const frameWindow = { postMessage: () => {} };
    const winListeners = new Set<(event: unknown) => void>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      querySelector: () => null,
      createElement: () => ({ hidden: false, setAttribute: () => {}, tabIndex: 0, src: "", contentWindow: frameWindow, remove: () => {} }),
      body: { append: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal("window", {
      addEventListener: (_name: string, fn: (event: unknown) => void) => winListeners.add(fn),
      removeEventListener: (_name: string, fn: (event: unknown) => void) => winListeners.delete(fn),
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    vi.useFakeTimers();
    try {
      const runtime = startEnginePort({ url: URL, origin: ORIGIN });
      runtime.start();
      const sendVault = (data: unknown, ports: readonly WorkerPort[] = []) => {
        for (const fn of winListeners) fn({ origin: ORIGIN, source: frameWindow, data, ports });
      };
      const attach = () => {
        const workerPort = new FakeWorkerPort();
        sendVault({ type: "engine_port", version: ENGINE_VERSION }, [workerPort]);
        workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
        workerPort.fromWorker({ type: "keys", keys: listed });
        return workerPort;
      };
      const known = () => [...useKeyPresenceStore.getState().knownKeyIds];

      sendVault({ type: "ready", status: status(["kiwoom"]) });
      const first = attach();
      expect(known()).toEqual([KEY]);

      first.fromWorker({ type: "locked" });
      expect(useKeyPresenceStore.getState().keys).toEqual([]);
      expect(known()).toEqual([KEY]);

      sendVault({ type: "changed", reason: "key_saved", status: status(["kiwoom"]) });
      const second = attach();
      expect(known()).toEqual([KEY]);

      const saved = createMemoryHistoryStore();
      const unwire = wireHistoryCacheLifecycle(saved);
      const savedAfterRemoval = async (left: Parameters<typeof status>[0]) => {
        await saved.putConfirmed(ANONYMOUS_ACCOUNT_BUCKET, "acc_1", "2026-11-06", "2026-11-09", []);
        sendVault({ type: "changed", reason: "key_removed", status: status(left) });
        await Promise.resolve();
        return saved.countForAccount(ANONYMOUS_ACCOUNT_BUCKET);
      };
      second.fromWorker({ type: "unavailable" });
      expect(useKeyPresenceStore.getState().engine).toBe("unavailable");
      expect({ keyLeft: await savedAfterRemoval(["kiwoom"]), noneLeft: await savedAfterRemoval([]) }).toEqual({ keyLeft: 0, noneLeft: 0 });
      unwire();
      runtime.stop();
    } finally {
      useKeyPresenceStore.getState().setEngine("off");
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  describe("금고 워커에 다시 붙을 때 저장된 체결", () => {
    const STORED: StoredKey = { broker: "kiwoom", label: "주계좌", appKey: "SYNTH-APPKEY", appSecret: "SYNTH-SECRET" };
    let cryptoWorks: () => boolean;
    beforeEach(() => {
      cryptoWorks = watchCryptoWork();
    });
    afterEach(() => void vi.restoreAllMocks());
    const settle = () => untilIdle(cryptoWorks);

    async function reconnectAfterLock(readKeys: () => Promise<StoredKey[]>) {
      let read = () => Promise.resolve([STORED]);
      const store: WorkerStore = {
        keys: () => read(),
        engineDisabledKeys: () => Promise.resolve([]),
        setEngineKeyDisabled: () => Promise.resolve(),
        dropOrderJournal: () => Promise.resolve(),
        dropOrderSwitch: () => Promise.resolve(),
        dropAccumulateState: () => Promise.resolve(),
      };
      const service = new EngineService({
        now: () => 1_000,
        ownEngine: () => Promise.resolve(true),
        setTimer: () => 0,
        clearTimer: () => undefined,
        openStore: () => Promise.resolve(store),
        createAudit: () => new FakeLedgerServer(),
        startEngine: () => Promise.resolve({ command: () => undefined, setBridges: () => undefined, dispose: () => undefined }),
      });
      const rig = new Rig();
      const presence = useKeyPresenceStore.getState();
      const listings: number[] = [];
      rig.port.subscribe({
        state: (state) => presence.setEngine(state),
        keys: (keys, appOnly) => {
          listings.push(keys.length);
          presence.receiveKeys(keys, appOnly);
        },
        keysRemoved: () => presence.noteKeyRemoval(),
      });
      const control = { postMessage: () => undefined };
      const connect = async () => {
        const workerPort = new FakeWorkerPort();
        const appPort: AppPort = { postMessage: (message) => workerPort.fromWorker(message) };
        workerPort.postMessage = (message) => void service.receiveApp(appPort, message);
        rig.fromVault({ type: "changed", reason: "key_saved", status: status(["kiwoom"]) });
        rig.fromVault({ type: "engine_port", version: ENGINE_VERSION }, ORIGIN, rig.frameWindow, [workerPort]);
        await service.receiveControl(
          control,
          { type: "attach_app", account: parseVaultAccountId("acct-A")!, endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" }, auditOrigin: ORIGIN },
          appPort,
        );
        await service.receiveControl(control, { type: "module", bytes: new ArrayBuffer(8) });
        await settle();
      };

      rig.port.start();
      await connect();
      expect(listings).toEqual([1]);
      const saved = createMemoryHistoryStore();
      const unwire = wireHistoryCacheLifecycle(saved);
      try {
        await saved.putConfirmed(ANONYMOUS_ACCOUNT_BUCKET, "acc_1", "2026-11-06", "2026-11-09", []);
        const before = await saved.countForAccount(ANONYMOUS_ACCOUNT_BUCKET);
        await service.receiveControl(control, { type: "lock" });
        listings.length = 0;
        read = readKeys;
        await connect();
        return { engine: rig.port.state, listings, before, after: await saved.countForAccount(ANONYMOUS_ACCOUNT_BUCKET) };
      } finally {
        unwire();
        rig.port.stop();
        presence.receiveKeys([]);
      }
    }

    test("키를 읽지 못하면 빈 키 목록이 오지 않고 저장된 체결 일수가 그대로다", async () => {
      expect(await reconnectAfterLock(() => Promise.reject(new Error("read")))).toEqual({ engine: "unavailable", listings: [], before: 1, after: 1 });
    });

    test("키가 실제로 0개면 빈 키 목록이 오고 저장된 체결을 지운다", async () => {
      const { listings, before, after } = await reconnectAfterLock(() => Promise.resolve([]));
      expect({ last: listings.at(-1), before, after }).toEqual({ last: 0, before: 1, after: 0 });
    });
  });

  test("앱 안에서는 shell_bridge를 먼저 보내고 engine_hello에 place=app을 싣는다", async () => {
    const rig = new Rig({
      place: "app",
      readShellBridge: async () => ({ port: 44100, ticket: "BRIDGE-TOK-1" }),
    });
    rig.port.start();
    await Promise.resolve();
    await Promise.resolve();
    rig.fromVault({ type: "ready", status: status(["kis"]) });
    expect(rig.framePosted).toEqual([
      { message: { type: "shell_bridge", port: 44100, ticket: "BRIDGE-TOK-1", id: 1 }, origin: ORIGIN },
      { message: { type: "engine_hello", version: ENGINE_VERSION, claimFirst: true, place: "app", id: 2 }, origin: ORIGIN },
    ]);
  });

  test("startEnginePort의 stop은 설치한 EngineCaller도 비운다", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    try {
      installEngineCaller(null);
      const runtime = startEnginePort({ url: URL, origin: ORIGIN });
      expect(installedEngineCaller()).not.toBeNull();
      runtime.stop();
      expect(installedEngineCaller()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("B2: 이전 버전 탭이 엔진을 쥐면 회복할 때까지 그렇게 알리며 다시 시도하고, 로그인 확인 실패는 세 번까지 다시 시도하며, version 불일치는 재시도하지 않는다", () => {
    const rig = new Rig();
    const held: boolean[] = [];
    rig.port.subscribe({ heldByOldTab: (value) => held.push(value) });
    rig.port.start();
    rig.port.command({ type: "want_symbols", symbols: ["005930"] });
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.handOff();
    rig.workerPort.fromWorker({ type: "unavailable", reason: "other_engine" });
    expect(rig.port.state).toBe("unavailable");
    expect(rig.workerPort.closed).toBe(true);

    rig.advance(5_000);
    expect(rig.port.state).toBe("starting");
    expect(held).toEqual([true]);
    expect(rig.framePosted).toHaveLength(2);
    const secondPort = new FakeWorkerPort();
    rig.fromVault({ type: "engine_port", version: ENGINE_VERSION }, ORIGIN, rig.frameWindow, [secondPort]);
    secondPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
    expect(rig.port.state).toBe("ready");
    expect(held).toEqual([true, false]);
    expect(secondPort.posted.at(-1)).toEqual({ type: "command", id: expect.any(Number), command: { type: "want_symbols", symbols: ["005930"] } });

    const mismatch = new Rig();
    mismatch.port.start();
    mismatch.fromVault({ type: "ready", status: status(["kiwoom"]) });
    mismatch.handOff(ENGINE_VERSION + 1);
    expect(mismatch.port.state).toBe("unavailable");
    mismatch.advance(60_000);
    expect(mismatch.port.state).toBe("unavailable");
    expect(mismatch.framePosted).toHaveLength(1);

    const noSession = new Rig();
    noSession.port.start();
    noSession.fromVault({ type: "ready", status: status(["kiwoom"]) });
    noSession.fromVault({ type: "engine_unavailable", reason: "session_unavailable" });
    expect(noSession.port.state).toBe("unavailable");
    for (let attempt = 2; attempt <= 4; attempt += 1) {
      noSession.advance(10_000);
      expect(noSession.port.state).toBe("starting");
      expect(noSession.framePosted).toHaveLength(attempt);
      noSession.fromVault({ type: "engine_unavailable", reason: "session_unavailable" });
    }
    noSession.advance(60_000);
    expect(noSession.port.state).toBe("unavailable");
    expect(noSession.framePosted).toHaveLength(4);
  });

  test("B3: startEnginePort는 stop() 뒤 start()를 다시 부르면 caller·controls·ledger 감시와 가시성 리스너를 모두 되살린다", () => {
    vi.useFakeTimers();
    const store = new Map<string, string>();
    const docListeners = new Map<string, Set<() => void>>();
    const frameWindow = { postMessage: () => {} };
    const doc = {
      visibilityState: "visible",
      querySelector: () => null,
      createElement: () => ({ hidden: false, setAttribute: () => {}, tabIndex: 0, src: "", contentWindow: frameWindow, remove: () => {} }),
      body: { append: () => {} },
      addEventListener: (name: string, fn: () => void) => {
        const set = docListeners.get(name) ?? new Set<() => void>();
        set.add(fn);
        docListeners.set(name, set);
      },
      removeEventListener: (name: string, fn: () => void) => {
        docListeners.get(name)?.delete(fn);
      },
    };
    const winListeners = new Map<string, Set<(event: unknown) => void>>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", {
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        const set = winListeners.get(name) ?? new Set<(event: unknown) => void>();
        set.add(fn);
        winListeners.set(name, set);
      },
      removeEventListener: (name: string, fn: (event: unknown) => void) => {
        winListeners.get(name)?.delete(fn);
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    try {
      installEngineCaller(null);
      installDirectControls(null);
      installLedgerWatch(null);
      useUnresolvedStore.getState().setEngineUp(false);
      const runtime = startEnginePort({ url: URL, origin: ORIGIN });
      expect(installedEngineCaller()).not.toBeNull();
      expect(installedDirectControls()).not.toBeNull();
      const firstLedger = installedLedgerWatch();
      expect(firstLedger).not.toBeNull();
      expect(docListeners.get("visibilitychange")?.size).toBe(1);

      runtime.start();
      const workerPort = new FakeWorkerPort();
      const sendVault = (data: unknown, ports: readonly WorkerPort[] = []) => {
        for (const fn of winListeners.get("message") ?? []) fn({ origin: ORIGIN, source: frameWindow, data, ports });
      };
      sendVault({ type: "ready", status: status(["kiwoom"]) });
      sendVault({ type: "engine_port", version: ENGINE_VERSION }, [workerPort]);
      workerPort.fromWorker({ type: "ready", version: ENGINE_VERSION });
      expect(useUnresolvedStore.getState().engineUp).toBe(true);

      runtime.stop();
      expect(useUnresolvedStore.getState().engineUp).toBe(false);
      expect(installedEngineCaller()).toBeNull();
      expect(installedDirectControls()).toBeNull();
      expect(installedLedgerWatch()).toBeNull();
      expect(docListeners.get("visibilitychange")?.size ?? 0).toBe(0);

      runtime.start();
      expect(installedEngineCaller()).not.toBeNull();
      expect(installedDirectControls()).not.toBeNull();
      const secondLedger = installedLedgerWatch();
      expect(secondLedger).not.toBeNull();
      expect(secondLedger).not.toBe(firstLedger);
      expect(docListeners.get("visibilitychange")?.size).toBe(2);

      runtime.stop();
      expect(docListeners.get("visibilitychange")?.size ?? 0).toBe(0);
    } finally {
      useUnresolvedStore.getState().setEngineUp(false);
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  test("#1713 회귀: startEnginePort의 시계 인자가 뒤로 점프해도 미해결 주문 장부 감시가 멈추지 않는다", async () => {
    vi.useFakeTimers();
    const initialNow = Date.parse("2026-12-13T11:00:00Z");
    vi.setSystemTime(initialNow);
    let clockOffsetMs = 0;
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      querySelector: () => null,
      createElement: () => ({ hidden: false, setAttribute: () => {}, tabIndex: 0, src: "", contentWindow: { postMessage: () => {} }, remove: () => {} }),
      body: { append: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal("window", {
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            version: 1,
            open: [
              {
                origin: "web",
                idempotencyKey: "k-backwards-clock",
                command: {
                  type: "place",
                  target: { broker: "kiwoom", brokerAccount: "5000000100" },
                  symbol: "005930",
                  side: "buy",
                  venue: "krx",
                  price: { kind: "limit", price: 70_000 },
                  quantity: 10,
                },
                atMs: initialNow - 25_000,
                sendStarted: true,
                unknownReported: false,
              },
            ],
            claimed: [],
            results: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    try {
      useUnresolvedStore.getState().reset();
      installEngineCaller(null);
      installDirectControls(null);
      installLedgerWatch(null);
      const runtime = startEnginePort({ url: URL, origin: ORIGIN }, () => Date.now() + clockOffsetMs);
      await vi.advanceTimersByTimeAsync(0);
      clockOffsetMs = -34 * 86_400_000;
      await vi.advanceTimersByTimeAsync(STAGE_SHOW_AFTER_MS);
      expect(linesOf(useUnresolvedStore.getState(), "kiwoom:5000000100")).toHaveLength(1);
      runtime.stop();
    } finally {
      useUnresolvedStore.getState().reset();
      installEngineCaller(null);
      installDirectControls(null);
      installLedgerWatch(null);
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("앱 전용 키 목록 읽기", () => {
  test("계좌번호가 없는 한투 키도 목록에 들고, 모르는 증권사와 잘못된 계좌는 버린다", () => {
    expect(
      appOnlyOf([
        { id: "A".repeat(43), broker: "kis", brokerAccount: "12345678-01", alias: "한투 1" },
        { id: "B".repeat(43), broker: "kis", brokerAccount: null, alias: "한투 2" },
        { id: "C".repeat(43), broker: "kis", brokerAccount: "abc", alias: "나쁨" },
        { id: "D".repeat(43), broker: "other", brokerAccount: null, alias: "모름" },
        { broker: "kis", brokerAccount: null, alias: "지문 없음" },
      ]),
    ).toEqual([
      { id: "A".repeat(43), broker: "kis", brokerAccount: "12345678-01", alias: "한투 1" },
      { id: "B".repeat(43), broker: "kis", brokerAccount: null, alias: "한투 2" },
    ]);
  });
});
