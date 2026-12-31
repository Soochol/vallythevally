import { describe, expect, test } from "vitest";
import type { TradingExecution } from "../api/generated/TradingExecution";
import type { BrokerExecutionHistory, ExecutionHistory } from "../api/executionHistory";
import { createIndexedDbHistoryStore, createMemoryHistoryStore } from "./historyCache";
import { opaqueAccountRef } from "./opaqueAccount";
import { fetchPublicExecutionHistoryWith } from "./publicHistory";

const ACCOUNT = "kiwoom:5000000100";
const TODAY = "2026-12-24";
const THIS_MONTH = ["2026-11-17", "2026-12-31"] as const;
const FILL: TradingExecution = { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:05:00", venue: "krx" };

function rig() {
  const store = createMemoryHistoryStore();
  const log: string[] = [];
  let running = 0;
  let mostRunning = 0;
  const deps = {
    fetchFromRuntime: async (accountRef: string, [from, to]: readonly [string, string]): Promise<BrokerExecutionHistory> => {
      running += 1;
      mostRunning = Math.max(mostRunning, running);
      log.push(`ask ${from}`);
      await Promise.resolve();
      running -= 1;
      return { history: { accountRef, today: TODAY, from, to, days: [{ day: from, executions: [FILL] }], pendingDays: 0 }, past: { kind: "full" } };
    },
    defaultAccountRef: async () => ACCOUNT,
    cache: store,
    accountId: () => "acct-a",
    todayKst: () => TODAY,
  };
  const ask = (onPartial?: (partial: ExecutionHistory) => void, signal?: AbortSignal) =>
    fetchPublicExecutionHistoryWith(deps, ACCOUNT, THIS_MONTH, signal, onPartial);
  return { store, deps, log, ask, mostRunning: () => mostRunning };
}

describe("받는 중인 체결 내역 건네기", () => {
  test("날을 묻기 직전마다 그때까지 받은 날과 남은 평일 수를 건넨다", async () => {
    const { log, ask } = rig();
    await ask((partial) => log.push(`partial ${partial.history.days.length} ${partial.history.pendingDays}`));
    expect(log.slice(0, 6)).toEqual(["partial 0 28", "ask 2026-12-24", "partial 1 27", "ask 2026-12-23", "partial 2 26", "ask 2026-12-22"]);
  });

  test("저장된 날은 오늘 답을 받기 전에 건넨다", async () => {
    const { store, log, ask } = rig();
    await store.putConfirmed("acct-a", await opaqueAccountRef(ACCOUNT), "2026-12-23", TODAY, [FILL]);
    await ask((partial) => log.push(`partial ${partial.history.days.map((entry) => entry.day).join(",")}`));
    expect(log.slice(0, 2)).toEqual(["partial 2026-12-23", "ask 2026-12-24"]);
  });

  test("건네받는 쪽이 있어도 한 번에 하나씩 묻고 횟수와 마지막 답이 같다", async () => {
    const plain = rig();
    const watched = rig();
    const counts: number[] = [];
    for (let visit = 0; visit < 3; visit += 1) {
      plain.log.length = 0;
      watched.log.length = 0;
      const answer = await plain.ask();
      expect(await watched.ask(() => undefined)).toEqual(answer);
      expect(watched.log).toEqual(plain.log);
      counts.push(watched.log.length);
    }
    expect(counts).toEqual([20, 9, 1]);
    expect(watched.mostRunning()).toBe(1);
  });

  test("받는 중에 고른 날은 다음 차례로 앞당겨 묻고 나머지는 최근부터 묻는다", async () => {
    const { deps, log } = rig();
    let picked: string | null = null;
    await fetchPublicExecutionHistoryWith(deps, ACCOUNT, THIS_MONTH, undefined, (partial) => {
      if (partial.history.days.length === 1) picked = "2026-12-10";
    }, () => picked);
    expect(log.slice(0, 5)).toEqual(["ask 2026-12-24", "ask 2026-12-23", "ask 2026-12-10", "ask 2026-12-22", "ask 2026-12-21"]);
    expect(new Set(log).size).toBe(20);
  });

  test("앞당겨 물은 날이 증권사가 주는 기간보다 앞서도 그 뒤의 날을 모두 받는다", async () => {
    const { deps, log } = rig();
    const served = "2026-12-15";
    const answer = await fetchPublicExecutionHistoryWith(
      {
        ...deps,
        fetchFromRuntime: async (accountRef, range) => {
          const reply = await deps.fetchFromRuntime(accountRef, range);
          return range[0] < served ? { history: { ...reply.history, days: [] }, past: { kind: "served_from", day: served } } : reply;
        },
      },
      ACCOUNT,
      THIS_MONTH,
      undefined,
      undefined,
      () => "2026-12-01",
    );
    expect(log[0]).toBe("ask 2026-12-01");
    expect(answer.history.days.map(({ day }) => day)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]);
    expect(answer.past).toEqual({ kind: "cut", before: served });
  });

  test("물을 구간을 좁히면 그 구간의 평일만 묻고 받지 않은 평일을 알려 준다", async () => {
    const { deps, log } = rig();
    const answer = await fetchPublicExecutionHistoryWith(deps, ACCOUNT, ["2026-12-14", "2026-12-24"], undefined, undefined, undefined, [["2026-12-15", "2026-12-16"]]);
    expect(log).toEqual(["ask 2026-12-16", "ask 2026-12-15"]);
    expect(answer.history.pendingDays).toBe(0);
    expect(answer.missingDays).toEqual(["2026-12-14", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]);
  });

  test("물을 구간이 없으면 저장된 날만 건넨다", async () => {
    const { store, deps, log } = rig();
    await store.putConfirmed("acct-a", await opaqueAccountRef(ACCOUNT), "2026-12-23", TODAY, [FILL]);
    const answer = await fetchPublicExecutionHistoryWith(deps, ACCOUNT, ["2026-12-22", "2026-12-24"], undefined, undefined, undefined, null);
    expect(log).toEqual([]);
    expect(answer.history.days.map(({ day }) => day)).toEqual(["2026-12-23"]);
    expect(answer.missingDays).toEqual(["2026-12-22", "2026-12-24"]);
  });

  test("취소된 뒤에는 건네지 않는다", async () => {
    const { ask } = rig();
    const controller = new AbortController();
    controller.abort();
    const partials: ExecutionHistory[] = [];
    await expect(ask((partial) => partials.push(partial), controller.signal)).rejects.toThrow("Aborted");
    expect(partials).toEqual([]);
  });
});

describe("받는 중에 저장된 체결을 지우면", () => {
  const RANGE = ["2026-12-14", "2026-12-24"] as const;
  const HELD_DAY = "2026-12-22";

  function heldRig(store = createMemoryHistoryStore()) {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const asking = new Promise<void>((resolve) => (reached = resolve));
    let signedInAs = "acct-a";
    const deps = {
      fetchFromRuntime: async (accountRef: string, [from, to]: readonly [string, string]): Promise<BrokerExecutionHistory> => {
        if (from === HELD_DAY) {
          reached();
          await held;
        }
        return { history: { accountRef, today: TODAY, from, to, days: [{ day: from, executions: [FILL] }], pendingDays: 0 }, past: { kind: "full" } };
      },
      defaultAccountRef: async () => ACCOUNT,
      cache: store,
      accountId: () => signedInAs,
      todayKst: () => TODAY,
    };
    const ask = (signal?: AbortSignal) => fetchPublicExecutionHistoryWith(deps, ACCOUNT, RANGE, signal);
    return { store, deps, ask, asking, release, signInAs: (accountId: string) => (signedInAs = accountId) };
  }

  test.each([
    ["메모리", () => createMemoryHistoryStore()],
    ["IndexedDB를 못 쓰는 브라우저", () => createIndexedDbHistoryStore({ open: () => { throw new Error("blocked"); } } as unknown as IDBFactory)],
  ])("%s 저장소에서 취소한 조회의 늦은 응답은 저장되지 않는다", async (_name, createStore) => {
    const { store, ask, asking, release } = heldRig(createStore());
    const controller = new AbortController();
    const answer = ask(controller.signal);
    await asking;
    expect(await store.countForAccount("acct-a")).toBe(1);
    await store.clearAccount("acct-a");
    controller.abort();
    release();
    await expect(answer).rejects.toThrow("Aborted");
    expect(await store.countForAccount("acct-a")).toBe(0);
  });

  test("취소하지 않은 조회는 끝까지 답하되 남은 날도 저장하지 않는다", async () => {
    const { store, ask, asking, release } = heldRig();
    const answer = ask();
    await asking;
    await store.clearAccount("acct-a");
    release();
    expect((await answer).history.days.map(({ day }) => day)).toContain(HELD_DAY);
    expect(await store.countForAccount("acct-a")).toBe(0);
  });

  test("지운 뒤 새로 시작한 조회는 앞선 조회가 남아 있어도 저장한다", async () => {
    const { store, ask, asking, release } = heldRig();
    const stale = ask();
    await asking;
    await store.clearAccount("acct-a");
    const fresh = ask();
    release();
    await Promise.all([stale, fresh]);
    const keyRef = await opaqueAccountRef(ACCOUNT);
    expect(await store.get("acct-a", keyRef, HELD_DAY)).toEqual([FILL]);
    expect(await store.countForAccount("acct-a")).toBe(10);
  });

  test("증권사 계좌를 알아보는 중에 계정을 바꾸면 앞 계정의 체결이 새 계정에 저장되지 않는다", async () => {
    const { store, deps, release, signInAs } = heldRig();
    release();
    const answer = fetchPublicExecutionHistoryWith(
      {
        ...deps,
        defaultAccountRef: async () => {
          await store.clearAccount("acct-a");
          signInAs("acct-b");
          return ACCOUNT;
        },
      },
      null,
      RANGE,
    );
    await answer;
    expect(await store.countForAccount("acct-b")).toBe(0);
  });
});
