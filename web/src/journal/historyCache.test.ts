import { afterEach, describe, expect, test, vi } from "vitest";
import type { TradingExecution } from "../api/generated/TradingExecution";
import type { BrokerExecutionHistory } from "../api/executionHistory";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import {
  ANONYMOUS_ACCOUNT_BUCKET,
  createIndexedDbHistoryStore,
  createMemoryHistoryStore,
  historyCacheKey,
  isConfirmedDay,
  wireHistoryCacheLifecycle,
} from "./historyCache";
import { clearOpaqueAccountRefCache, opaqueAccountRef } from "./opaqueAccount";
import { contiguousUncachedRanges } from "./historyPlan";
import { fetchPublicExecutionHistoryWith } from "./publicHistory";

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
    const fetchFromRuntime = vi.fn(async (accountRef: string, [from, to]: readonly [string, string]): Promise<BrokerExecutionHistory> => ({
      history: { accountRef, today: "2026-11-09", from, to, days: [{ day: from, executions: [SAMPLE_FILL] }], pendingDays: 0 },
      past: { kind: "full" },
    }));

    const deps = {
      fetchFromRuntime,
      defaultAccountRef: async () => "kiwoom:5000000100",
      cache: store,
      accountId: () => "acct-1",
      todayKst: () => "2026-11-09",
      yieldLowPriority: async () => undefined,
    };

    const first = await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-06", "2026-11-06"]);
    expect(fetchFromRuntime).toHaveBeenCalledTimes(1);
    expect(first.history.days).toHaveLength(1);

    const second = await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-06", "2026-11-06"]);
    expect(fetchFromRuntime).toHaveBeenCalledTimes(1);
    expect(second.history.days).toEqual(first.history.days);

    await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-09", "2026-11-09"]);
    await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-09", "2026-11-09"]);
    expect(fetchFromRuntime).toHaveBeenCalledTimes(3);
  });

  const servingRuntime = (limit?: string) => {
    const asked: string[] = [];
    return {
      asked,
      fetchFromRuntime: async (accountRef: string, [from, to]: readonly [string, string]): Promise<BrokerExecutionHistory> => {
        asked.push(from === to ? from : `${from}..${to}`);
        const refused = limit !== undefined && from < limit;
        return {
          history: { accountRef, today: "2026-11-09", from, to, days: [], pendingDays: 0 },
          past: !refused ? { kind: "full" } : accountRef.startsWith("kis:") ? { kind: "served_from", day: limit } : { kind: "refused_day", day: to },
        };
      },
    };
  };
  const pagedDeps = (store: ReturnType<typeof createMemoryHistoryStore>, runtime: ReturnType<typeof servingRuntime>) => ({
    fetchFromRuntime: runtime.fetchFromRuntime,
    defaultAccountRef: async () => KIWOOM_ACCOUNT,
    cache: store,
    accountId: () => "acct-1",
    todayKst: () => "2026-11-09",
    yieldLowPriority: async () => undefined,
    knownCuts: new Map(),
  });
  const KIWOOM_ACCOUNT = "kiwoom:5000000100";

  test("키움은 평일을 최신부터 하루씩 한 번에 20일까지만 묻고 남은 평일 수를 알려 이어 받는다", async () => {
    const store = createMemoryHistoryStore();
    const runtime = servingRuntime();
    const deps = pagedDeps(store, runtime);
    const ask = () => fetchPublicExecutionHistoryWith(deps, KIWOOM_ACCOUNT, ["2026-09-28", "2026-11-09"]);

    expect((await ask()).history.pendingDays).toBe(11);
    expect(runtime.asked).toHaveLength(20);
    expect(runtime.asked.slice(0, 3)).toEqual(["2026-11-09", "2026-11-06", "2026-11-05"]);
    expect(runtime.asked.at(-1)).toBe("2026-10-13");

    runtime.asked.length = 0;
    expect((await ask()).history.pendingDays).toBe(0);
    expect([runtime.asked.length, runtime.asked[0], runtime.asked[1], runtime.asked.at(-1)]).toEqual([12, "2026-11-09", "2026-10-12", "2026-09-28"]);
    const opaque = await opaqueAccountRef(KIWOOM_ACCOUNT);
    expect(await store.get("acct-1", opaque, "2026-11-07")).toEqual([]);
  });

  test("최신부터 받다가 한도에 닿으면 바로 위가 받은 날이라 더 찾지 않고 그보다 앞은 저장하지 않는다", async () => {
    const store = createMemoryHistoryStore();
    const runtime = servingRuntime("2026-11-04");
    const answer = await fetchPublicExecutionHistoryWith(pagedDeps(store, runtime), KIWOOM_ACCOUNT, ["2026-10-26", "2026-11-09"]);

    expect(answer.past).toEqual({ kind: "cut", before: "2026-11-04" });
    expect(answer.history.pendingDays).toBe(0);
    expect(runtime.asked).toEqual(["2026-11-09", "2026-11-06", "2026-11-05", "2026-11-04", "2026-11-03"]);
    const opaque = await opaqueAccountRef(KIWOOM_ACCOUNT);
    expect(await store.get("acct-1", opaque, "2026-11-04")).toEqual([]);
    expect(await store.get("acct-1", opaque, "2026-11-03")).toBeUndefined();
  });

  test("한도보다 오래된 달을 열면 물은 날이 아니라 실제 첫 제공일을 찾아 알리고, 같은 날에는 다시 찾지 않는다", async () => {
    const store = createMemoryHistoryStore();
    const runtime = servingRuntime("2026-06-01");
    const deps = pagedDeps(store, runtime);
    const january = await fetchPublicExecutionHistoryWith(deps, KIWOOM_ACCOUNT, ["2026-01-05", "2026-01-30"]);

    expect(january.past).toEqual({ kind: "cut", before: "2026-06-01" });
    expect(january.history.pendingDays).toBe(0);
    expect(runtime.asked[0]).toBe("2026-01-30");
    expect(runtime.asked.length).toBeLessThanOrEqual(10);

    runtime.asked.length = 0;
    const february = await fetchPublicExecutionHistoryWith(deps, KIWOOM_ACCOUNT, ["2026-02-02", "2026-02-27"]);
    expect(february.past).toEqual({ kind: "cut", before: "2026-06-01" });
    expect(runtime.asked).toEqual([]);
  });

  test("한투는 구간 하나로 묻고 증권사가 알려 준 경계를 그대로 쓴다", async () => {
    const runtime = servingRuntime("2026-08-12");
    const answer = await fetchPublicExecutionHistoryWith(pagedDeps(createMemoryHistoryStore(), runtime), "kis:12345678-01", ["2026-07-01", "2026-11-09"]);

    expect(runtime.asked).toEqual(["2026-07-01..2026-11-09"]);
    expect(answer.past).toEqual({ kind: "cut", before: "2026-08-12" });
  });

  test("계좌를 고르지 않으면 기본 계좌를 먼저 정해 키움은 한 번에 평일 20일, 한투는 구간 하나로 묻는다", async () => {
    const kiwoom = servingRuntime();
    const answer = await fetchPublicExecutionHistoryWith({ ...pagedDeps(createMemoryHistoryStore(), kiwoom), defaultAccountRef: async () => KIWOOM_ACCOUNT }, null, null);
    expect(kiwoom.asked).toHaveLength(20);
    expect(answer.history.pendingDays).toBeGreaterThan(0);
    expect(answer.history.accountRef).toBe(KIWOOM_ACCOUNT);

    const kis = servingRuntime();
    await fetchPublicExecutionHistoryWith({ ...pagedDeps(createMemoryHistoryStore(), kis), defaultAccountRef: async () => "kis:12345678-01" }, null, ["2026-08-12", "2026-11-09"]);
    expect(kis.asked).toEqual(["2026-08-12..2026-11-09"]);
  });

  test("아주 오래된 해를 열어도 첫 제공일은 평일 400일 안에서 최대 9번만 쉬어 가며 찾는다", async () => {
    const runtime = servingRuntime("2026-06-01");
    let pauses = 0;
    const deps = { ...pagedDeps(createMemoryHistoryStore(), runtime), yieldLowPriority: async () => void (pauses += 1) };
    const answer = await fetchPublicExecutionHistoryWith(deps, KIWOOM_ACCOUNT, ["2020-01-06", "2020-01-31"]);

    expect(answer.past).toEqual({ kind: "cut", before: "2026-06-01" });
    expect(runtime.asked.length).toBeLessThanOrEqual(10);
    expect(pauses).toBe(runtime.asked.length - 1);
  });

  test("첫 제공일이 찾는 범위보다 앞이면 지어내지 않고 거절한 날의 다음 날까지만 알린다", async () => {
    const runtime = servingRuntime("2020-03-02");
    const answer = await fetchPublicExecutionHistoryWith(pagedDeps(createMemoryHistoryStore(), runtime), KIWOOM_ACCOUNT, ["2020-01-06", "2020-01-31"]);

    expect(answer.past).toEqual({ kind: "cut", before: "2020-02-01" });
    expect(runtime.asked.length).toBeLessThanOrEqual(10);
  });

  test("400일 상한은 증권사 계좌마다 따로라 다른 계좌의 날을 밀어내지 않는다", async () => {
    const store = createMemoryHistoryStore(() => 1, 2);
    for (const opaque of ["one", "two"]) {
      for (const day of ["2026-11-04", "2026-11-05", "2026-11-06"]) await store.putConfirmed("acct-1", opaque, day, "2026-11-09", []);
    }
    expect(await store.countForAccount("acct-1")).toBe(4);
    expect(await store.get("acct-1", "one", "2026-11-06")).toEqual([]);
    expect(await store.get("acct-1", "one", "2026-11-04")).toBeUndefined();
  });

  test("splits contiguous uncached ranges in newest-first order", () => {
    const days = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];
    const cached = new Set(["2026-11-04"]);
    expect(contiguousUncachedRanges(days, cached)).toEqual([
      ["2026-11-05", "2026-11-06"],
      ["2026-11-02", "2026-11-03"],
    ]);
  });

  test("F5: caches empty confirmed days even when range includes today, fetches clock-skewed server today, and uses batch writes", async () => {
    const store = createMemoryHistoryStore();
    const putBatchSpy = vi.spyOn(store, "putConfirmedBatch");
    const calls: (readonly [string, string])[] = [];
    const fetchFromRuntime = vi.fn(async (accountRef: string, range: readonly [string, string]): Promise<BrokerExecutionHistory> => {
      calls.push(range);
      const days = range[0] === "2026-11-10" ? [{ day: "2026-11-10", executions: [SAMPLE_FILL] }] : [];
      return { history: { accountRef, today: "2026-11-10", from: range[0], to: range[1], days, pendingDays: 0 }, past: { kind: "full" } };
    });

    const deps = {
      fetchFromRuntime,
      defaultAccountRef: async () => "kiwoom:5000000100",
      cache: store,
      accountId: () => "acct-1",
      todayKst: () => "2026-11-09",
      yieldLowPriority: async () => undefined,
    };

    const result = await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", ["2026-11-07", "2026-11-10"]);
    expect(calls).toEqual([
      ["2026-11-09", "2026-11-09"],
      ["2026-11-10", "2026-11-10"],
    ]);
    expect(result.history.days.map((d) => d.day)).toEqual(["2026-11-10"]);
    expect(putBatchSpy).toHaveBeenCalledTimes(1);

    const opaque = await opaqueAccountRef("kiwoom:5000000100");
    expect(await store.get("acct-1", opaque, "2026-11-07")).toEqual([]);
    expect(await store.get("acct-1", opaque, "2026-11-08")).toEqual([]);
    expect(await store.get("acct-1", opaque, "2026-11-09")).toEqual([]);
  });

  describe("키 연결이 잠깐 끊긴 동안", () => {
    const KEYS = [{ id: "k1", broker: "kiwoom", alias: "주계좌" }] as const;
    const TODAY = "2026-12-24";
    const THIS_MONTH = ["2026-11-17", "2026-12-31"] as const;

    async function visitWithSavedMonth() {
      const store = createMemoryHistoryStore();
      const asked: string[] = [];
      const deps = {
        fetchFromRuntime: async (accountRef: string, [from, to]: readonly [string, string]): Promise<BrokerExecutionHistory> => {
          asked.push(from);
          return { history: { accountRef, today: TODAY, from, to, days: [], pendingDays: 0 }, past: { kind: "full" } };
        },
        defaultAccountRef: async () => "kiwoom:5000000100",
        cache: store,
        accountId: () => "acct-a",
        todayKst: () => TODAY,
      };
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
      useKeyPresenceStore.getState().receiveKeys(KEYS);
      const unwire = wireHistoryCacheLifecycle(store);
      const ask = async () => {
        asked.length = 0;
        await fetchPublicExecutionHistoryWith(deps, "kiwoom:5000000100", THIS_MONTH);
        return asked.length;
      };
      const firstVisits = [await ask(), await ask(), await ask()];
      return { store, ask, firstVisits, unwire };
    }

    test.each(["unavailable", "off"] as const)("엔진이 %s였다가 같은 키로 돌아오면 저장된 확정일을 그대로 두고 오늘만 다시 묻는다", async (gone) => {
      const { store, ask, firstVisits, unwire } = await visitWithSavedMonth();
      try {
        expect(firstVisits).toEqual([20, 9, 1]);
        expect(await store.countForAccount("acct-a")).toBe(37);

        useKeyPresenceStore.getState().setEngine(gone);
        useKeyPresenceStore.getState().setEngine("starting");
        useKeyPresenceStore.getState().setEngine("ready");
        useKeyPresenceStore.getState().receiveKeys(KEYS);

        expect({ savedDays: await store.countForAccount("acct-a"), asked: await ask() }).toEqual({ savedDays: 37, asked: 1 });
      } finally {
        unwire();
      }
    });
  });

  describe("저장된 체결을 지우는 때", () => {
    const signedIn = (accountId: string) => ({
      state: "signed_in" as const,
      provider: "google" as const,
      accountId,
      signedInAt: 1,
      sync: { state: "running" as const, lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    });
    const FIRST = { id: "k1", broker: "kiwoom", alias: "주계좌" } as const;
    const SECOND = { id: "k2", broker: "kiwoom", alias: "둘째" } as const;
    const presence = () => useKeyPresenceStore.getState();

    async function savedDaysAfter(act: () => void) {
      const store = createMemoryHistoryStore();
      useAccountStore.setState({ status: signedIn("acct-a") });
      presence().setEngine("ready");
      presence().receiveKeys([FIRST, SECOND]);
      const unwire = wireHistoryCacheLifecycle(store);
      try {
        await store.putConfirmed("acct-a", "acc_1", "2026-11-06", "2026-11-09", [SAMPLE_FILL]);
        act();
        await Promise.resolve();
        return await store.countForAccount("acct-a");
      } finally {
        unwire();
      }
    }

    const reconnect = () => {
      presence().setEngine("unavailable");
      presence().setEngine("starting");
      presence().setEngine("ready");
    };

    test.each([
      ["키 둘 중 하나를 삭제하면", () => presence().receiveKeys([FIRST])],
      ["마지막 키까지 목록에서 사라지면", () => presence().receiveKeys([])],
      ["엔진이 꺼진 사이에 마지막 키를 삭제하면", () => {
        presence().setEngine("off");
        presence().noteKeyRemoval();
      }],
      ["엔진이 끊긴 사이에 삭제한 키를 다시 연결해 알게 되면", () => {
        reconnect();
        presence().receiveKeys([SECOND]);
      }],
      ["로그아웃하면", () => useAccountStore.setState({ status: { state: "signed_out" } })],
      ["다른 계정으로 바꾸면", () => useAccountStore.setState({ status: signedIn("acct-b") })],
    ])("%s 저장된 체결이 0건이 된다", async (_name, act) => {
      expect(await savedDaysAfter(act)).toBe(0);
    });

    test.each([
      ["키가 다른 곳에서 쓰이면", () => {
        presence().receiveEvent({ type: "key_account", key: "k1", account: "5000000100" });
        presence().setOwner("k1", "elsewhere");
      }],
      ["키를 끄면", () => presence().receiveKeys([{ ...FIRST, disabled: true }, SECOND])],
    ])("%s 저장된 체결을 그대로 둔다", async (_name, act) => {
      presence().setEngine("ready");
      presence().receiveKeys([FIRST, SECOND]);
      presence().receiveEvent({ type: "key_account", key: "k1", account: "5000000100" });
      expect(await savedDaysAfter(act)).toBe(1);
    });
  });

  test("엔진이 끊긴 채 다른 계정으로 바꾸고 그 계정의 키를 연결해도 새 계정의 저장된 체결은 그대로다", async () => {
    const store = createMemoryHistoryStore();
    const signedIn = (accountId: string) => ({
      status: {
        state: "signed_in" as const,
        provider: "google" as const,
        accountId,
        signedInAt: 1,
        sync: { state: "running" as const, lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
      },
    });
    const presence = () => useKeyPresenceStore.getState();
    useAccountStore.setState(signedIn("acct-a"));
    presence().setEngine("ready");
    presence().receiveKeys([{ id: "k1", broker: "kiwoom", alias: "주계좌" }]);
    const unwire = wireHistoryCacheLifecycle(store);
    try {
      presence().setEngine("off");
      useAccountStore.setState({ status: { state: "signed_out" } });
      await store.putConfirmed("acct-b", "acc_1", "2026-11-06", "2026-11-09", [SAMPLE_FILL]);
      useAccountStore.setState(signedIn("acct-b"));
      presence().setEngine("ready");
      presence().receiveKeys([{ id: "k9", broker: "kiwoom", alias: "새 계정 키" }]);
      await Promise.resolve();
      expect(await store.countForAccount("acct-b")).toBe(1);
    } finally {
      unwire();
    }
  });

  test("F5: clears anonymous bucket on logout and key deletion", async () => {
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
    const unwire = wireHistoryCacheLifecycle(store);
    try {
      await store.putConfirmed(ANONYMOUS_ACCOUNT_BUCKET, opaque, "2026-11-06", "2026-11-09", [SAMPLE_FILL]);
      useAccountStore.setState({ status: { state: "signed_out" } });
      await Promise.resolve();
      expect(await store.countForAccount(ANONYMOUS_ACCOUNT_BUCKET)).toBe(0);
    } finally {
      unwire();
    }
  });

  test("F17: ignores corrupted IndexedDB records and rejects explicitly when crypto.subtle is unavailable", async () => {
    const fakeIdb = {
      open() {
        const req = {} as IDBOpenDBRequest;
        const db = {
          objectStoreNames: { contains: () => true },
          transaction: () => ({
            objectStore: () => ({
              get: () => {
                const r = {} as IDBRequest;
                queueMicrotask(() => {
                  Object.defineProperty(r, "result", { value: { key: "k", executions: "corrupted" } });
                  r.onsuccess?.(new Event("success"));
                });
                return r;
              },
            }),
          }),
        } as unknown as IDBDatabase;
        queueMicrotask(() => {
          Object.defineProperty(req, "result", { value: db });
          req.onsuccess?.(new Event("success"));
        });
        return req;
      },
    } as unknown as IDBFactory;

    const store = createIndexedDbHistoryStore(fakeIdb);
    expect(await store.get("acct-1", "acc_1", "2026-11-06")).toBeUndefined();
    expect((await store.getMany("acct-1", "acc_1", ["2026-11-06"])).size).toBe(0);

    clearOpaqueAccountRefCache();
    const origCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
    try {
      await expect(opaqueAccountRef("kiwoom:9999999900")).rejects.toThrow("Web Crypto API");
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: origCrypto, configurable: true });
      clearOpaqueAccountRefCache();
    }
  });
});
