// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BrokerExecutionHistory } from "../../api/executionHistory";
import type { OrderEvent } from "../../api/generated/contract/OrderEvent";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { useServerClock } from "../../api/serverClock";
import { createMemoryHistoryStore } from "../../journal/historyCache";
import { enumerateDays } from "../../journal/historyPlan";
import * as publicHistory from "../../journal/publicHistory";
import * as ordersStart from "../../orders/start";
import { createTestQueryClient } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { executionsQueryKey } from "../order/orderQueryKeys";
import { type FillAccount, type HeldNow, type ReplayMoment, useReplayDayFills, useReplayDayOrderEvents, useReplayHolding } from "./useReplayFills";

resetDomAfterEach();

const ACCOUNT: FillAccount = { ref: "kiwoom:5000000100", broker: "kiwoom" };
const CODE = "005930" as SymbolCode;
const OTHER = "000660" as SymbolCode;
const DAY = "20261215";
const TODAY = "20261217";

const trade = (code: string, side: "buy" | "sell", quantity: number, price: number, time: string): TradingExecution => ({
  orderNo: `${code}${time}${side}`,
  code,
  name: code,
  side,
  quantity,
  price,
  time,
  venue: "krx",
});

type History = (accountRef: string, range: readonly [string, string]) => Promise<BrokerExecutionHistory>;

function installWorld(options: { readonly days?: Readonly<Record<string, readonly TradingExecution[]>>; readonly today?: readonly TradingExecution[]; readonly history?: History; readonly events?: readonly OrderEvent[] } = {}) {
  const asked: string[] = [];
  const store = createMemoryHistoryStore();
  const serve: History = async (accountRef, [from, to]) => {
    asked.push(from === to ? from : `${from}..${to}`);
    const days = enumerateDays(from, to)
      .filter((day) => (options.days?.[day]?.length ?? 0) > 0)
      .map((day) => ({ day, executions: [...options.days![day]!] }));
    return { history: { accountRef, today: "2026-12-17", from, to, days, pendingDays: 0 }, past: { kind: "full" } };
  };
  const deps = {
    fetchFromRuntime: options.history ?? serve,
    defaultAccountRef: async () => ACCOUNT.ref,
    cache: store,
    accountId: () => "acct-1",
    todayKst: () => "2026-12-17",
    yieldLowPriority: async () => undefined,
    knownCuts: new Map(),
  };
  vi.spyOn(publicHistory, "fetchPublicExecutionHistory").mockImplementation((ref, range, signal) => publicHistory.fetchPublicExecutionHistoryWith(deps, ref, range, signal));
  const todayFetch = vi.fn(async () => ({ accountRef: ACCOUNT.ref, day: "2026-12-17", executions: [...(options.today ?? [])] }));
  const eventsFetch = vi.fn(async (_account: string | null, _day: string) => [...(options.events ?? [])]);
  vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({ orders: { executions: todayFetch, orderEvents: eventsFetch } } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);
  return { asked, store, todayFetch, eventsFetch };
}

const withClient = (client: QueryClient) =>
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };

const WAITING: HeldNow = { kind: "loading" };
const held = (quantity: number, updatedAt = 1): HeldNow => ({ kind: "held", quantity, updatedAt });

const moment = (secondOfDay: number, date = DAY): ReplayMoment => ({ date, today: TODAY, secondOfDay });
const at = (hour: number, minute = 0): number => hour * 3600 + minute * 60;

beforeEach(() => {
  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-12-17T10:00:00+09:00") - performance.now() });
});

afterEach(() => {
  vi.restoreAllMocks();
  useServerClock.setState({ serverTimeOrigin: null });
});

describe("useReplayDayFills", () => {
  const WORLD = {
    "2026-12-15": [trade(CODE, "buy", 5, 190_000, "09:00:00"), trade(OTHER, "buy", 1, 10, "09:05:00"), trade(CODE, "buy", 5, 190_200, "09:10:00")],
  };

  test("지난 날 체결을 이 종목만 시각 순으로 돌려주고 같은 자료면 참조를 유지한다", async () => {
    installWorld({ days: WORLD });
    const { result, rerender } = renderHook(() => useReplayDayFills(CODE, DAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(result.current.fills).toHaveLength(2));
    expect(result.current.fills.map((fill) => fill.price)).toEqual([190_000, 190_200]);
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  test("주문 내역이 그날 체결을 주면 체결 시각을 거기서 얻고 주지 않으면 체결 내역을 쓴다", async () => {
    const filledAtMs = Date.parse("2026-12-15T09:07:00+09:00");
    const dated: OrderEvent = { orderNo: "0000101", symbol: CODE, side: "buy", atMs: filledAtMs, change: { type: "filled", price: 190_100, quantity: 10 } };
    const elsewhere: OrderEvent = { ...dated, orderNo: "0000901", symbol: OTHER };
    const world = installWorld({ days: WORLD, events: [dated, elsewhere] });
    const { result } = renderHook(() => useReplayDayFills(CODE, DAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(result.current.fills).toEqual([{ side: "buy", quantity: 10, price: 190_100, secondOfDay: at(9, 7) }]));
    expect(world.eventsFetch.mock.calls).toEqual([[ACCOUNT.ref, "2026-12-15"]]);

    installWorld({ days: WORLD, events: [elsewhere] });
    const plain = renderHook(() => useReplayDayFills(CODE, DAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(plain.result.current.fills).toHaveLength(2));
    expect(plain.result.current.fills.map((fill) => fill.price)).toEqual([190_000, 190_200]);
  });

  test("한투 계좌에는 주문 내역을 묻지 않는다", async () => {
    const world = installWorld({ days: WORLD });
    const kis: FillAccount = { ref: "kis:12345678-01", broker: "kis" };
    const { result } = renderHook(() => ({ events: useReplayDayOrderEvents(CODE, DAY, kis), day: useReplayDayFills(CODE, DAY, kis) }), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(result.current.day.fills).toHaveLength(2));
    expect(result.current.events).toBeNull();
    expect(world.eventsFetch).not.toHaveBeenCalled();
  });

  test("한투 계좌는 주문 시각 기준이다", async () => {
    installWorld({ days: WORLD });
    const { result } = renderHook(() => useReplayDayFills(CODE, DAY, { ref: "kis:12345678-01", broker: "kis" }), { wrapper: withClient(createTestQueryClient()) });
    expect(result.current.clock).toBe("order");
  });

  test("두 번째 실행은 이미 받은 확정일을 증권사에 다시 묻지 않는다", async () => {
    const world = installWorld({ days: WORLD });
    const first = renderHook(() => useReplayDayFills(CODE, DAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(first.result.current.fills).toHaveLength(2));
    expect(world.asked).toEqual(["2026-12-15"]);

    const second = renderHook(() => useReplayDayFills(CODE, DAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(second.result.current.fills).toHaveLength(2));
    expect(world.asked).toEqual(["2026-12-15"]);
  });

  test("이력이 영영 오지 않아도 빈 값으로 남는다", async () => {
    installWorld({ history: () => new Promise(() => undefined) });
    const { result } = renderHook(() => useReplayDayFills(CODE, DAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(result.current.fills).toEqual([]);
  });

  test("이력 조회가 실패해도 빈 값으로 남는다", async () => {
    const history = vi.fn<History>(async () => Promise.reject(new Error("끊김")));
    installWorld({ history });
    const { result } = renderHook(() => useReplayDayFills(CODE, DAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(history).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(result.current.fills).toEqual([]);
  });

  test("복기일이 오늘이면 주문 화면과 같은 당일 체결 쿼리를 쓰고 이력 쪽에는 묻지 않는다", async () => {
    const world = installWorld({ today: [trade(CODE, "sell", 2, 191_000, "10:00:00")] });
    const { result } = renderHook(() => useReplayDayFills(CODE, TODAY, ACCOUNT), { wrapper: withClient(createTestQueryClient()) });
    await waitFor(() => expect(result.current.fills).toHaveLength(1));
    expect(world.todayFetch).toHaveBeenCalledTimes(1);
    expect(world.asked).toEqual([]);
  });

  test("날짜·계좌가 없거나 지수 종목이면 묻지 않는다", async () => {
    const world = installWorld({ days: WORLD });
    const wrapper = withClient(createTestQueryClient());
    const none = renderHook(() => useReplayDayFills(CODE, null, ACCOUNT), { wrapper });
    const noAccount = renderHook(() => useReplayDayFills(CODE, DAY, null), { wrapper });
    const index = renderHook(() => useReplayDayFills("IDX:KOSPI" as SymbolCode, DAY, ACCOUNT), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([none, noAccount, index].map((view) => view.result.current.fills.length)).toEqual([0, 0, 0]);
    expect(world.asked).toEqual([]);
    expect(world.todayFetch).not.toHaveBeenCalled();
  });
});

describe("useReplayHolding", () => {
  const WORLD = {
    "2026-12-10": [trade(CODE, "buy", 5, 100, "09:00:00"), trade(OTHER, "buy", 3, 50, "09:00:00")],
    "2026-12-15": [trade(CODE, "buy", 5, 200, "09:00:00")],
  };
  const wrapperFor = (client: QueryClient) => withClient(client);

  test("복기를 끄면 null이고, 수량이 오기 전에는 loading이다", async () => {
    installWorld({ days: WORLD });
    const off = renderHook(() => useReplayHolding(CODE, null, ACCOUNT, held(10)), { wrapper: wrapperFor(createTestQueryClient()) });
    expect(off.result.current).toBeNull();
    const waiting = renderHook(() => useReplayHolding(CODE, moment(at(9)), ACCOUNT, WAITING), { wrapper: wrapperFor(createTestQueryClient()) });
    expect(waiting.result.current).toEqual({ kind: "loading" });
  });

  test("그날 전부터 든 수량에 그 시각까지의 체결을 얹어 평단가를 낸다", async () => {
    installWorld({ days: WORLD });
    let second = at(8, 59);
    const { result, rerender } = renderHook(() => useReplayHolding(CODE, moment(second), ACCOUNT, held(10)), { wrapper: wrapperFor(createTestQueryClient()) });
    await waitFor(() => expect(result.current).toEqual({ kind: "known", position: { quantity: 5, averagePrice: 100 } }));
    const before = result.current;

    second = at(8, 59) + 30;
    rerender();
    expect(result.current).toBe(before);

    second = at(9);
    rerender();
    expect(result.current).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 150 } });
    const after = result.current;
    second = at(15);
    rerender();
    expect(result.current).toBe(after);
  });

  test("두 종목을 동시에 추적해도 같은 날을 두 번 묻지 않는다", async () => {
    const world = installWorld({ days: WORLD });
    const client = createTestQueryClient();
    const first = renderHook(() => useReplayHolding(CODE, moment(at(10)), ACCOUNT, held(10)), { wrapper: wrapperFor(client) });
    const second = renderHook(() => useReplayHolding(OTHER, moment(at(10)), ACCOUNT, held(3)), { wrapper: wrapperFor(client) });
    await waitFor(() => {
      expect(first.result.current).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 150 } });
      expect(second.result.current).toEqual({ kind: "known", position: { quantity: 3, averagePrice: 50 } });
    });
    expect(new Set(world.asked).size).toBe(world.asked.length);
    expect(world.asked.length).toBeGreaterThan(1);
  });

  test("이력 조회가 실패하면 알 수 없음이다", async () => {
    installWorld({ history: async () => Promise.reject(new Error("끊김")) });
    const { result } = renderHook(() => useReplayHolding(CODE, moment(at(10)), ACCOUNT, held(10)), { wrapper: wrapperFor(createTestQueryClient()) });
    await waitFor(() => expect(result.current).toEqual({ kind: "unknown", reason: "history_failed" }));
  });

  test("이력이 오지 않는 동안에는 loading으로 남는다", async () => {
    installWorld({ history: () => new Promise(() => undefined) });
    const { result } = renderHook(() => useReplayHolding(CODE, moment(at(10)), ACCOUNT, held(10)), { wrapper: wrapperFor(createTestQueryClient()) });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(result.current).toEqual({ kind: "loading" });
  });

  test("그날 이력이 증권사 제공 범위 앞이면 잘렸다고 알린다", async () => {
    installWorld({
      history: async (accountRef, [from, to]) => ({
        history: { accountRef, today: "2026-12-17", from, to, days: [], pendingDays: 0 },
        past: { kind: "refused_day", day: to },
      }),
    });
    const { result } = renderHook(() => useReplayHolding(CODE, moment(at(10)), ACCOUNT, held(10)), { wrapper: wrapperFor(createTestQueryClient()) });
    await waitFor(() => expect(result.current).toEqual({ kind: "unknown", reason: "history_cut" }));
  });

  test("오늘을 복기하면 지금 수량에서 오늘 순매수를 빼 오늘 시작 수량을 얻는다", async () => {
    installWorld({ days: { "2026-12-16": [trade(CODE, "buy", 10, 90, "09:00:00")] }, today: [trade(CODE, "buy", 5, 100, "09:00:00")] });
    const { result } = renderHook(() => useReplayHolding(CODE, { date: TODAY, today: TODAY, secondOfDay: at(10) }, ACCOUNT, held(15)), { wrapper: wrapperFor(createTestQueryClient()) });
    await waitFor(() => expect(result.current?.kind).toBe("known"));
    const position = result.current as { kind: "known"; position: { quantity: number; averagePrice: number } };
    expect(position.position.quantity).toBe(15);
    expect(position.position.averagePrice).toBeCloseTo((10 * 90 + 5 * 100) / 15, 6);
  });

  test("오늘 체결을 다시 받다 실패해도 이미 받은 체결과 보유를 그대로 쓴다", async () => {
    const world = installWorld({ days: { "2026-12-16": [trade(CODE, "buy", 10, 90, "09:00:00")] }, today: [trade(CODE, "buy", 10, 110, "09:00:00")] });
    const client = createTestQueryClient();
    const today: ReplayMoment = { date: TODAY, today: TODAY, secondOfDay: at(10) };
    const { result } = renderHook(() => ({ holding: useReplayHolding(CODE, today, ACCOUNT, held(20)), day: useReplayDayFills(CODE, TODAY, ACCOUNT) }), { wrapper: wrapperFor(client) });
    const known = { kind: "known", position: { quantity: 20, averagePrice: 100 } };
    await waitFor(() => expect(result.current.holding).toEqual(known));

    world.todayFetch.mockRejectedValue(new Error("끊김"));
    await client.refetchQueries({ queryKey: ["order"] });
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: executionsQueryKey(ACCOUNT.ref) }).map((query) => query.state.status)).toEqual(["error"]));
    expect(result.current.holding).toEqual(known);
    expect(result.current.day.fills).toHaveLength(1);
  });

  test("다른 날로 옮기면 앞 날 결과를 붙들지 않는다", async () => {
    installWorld({ days: WORLD });
    let date = DAY;
    const { result, rerender } = renderHook(() => useReplayHolding(CODE, moment(at(10), date), ACCOUNT, held(10)), { wrapper: wrapperFor(createTestQueryClient()) });
    await waitFor(() => expect(result.current).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 150 } }));
    date = "20261211";
    rerender();
    expect(result.current).toEqual({ kind: "loading" });
    await waitFor(() => expect(result.current).toEqual({ kind: "known", position: { quantity: 5, averagePrice: 100 } }));
  });
});

describe("복기 중에 그 종목이 체결될 때", () => {
  const HELD_SINCE = { "2026-12-14": [trade(CODE, "buy", 10, 100, "09:00:00")] };
  const known = { kind: "known", position: { quantity: 10, averagePrice: 100 } };

  test("잔고가 먼저 바뀌고 오늘 체결 목록이 아직이면 앞서 확정한 당시 보유를 그대로 보인다", async () => {
    installWorld({ days: HELD_SINCE });
    const { result, rerender } = renderHook(({ now }: { now: HeldNow }) => useReplayHolding(CODE, moment(at(10)), ACCOUNT, now), { wrapper: withClient(createTestQueryClient()), initialProps: { now: held(10) } });
    await waitFor(() => expect(result.current).toMatchObject(known));
    rerender({ now: held(0, Date.now() + 1_000) });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current).toMatchObject(known);
  });

  test("잔고를 받지 못하면 받는 중이 아니라 알 수 없음이다", () => {
    installWorld({ days: HELD_SINCE });
    const { result } = renderHook(() => useReplayHolding(CODE, moment(at(10)), ACCOUNT, { kind: "failed" }), { wrapper: withClient(createTestQueryClient()) });
    expect(result.current).toEqual({ kind: "unknown", reason: "balance_failed" });
  });
});
