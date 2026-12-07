import { afterEach, describe, expect, test, vi } from "vitest";
import type { TradingExecution } from "../api/generated/TradingExecution";
import type { TradingExecutionHistory } from "../api/generated/TradingExecutionHistory";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import {
  createMemoryHistoryStore,
  historyCacheKey,
  isConfirmedDay,
  wireHistoryCacheLifecycle,
} from "./historyCache";
import { opaqueAccountRef } from "./opaqueAccount";
import { contiguousUncachedRanges, fetchPublicExecutionHistoryWith } from "./publicHistory";

const SAMPLE_FILL: TradingExecution = {
  orderNo: "B1",
  code: "005930",
  name: "삼성전자",
  side: "buy",
  quantity: 10,
  price: 70_000,
  time: "09:05:00",
  venue: "krx",
};

afterEach(() => {
  useAccountStore.setState({ status: null, pushes: 0, loginFailure: null });
  useKeyPresenceStore.getState().setEngine("off");
});

describe("opaqueAccountRef", () => {
  test("never exposes raw broker account digits and is deterministic", async () => {
    const raw = "kiwoom:5000000100";
    const first = await opaqueAccountRef(raw);
    const second = await opaqueAccountRef(raw);
    expect(first).toBe(second);
    expect(first).toMatch(/^acc_[0-9a-f]{24}$/);
    expect(first).not.toContain("5000000100");
    expect(first).not.toContain("kiwoom");
  });
});

describe("historyCache rules", () => {
  test("caches only days strictly before today and uses opaque keys", async () => {
    const store = createMemoryHistoryStore();
    const opaque = await opaqueAccountRef("kiwoom:5000000100");
    expect(historyCacheKey("acct-1", opaque, "2026-11-06")).not.toContain("5000000100");

    expect(isConfirmedDay("2026-11-09", "2026-11-09")).toBe(false);
    expect(isConfirmedDay("2026-11-10", "2026-11-09")).toBe(false);
    expect(isConfirmedDay("2026-11-08", "2026-11-09")).toBe(true);

    expect(await store.putConfirmed("acct-1", opaque, "2026-11-09", "2026-11-09", [SAMPLE_FILL])).toBe(false);
    expect(await store.get("acct-1", opaque, "2026-11-09")).toBeUndefined();

    expect(await store.putConfirmed("acct-1", opaque, "2026-11-06", "2026-11-09", [SAMPLE_FILL])).toBe(true);
    expect(await store.get("acct-1", opaque, "2026-11-06")).toEqual([SAMPLE_FILL]);
  });

  test("enforces 400-day cap per account by evicting oldest days first", async () => {
    let clock = 1_000;
    const store = createMemoryHistoryStore(() => (clock += 1), 3);
    const opaque = await opaqueAccountRef("kiwoom:5000000100");

    await store.putConfirmed("acct-1", opaque, "2026-11-02", "2026-11-10", [SAMPLE_FILL]);
    await store.putConfirmed("acct-1", opaque, "2026-11-04", "2026-11-10", [SAMPLE_FILL]);
    await store.putConfirmed("acct-1", opaque, "2026-11-01", "2026-11-10", [SAMPLE_FILL]);
    await store.putConfirmed("acct-1", opaque, "2026-11-03", "2026-11-10", [SAMPLE_FILL]);

    expect(await store.countForAccount("acct-1")).toBe(3);
    expect(await store.get("acct-1", opaque, "2026-11-01")).toBeUndefined();
    expect(await store.get("acct-1", opaque, "2026-11-02")).toEqual([SAMPLE_FILL]);
    expect(await store.get("acct-1", opaque, "2026-11-03")).toEqual([SAMPLE_FILL]);
    expect(await store.get("acct-1", opaque, "2026-11-04")).toEqual([SAMPLE_FILL]);
  });

  test("clears account cache on logout, account switch, and key deletion", async () => {
    const store = createMemoryHistoryStore();
    const opaque = await opaqueAccountRef("kiwoom:5000000100");
    useAccountStore.setState({
      status: {
        state: "signed_in",
        provider: "google",
        accountId: "acct-a",
        signedInAt: 1,
        sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
      },
    });
    useKeyPresenceStore.getState().setEngine("ready");
    useKeyPresenceStore.getState().receiveKeys([{ id: "k1", broker: "kiwoom", alias: "주계좌" }]);
    const unwire = wireHistoryCacheLifecycle(store);

    try {
      await store.putConfirmed("acct-a", opaque, "2026-11-06", "2026-11-09", [SAMPLE_FILL]);
      expect(await store.countForAccount("acct-a")).toBe(1);

      useKeyPresenceStore.getState().receiveKeys([]);
      await Promise.resolve();
      expect(await store.countForAccount("acct-a")).toBe(0);

      await store.putConfirmed("acct-a", opaque, "2026-11-06", "2026-11-09", [SAMPLE_FILL]);
      await store.putConfirmed("acct-b", opaque, "2026-11-06", "2026-11-09", [SAMPLE_FILL]);
      useAccountStore.setState({
        status: {
          state: "signed_in",
          provider: "google",
          accountId: "acct-b",
          signedInAt: 2,
          sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
        },
      });
      await Promise.resolve();
      expect(await store.countForAccount("acct-a")).toBe(0);
      expect(await store.countForAccount("acct-b")).toBe(1);

      useAccountStore.setState({ status: { state: "signed_out" } });
      await Promise.resolve();
      expect(await store.countForAccount("acct-b")).toBe(0);
    } finally {
      unwire();
    }
  });
});

describe("fetchPublicExecutionHistoryWith", () => {
  test("serves cached confirmed day with 0 runtime calls and fetches today fresh", async () => {
    const store = createMemoryHistoryStore();
    const fetchFromRuntime = vi.fn(
      async (accountRef: string | null, range: readonly [string, string] | null): Promise<TradingExecutionHistory> => ({
        accountRef: accountRef ?? "kiwoom:5000000100",
        today: "2026-11-09",
        from: range?.[0] ?? "2026-11-06",
        to: range?.[1] ?? "2026-11-06",
        days: [{ day: range?.[0] ?? "2026-11-06", executions: [SAMPLE_FILL] }],
        pendingDays: 0,
      }),
    );

    const deps = {
      fetchFromRuntime,
      cache: store,
      accountId: () => "acct-1",
      todayKst: () => "2026-11-09",
      yieldLowPriority: async () => undefined,
    };

    const first = await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-06", "2026-11-06"]);
    expect(fetchFromRuntime).toHaveBeenCalledTimes(1);
    expect(first.days).toHaveLength(1);

    const second = await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-06", "2026-11-06"]);
    expect(fetchFromRuntime).toHaveBeenCalledTimes(1);
    expect(second.days).toEqual(first.days);

    await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-09", "2026-11-09"]);
    await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-09", "2026-11-09"]);
    expect(fetchFromRuntime).toHaveBeenCalledTimes(3);
  });

  test("splits contiguous uncached ranges in newest-first order", () => {
    const days = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];
    const cached = new Set(["2026-11-04"]);
    expect(contiguousUncachedRanges(days, cached)).toEqual([
      ["2026-11-05", "2026-11-06"],
      ["2026-11-02", "2026-11-03"],
    ]);
  });
});
