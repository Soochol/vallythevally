// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { OrderChange } from "../../api/generated/contract/OrderChange";
import type { OrderEvent } from "../../api/generated/contract/OrderEvent";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { groupKey } from "../order/orderRules";
import { FILL_GHOST_MS } from "../order/useFilledGhosts";
import { useLadderOrders } from "./useLadderOrders";
import type { FillAccount, ReplayMoment } from "./useReplayFills";

const state = vi.hoisted(() => ({ events: null as readonly OrderEvent[] | null }));

vi.mock("./useReplayFills", () => ({
  useReplayDayOrderEvents: (_code: SymbolCode, date: string | null, account: FillAccount | null) =>
    date === null || account === null ? null : state.events,
}));

afterEach(() => {
  vi.useRealTimers();
  state.events = null;
});

const CODE = "005930" as SymbolCode;
const ACCOUNT: FillAccount = { ref: "a", broker: "kiwoom" };
const DAY_START_MS = Date.UTC(2026, 10, 8, 15, 0, 0);
const atMs = (secondOfDay: number) => DAY_START_MS + secondOfDay * 1000;
const momentAt = (secondOfDay: number, date = "20261109"): ReplayMoment => ({ date, today: "20261109", secondOfDay });
const orderEvent = (orderNo: string, side: OrderEvent["side"], secondOfDay: number, change: OrderChange): OrderEvent => ({
  orderNo,
  symbol: CODE,
  side,
  atMs: atMs(secondOfDay),
  change,
});

test("앞으로 나아가며 미체결 주문이 체결로 사라지면 900ms 동안 고스트가 뜬 뒤 사라진다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "filled", price: 70_000, quantity: 5 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment, speed }) => useLadderOrders(CODE, moment, ACCOUNT, speed),
    { initialProps: { moment: momentAt(33_001) as ReplayMoment | null, speed: 1 } },
  );
  const key = groupKey("buy", 70_000);
  expect(result.current.groups?.get(key)?.quantity).toBe(5);
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_002), speed: 1 });
  expect(result.current.groups?.has(key)).toBe(false);
  expect(result.current.ghosts.get(key)).toMatchObject({ side: "buy", price: 70_000, quantity: 5 });

  act(() => {
    vi.advanceTimersByTime(FILL_GHOST_MS - 1);
  });
  expect(result.current.ghosts.has(key)).toBe(true);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current.ghosts.size).toBe(0);
});

test("취소나 부분 체결 뒤 취소, 같은 가격 잔여 주문이 남았을 때는 고스트를 띄우지 않는다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "withdrawn", quantity: 5 }),
    orderEvent("002", "sell", 33_000, { type: "placed", price: 70_100, quantity: 4 }),
    orderEvent("002", "sell", 33_001, { type: "filled", price: 70_100, quantity: 2 }),
    orderEvent("002", "sell", 33_002, { type: "withdrawn", quantity: 2 }),
    orderEvent("003", "buy", 33_000, { type: "placed", price: 69_900, quantity: 3 }),
    orderEvent("004", "buy", 33_000, { type: "placed", price: 69_900, quantity: 4 }),
    orderEvent("003", "buy", 33_002, { type: "filled", price: 69_900, quantity: 3 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment }) => useLadderOrders(CODE, moment, ACCOUNT, 1),
    { initialProps: { moment: momentAt(33_000) as ReplayMoment | null } },
  );
  rerender({ moment: momentAt(33_002) });
  expect(result.current.ghosts.size).toBe(0);
  expect(result.current.groups?.get(groupKey("buy", 69_900))?.quantity).toBe(4);
});

test("되감기·큰 점프·범위 변경·복기 종료 시에는 고스트를 띄우지 않고 떠 있던 고스트도 즉시 비운다", () => {
  vi.useFakeTimers();
  state.events = [
    orderEvent("001", "buy", 33_000, { type: "placed", price: 70_000, quantity: 5 }),
    orderEvent("001", "buy", 33_002, { type: "filled", price: 70_000, quantity: 5 }),
    orderEvent("002", "sell", 33_010, { type: "placed", price: 70_100, quantity: 6 }),
    orderEvent("002", "sell", 33_020, { type: "filled", price: 70_100, quantity: 6 }),
  ];
  const { result, rerender } = renderHook(
    ({ moment, account, speed }) => useLadderOrders(CODE, moment, account, speed),
    { initialProps: { moment: momentAt(33_001) as ReplayMoment | null, account: ACCOUNT as FillAccount | null, speed: 1 } },
  );
  const buyKey = groupKey("buy", 70_000);

  rerender({ moment: momentAt(33_002), account: ACCOUNT, speed: 1 });
  expect(result.current.ghosts.has(buyKey)).toBe(true);

  rerender({ moment: momentAt(33_001), account: ACCOUNT, speed: 1 });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_002), account: ACCOUNT, speed: 1 });
  expect(result.current.ghosts.has(buyKey)).toBe(true);

  rerender({ moment: momentAt(33_020), account: ACCOUNT, speed: 1 });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_012), account: ACCOUNT, speed: 10 });
  rerender({ moment: momentAt(33_020), account: ACCOUNT, speed: 10 });
  expect(result.current.ghosts.has(groupKey("sell", 70_100))).toBe(true);

  rerender({ moment: momentAt(33_020), account: { ref: "b", broker: "kiwoom" }, speed: 10 });
  expect(result.current.ghosts.size).toBe(0);

  rerender({ moment: momentAt(33_001), account: ACCOUNT, speed: 1 });
  rerender({ moment: momentAt(33_002), account: ACCOUNT, speed: 1 });
  expect(result.current.ghosts.has(buyKey)).toBe(true);

  rerender({ moment: null, account: ACCOUNT, speed: 1 });
  expect(result.current.ghosts.size).toBe(0);
});
