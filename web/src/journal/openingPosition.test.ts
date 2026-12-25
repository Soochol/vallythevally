import { describe, expect, test, vi } from "vitest";
import type { ExecutionHistory } from "../api/executionHistory";
import type { TradingExecution } from "../api/generated/TradingExecution";
import { addDays, enumerateDays } from "./historyPlan";
import { traceOpeningPosition } from "./openingPosition";

const CODE = "005930";
const TODAY = "20261217";

const trade = (side: "buy" | "sell", quantity: number, price: number, time = "09:00:00", over: Partial<TradingExecution> = {}): TradingExecution => ({
  orderNo: `${time}${side}`,
  code: CODE,
  name: "삼성전자",
  side,
  quantity,
  price,
  time,
  venue: "krx",
  ...over,
});

interface World {
  readonly days?: Readonly<Record<string, readonly TradingExecution[]>>;
  readonly cutBefore?: string;
  readonly pendingSteps?: readonly number[];
}

function serve(world: World) {
  const asked: (readonly [string, string])[] = [];
  const steps = [...(world.pendingSteps ?? [])];
  const fetchDays = vi.fn(async (from: string, to: string): Promise<ExecutionHistory> => {
    asked.push([from, to]);
    const pendingDays = steps.shift() ?? 0;
    const days = enumerateDays(from, to)
      .filter((day) => (world.days?.[day]?.length ?? 0) > 0 && (world.cutBefore === undefined || day >= world.cutBefore))
      .map((day) => ({ day, executions: [...world.days![day]!] }));
    const missing = world.cutBefore !== undefined && from < world.cutBefore;
    return {
      history: { accountRef: "kiwoom:1", today: "2026-12-17", from, to, days, pendingDays },
      past: missing ? { kind: "cut", before: world.cutBefore! } : { kind: "full" },
      missingDays: [],
    };
  });
  return { asked, fetchDays };
}

const trace = (world: World, day: string, quantityAtTodayOpen: number, signal?: AbortSignal) => {
  const served = serve(world);
  return { served, result: traceOpeningPosition({ code: CODE, day, today: TODAY, quantityAtTodayOpen, fetchDays: served.fetchDays, signal }) };
};

describe("traceOpeningPosition", () => {
  test("며칠 전에 산 것을 이월해 들고 있으면 그날 전 체결까지 합쳐 평단가를 낸다", async () => {
    const { served, result } = trace(
      { days: { "2026-12-10": [trade("buy", 10, 100)], "2026-12-11": [trade("buy", 10, 110)], "2026-12-15": [trade("buy", 5, 200)] } },
      "20261215",
      25,
    );
    expect(await result).toEqual({ kind: "known", position: { quantity: 20, averagePrice: 105 } });
    expect(served.asked).toEqual([["2026-11-19", "2026-12-16"]]);
  });

  test("이월 중 전량 매도한 뒤 다시 사면 다시 산 가격이 평단가다", async () => {
    const { result } = trace(
      {
        days: {
          "2026-12-09": [trade("buy", 10, 100)],
          "2026-12-10": [trade("sell", 10, 120, "09:10:00"), trade("buy", 5, 200, "09:20:00")],
        },
      },
      "20261215",
      5,
    );
    expect(await result).toEqual({ kind: "known", position: { quantity: 5, averagePrice: 200 } });
  });

  test("복기하는 날이 오늘이면 어제 이전만 본다", async () => {
    const { served, result } = trace({ days: { "2026-12-16": [trade("buy", 10, 300)] } }, TODAY, 10);
    expect(await result).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 300 } });
    expect(served.asked).toEqual([["2026-11-19", "2026-12-16"]]);
  });

  test("그날 시작 수량이 0이면 한 번도 묻지 않고 보유 없음이다", async () => {
    const today = trace({}, TODAY, 0);
    expect(await today.result).toEqual({ kind: "known", position: null });
    expect(today.served.asked).toEqual([]);

    const past = trace({ days: { "2026-12-15": [trade("buy", 5, 200)] } }, "20261215", 5);
    expect(await past.result).toEqual({ kind: "known", position: null });
    expect(past.served.asked).toHaveLength(1);
  });

  test("0을 찾으면 더 앞 조각을 묻지 않는다", async () => {
    const { served, result } = trace({ days: { "2026-12-16": [trade("buy", 10, 300)] } }, TODAY, 10);
    await result;
    expect(served.asked).toHaveLength(1);
  });

  test("이력이 잘려 0을 찾지 못하면 확정하지 않는다", async () => {
    const { result } = trace({ days: { "2026-12-10": [trade("buy", 4, 100)] }, cutBefore: "2026-12-12" }, "20261215", 10);
    expect(await result).toEqual({ kind: "unknown", reason: "history_cut" });
  });

  test("복기하는 날이 잘린 경계보다 앞이면 그 뒤로 보유가 0이어도 보유 없음으로 두지 않는다", async () => {
    const { result } = trace({ cutBefore: "2026-12-12" }, "20261210", 0);
    expect(await result).toEqual({ kind: "unknown", reason: "history_cut" });
  });

  test("잘린 경계 안에서 0을 찾으면 확정한다", async () => {
    const { result } = trace({ days: { "2026-12-14": [trade("buy", 10, 100)] }, cutBefore: "2026-12-12" }, "20261215", 10);
    expect(await result).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 100 } });
  });

  test("400일 안에 0이 없으면 체결이 하나도 없어도 보유 없음으로 두지 않는다", async () => {
    const { served, result } = trace({}, "20261215", 10);
    expect(await result).toEqual({ kind: "unknown", reason: "history_cut" });
    expect(served.asked[0]).toEqual(["2026-11-19", "2026-12-16"]);
    expect(served.asked.at(-1)![0]).toBe(addDays("2026-12-17", -399));
    expect(served.asked).toHaveLength(15);
  });

  test("거꾸로 세다 수량이 음수가 되면 알 수 없다", async () => {
    const { result } = trace({ days: { "2026-12-16": [trade("buy", 10, 100)] } }, TODAY, 3);
    expect(await result).toEqual({ kind: "unknown", reason: "quantity_mismatch" });
    expect(await trace({}, TODAY, -1).result).toEqual({ kind: "unknown", reason: "quantity_mismatch" });
  });

  test("다른 종목 체결은 수량에 넣지 않는다", async () => {
    const { result } = trace({ days: { "2026-12-16": [trade("buy", 10, 100), trade("buy", 99, 5, "09:00:00", { code: "000660", orderNo: "x" })] } }, TODAY, 10);
    expect(await result).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 100 } });
  });

  test("남은 날이 있다고 하면 줄어드는 동안만 같은 조각을 다시 묻는다", async () => {
    const progressing = trace({ days: { "2026-12-16": [trade("buy", 10, 100)] }, pendingSteps: [8, 3] }, TODAY, 10);
    expect(await progressing.result).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 100 } });
    expect(progressing.served.asked).toEqual([["2026-11-19", "2026-12-16"], ["2026-11-19", "2026-12-16"], ["2026-11-19", "2026-12-16"]]);

    const stuck = trace({ pendingSteps: [8, 8] }, TODAY, 10);
    await expect(stuck.result).rejects.toThrow();
    expect(stuck.served.asked).toHaveLength(2);
  });

  test("조회가 실패하면 그대로 알린다", async () => {
    const failing = traceOpeningPosition({ code: CODE, day: TODAY, today: TODAY, quantityAtTodayOpen: 5, fetchDays: async () => Promise.reject(new Error("끊김")) });
    await expect(failing).rejects.toThrow("끊김");
  });

  test("이미 취소되었으면 묻지 않는다", async () => {
    const controller = new AbortController();
    controller.abort();
    const { served, result } = trace({}, TODAY, 5, controller.signal);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(served.asked).toEqual([]);
  });

  test("ISO 날짜로 넘겨도 같다", async () => {
    const { result } = trace({ days: { "2026-12-16": [trade("buy", 10, 100)] } }, "2026-12-17", 10);
    expect(await result).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 100 } });
  });
});
