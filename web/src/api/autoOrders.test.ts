import { afterEach, expect, test, vi } from "vitest";
import { createAutoOrder, deleteAutoOrder, fetchAutoOrders, setAutoOrdersMaster, updateAutoOrder } from "./autoOrders";
import type { AutoOrderUpsertInput } from "./generated/AutoOrderUpsertInput";

const input: AutoOrderUpsertInput = {
  symbol: "005930",
  name: "삼성전자",
  accountRef: "acc-1",
  entryPrice: 60_000,
  quantity: 10,
  stopLossPrice: 58_800,
  takeProfit1Price: null,
  takeProfit2Price: 64_800,
  tp1Ratio: null,
  breakevenOnTp1: null,
  trailingEnabled: null,
  trailingPct: null,
  orderType: null,
  tickOffset: null,
  paused: null,
};

afterEach(() => vi.unstubAllGlobals());

function recordFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; method: string; order: string | null; json: boolean }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      calls.push({ url, method: init.method ?? "GET", order: headers.get("X-Vally-Order"), json: headers.get("Content-Type") === "application/json" });
      return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

test("자동감시 쓰기 요청은 모두 X-Vally-Order 헤더와 JSON 본문 형식을 보낸다", async () => {
  const calls = recordFetch({ enabled: true });
  await createAutoOrder(input);
  await updateAutoOrder("ag-1", input);
  await setAutoOrdersMaster({ enabled: true });
  expect(calls.map((c) => [c.method, c.order, c.json])).toEqual([["POST", "1", true], ["PUT", "1", true], ["PUT", "1", true]]);

  const deletes = recordFetch(null, 204);
  await deleteAutoOrder("ag-1");
  expect(deletes).toEqual([{ url: "/api/trading/auto-orders/ag-1", method: "DELETE", order: "1", json: true }]);
});

test("자동감시 목록 조회에는 주문 헤더를 붙이지 않는다", async () => {
  const calls = recordFetch({ masterEnabled: true, rules: [], events: [] });
  await fetchAutoOrders();
  expect(calls).toEqual([{ url: "/api/trading/auto-orders", method: "GET", order: null, json: false }]);
});
