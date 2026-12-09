/// <reference lib="dom" />
import { readFileSync } from "node:fs";
import { initSync } from "../wasm/accumulate/accumulate.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { defaultFetchMarketContext, useAccumulateWorkerStore } from "./appBridge";
import { flush, KST_2027_01_18_10_00, makeConnectedRig } from "./schedulerRig";

initSync({ module: readFileSync(new URL("../wasm/accumulate/accumulate_bg.wasm", import.meta.url)) });

afterEach(() => {
  useAccumulateWorkerStore.getState().reset();
  vi.restoreAllMocks();
});

type Rig = ReturnType<typeof makeConnectedRig>;

function start(rig: Rig): void {
  rig.bridge.start();
  rig.scheduler.onReady();
  rig.emitState("ready");
}

function stop(rig: Rig): void {
  rig.bridge.stop();
  rig.scheduler.dispose();
}

async function settle(rig: Rig): Promise<void> {
  await flush();
  await rig.scheduler.onMessage("tick", undefined);
  await flush();
}

const pendingRecordsOf = (box: { value: unknown }): unknown[] => (box.value as { pendingRecords?: unknown[] } | null)?.pendingRecords ?? [];

const unresolvedOutcome = async (order: { idempotencyKey: string }) => ({
  key: order.idempotencyKey,
  outcome: { status: "err" as const, error: { code: "unknown" as const, manualActionRequired: true } },
});

describe("모으기 주문 안전", () => {
  test("F19: 선점 응답이 끊기면 같은 회차를 다시 선점해 한 번만 발주한다", async () => {
    let claimFails = true;
    const rig = makeConnectedRig({ claimFails: () => claimFails });
    start(rig);
    await settle(rig);
    expect(rig.placedOrders).toHaveLength(0);

    claimFails = false;
    await settle(rig);
    await vi.waitFor(() => expect(rig.recordedServerRuns).toHaveLength(1));
    expect(rig.placedOrders).toHaveLength(1);
    stop(rig);
  });

  test.each(["network" as const, 400, 404, 503])("F20: 체결 접수 기록이 %s로 실패하면 저장해 두고 다시 보낸다", async (failure) => {
    let failing = true;
    const persistedBox = { value: null as unknown };
    const rig = makeConnectedRig({ persistedBox, recordFails: () => (failing ? failure : null) });
    start(rig);
    await vi.waitFor(() => expect(rig.placedOrders).toHaveLength(1));
    await settle(rig);
    expect(rig.recordedServerRuns).toHaveLength(0);
    expect(pendingRecordsOf(persistedBox)).toHaveLength(1);

    failing = false;
    rig.setNow(KST_2027_01_18_10_00 + 120_000);
    await settle(rig);
    expect(rig.recordedServerRuns.map((run) => run.reply)).toEqual([{ type: "accepted", orderNo: "0000777", duplicate: false }]);
    expect(pendingRecordsOf(persistedBox)).toHaveLength(0);
    expect(rig.placedOrders).toHaveLength(1);
    stop(rig);
  });

  test("F20: 보내지 못한 기록은 재시작하고 날짜가 바뀌어도 원래 회차로 남긴다", async () => {
    const persistedBox = { value: null as unknown };
    const first = makeConnectedRig({ persistedBox, recordFails: () => "network" });
    start(first);
    await vi.waitFor(() => expect(first.placedOrders).toHaveLength(1));
    await settle(first);
    stop(first);

    const nextDay = makeConnectedRig({ nowMs: Date.parse("2027-01-19T08:00:00+09:00"), persistedBox });
    start(nextDay);
    await vi.waitFor(() => expect(nextDay.recordedServerRuns.map((run) => run.runDate)).toEqual(["20270118"]));
    expect(nextDay.placedOrders).toHaveLength(0);
    stop(nextDay);
  });

  test("F20: 결과를 모르는 주문은 날짜가 바뀌어도 남아 확정되면 기록한다", async () => {
    const rig = makeConnectedRig({ placeOrder: unresolvedOutcome });
    start(rig);
    await vi.waitFor(() => expect(rig.placedOrders).toHaveLength(1));
    await flush();

    rig.setNow(Date.parse("2027-01-19T08:00:00+09:00"));
    await settle(rig);
    rig.scheduler.onOrderEvent({ type: "order_closed", key: "acc-rule-0001-20270118", result: { result: "resolved", orderNo: "0000888", by: "probe" } });
    await vi.waitFor(() => expect(rig.recordedServerRuns.map((run) => [run.runDate, run.reply.type])).toContainEqual(["20270118", "accepted"]));
    stop(rig);
  });

  test("F20: 장부가 더는 확정할 수 없는 지난 미해결 주문은 결과 모름으로 기록하고 지운다", async () => {
    const rig = makeConnectedRig({ placeOrder: unresolvedOutcome });
    start(rig);
    await vi.waitFor(() => expect(rig.placedOrders).toHaveLength(1));
    await flush();

    rig.setNow(Date.parse("2027-01-20T08:00:00+09:00"));
    await settle(rig);
    expect(rig.recordedServerRuns.map((run) => [run.runDate, run.reply])).toEqual([["20270118", { type: "refused", error: { code: "unknown", manualActionRequired: false } }]]);
    expect(useAccumulateWorkerStore.getState().snapshot?.pendingCount).toBe(0);
    stop(rig);
  });

  test("F19: 발주 중에 앱이 죽으면 재시작한 앱이 같은 회차를 다시 발주하지 않는다", async () => {
    const persistedBox = { value: null as unknown };
    const first = makeConnectedRig({ persistedBox, placeOrder: () => new Promise(() => undefined) });
    start(first);
    await vi.waitFor(() => expect(first.placedOrders).toHaveLength(1));
    stop(first);

    const restarted = makeConnectedRig({ persistedBox });
    start(restarted);
    await settle(restarted);
    expect(restarted.placedOrders).toHaveLength(0);
    stop(restarted);
  });

  test("F21: 저장 상태를 읽지 못하면 발주와 저장을 미루고 읽은 뒤 일시정지를 지킨다", async () => {
    let loadFails = true;
    const saved = { version: 1, settings: { paused: true, dailyLimitWon: 200_000 }, tradingDay: "20270118", todayLiveSpentWon: 0, pendingOrders: [], unresolvedOrders: [] };
    const persistedBox = { value: saved as unknown };
    const rig = makeConnectedRig({ persistedBox, loadFails: () => loadFails });
    start(rig);
    await settle(rig);
    await expect(rig.scheduler.onMessage("set_settings", { dailyLimitWon: 900_000 })).rejects.toThrow();
    expect(rig.placedOrders).toHaveLength(0);
    expect(rig.recordedServerRuns).toHaveLength(0);
    expect(persistedBox.value).toEqual(saved);
    expect([...rig.timers.values()].at(-1)?.ms).toBeGreaterThanOrEqual(5_000);

    loadFails = false;
    await settle(rig);
    expect(rig.placedOrders).toHaveLength(0);
    expect(rig.recordedServerRuns).toHaveLength(1);
    expect(useAccumulateWorkerStore.getState().detailReasons["rule-0001|20270118"]).toBe("paused");
    stop(rig);
  });

  test("F22: 시세 맥락을 읽지 못하면 건너뜀을 남기지 않고 보류했다가 다시 시도한다", async () => {
    let marketFails = true;
    const rig = makeConnectedRig({ marketFails: () => marketFails });
    start(rig);
    await settle(rig);
    expect(rig.placedOrders).toHaveLength(0);
    expect(rig.recordedServerRuns).toHaveLength(0);

    marketFails = false;
    await settle(rig);
    await vi.waitFor(() => expect(rig.placedOrders).toHaveLength(1));
    stop(rig);
  });

  test("F22: 현재가나 거래정지 조회가 실패하면 시세 맥락 전체를 실패로 돌려준다", async () => {
    const quote = async () => [{ symbol: "005930", price: 70_500, change: 0, changeRate: 0, volume: 100, t: 1, source: "polled" as const, venue: "krx" as const }];
    const info = async () => ({ code: "005930", name: "삼성전자", kind: "common" as const, market: "kospi" as const, nxtEnabled: true, tradingHalted: false });
    const failed = async (): Promise<never> => {
      throw new Error("unavailable");
    };
    await expect(defaultFetchMarketContext("005930", false, { fetchQuotes: failed, fetchSymbolInfo: info })).rejects.toThrow();
    await expect(defaultFetchMarketContext("005930", false, { fetchQuotes: quote, fetchSymbolInfo: failed })).rejects.toThrow();
  });

  test("F27: 대상 계좌 키가 확정 불가면 계좌를 모르는 다른 키가 있어도 바로 건너뜀을 기록한다", async () => {
    const rig = makeConnectedRig({ owned: false, extraKeys: [{ id: "O".repeat(43), broker: "kiwoom", alias: "계좌2", disabled: false }] });
    start(rig);
    await settle(rig);
    expect(rig.recordedServerRuns.map((run) => run.reply)).toEqual([{ type: "skipped", reason: "order_switch_off" }]);
    stop(rig);
  });

  test("F29: 일시정지 중에는 계좌 확인을 기다리지 않고 바로 건너뜀을 기록한다", async () => {
    const accountOfBox = { value: null as string | null };
    const persistedBox = { value: { version: 1, settings: { paused: true, dailyLimitWon: 200_000 }, tradingDay: "20270118", todayLiveSpentWon: 0, pendingOrders: [], unresolvedOrders: [] } as unknown };
    const rig = makeConnectedRig({ accountOfBox, persistedBox });
    start(rig);
    await settle(rig);
    expect(rig.recordedServerRuns).toHaveLength(1);
    expect(useAccumulateWorkerStore.getState().detailReasons["rule-0001|20270118"]).toBe("paused");
    stop(rig);
  });
});
