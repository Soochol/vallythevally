/// <reference lib="dom" />
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { EngineReply, EngineSink, EngineState } from "../feed/enginePort";
import type { AccumulateHost } from "../vault/engine/accumulateHook";
import type { EngineKeyListing, EnginePlace } from "../vault/protocol";
import { initSync } from "../wasm/accumulate/accumulate.js";
import { AccumulateAppBridge, type AccumulatePortChannel, useAccumulateWorkerStore } from "./appBridge";
import { createAccumulateHook } from "./register";
import { AccumulateScheduler } from "./scheduler";

initSync({ module: readFileSync(new URL("../wasm/accumulate/accumulate_bg.wasm", import.meta.url)) });

const KST_2027_01_18_10_00 = Date.parse("2027-01-18T10:00:00+09:00");
const KST_2027_01_18_15_20 = Date.parse("2027-01-18T15:20:00+09:00");
const KST_2027_01_18_15_45 = Date.parse("2027-01-18T15:45:00+09:00");

const SAMPLE_RULE: SignedAccumulateRule = {
  rule: {
    id: "rule-0001",
    target: { broker: "kiwoom", brokerAccount: "1234567890" },
    symbol: "005930",
    basis: { kind: "amount", won: 150_000 },
    cycle: { kind: "daily" },
    atMinute: 9 * 60 + 30,
    orderKind: "limit_current",
    priceCapWon: 80_000,
    expiresAtMs: Date.parse("2027-03-01T00:00:00+09:00"),
  },
  deviceKey: "A".repeat(43),
  signedAtMs: Date.parse("2027-01-17T10:00:00+09:00"),
  signature: "A".repeat(86),
};

const KEY_ID = "K".repeat(43);

function makeConnectedRig(options: {
  nowMs?: number;
  place?: EnginePlace;
  owned?: boolean;
  switchOn?: boolean;
  buyingPowerWon?: number;
  claimStatus?: number;
  currentWon?: number | null;
  halted?: boolean;
  viActive?: boolean;
  rules?: readonly SignedAccumulateRule[];
}) {
  let currentNow = options.nowMs ?? KST_2027_01_18_10_00;
  let place: EnginePlace = options.place ?? "app";
  let owned = options.owned ?? true;
  let switchOn = options.switchOn ?? true;
  const buyingPowerWon = options.buyingPowerWon ?? 500_000;
  const claimStatus = options.claimStatus ?? 200;
  const fills: { orderNo: string; side: "buy" | "sell"; quantity: number; price: number }[] = [];
  const fetchLog: { url: string; method: string; body: unknown }[] = [];
  const placedOrders: SignedOrder[] = [];
  const toasts: string[] = [];
  const recordedServerRuns: AccumulateRunRecord[] = [];
  const timers = new Map<number, () => void>();
  let nextTimerId = 1;
  const sinks = new Set<EngineSink>();
  let scheduler!: AccumulateScheduler;

  const port: AccumulatePortChannel = {
    request: (message) => {
      if (message.type === "accumulate" && typeof message.action === "string") {
        void scheduler.onMessage(message.action, message.payload).then((payload) => {
          const reply: EngineReply = { type: "accumulate_result", id: 1, payload };
          for (const sink of [...sinks]) sink.reply?.(reply);
        });
      }
      return 1;
    },
    subscribe: (sink) => {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
  };

  const keys: readonly EngineKeyListing[] = [{ id: KEY_ID, broker: "kiwoom", alias: "계좌1", disabled: false }];
  const host: AccumulateHost = {
    auditOrigin: "https://tikk.test",
    place: () => place,
    now: () => currentNow,
    setTimer: (run) => {
      const id = nextTimerId++;
      timers.set(id, run);
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    keys: () => keys,
    accountOf: (id) => (id === KEY_ID ? "1234567890" : null),
    isKeyOwned: (id) => id === KEY_ID && owned,
    orderSwitchOn: () => switchOn,
    query: async (_target, query) => {
      if (query.type === "buying_power") {
        return {
          status: "ok",
          reply: {
            type: "buying_power",
            power: { cashWon: buyingPowerWon, cashQuantity: Math.floor(buyingPowerWon / query.price), depositWon: buyingPowerWon, unpaidWon: 0 },
          },
        };
      }
      if (query.type === "fills") {
        return {
          status: "ok",
          reply: {
            type: "fills",
            items: fills.map((fill) => ({ orderNo: fill.orderNo, symbol: "005930", side: fill.side, quantity: fill.quantity, price: fill.price, filledAtMs: currentNow, venue: "krx" as const })),
          },
        };
      }
      return { status: "err", error: { code: "unsupported", manualActionRequired: false } };
    },
    placeOrder: async (order) => {
      placedOrders.push(order);
      return { key: order.idempotencyKey, outcome: { status: "ok", reply: { type: "order_accepted", orderNo: "0000777", duplicate: false } } };
    },
    broadcast: (event) => {
      for (const sink of [...sinks]) sink.reply?.({ type: "accumulate_event", event });
    },
  };

  const fakeFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    fetchLog.push({ url, method, body });
    if (url.endsWith("/v1/accumulate/runs") && method === "GET") {
      return new Response(JSON.stringify(recordedServerRuns), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/v1/accumulate/claims") && method === "POST") {
      if (claimStatus !== 200) {
        return new Response(JSON.stringify({ code: "already_claimed", message: "이미 선점됨" }), { status: claimStatus, headers: { "Content-Type": "application/json" } });
      }
      return new Response(
        JSON.stringify({ ruleId: body.ruleId, runDate: body.runDate, plan: body.plan, idempotencyKey: `acc-${body.ruleId}-${body.runDate}` }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/v1/accumulate/runs") && method === "POST") {
      const record: AccumulateRunRecord = { ruleId: body.ruleId, runDate: body.runDate, atMs: currentNow, reply: body.reply };
      recordedServerRuns.push(record);
      return new Response(JSON.stringify(record), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;

  scheduler = new AccumulateScheduler(host, { fetch: fakeFetch });
  const bridge = new AccumulateAppBridge(port, {
    fetchRules: async () => options.rules ?? [SAMPLE_RULE],
    fetchMarketContext: async () => ({
      currentWon: options.currentWon === undefined ? 71_000 : options.currentWon,
      bestAskWon: 71_100,
      halted: options.halted ?? false,
      viActive: options.viActive ?? false,
    }),
    signer: {
      publicKey: async () => new Uint8Array(65).fill(0),
      sign: async () => new Uint8Array(64).fill(0),
    },
    bindDeviceKey: async () => undefined,
    readMarketClosedToday: () => false,
    now: () => currentNow,
    showToast: (message) => toasts.push(message),
  });

  const emitState = (state: EngineState) => {
    for (const sink of [...sinks]) sink.state?.(state);
  };

  return {
    scheduler,
    bridge,
    fetchLog,
    placedOrders,
    recordedServerRuns,
    toasts,
    fills,
    timers,
    emitState,
    setNow: (ms: number) => {
      currentNow = ms;
    },
    setPlace: (next: EnginePlace) => {
      place = next;
      scheduler.onPlaceChanged(next);
    },
    setOwned: (next: boolean) => {
      owned = next;
      scheduler.onKeyOwnerChanged();
    },
    setSwitch: (next: boolean) => {
      switchOn = next;
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

afterEach(() => {
  useAccumulateWorkerStore.getState().reset();
  vi.restoreAllMocks();
});

describe("WASM accumulate-core 기반 워커 예약 실행과 앱 브리지", () => {
  test("웹 자리에서는 회차 선점·주문·타이머를 전혀 실행하지 않는다", async () => {
    const rig = makeConnectedRig({ place: "web" });
    rig.scheduler.onReady();
    await flush();
    expect(rig.fetchLog).toHaveLength(0);
    expect(rig.placedOrders).toHaveLength(0);
    expect(rig.timers.size).toBe(0);
    rig.scheduler.dispose();
  });

  test("앱 자리에서 선점→서명→발주→실행 기록→15:40 정산이 WASM 코어로 끝까지 돈다", async () => {
    const rig = makeConnectedRig({ nowMs: KST_2027_01_18_10_00 });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(1);
    expect(rig.placedOrders[0]!.idempotencyKey).toBe("acc-rule-0001-20270118");
    expect(rig.placedOrders[0]!.command).toEqual({
      type: "place",
      target: { broker: "kiwoom", brokerAccount: "1234567890" },
      symbol: "005930",
      side: "buy",
      venue: "krx",
      price: { kind: "limit", price: 71_000 },
      quantity: 2,
    });
    expect(rig.fetchLog.some((entry) => entry.url.endsWith("/v1/accumulate/claims") && (entry.body as { origin: string }).origin === "app")).toBe(true);
    expect(rig.recordedServerRuns[0]!.reply).toEqual({ type: "accepted", orderNo: "0000777", duplicate: false });
    expect(useAccumulateWorkerStore.getState().snapshot?.todaySpentWon).toBe(142_000);
    expect(useAccumulateWorkerStore.getState().snapshot?.pendingCount).toBe(1);

    rig.fills.push({ orderNo: "777", side: "buy", quantity: 2, price: 71_000 });
    rig.setNow(KST_2027_01_18_15_45);
    await rig.scheduler.onMessage("tick", undefined);
    await vi.waitFor(() => expect(useAccumulateWorkerStore.getState().snapshot?.pendingCount).toBe(0));
    expect(rig.toasts.some((line) => line.includes("체결 완료"))).toBe(true);

    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("회차 선점이 409로 거절되면 주문을 보내지 않아 이중 매수를 막는다", async () => {
    const rig = makeConnectedRig({ claimStatus: 409 });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.fetchLog.some((entry) => entry.url.endsWith("/v1/accumulate/claims"))).toBe(true));
    await flush();
    expect(rig.placedOrders).toHaveLength(0);
    expect(rig.recordedServerRuns).toHaveLength(0);
    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("키 주인이 아니면 선점과 발주 없이 건너뜀을 기록한다", async () => {
    const rig = makeConnectedRig({ owned: false });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(0);
    expect(rig.fetchLog.some((entry) => entry.url.endsWith("/v1/accumulate/claims"))).toBe(false);
    expect(rig.recordedServerRuns[0]!.reply).toEqual({ type: "skipped", reason: "order_switch_off" });
    expect(useAccumulateWorkerStore.getState().detailReasons["rule-0001|20270118"]).toBe("account_unavailable");
    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("15:16 이후에 깨어나면 발주하지 않고 놓침(missed)으로 기록한다", async () => {
    const rig = makeConnectedRig({ nowMs: KST_2027_01_18_15_20 });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(0);
    expect(rig.recordedServerRuns[0]!.reply).toEqual({ type: "skipped", reason: "missed" });
    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("register 훅은 웹 자리에서는 모으기 메시지를 거절해 비활성 상태를 유지한다", async () => {
    const host: AccumulateHost = {
      auditOrigin: "https://tikk.test",
      place: () => "web",
      now: () => KST_2027_01_18_10_00,
      setTimer: () => 1,
      clearTimer: () => undefined,
      keys: () => [],
      accountOf: () => null,
      isKeyOwned: () => false,
      orderSwitchOn: () => false,
      query: async () => ({ status: "err", error: { code: "not_connected", manualActionRequired: false } }),
      placeOrder: async (order) => ({ key: order.idempotencyKey, outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } }),
      broadcast: () => undefined,
    };
    const hook = createAccumulateHook(host);
    hook.onReady?.();
    await expect(hook.onMessage?.("status", undefined)).rejects.toThrow();
    expect(hook.replay?.()).toEqual([]);
    hook.dispose?.();
  });
});
