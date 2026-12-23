import { describe, expect, test } from "vitest";
import type { TradingExecution } from "../api/generated/TradingExecution";
import type { BrokerExecutionHistory, ExecutionHistory } from "../api/executionHistory";
import { createMemoryHistoryStore } from "./historyCache";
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
  return { store, log, ask, mostRunning: () => mostRunning };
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

  test("취소된 뒤에는 건네지 않는다", async () => {
    const { ask } = rig();
    const controller = new AbortController();
    controller.abort();
    const partials: ExecutionHistory[] = [];
    await expect(ask((partial) => partials.push(partial), controller.signal)).rejects.toThrow("Aborted");
    expect(partials).toEqual([]);
  });
});
