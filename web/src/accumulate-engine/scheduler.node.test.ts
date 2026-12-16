/// <reference lib="dom" />
import { readFileSync } from "node:fs";
import { initSync } from "../wasm/accumulate/accumulate.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { EngineReply } from "../feed/enginePort";
import type { AccumulateHost } from "../vault/engine/accumulateHook";
import { attachDesktopAccumulateBridge, defaultFetchMarketContext, type AccumulatePortChannel, useAccumulateWorkerStore } from "./appBridge";
import { createAccumulateHook } from "./register";
import { wasmAccumulateCore } from "./wasmCore";

import { flush, KST_2027_01_18_10_00, KST_2027_01_18_15_20, KST_2027_01_18_15_45, makeConnectedRig, SAMPLE_RULE } from "./schedulerRig";

initSync({ module: readFileSync(new URL("../wasm/accumulate/accumulate_bg.wasm", import.meta.url)) });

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
      isKeyOwnershipPending: () => false,
      isKeyAccountPending: () => false,
      loadState: async () => null,
      saveState: async () => undefined,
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

  test("서명에 실패하면 선점을 호출하지 않고 서명 복구 뒤 같은 날 재시도로 체결된다", async () => {
    let failSign = true;
    const rig = makeConnectedRig({ signFails: () => failSign });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await flush();
    expect(rig.fetchLog.some((entry) => entry.url.endsWith("/v1/accumulate/claims"))).toBe(false);
    expect(rig.placedOrders).toHaveLength(0);

    failSign = false;
    await rig.scheduler.onMessage("tick", undefined);
    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(1);
    expect(rig.recordedServerRuns[0]!.reply).toEqual({ type: "accepted", orderNo: "0000777", duplicate: false });

    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("일시정지·일일 한도·당일 집행액·미체결 목록이 워커 재시작 뒤에도 유지된다", async () => {
    const persistedBox = { value: null as unknown };
    const secondRule: SignedAccumulateRule = {
      ...SAMPLE_RULE,
      rule: { ...SAMPLE_RULE.rule, id: "rule-0002", atMinute: 10 * 60 + 30 },
    };

    const first = makeConnectedRig({ nowMs: KST_2027_01_18_10_00, rules: [SAMPLE_RULE, secondRule], persistedBox });
    first.bridge.start();
    first.scheduler.onReady();
    first.emitState("ready");
    await first.scheduler.onMessage("set_settings", { paused: false, dailyLimitWon: 200_000 });
    await vi.waitFor(() => expect(first.recordedServerRuns).toHaveLength(1));
    expect(first.placedOrders).toHaveLength(1);
    first.bridge.stop();
    first.scheduler.dispose();

    const restarted = makeConnectedRig({
      nowMs: Date.parse("2027-01-18T10:35:00+09:00"),
      rules: [SAMPLE_RULE, secondRule],
      persistedBox,
    });
    restarted.bridge.start();
    restarted.scheduler.onReady();
    restarted.emitState("ready");

    await vi.waitFor(() => expect(restarted.recordedServerRuns.some((run) => run.ruleId === "rule-0002")).toBe(true));
    expect(restarted.placedOrders).toHaveLength(0);
    expect(useAccumulateWorkerStore.getState().detailReasons["rule-0002|20270118"]).toBe("over_daily_limit");
    expect(useAccumulateWorkerStore.getState().snapshot?.dailyLimitWon).toBe(200_000);
    expect(useAccumulateWorkerStore.getState().snapshot?.todaySpentWon).toBe(142_000);
    expect(useAccumulateWorkerStore.getState().snapshot?.pendingCount).toBe(1);

    await restarted.scheduler.onMessage("set_settings", { paused: true });
    restarted.bridge.stop();
    restarted.scheduler.dispose();

    const third = makeConnectedRig({ nowMs: Date.parse("2027-01-19T10:00:00+09:00"), rules: [SAMPLE_RULE], persistedBox });
    third.bridge.start();
    third.scheduler.onReady();
    third.emitState("ready");
    await vi.waitFor(() => expect(third.recordedServerRuns).toHaveLength(1));
    expect(third.placedOrders).toHaveLength(0);
    expect(useAccumulateWorkerStore.getState().snapshot?.paused).toBe(true);
    expect(useAccumulateWorkerStore.getState().snapshot?.todaySpentWon).toBe(0);
    expect(useAccumulateWorkerStore.getState().snapshot?.pendingCount).toBe(0);
    third.bridge.stop();
    third.scheduler.dispose();
  });

  test("주문 결과가 unknown이면 즉시 refused를 기록하지 않고 order_resolved 확정 뒤 accepted와 정산을 이어간다", async () => {
    const rig = makeConnectedRig({
      nowMs: KST_2027_01_18_10_00,
      placeOrder: async (order) => ({
        key: order.idempotencyKey,
        outcome: { status: "err", error: { code: "unknown", manualActionRequired: true } },
      }),
    });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.placedOrders).toHaveLength(1));
    await flush();
    expect(rig.recordedServerRuns).toHaveLength(0);
    expect(useAccumulateWorkerStore.getState().snapshot?.todaySpentWon).toBe(142_000);

    rig.scheduler.onOrderEvent({ type: "order_closed", key: "acc-rule-0001-20270118", result: { result: "unknown" } });
    await flush();
    expect(rig.recordedServerRuns).toHaveLength(0);

    rig.fills.push({ orderNo: "0000888", side: "buy", quantity: 2, price: 71_000 });
    rig.scheduler.onOrderEvent({
      type: "order_closed",
      key: "acc-rule-0001-20270118",
      result: { result: "resolved", orderNo: "0000888", by: "probe" },
    });

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.recordedServerRuns[0]!.reply).toEqual({ type: "accepted", orderNo: "0000888", duplicate: false });
    await vi.waitFor(() => expect(useAccumulateWorkerStore.getState().snapshot?.pendingCount).toBe(0));
    expect(rig.toasts.some((line) => line.includes("체결 완료"))).toBe(true);
    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("계좌 이벤트 연타 시 fills 조회가 직렬화되고 실패 시 지수 백오프로 재시도한다", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let shouldFail = false;
    let releaseFirst!: () => void;
    let firstBlocked = true;

    const rig = makeConnectedRig({
      nowMs: KST_2027_01_18_10_00,
      fillsQuery: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (firstBlocked) {
          firstBlocked = false;
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        inFlight -= 1;
        if (shouldFail) return { status: "err", error: { code: "broker_unavailable", manualActionRequired: false } };
        return { status: "ok", reply: { type: "fills", items: [] } };
      },
    });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));

    const accountEvent = {
      type: "account" as const,
      target: { broker: "kiwoom", brokerAccount: "1234567890" },
      update: { type: "order_changed" as const, orderNo: "0000777", filledQuantity: 0 },
    };
    rig.scheduler.onOrderEvent(accountEvent);
    rig.scheduler.onOrderEvent(accountEvent);
    rig.scheduler.onOrderEvent(accountEvent);
    await flush();
    expect(maxInFlight).toBe(1);
    releaseFirst();
    await flush();
    expect(maxInFlight).toBe(1);

    shouldFail = true;
    rig.setNow(KST_2027_01_18_15_45);
    await rig.scheduler.onMessage("tick", undefined);
    const firstTimer = [...rig.timers.values()].at(-1);
    expect(firstTimer?.ms).toBeGreaterThanOrEqual(5_000);

    rig.setNow(KST_2027_01_18_15_45 + 5_000);
    await rig.scheduler.onMessage("tick", undefined);
    const secondTimer = [...rig.timers.values()].at(-1);
    expect(secondTimer?.ms).toBeGreaterThanOrEqual(10_000);

    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("F2: WASM 적재 중 onLocked가 호출되면 적재 완료 뒤 스케줄러를 활성화하지 않는다", async () => {
    let resolveWasm!: (bytes: ArrayBuffer) => void;
    const wasmBytes = readFileSync(new URL("../wasm/accumulate/accumulate_bg.wasm", import.meta.url));
    const snapshots: unknown[] = [];
    const host: AccumulateHost = {
      auditOrigin: "https://tikk.test",
      place: () => "app",
      now: () => KST_2027_01_18_10_00,
      setTimer: () => 1,
      clearTimer: () => undefined,
      keys: () => [],
      accountOf: () => null,
      isKeyOwned: () => false,
      isKeyOwnershipPending: () => false,
      isKeyAccountPending: () => false,
      loadState: async () => null,
      saveState: async () => undefined,
      query: async () => ({ status: "err", error: { code: "not_connected", manualActionRequired: false } }),
      placeOrder: async (order) => ({ key: order.idempotencyKey, outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } }),
      broadcast: (event) => snapshots.push(event),
      loadWasm: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveWasm = resolve;
        }),
    };

    const hook = createAccumulateHook(host);
    hook.onReady?.();
    hook.onLocked?.();
    resolveWasm(wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength));
    await flush();

    expect(snapshots).toHaveLength(0);
    hook.dispose?.();
  });

  test("F3: 키 선점이 끝나기 전에는 건너뜀을 기록하지 않고 완료 뒤 실행한다", async () => {
    const rig = makeConnectedRig({ owned: false, ownershipPending: true });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await flush();
    expect(rig.recordedServerRuns).toHaveLength(0);
    expect(rig.placedOrders).toHaveLength(0);

    rig.setOwned(true);
    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(1);
    expect(rig.recordedServerRuns[0]!.reply).toEqual({ type: "accepted", orderNo: "0000777", duplicate: false });

    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("F7: 한투 계좌번호는 하이픈 유무와 무관하게 일치한다", async () => {
    const kisSignedRule: SignedAccumulateRule = {
      ...SAMPLE_RULE,
      rule: {
        ...SAMPLE_RULE.rule,
        id: "rule-kis-1",
        target: { broker: "kis", brokerAccount: "50012356-01" },
      },
    };
    const rig = makeConnectedRig({
      broker: "kis",
      keyAccountNo: "5001235601",
      rules: [kisSignedRule],
    });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(1);
    expect(rig.recordedServerRuns[0]!.reply).toEqual({ type: "accepted", orderNo: "0000777", duplicate: false });

    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("F11: 실행 이력 조회 실패 시 허위 missed를 기록하지 않고, 주문가능금액 일시 오류는 보류 후 재시도한다", async () => {
    let runsStatus = 500;
    const missedRig = makeConnectedRig({ nowMs: KST_2027_01_18_15_20, runsStatus: () => runsStatus });
    missedRig.bridge.start();
    missedRig.scheduler.onReady();
    missedRig.emitState("ready");
    await flush();
    expect(missedRig.recordedServerRuns).toHaveLength(0);
    expect([...missedRig.timers.values()].at(-1)?.ms).toBeGreaterThanOrEqual(5_000);
    runsStatus = 200;
    await missedRig.scheduler.onMessage("tick", undefined);
    await vi.waitFor(() => expect(missedRig.recordedServerRuns).toHaveLength(1));
    expect(missedRig.recordedServerRuns[0]!.reply).toEqual({ type: "skipped", reason: "missed" });
    missedRig.bridge.stop();
    missedRig.scheduler.dispose();

    let transient = true;
    const bpRig = makeConnectedRig({
      nowMs: KST_2027_01_18_10_00,
      buyingPowerOutcome: async () =>
        transient
          ? { status: "err", error: { code: "rate_limited", manualActionRequired: false } }
          : { status: "ok", reply: { type: "buying_power", power: { cashWon: 500_000, cashQuantity: 7, depositWon: 500_000, unpaidWon: 0 } } },
    });
    bpRig.bridge.start();
    bpRig.scheduler.onReady();
    bpRig.emitState("ready");
    await flush();
    expect(bpRig.recordedServerRuns).toHaveLength(0);
    expect(bpRig.placedOrders).toHaveLength(0);

    transient = false;
    await bpRig.scheduler.onMessage("tick", undefined);
    await vi.waitFor(() => expect(bpRig.recordedServerRuns).toHaveLength(1));
    expect(bpRig.placedOrders).toHaveLength(1);
    bpRig.bridge.stop();
    bpRig.scheduler.dispose();
  });

  test("F12: 호가·거래정지·VI 문맥을 채우고 휴장일 목록으로 주간 이월과 자정 갱신을 수행한다", async () => {
    const context = await defaultFetchMarketContext("005930", true, {
      fetchQuotes: async () => [{ symbol: "005930", price: 70_500, change: 0, changeRate: 0, volume: 100, t: 1, source: "polled", venue: "krx" }],
      fetchSymbolInfo: async () => ({ code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true, tradingHalted: true }),
      fetchOrderBook: async () => ({
        symbol: "005930",
        asks: [
          { price: 70_700, quantity: 10 },
          { price: 70_600, quantity: 20 },
        ],
        bids: [],
        totalAskQuantity: 30,
        totalBidQuantity: 0,
        afterHoursAskQuantity: null,
        afterHoursBidQuantity: null,
        bookTime: "10:00:00",
        expected: null,
      }),
      readViActive: () => true,
    });
    expect(context).toEqual({ currentWon: 70_500, bestAskWon: 70_600, halted: true, viActive: true });

    const fridayWeeklyRule: SignedAccumulateRule = {
      ...SAMPLE_RULE,
      signedAtMs: Date.parse("2026-12-01T10:00:00+09:00"),
      rule: {
        ...SAMPLE_RULE.rule,
        id: "rule-fri-weekly",
        cycle: { kind: "weekly", weekdays: 1 << 4 },
        expiresAtMs: Date.parse("2027-03-01T00:00:00+09:00"),
      },
    };
    const mondayAfterXmas = Date.parse("2026-12-28T10:00:00+09:00");
    const rig = makeConnectedRig({
      nowMs: mondayAfterXmas,
      rules: [fridayWeeklyRule],
      closedDays: ["20261225"],
    });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(1);
    expect(rig.recordedServerRuns[0]!.runDate).toBe("20261228");
    expect(rig.bridgeTimers.size).toBe(1);

    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("F16: 비동기 브리지 부착 시 이미 ready인 포트에서 status를 요청하고 먼저 도착한 이벤트를 재생한다", () => {
    const requested: string[] = [];
    const port: AccumulatePortChannel = {
      request: (msg) => {
        if (msg.type === "accumulate" && typeof msg.action === "string") requested.push(msg.action);
        return 1;
      },
      subscribe: (sink) => {
        sink.state?.("ready");
        return () => undefined;
      },
    };
    const buffered: EngineReply[] = [
      {
        type: "accumulate_event",
        event: {
          kind: "snapshot",
          snapshot: {
            active: true,
            paused: true,
            dailyLimitWon: 500_000,
            ruleCount: 2,
            todaySpentWon: 100_000,
            nextWakeMs: null,
            nextRuns: [],
            pendingCount: 0,
          },
        },
      },
    ];
    const stop = attachDesktopAccumulateBridge(port, { fetchRules: async () => [] }, buffered);
    expect(requested).toContain("status");
    expect(requested).toContain("sync_calendar");
    expect(useAccumulateWorkerStore.getState().snapshot?.paused).toBe(true);
    expect(useAccumulateWorkerStore.getState().snapshot?.dailyLimitWon).toBe(500_000);
    stop();
  });

  test("F18: 키움 계좌가 엔진 조회(ka00001)로 늦게 확인되면 당일 규칙을 영구 skipped로 봉인하지 않고 계좌 확인 뒤 발주한다", async () => {
    const accountOfBox = { value: null as string | null };
    const rig = makeConnectedRig({ accountOfBox });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await flush();
    await rig.scheduler.onMessage("tick", undefined);
    await flush();
    expect(rig.recordedServerRuns).toHaveLength(0);
    expect(rig.placedOrders).toHaveLength(0);

    accountOfBox.value = "1234567890";
    rig.scheduler.onKeysChanged();
    await rig.scheduler.onMessage("tick", undefined);
    await flush();

    expect(rig.recordedServerRuns.map((record) => record.reply)).toEqual([{ type: "accepted", orderNo: "0000777", duplicate: false }]);
    expect(rig.placedOrders).toHaveLength(1);
    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("F18: 키움 계좌 조회가 확정적으로 실패하면(isKeyAccountPending=false) unavailable로 skipped/order_switch_off를 기록한다", async () => {
    const accountOfBox = { value: null as string | null };
    const accountPendingBox = { value: true };
    const rig = makeConnectedRig({ accountOfBox, accountPendingBox });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await flush();
    await rig.scheduler.onMessage("tick", undefined);
    await flush();
    expect(rig.recordedServerRuns).toHaveLength(0);

    accountPendingBox.value = false;
    rig.scheduler.onKeysChanged();
    await rig.scheduler.onMessage("tick", undefined);
    await flush();

    expect(rig.recordedServerRuns.map((record) => record.reply)).toEqual([{ type: "skipped", reason: "order_switch_off" }]);
    expect(rig.placedOrders).toHaveLength(0);
    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("B7: tick 중 예외가 나도 멈추지 않고 백오프 타이머를 잡아 다음 깨우기에서 정상 실행한다", async () => {
    let planCalls = 0;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rig = makeConnectedRig({
      nowMs: KST_2027_01_18_10_00,
      core: {
        ...wasmAccumulateCore,
        planDay: (input) => {
          planCalls += 1;
          if (planCalls === 1) throw new Error("planDay transient failure");
          return wasmAccumulateCore.planDay(input);
        },
      },
    });
    rig.bridge.start();
    rig.scheduler.onReady();
    rig.emitState("ready");

    await flush();
    expect(planCalls).toBe(1);
    expect(rig.timers.size).toBe(1);
    expect(warnSpy).toHaveBeenCalled();

    const [timerId, timer] = [...rig.timers.entries()][0]!;
    rig.timers.delete(timerId);
    rig.setNow(KST_2027_01_18_10_00 + timer.ms);
    timer.run();

    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(1);
    rig.bridge.stop();
    rig.scheduler.dispose();
  });

  test("계정 전환 시 createAccumulateHook.onAccountReset이 이전 스케줄러를 폐기해 지연 저장을 차단하고 새 계정용 인스턴스를 만든다", async () => {
    let persisted: unknown = {
      version: 1,
      settings: { paused: false, dailyLimitWon: 300_000 },
      tradingDay: "20270118",
      todayLiveSpentWon: 142_000,
      pendingOrders: [],
      unresolvedOrders: [],
      pendingRecords: [],
    };
    const wasmBytes = readFileSync(new URL("../wasm/accumulate/accumulate_bg.wasm", import.meta.url));
    const saved: unknown[] = [];
    const broadcasts: unknown[] = [];
    const slowLoad = { release: null as ((value: unknown) => void) | null };
    let holdFirstLoad = false;
    const timers = new Set<number>();
    let nextTimer = 1;
    const host: AccumulateHost = {
      auditOrigin: "https://tikk.test",
      place: () => "app",
      now: () => KST_2027_01_18_10_00,
      setTimer: () => {
        const id = nextTimer++;
        timers.add(id);
        return id;
      },
      clearTimer: (id) => {
        timers.delete(id as number);
      },
      keys: () => [],
      accountOf: () => null,
      isKeyOwned: () => false,
      isKeyOwnershipPending: () => false,
      isKeyAccountPending: () => false,
      loadState: () => {
        if (holdFirstLoad) {
          holdFirstLoad = false;
          return new Promise<unknown>((resolve) => {
            slowLoad.release = resolve;
          });
        }
        return Promise.resolve(persisted);
      },
      saveState: async (state) => {
        saved.push(state);
        persisted = state;
      },
      query: async () => ({ status: "err", error: { code: "not_connected", manualActionRequired: false } }),
      placeOrder: async (order) => ({ key: order.idempotencyKey, outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } }),
      broadcast: (event) => broadcasts.push(event),
      loadWasm: async () => wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
    };

    const hook = createAccumulateHook(host);
    hook.onReady?.();
    await vi.waitFor(() =>
      expect(broadcasts.some((event) => (event as { snapshot?: { dailyLimitWon?: number } }).snapshot?.dailyLimitWon === 300_000)).toBe(true),
    );

    const accountBState = {
      version: 1,
      settings: { paused: true, dailyLimitWon: 800_000 },
      tradingDay: "20270118",
      todayLiveSpentWon: 0,
      pendingOrders: [],
      unresolvedOrders: [],
      pendingRecords: [],
    };
    persisted = accountBState;
    saved.length = 0;
    broadcasts.length = 0;

    hook.onAccountReset?.();
    expect(timers.size).toBe(0);
    expect(broadcasts.at(-1)).toEqual({
      kind: "snapshot",
      snapshot: {
        active: false,
        paused: false,
        dailyLimitWon: 1_000_000,
        ruleCount: 0,
        todaySpentWon: 0,
        nextWakeMs: null,
        nextRuns: [],
        pendingCount: 0,
      },
    });

    hook.onReady?.();
    await vi.waitFor(() =>
      expect(broadcasts.some((event) => (event as { snapshot?: { dailyLimitWon?: number; paused?: boolean } }).snapshot?.dailyLimitWon === 800_000)).toBe(true),
    );
    const latestB = broadcasts.at(-1) as { snapshot: { paused: boolean; dailyLimitWon: number; todaySpentWon: number; pendingCount: number } };
    expect(latestB.snapshot).toMatchObject({ paused: true, dailyLimitWon: 800_000, todaySpentWon: 0, pendingCount: 0 });
    expect(saved).toEqual([]);

    holdFirstLoad = true;
    hook.onAccountReset?.();
    const pendingSet = hook.onMessage?.("set_settings", { paused: false, dailyLimitWon: 250_000 });
    await flush();
    hook.onAccountReset?.();
    slowLoad.release?.(accountBState);
    await expect(pendingSet).rejects.toThrow("accumulate state unavailable");
    expect(saved).toEqual([]);

    hook.dispose?.();
  });
});
